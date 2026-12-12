/**
 * export/rnl.ts — RNL text through the external analog-canvas process.
 *
 * The RNL writer lives in analog-canvas (AGPL-3.0-only). NetlistDraw never
 * links or copies it: the project is written to a temporary directory, the
 * user's checkout is spawned in `--local` mode, and the returned
 * SPICE + `@RNL` text is passed through. This is the same boundary the
 * upstream project uses.
 *
 * Node only — exported from `netlistdraw/node`.
 */

import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import * as fsSync from "node:fs";
import os from "node:os";
import path from "node:path";

export interface AnalogCanvasPaths {
  mcpPath: string | null;
  headlessPath: string | null;
  home: string | null;
  ignored: string[];
  searched: string[];
}

export interface RnlOptions {
  /** `analog-canvas-mcp` entry (`.js`/`.mjs` or executable). */
  mcpPath?: string;
  /** `analog-canvas-headless.mjs` the local mode loads. */
  headlessPath?: string;
  /** Output dialect (default `spice`). */
  format?: "spice" | "spectre";
  /** Time limit in milliseconds (default 120 s). */
  timeoutMs?: number;
  /** Disable checkout discovery (tests). Default true. */
  discover?: boolean;
  /** Project name used in the temporary file. */
  name?: string;
}

export interface RnlExport {
  text: string;
  format: "spice" | "spectre";
  diagnostics: unknown[];
  documentId?: string;
}

export class RnlUnavailableError extends Error {
  code = "rnl/unavailable" as const;
}

const MCP_CANDIDATES = [
  path.join("apps", "mcp-server", "dist", "main.js"),
  path.join("apps", "mcp-server", "bin", "analog-canvas-mcp.mjs"),
  path.join("bin", "analog-canvas-mcp.mjs"),
  "analog-canvas-mcp.mjs",
];

const HEADLESS_CANDIDATES = [
  path.join("output", "headless", "analog-canvas-headless.mjs"),
  "analog-canvas-headless.mjs",
];

function isFile(candidate: string | null | undefined): candidate is string {
  if (!candidate) return false;
  try {
    return fsSync.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function checkoutRoots(): string[] {
  const roots = [
    process.env.CHIPTOOL_ANALOG_CANVAS_HOME,
    process.env.ANALOG_CANVAS_HOME,
    path.join(process.cwd(), "_refs", "analog-canvas"),
    path.join(process.cwd(), "..", "_refs", "analog-canvas"),
    path.join(process.cwd(), "..", "analog-canvas"),
    path.join(process.cwd(), "analog-canvas"),
  ].filter((value): value is string => !!value);
  return [...new Set(roots.map((root) => path.resolve(root)))];
}

export function resolveAnalogCanvasPaths(overrides: RnlOptions = {}): AnalogCanvasPaths {
  const ignored: string[] = [];
  const searched: string[] = [];

  const fromEnv = (name: string): string | null => {
    const value = process.env[name]?.trim();
    if (!value) return null;
    if (isFile(value)) return value;
    ignored.push(value);
    return null;
  };

  let mcpPath = overrides.mcpPath || fromEnv("CHIPTOOL_ANALOG_CANVAS_MCP");
  let headlessPath = overrides.headlessPath || fromEnv("CHIPTOOL_ANALOG_CANVAS_HEADLESS");
  let home: string | null = null;

  if ((!mcpPath || !headlessPath) && overrides.discover !== false) {
    for (const root of checkoutRoots()) {
      searched.push(root);
      if (!fsSync.existsSync(root)) continue;
      if (!mcpPath) {
        const found = MCP_CANDIDATES.map((file) => path.join(root, file)).find(isFile);
        if (found) {
          mcpPath = found;
          home ??= root;
        }
      }
      if (!headlessPath) {
        const found = HEADLESS_CANDIDATES.map((file) => path.join(root, file)).find(isFile);
        if (found) {
          headlessPath = found;
          home ??= root;
        }
      }
      if (mcpPath && headlessPath) break;
    }
  }

  return { mcpPath, headlessPath, home, ignored, searched };
}

export function analogCanvasSetupHint(paths: AnalogCanvasPaths): string {
  const parts = ["RNL export needs the analog-canvas companion as a separate local process."];
  if (!paths.mcpPath || !paths.headlessPath) {
    parts.push(
      "Set ANALOG_CANVAS_HOME to the checkout, or set CHIPTOOL_ANALOG_CANVAS_MCP and CHIPTOOL_ANALOG_CANVAS_HEADLESS to existing files.",
    );
    if (paths.searched.length) parts.push(`Looked in: ${paths.searched.join(", ")}.`);
    if (paths.ignored.length) parts.push(`Ignored missing environment paths: ${paths.ignored.join(", ")}.`);
    parts.push("In the checkout run: pnpm build; pnpm headless:package; pnpm --filter @icm/mcp-server build.");
  }
  return parts.join(" ");
}

function cliCommand(entry: string): { command: string; args: string[] } {
  return /\.(?:mjs|cjs|js)$/i.test(entry)
    ? { command: process.execPath, args: [entry] }
    : { command: entry, args: [] };
}

function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; stdin: string; timeoutMs: number },
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    const limit = 64 * 1024 * 1024;
    const timer = setTimeout(() => {
      child.kill();
      reject(new RnlUnavailableError(`analog-canvas did not answer within ${Math.round(options.timeoutMs / 1000)} s`));
    }, options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.reduce((sum, part) => sum + part.length, 0) < 2_000_000) stderr.push(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        code,
      });
    });
    child.stdin.end(`${options.stdin}\n`);
  });
}

