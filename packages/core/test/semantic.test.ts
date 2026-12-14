import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as api from "../src/index";
import { inspectDrawing } from "../../../scripts/inspect-drawing.mjs";

const example = (file: string) => readFileSync(join("examples", file), "utf8");
const library = readdirSync("examples", { recursive: true, encoding: "utf8" })
  .filter(name => /\.(sp|scs|cir|cdl)$/i.test(name));

function checkDrawing(scene: api.SchematicScene) {
  const report = inspectDrawing(scene, api);
  expect(report.errors).toEqual([]);
  expect(report.contacts).toBe(0);
  expect(report.overlaps).toBe(0);
  expect(report.intrusions).toBe(0);
  // Compare electrical membership in the neutral export independently of
  // rendered paths. This includes substrate contacts and shorted pins.
  const doc = api.sceneToLayoutDocument(scene);
  const source = new Map(doc.instances.map(n => [n.id, n.sourceKey]));
  for (const d of [...scene.devices, ...scene.layout.blockDevices]) for (const t of d.terminals) {
    const nets = doc.nets.filter(n => n.terminals.some(p =>
      source.get(p.instance) === api.deviceKey(d) && p.pin === t.name));
    expect(nets.map(n => n.id)).toEqual([`net-${t.netId}`]);
  }
  return report;
}

