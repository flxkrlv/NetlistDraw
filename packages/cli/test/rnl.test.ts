import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { exportRnl, generateSchematicNode } from "netlistdraw/node";

const dir = mkdtempSync(join(tmpdir(), "netlistdraw-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const source = "* Mirror\nM1 a a 0 0 nch\nM2 b a 0 0 nch\n.end\n";
const input = join(dir, "test.sp");
const output = join(dir, "drawing.rnl");
writeFileSync(input, source);

// A local protocol stub checks the old process boundary without requiring an editor.
const mcpPath = join(dir, "analog-canvas-mcp.mjs");
const headlessPath = join(dir, "analog-canvas-headless.mjs");
writeFileSync(headlessPath, "");
writeFileSync(mcpPath, `
  import { readFileSync } from "node:fs";
  const { format, rnl } = JSON.parse(readFileSync(0, "utf8"));
  JSON.parse(readFileSync("project.icproj.json", "utf8"));
  if (!rnl || !process.env.ANALOG_CANVAS_HEADLESS) process.exit(1);
  console.log(JSON.stringify({ netlist: { text: "companion-" + format, format } }));
`);

function cli(...args: string[]) {
  return spawnSync(process.execPath, [resolve("packages/cli/dist/main.js"), input, "-o", output, ...args], {
    encoding: "utf8",
    env: { ...process.env, ANALOG_CANVAS_HOME: dir, CHIPTOOL_ANALOG_CANVAS_HOME: "",
      CHIPTOOL_ANALOG_CANVAS_MCP: "", CHIPTOOL_ANALOG_CANVAS_HEADLESS: "" },
  });
}

describe("RNL export selection", () => {
  it("infers native layout from .rnl despite a discoverable companion", () => {
    const run = cli();
    expect(run.status, run.stderr).toBe(0);
    expect(readFileSync(output, "utf8")).toContain("@PLACE");
    expect(readFileSync(output, "utf8")).not.toContain("@AS");
  });

  it("selects semantic output explicitly", () => {
    const run = cli("--format", "rnl", "--rnl-content", "semantics");
    expect(run.status, run.stderr).toBe(0);
    expect(readFileSync(output, "utf8")).toContain("$CURRENT_MIRROR_N");
    expect(readFileSync(output, "utf8")).not.toContain("@PLACE");
  });

  it("leaves the destination alone on errors", () => {
    writeFileSync(output, "unchanged");
    const run = cli("--dialect", "spectre", "--json");
    expect(run.status).toBe(1);
    expect(JSON.parse(run.stdout).diagnostics[0].code).toBe("export/rnl");
    expect(cli("--rnl-content", "empty").status).toBe(2);
    expect(cli("--rnl-backend", "native", "--rnl-mcp", mcpPath).status).toBe(2);
    expect(readFileSync(output, "utf8")).toBe("unchanged");
  });

  it("uses the companion only on request or with legacy paths", () => {
    for (const flags of [["--rnl-backend", "analog-canvas"], ["--analog-canvas-home", dir],
      ["--rnl-mcp", mcpPath, "--rnl-headless", headlessPath]]) {
      const run = cli(...flags, "--dialect", "spectre");
      expect(run.status, run.stderr).toBe(0);
      expect(readFileSync(output, "utf8")).toBe("companion-spectre");
    }
  });

  it("retains the direct project API and Node path overrides", async () => {
    const paths = { mcpPath, headlessPath, discover: false };
    expect((await exportRnl({}, paths)).text).toBe("companion-spice");
    const legacy = await generateSchematicNode(source, { output: { format: "rnl", rnl: paths } });
    expect(legacy.rnl).toBe("companion-spice");
    expect(legacy.project).toBeDefined();
    const native = await generateSchematicNode(source, { output: { format: "rnl", rnl: { content: "both" } } });
    expect(native.rnl).toContain("@PLACE");
    expect(native.rnl).toContain("@AS");
    expect(native.project).toBeUndefined();
  });
});
