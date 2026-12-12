import { describe, it, expect } from "vitest";
import { generateSchematic } from "../src/generate";

const mirror = `* NMOS current mirror
VDD vdd 0 1.8
M1 d1 d1 0 nch w=2u l=0.18u
M2 out d1 0 nch w=2u l=0.18u
R1 vdd d1 10k
R2 vdd out 10k
`;

describe("generateSchematic", () => {
  it("produces a valid SVG with every device and no NaN", async () => {
    const result = await generateSchematic(mirror, { output: { format: "svg" } });
    expect(result.ok).toBe(true);
    expect(result.svg).toBeTruthy();
    const svg = result.svg!;
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).not.toMatch(/NaN|undefined/);
    for (const name of ["M1", "M2", "R1", "R2"]) {
      expect(svg).toContain(name);
    }
    expect(result.render!.width).toBeGreaterThan(0);
    expect(result.render!.height).toBeGreaterThan(0);
    console.log("svg length", svg.length, "bbox", result.render!.bounds, "dims", result.layout.bbox);
  });

  it("is deterministic", async () => {
    const a = await generateSchematic(mirror);
    const b = await generateSchematic(mirror);
    expect(b.layout.positions).toEqual(a.layout.positions);
    const wires = (r: typeof a) =>
      [...r.scene.wires.entries()].map(([id, w]) => [id, w.polylines, w.junctions]);
    expect(wires(b)).toEqual(wires(a));
  });

  it("applies separate reference and parameter font sizes to SVG", async () => {
    const result = await generateSchematic(mirror, {
      output: { format: "svg", render: { labelFontSize: 16, valueFontSize: 12 } },
    });
    expect(result.svg).toContain('font-size="16"');
    expect(result.svg).toContain('font-size="12"');
  });

  it("exports an Analog Canvas project preserving connectivity", async () => {
    const result = await generateSchematic(mirror, { output: { format: "analog-canvas" } });
    expect(result.project).toBeTruthy();
    const project = result.project as { schemaVersion: number; documents: Array<Record<string, unknown>> };
    expect(project.schemaVersion).toBe(58);
    expect(project.documents).toHaveLength(1);
    const document = project.documents[0] as {
      nets: Array<{ terminals: Array<{ instanceId: string; pinName: string }> }>;
      instances: Array<{ reference: string }>;
    };
    expect(document.instances.map((i) => i.reference)).toEqual(
      expect.arrayContaining(["M1", "M2", "R1", "R2"]),
    );
    // d1 (the diode-connected node) is shared by M1.D, M1.G, M2.G and R1.2.
    const d1 = document.nets.find((net) =>
      ["M1", "M2", "R1"].every((ref) => net.terminals.some((t) => t.instanceId === ref)),
    );
    expect(d1).toBeTruthy();
    expect(d1!.terminals.filter((t) => t.instanceId === "M1").map((t) => t.pinName).sort()).toEqual([
      "D",
      "G",
    ]);
  });

  it("keeps hierarchy: block + child cell document", async () => {
    const text = `.subckt inv a y vdd vss
M1 y a vss nch w=1u l=0.18u
M2 y a vdd pch w=2u l=0.18u
.ends
X1 in out VDD 0 inv
R1 out 0 10k
`;
    const result = await generateSchematic(text, { output: { format: "analog-canvas" } });
    expect(result.cells).toHaveLength(1);
    const project = result.project as { documents: Array<{ name: string; netlist: { terminals: unknown[] } }> };
    expect(project.documents.length).toBe(2);
    const cell = result.cells![0];
    expect(cell.name).toBe("X1");
    expect(cell.scene.circuit.devices.map((d) => d.instanceName)).toEqual(["M1", "M2"]);
    expect(cell.scene.circuit.ports.map((p) => p.name).sort()).toEqual(["a", "vdd", "vss", "y"]);
  });
});
