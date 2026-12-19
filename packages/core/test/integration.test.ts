import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { generateSchematic } from "../src/generate";
import { loadCircuit } from "../src/circuit";
import { layoutCircuit } from "../src/layout";
import { buildScene } from "../src/scene";
import { exportAnalogCanvas } from "../src/export/analogCanvas";
import { nodeLabels } from "../src/render/labels";

const mirror = `* NMOS current mirror
VDD vdd 0 1.8
M1 d1 d1 0 nch w=2u l=0.18u
M2 out d1 0 nch w=2u l=0.18u
R1 vdd d1 10k
R2 vdd out 10k
`;

describe("generateSchematic", () => {
  it("uses collision-aware label anchors in SVG scenes and Analog Canvas exports", async () => {
    const result = await generateSchematic(`.subckt labeltest in out
R1 in out 10k
R2 out 0 2k
.ends
`, { format: "spice" });
    expect(result.ok).toBe(true);
    const scene = result.scene;
    const devices = scene.nodes.filter((node) => node.kind === "device");
    expect(devices.length).toBe(2);
    for (const node of devices) {
      expect(node.labelPlacement?.length).toBeGreaterThan(0);
      expect(nodeLabels(node, scene.orientations[node.key], scene.values)[0]).toMatchObject({
        x: node.labelPlacement![0].x,
        y: node.labelPlacement![0].y,
      });
    }

    const project = exportAnalogCanvas(scene).project;
    const annotations = project.documents[0].annotations;
    for (const node of devices) {
      const position = scene.positions[node.key];
      const expected = node.labelPlacement![0];
      const annotation = annotations.find((item) => item.id === `label-${node.key}`);
      expect(annotation?.anchor).toMatchObject({
        fallbackPosition: {
          x: Math.round(position.x + expected.x),
          y: Math.round(position.y + expected.y),
        },
      });
    }

    const mos = await generateSchematic(`VDD vdd 1 1.8
M1 out gate 0 0 nch w=1u l=0.18u
M2 out gate vdd vdd pch w=2u l=0.18u
`, { format: "spice" });
    const mirrored = buildScene(mos.circuit, mos.layout, {
      orientations: { M2: { rot: 0, flip: "h" } },
    });
    const mirroredNode = mirrored.nodes.find((node) => node.key === "M2")!;
    const mirroredAnchor = mirrored.positions.M2;
    const mirroredLabel = mirroredNode.labelPlacement![0];
    const mirroredProject = exportAnalogCanvas(mirrored).project;
    const mirroredAnnotation = mirroredProject.documents[0].annotations
      .find((item) => item.id === "label-M2");
    expect(mirroredAnnotation?.anchor).toMatchObject({
      fallbackPosition: {
        x: Math.round(mirroredAnchor.x + mirroredLabel.x),
        y: Math.round(mirroredAnchor.y + mirroredLabel.y),
      },
    });
  });

  it("uses three-terminal canvas artwork only for standard supply-tied bulk", async () => {
    const circuit = loadCircuit(`VDD vdd 1 1.8
VSS vss 1 0
MN out gate source vss nch w=1u l=0.18u
MP outp gatep sourcep vdd pch w=2u l=0.18u
MX xout xgate xsource body_bias nch w=1u l=0.18u
R1 body_bias 0 1k
`, { format: "spice" });
    const layout = await layoutCircuit(circuit, {
      engine: "elk",
      hideStandardMosBulk: true,
    });
    const scene = buildScene(circuit, layout, { hideStandardMosBulk: true });
    const mosTemplate = (name: string) => scene.nodes.find((node) => node.key === name)!.template!;

    expect(mosTemplate("MN").type).toBe("transistor_nmos_3terminal");
    expect(mosTemplate("MP").type).toBe("transistor_pmos_3terminal");
    expect(mosTemplate("MX").type).toBe("transistor_nmos");
    expect(mosTemplate("MN").pins.some((pin) => pin.pid === "B")).toBe(false);
    expect(mosTemplate("MX").pins.some((pin) => pin.pid === "B")).toBe(true);
    expect(mosTemplate("MN").body).not.toContain("M 20,18 H36");
    expect(mosTemplate("MX").body).toContain("M 20,18 H36");

    const routeEndpoints = [...layout.wires.values()].flatMap((wire) =>
      (wire.edges ?? []).flatMap((edge) => [
        [edge.fromKey, edge.fromTerminal],
        [edge.toKey, edge.toTerminal],
      ]),
    );
    expect(routeEndpoints).not.toContainEqual(["MN", "B"]);
    expect(routeEndpoints).not.toContainEqual(["MP", "B"]);
    expect(routeEndpoints).toContainEqual(["MX", "B"]);

    // Presentation does not modify the source circuit or terminal membership.
    expect(circuit.devices.find((device) => device.instanceName === "MN")?.terminals)
      .toContainEqual(expect.objectContaining({ name: "B" }));
  });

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

  it("uses native three-terminal MOS artwork on uniquely resolved VSS and VDD rails", async () => {
    const source = `VDD vdd 0 1.8
VSS vss 0 0
MN outn gnd_gate sn vss nch w=1u l=0.18u
MP outp vdd_gate sp vdd pch w=2u l=0.18u
`;
    const result = await generateSchematic(source, {
      format: "spectre",
      output: { format: "analog-canvas" },
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const document = result.project!.documents[0] as {
      instances: Array<{
        reference: string;
        symbolVariantId?: string;
        mosBulkBinding?: { origin: string; netId: string };
      }>;
      nets: Array<{ id: string; terminals: Array<{ instanceId: string; pinName: string }> }>;
      routes: Array<{ presentation?: string; start: { instanceId: string; pinName: string }; legs: Array<{ to: { endpoint?: { instanceId: string; pinName: string } } }> }>;
    };
    for (const reference of ["MN", "MP"]) {
      const instance = document.instances.find((item) => item.reference === reference)!;
      expect(instance.symbolVariantId).toBe("textbook-3terminal");
      expect(instance.mosBulkBinding?.origin).toBe("supply-default");
      const bodyMembership = document.nets.find((net) =>
        net.terminals.some((terminal) => terminal.instanceId === reference && terminal.pinName === "B"),
      );
      expect(bodyMembership?.id).toBe(instance.mosBulkBinding?.netId);
      expect(bodyMembership?.terminals).toContainEqual({ instanceId: reference, pinName: "B" });
    }
    expect(document.routes.some((route) =>
      [route.start, route.legs.at(-1)?.to.endpoint].some((endpoint) => endpoint?.pinName === "B"),
    )).toBe(false);

    const forced = await generateSchematic(source, {
      format: "spectre",
      output: { format: "analog-canvas", showMosBulk: true },
    });
    const forcedDocument = forced.project!.documents[0] as typeof document;
    expect(forcedDocument.nets).toEqual(document.nets);
    expect(forcedDocument.routes.some((route) => route.presentation === "bulk-dashed")).toBe(true);
  });

  it("keeps an internal B=S connection visible and does not invent a supply binding", async () => {
    const result = await generateSchematic(
      "M1 drain gate branch branch nch w=1u l=0.18u\nR1 branch 0 1k\n",
      { format: "spectre", output: { format: "analog-canvas" } },
    );
    const document = result.project!.documents[0] as {
      instances: Array<Record<string, unknown> & { reference: string }>;
      nets: Array<{ terminals: Array<{ instanceId: string; pinName: string }> }>;
      routes: Array<{ presentation?: string }>;
    };
    const mos = document.instances.find((instance) => instance.reference === "M1")!;
    expect(mos.symbolVariantId).toBe("textbook-3terminal");
    expect(mos).not.toHaveProperty("mosBulkBinding");
    const body = document.nets.find((net) =>
      net.terminals.some((terminal) => terminal.instanceId === "M1" && terminal.pinName === "B"),
    );
    expect(body?.terminals).toContainEqual({ instanceId: "M1", pinName: "S" });
    expect(document.routes.some((route) => route.presentation === "bulk-dashed")).toBe(true);
  });

  it("keeps bulk explicit when multiple negative supply domains are present", async () => {
    const result = await generateSchematic(
      "VSS vss 1 0\nVSSA avss 2 0\nMN out gate source avss nch w=1u l=0.18u\n",
      { format: "spectre", output: { format: "analog-canvas" } },
    );
    const document = result.project!.documents[0] as {
      instances: Array<Record<string, unknown> & { reference: string }>;
      routes: Array<{ presentation?: string }>;
    };
    const mos = document.instances.find((instance) => instance.reference === "MN")!;
    expect(mos).not.toHaveProperty("mosBulkBinding");
    expect(document.routes.some((route) => route.presentation === "bulk-dashed")).toBe(true);
  });

  it("draws three-terminal MOS shorthand with hidden supply bulk by default", async () => {
    const result = await generateSchematic(`.subckt stage in out
VDD vdd 0 1.8
VSS vss 0 0
MN out in vss nch w=1u l=0.18u
MP out in vdd pch w=2u l=0.18u
.ends`, { format: "spectre", output: { format: "analog-canvas" } });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const document = result.project!.documents[0] as {
      instances: Array<{
        reference: string;
        symbolVariantId?: string;
        mosBulkBinding?: { origin: string; netId: string };
      }>;
      nets: Array<{ id: string; terminals: Array<{ instanceId: string; pinName: string }> }>;
      routes: Array<{ presentation?: string; start: { instanceId: string; pinName: string }; legs: Array<{ to: { endpoint?: { instanceId: string; pinName: string } } }> }>;
    };
    for (const reference of ["MN", "MP"]) {
      const instance = document.instances.find((item) => item.reference === reference)!;
      expect(instance.symbolVariantId).toBe("textbook-3terminal");
      expect(instance.mosBulkBinding?.origin).toBe("supply-default");
      const body = document.nets.find((net) =>
        net.terminals.some((terminal) => terminal.instanceId === reference && terminal.pinName === "B"),
      );
      expect(body?.id).toBe(instance.mosBulkBinding?.netId);
      expect(body?.terminals).toContainEqual({ instanceId: reference, pinName: "B" });
      expect(body?.terminals.some((terminal) => terminal.instanceId === reference && terminal.pinName === "S"))
        .toBe(true);
    }
    expect(document.routes.some((route) =>
      [route.start, route.legs.at(-1)?.to.endpoint].some((endpoint) => endpoint?.pinName === "B"),
    )).toBe(false);
    const forced = await generateSchematic(`.subckt stage in out
VDD vdd 0 1.8
VSS vss 0 0
MN out in vss nch w=1u l=0.18u
MP out in vdd pch w=2u l=0.18u
.ends`, { format: "spectre", output: { format: "analog-canvas", showMosBulk: true } });
    const forcedDocument = forced.project!.documents[0] as typeof document;
    expect(forcedDocument.nets).toEqual(document.nets);
    expect(forcedDocument.routes.some((route) => route.presentation === "bulk-dashed")).toBe(true);
  });

  it("exposes demo floating bias gates as drawn ports and hides inferred bulk", async () => {
    const source = readFileSync(new URL("../../../examples/opamp-2stage.sp", import.meta.url), "utf8");
    const result = await generateSchematic(source, { output: { format: "analog-canvas" } });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.circuit.ports.map((port) => port.name)).toEqual([
      "inp", "inn", "out", "nbias", "nbias2",
    ]);
    const document = result.project!.documents[0] as {
      netlist: { terminals: Array<{ name: string; netId: string }> };
      nets: Array<{ id: string; terminals: Array<{ instanceId: string; pinName: string }> }>;
    };
    const nbias2 = document.netlist.terminals.find(({ name }) => name === "nbias2")!;
    expect(document.nets.find(({ id }) => id === nbias2.netId)?.terminals)
      .toContainEqual({ instanceId: "M7", pinName: "G" });
    for (const [reference, sourceOwner] of [["M1", "M3"], ["M4", "M4"]] as const) {
      const body = document.nets.find((net) =>
        net.terminals.some((terminal) => terminal.instanceId === reference && terminal.pinName === "B"),
      );
      expect(body?.terminals).toContainEqual({ instanceId: sourceOwner, pinName: "S" });
    }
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
    const project = result.project as { documents: Array<{ netlist: { terminals: Array<{ name: string }> } }> };
    expect(project.documents.length).toBe(2);
    expect(project.documents[1].netlist.terminals.map(({ name }) => name)).toEqual(["a", "y", "vdd", "vss"]);
    const cell = result.cells![0];
    expect(cell.name).toBe("X1");
    expect(cell.scene.circuit.devices.map((d) => d.instanceName)).toEqual(["M1", "M2"]);
    expect(cell.scene.circuit.ports.map((p) => p.name).sort()).toEqual(["a", "vdd", "vss", "y"]);
  });

  it("exports a supply-only Cell call and a scaled current source", async () => {
    const result = await generateSchematic(`.subckt bias vdd vss
I1 vdd vss 20u
.ends
X1 VDD 0 bias
V1 VDD 0 1.8`, { output: { format: "analog-canvas" } });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const docs = result.project!.documents as Array<{
      instances: Array<{ id: string; reference?: string; netlist?: { parameters: Record<string, string> } }>;
      nets: Array<{ terminals: Array<{ instanceId: string; pinName: string }> }>;
    }>;
    const parent = docs[0];
    const block = parent.instances.find(({ reference }) => reference === "X1")!;
    const source = parent.instances.find(({ reference }) => reference === "V1")!;
    expect(parent.nets.map(({ terminals }) => terminals)).toEqual(expect.arrayContaining([
      expect.arrayContaining([{ instanceId: block.id, pinName: "vdd" }, { instanceId: source.id, pinName: "+" }]),
      expect.arrayContaining([{ instanceId: block.id, pinName: "vss" }, { instanceId: source.id, pinName: "-" }]),
    ]));
    expect(docs[1].instances.find(({ reference }) => reference === "I1")?.netlist?.parameters.dc).toBe("20u");
  });

  it("does not return an Analog Canvas project when an instance was omitted", async () => {
    const result = await generateSchematic("R1 vin 0 1k\nX1 vin 0 missing", { output: { format: "analog-canvas" } });
    expect(result.ok).toBe(false);
    expect(result.project).toBeUndefined();
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "export/analog-canvas-incomplete",
      severity: "error",
      message: expect.stringContaining("X1"),
    }));
  });

  it("exports explicit MOS body connections as Canvas bulk leads without changing BJT base wires", async () => {
    const result = await generateSchematic(`.subckt stage in out vss bias
M1 out in vss bias nch w=1u l=0.18u
Q1 out in vss npn
.ends`, { output: { format: "analog-canvas" } });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    type Pin = { instanceId: string; pinName: string };
    const [doc] = result.project!.documents as Array<{
      nets: Array<{ id: string; terminals: Pin[] }>;
      netlist: { terminals: Array<{ name: string; netId: string }> };
      routes: Array<{ start: Pin; legs: Array<{ to: { endpoint?: Pin } }>; presentation?: string }>;
    }>;
    const body = { instanceId: "M1", pinName: "B" };
    const base = { instanceId: "Q1", pinName: "B" };
    const bias = doc.netlist.terminals.find(({ name }) => name === "bias")!;
    expect(doc.nets.find(({ id }) => id === bias.netId)?.terminals).toContainEqual(body);
    const routesAt = (pin: Pin) => doc.routes.filter((route) =>
      [route.start, route.legs.at(-1)?.to.endpoint].some((endpoint) =>
        endpoint?.instanceId === pin.instanceId && endpoint.pinName === pin.pinName),
    );
    expect(routesAt(body).map(({ presentation }) => presentation)).toEqual(["bulk-dashed"]);
    expect(routesAt(base).map(({ presentation }) => presentation)).toEqual([undefined]);
  });

  it("uses one interface owner per drawn copy of a distributed formal supply", async () => {
    const text = readFileSync(new URL("../../../examples/amschem/AMSchem-LDO-medium-02.scs", import.meta.url), "utf8");
    const result = await generateSchematic(text, { layout: { rails: "distributed" }, output: { format: "analog-canvas" } });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const [doc] = result.project!.documents as Array<{
      netlist: { terminals: Array<{ name: string; netId: string; interfaceInstanceIds: string[] }> };
    }>;
    const supplies = doc.netlist.terminals.filter(({ name }) => name === "VSS");
    expect(supplies.length).toBeGreaterThan(1);
    expect(new Set(supplies.map(({ netId }) => netId)).size).toBe(1);
    expect(supplies.every(({ interfaceInstanceIds }) => interfaceInstanceIds.length === 1)).toBe(true);
  });

  it("exports the DC value of a Spectre current source without the assignment prefix", async () => {
    const result = await generateSchematic(`subckt test p n
Iss (p n) isource dc=20u
ends test`, { output: { format: "analog-canvas" } });
    const [doc] = result.project!.documents as Array<{
      instances: Array<{ reference: string; netlist: { parameters: Record<string, string> } }>;
    }>;
    expect(doc.instances.find(({ reference }) => reference === "Iss")?.netlist.parameters.dc).toBe("20u");
  });
});
