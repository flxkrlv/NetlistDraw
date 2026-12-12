import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadCircuit } from "../src/circuit";
import { generateSchematic } from "../src/generate";

const fixtures = [
  "AMSchem-Bandgap-06.scs",
  "AMSchem-Bandgap-14.scs",
  "AMSchem-Bandgap-15.scs",
  "AMSchem-Comparator-easy-03.scs",
  "AMSchem-Comparator-medium-01.scs",
  "AMSchem-DIDO-medium-02.scs",
  "AMSchem-DISO-easy-01.scs",
  "AMSchem-LDO-medium-02.scs",
  "AMSchem-SISO-01.scs",
];

describe("AMSchem Core40 example netlists", () => {
  it.each(fixtures)("%s generates a schematic without dropping recognized devices", async (fixture) => {
    const text = readFileSync(join(process.cwd(), "examples", "amschem", fixture), "utf8");
    const circuit = loadCircuit(text);
    expect(circuit.format).toBe("spectre");
    expect(circuit.devices.length).toBeGreaterThan(0);
    expect(circuit.diagnostics.filter((item) => item.severity === "error")).toEqual([]);
    expect(circuit.diagnostics.filter((item) => item.code === "parse/unsupported-element")).toEqual([]);
    const result = await generateSchematic(text, {
      layout: { nodeNode: 50, betweenLayers: 50, edgeEdge: 50, edgeNode: 50 },
      output: { format: "svg" },
    });
    expect(result.ok).toBe(true);
    expect(result.svg).toContain("<svg");
  });
});