describe("analog layout", () => {
  it("uses semantic routing for a block overview and its opened child", async () => {
    const text = `.subckt gain gate out ground
M1 out gate ground nch
.ends
X1 in mid 0 gain
X2 mid out 0 gain
R1 out VDD 1k`;
    const result = await api.generateSchematic(text, { cells: true });

    expect(result.layout.engine).toBe("semantic");
    expect(result.scene.nodes.filter(node => node.kind === "block")).toHaveLength(2);
    checkDrawing(result.scene);
    expect(result.cells).toHaveLength(2);
    for (const { scene: child } of result.cells!) {
      expect(child.layout.engine).toBe("semantic");
      expect(child.nodes.filter(node => node.kind === "io").map(node => node.label))
        .toEqual(expect.arrayContaining(["gate", "out"]));
      checkDrawing(child);
    }
  });

  it.each(library)("connects every visible pin, including child cells: %s", async file => {
    const text = example(file);
    for (const rails of ["auto", "continuous", "distributed"] as const) {
      const r = await api.generateSchematic(text, { layout: { rails }, cells: true });
      expect(r.ok).toBe(true);
      for (const s of [r.scene, ...r.cells!.map(c => c.scene)]) {
        const metrics = checkDrawing(s);
        if (s.layout.engine === "semantic") {
          expect(metrics.aligned).toBe(metrics.motifs);
        }
        if (rails === "continuous") {
          const ids = s.layout.powers.map(p => p.terminals[0].netId);
          expect(new Set(ids).size).toBe(ids.length);
        }
      }
    }
  });

  it("keeps a stacked differential input in its own pair when it is also a tail", async () => {
    const text = `M1 p a branch nch
M2 q b branch nch
M3 branch c bias nch
M4 ref d bias nch
M5 bias enable 0 nch
V1 enable 0 1`;
    const r = await api.generateSchematic(text);
    expect(r.layout.structures?.filter(s => s.kind === "differential-pair")).toHaveLength(2);
    checkDrawing(r.scene);
    const reversed = await api.generateSchematic(text.split("\n").reverse().join("\n"));
    for (const d of r.circuit.devices) {
      expect(reversed.scene.positions[d.id]).toEqual(r.scene.positions[d.id]);
      expect(reversed.scene.orientations[d.id]).toEqual(r.scene.orientations[d.id]);
    }
    checkDrawing(reversed.scene);
  });

  it("puts a passive load on the correct side regardless of resistor terminal order", async () => {
    const r = await api.generateSchematic("Qamp out sense VPOS pnp\nRload out VNEG 1k", {
      vdd: "VPOS", gnd: "VNEG",
    });
    expect(r.layout.structures?.find(m => m.kind === "gain-stage")?.devices).toEqual(["Qamp", "Rload"]);
    expect(r.scene.positions.Qamp.y).toBeLessThan(r.scene.positions.Rload.y);
    checkDrawing(r.scene);
  });

  it("honors explicit ELK and falls back for nonvertical flow", async () => {
    for (const layout of [{ engine: "elk" }, { direction: "RIGHT" }] as const) {
      const r = await api.generateSchematic(example("common-source.sp"), { layout });
      expect(r.layout.engine).toBe("elk");
      expect(r.layout.applied?.direction).toBe("direction" in layout ? "RIGHT" : "DOWN");
    }
  });

  it("recognizes overlapping functions and aligns actual conduction pins", async () => {
    const { layout, scene } = await api.generateSchematic(example("bipolar-ota.sp"));
    expect(layout.engine).toBe("semantic");
    const memberships = (key: string) => layout.structures!.filter(s => s.devices.includes(key)).map(s => s.kind);
    expect(memberships("Q3")).toEqual(expect.arrayContaining(["active-load", "current-mirror", "diode-connected"]));
    expect(memberships("Q5")).toEqual(expect.arrayContaining(["current-mirror", "differential-pair"]));
    const x = (key: string) => scene.positions[key].x + (scene.orientations[key]?.flip === "h" ? 9 : 23);
    expect(x("Q1")).toBe(x("Q3"));
    expect(x("Q2")).toBe(x("Q4"));
    expect(x("Q5")).toBe((x("Q1") + x("Q2")) / 2);
    expect(scene.positions.Q5.y).toBeGreaterThan(scene.positions.Q1.y);
  });

  it("follows branches to find a cascode mirror with different source nets", async () => {
    const { layout } = await api.generateSchematic(example("cascode-mirror.sp"));
    expect(layout.structures?.filter(m => m.kind === "cascode")).toHaveLength(2);
    expect(layout.structures?.find(m => m.kind === "cascode-mirror")?.devices).toEqual(["M3", "M4"]);
    expect(layout.positions.M3.x).toBe(layout.positions.M1.x);
    expect(layout.positions.M3.y).toBeLessThan(layout.positions.M1.y);
    expect(layout.orientations?.M3.flip).toBe("h");
  });

  it("rejects a shared supply or shared gate alone as evidence of a pair or mirror", () => {
    const c = api.loadCircuit("M1 x a 0 nch\nM2 y b 0 nch\nM3 z b 0 nch\nQ1 a b 0 npn");
    const kinds = api.recognizeAnalogStructures(c.devices, c.namedNets).map(m => m.kind);
    expect(kinds).not.toContain("differential-pair");
    expect(kinds).not.toContain("current-mirror");
  });

  it("keeps off-grid edited pins attached after rotation and mirroring", async () => {
    const r = await api.generateSchematic(example("diff-pair.sp"));
    const { x, y } = r.scene.positions.M2;
    for (const rot of [0, 90, 180, 270] as const) {
      const scene = api.buildScene(r.circuit, r.layout, {
        positions: { M2: { x: x + 47.42, y: y + 23.61 } },
        orientations: { M2: { rot, flip: "h" } },
      });
      checkDrawing(scene);
      const drain = r.circuit.devices.find(d => d.id === "M2")!.terminals[0];
      expect(scene.wires.get(drain.netId)?.junctions).toEqual([]);
    }
  });

  it("keeps hierarchy ports wired after restoring edited positions", async () => {
    const result = await api.generateSchematic(`.subckt inv a y vdd vss
MP y a vdd vdd pch
MN y a vss vss nch
.ends inv
X1 in out VDD 0 inv
CL out 0 10f`, { layout: { engine: "semantic" } });
    expect(result.layout.engine).toBe("semantic");
    const block = result.scene.nodes.find(node => node.kind === "block")!;
    const { x, y } = result.scene.positions.CL;
    const origin = result.scene.positions[block.key];
    for (const positions of [
      { CL: { x: x + 23.4, y: y + 11.79 } },
      { [block.key]: { x: origin.x + 37.5, y: origin.y + 13.25 } },
    ]) {
      const edited = api.buildScene(result.circuit, result.layout, { positions });
      expect(edited.wires).not.toBe(result.scene.wires);
      checkDrawing(edited);
    }
  });

  it("reroutes a moved BJT without disturbing distant nets", async () => {
    const r = await api.generateSchematic(example("lm2937-bandgap.cir"), { cells: true });
    const original = r.cells![0].scene;
    const { x, y } = original.positions.Q2;
    const edited = api.buildScene(original.circuit, original.layout, {
      positions: { Q2: { x: x + 23.4, y: y + 11.79 } },
    });
    checkDrawing(edited);
    const retained = [...edited.wires].filter(([id, wire]) => wire === original.wires.get(id));
    expect(retained.length).toBeGreaterThan(original.wires.size / 2);
  });

  it("distributes only supplies and preserves split supply names", async () => {
    const r = await api.generateSchematic(example("opamp-2stage.sp"), { layout: { rails: "distributed" } });
    const ids = r.layout.powers.map(p => p.terminals[0].netId);
    expect(ids.length).toBeGreaterThan(new Set(ids).size);
    expect(new Set(ids.map(id => r.circuit.namedNets.get(id)))).toEqual(new Set(["vdd", "vss", "0"]));
    const doc = api.sceneToLayoutDocument(r.scene);
    for (const n of doc.nets) {
      const markers = n.terminals.filter(t => doc.instances.some(i => i.id === t.instance && i.kind === "power"));
      if (!api.railKind(n.name ?? "")) expect(markers).toHaveLength(0);
    }
    const { project, warnings } = api.exportAnalogCanvas(r.scene);
    expect(warnings).toEqual([]);
    const [main] = project.documents as { connectivityEvidence: { kind: string; netId: string; name: string }[] }[];
    const claims = main.connectivityEvidence.filter(c => c.kind === "name-claim");
    expect(claims).toHaveLength(ids.length);
    for (const claim of claims) {
      expect(claim.name).toBe(r.circuit.namedNets.get(Number(claim.netId.slice(4))));
    }
  });

  it("lays out devices supplied by an extractor without reparsing netlist text", async () => {
    const parsed = api.loadCircuit(example("diff-pair.sp"));
    const circuit = api.circuitFromDevices({
      moduleName: "extracted",
      devices: parsed.devices,
      namedNets: parsed.namedNets,
      ports: parsed.ports,
      vdd: parsed.power.vdd,
      gnd: parsed.power.gnd,
    });
    expect(circuit.devices.map(d => d.id)).toEqual(parsed.devices.map(d => d.id));
    expect(circuit.namedNets).toEqual(parsed.namedNets);
    const layout = await api.layoutCircuit(circuit, { engine: "auto", rails: "auto" });
    const scene = api.buildScene(circuit, layout, { title: "extracted" });
    checkDrawing(scene);
    expect(scene.devices).toHaveLength(parsed.devices.length);
  });
});