function payloadOf(stdout: string): Record<string, unknown> {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error(`analog-canvas returned no JSON: ${stdout.slice(0, 400)}`);
  const outer = JSON.parse(stdout.slice(start, end + 1)) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  if (Array.isArray(outer.content) && typeof outer.content[0]?.text === "string") {
    return JSON.parse(outer.content[0].text) as Record<string, unknown>;
  }
  return outer as Record<string, unknown>;
}

/** Ask the analog-canvas companion for the RNL text of a project. */
export async function exportRnl(project: unknown, options: RnlOptions = {}): Promise<RnlExport> {
  const paths = resolveAnalogCanvasPaths(options);
  if (!paths.mcpPath || !paths.headlessPath) {
    throw new RnlUnavailableError(analogCanvasSetupHint(paths));
  }

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "netlistdraw-rnl-"));
  try {
    await fs.writeFile(path.join(dir, "project.icproj.json"), JSON.stringify(project), "utf8");
    const { command, args } = cliCommand(paths.mcpPath);
    const format = options.format ?? "spice";
    const run = await runProcess(command, [...args, "--local", dir, "--http", "netlist_code"], {
      cwd: dir,
      env: { ...process.env, ANALOG_CANVAS_HEADLESS: paths.headlessPath },
      stdin: JSON.stringify({ action: "read", format, rnl: true }),
      timeoutMs: options.timeoutMs ?? 120_000,
    });
    if (run.code !== 0) {
      throw new Error(
        `analog-canvas exited with ${run.code}: ${run.stderr.trim().slice(-1500) || run.stdout.trim().slice(-1500)}`,
      );
    }
    const payload = payloadOf(run.stdout);
    if (payload.ok === false || payload.error) {
      throw new Error(`analog-canvas refused the export: ${JSON.stringify(payload.error ?? payload)}`);
    }
    const netlist = payload.netlist as
      | { text?: unknown; diagnostics?: unknown; format?: unknown; documentId?: unknown; status?: unknown }
      | undefined;
    if (!netlist || typeof netlist.text !== "string") {
      throw new Error("analog-canvas returned no RNL text; is this a current build with netlist_code rnl:true?");
    }
    if (typeof netlist.status === "string" && netlist.status !== "ready") {
      throw new Error(`analog-canvas could not write RNL: ${JSON.stringify(netlist.diagnostics ?? [])}`);
    }
    return {
      text: netlist.text,
      format: netlist.format === "spectre" ? "spectre" : format,
      diagnostics: Array.isArray(netlist.diagnostics) ? netlist.diagnostics : [],
      ...(typeof netlist.documentId === "string" ? { documentId: netlist.documentId } : {}),
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
