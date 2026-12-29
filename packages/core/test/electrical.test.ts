import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as api from "../src/index";
import { inspectDrawing } from "../../../scripts/inspect-drawing.mjs";

const example = (file: string) => readFileSync(join("examples", file), "utf8");

function checkDrawing(scene: api.SchematicScene) {
  const report = inspectDrawing(scene, api);
  expect(report.errors).toEqual([]);
  expect(report.contacts).toBe(0);
  expect(report.overlaps).toBe(0);
  expect(report.intrusions).toBe(0);
  const doc = api.sceneToLayoutDocument(scene);
  const source = new Map(doc.instances.map(n => [n.id, n.sourceKey]));
  for (const d of [...scene.devices, ...scene.layout.blockDevices]) {
    for (const t of d.terminals) {
      const nets = doc.nets.filter(n => n.terminals.some(p =>
        source.get(p.instance) === api.deviceKey(d) && p.pin === t.name));
      expect(nets.map(n => n.id)).toEqual([`net-${t.netId}`]);
      expect(scene.devices.find(x => x.instanceName === d.instanceName)?.terminals
        .find(x => x.name === t.name)?.netId).toBe(t.netId);
    }
  }
  return report;
}

const divider = [
  "V1 VDD 0 5",
  "R1 VDD n1 1k",
  "R2 n2 n1 1k",
  "R3 n2 0 1k",
].join("\n");

const chain = [
  "V1 VDD 0 5",
  "R1 VDD n1 1k",
  "R2 n1 n2 1k",
  "R3 n2 n3 1k",
  "R4 n3 n4 1k",
  "R5 n4 n5 1k",
  "R6 n5 n6 1k",
  "R7 n6 0 1k",
].join("\n");

describe("electrical hints API", () => {
  it("canonicalizes exact net names and never matches substrings", () => {
    expect(api.canonicalNetKey("  V(NET1) ")).toBe("net1");
    expect(api.canonicalNetKey("i(out)")).toBe("out");
    expect(api.canonicalNetKey("N\\:1")).toBe("n:1");
    const circuit = api.loadCircuit(divider);
    const resolved = api.resolveElectricalHints({
      nodes: {
        VDD: { voltage: 5, confidence: 1 },
        "v(n1)": { voltage: 2.5, confidence: 0.8 },
        n: { voltage: 1 },
        "net": { voltage: 1 },
        "net1x": { voltage: 1 },
      },
      aliases: { "0": "0" },
    }, circuit.devices, circuit.namedNets);
    expect(resolved.nodes.size).toBe(2);
    expect(resolved.ignoredHints).toBe(3);
    const withGnd = api.resolveElectricalHints({
      nodes: {
        VDD: { voltage: 5 },
        "v(n1)": { voltage: 2.5, confidence: 0.8 },
        "0": { voltage: 0 },
        n: { voltage: 1 },
        n1x: { voltage: 1 },
      },
    }, circuit.devices, circuit.namedNets);
    expect(withGnd.mappedNets).toBe(3);
    expect(withGnd.usableHints).toBe(3);
    expect(withGnd.ignoredHints).toBe(2);
    expect(withGnd.ignored.map(i => i.name).sort()).toEqual(["n", "n1x"]);
    expect(withGnd.nodes.get(circuit.namedNets.size ? [...circuit.namedNets].find(([, n]) => n === "VDD")![0] : 0)?.voltage).toBe(5);
  });

  it("rejects ambiguous duplicates, non-finite and zero-confidence hints", () => {
    const circuit = api.loadCircuit(divider);
    const resolved = api.resolveElectricalHints({
      nodes: {
        VDD: { voltage: 5 },
        "V( VDD )": { voltage: 3.3 },
        n1: { voltage: Number.NaN },
        n2: { voltage: 1, confidence: 0 },
        "0": { voltage: 0, confidence: 2 },
      },
      aliases: { alt: "n1" },
    }, circuit.devices, circuit.namedNets);
    expect(resolved.nodes.has([...circuit.namedNets].find(([, n]) => n === "VDD")![0])).toBe(false);
    expect(resolved.ignored.map(i => i.name)).toEqual(expect.arrayContaining(["VDD", "V( VDD )", "n1", "n2"]));
    const zero = [...circuit.namedNets].find(([, n]) => n === "0")![0];
    expect(resolved.nodes.get(zero)?.confidence).toBe(1);
    const alias = api.resolveElectricalHints({
      nodes: { alt: { voltage: 1.2 } },
      aliases: { alt: "n1" },
    }, circuit.devices, circuit.namedNets);
    const n1id = [...circuit.namedNets].find(([, n]) => n === "n1")![0];
    expect(alias.nodes.get(n1id)?.voltage).toBe(1.2);
    const ambiguousAlias = api.resolveElectricalHints({
      nodes: { alt: { voltage: 1.2 } },
      aliases: { alt: ["n1", "n2"] },
    }, circuit.devices, circuit.namedNets);
    expect(ambiguousAlias.nodes.size).toBe(0);
    expect(ambiguousAlias.ignored[0].reason).toContain("ambiguous alias");
  });

  it("formats voltages with automatic units and bounded significant digits", () => {
    expect(api.formatVoltage(5)).toBe("5.000 V");
    expect(api.formatVoltage(1.205)).toBe("1.205 V");
    expect(api.formatVoltage(0.7124)).toBe("712.4 mV");
    expect(api.formatVoltage(-1.23)).toBe("-1.230 V");
    expect(api.formatVoltage(0)).toBe("0 V");
    expect(api.formatVoltage(Number.NaN)).toBe("—");
    expect(api.formatVoltageFull(1.205)).toContain("V");
  });

  it("validates the row budget", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => api.validateVerticalPlacement({ maxRows: bad })).toThrow(RangeError);
    }
    expect(() => api.validateVerticalPlacement({ maxRows: 4, mode: "soft" })).not.toThrow();
    expect(() => api.validateVerticalPlacement({ maxRows: 4, mode: "strict" })).not.toThrow();
    expect(() => (api.validateVerticalPlacement as (o: unknown) => void)({ maxRows: 4, mode: "loose" })).toThrow(RangeError);
  });

  it("keeps the baseline layout byte-identical when both features are absent", async () => {
    for (const name of ["diff-pair.sp", "cascode-mirror.sp", "opamp-2stage.sp"]) {
      const text = example(name);
      const a = await api.generateSchematic(text);
      const b = await api.generateSchematic(text);
      expect(b.scene.positions).toEqual(a.scene.positions);
      expect(b.scene.orientations).toEqual(a.scene.orientations);
      expect([...b.scene.wires.keys()]).toEqual([...a.scene.wires.keys()]);
      for (const [net, wire] of a.scene.wires) {
        expect(b.scene.wires.get(net)?.polylines).toEqual(wire.polylines);
      }
      expect(b.layout.diagnostics?.operatingPoint).toBe("off");
    }
  });

  it("keeps inactive hints on the baseline path", async () => {
    const text = example("diff-pair.sp");
    const base = await api.generateSchematic(text);
    const hinted = await api.generateSchematic(text, {
      layout: { electricalHints: { nodes: { unknown_net: { voltage: 1 } } } },
    });
    expect(hinted.scene.positions).toEqual(base.scene.positions);
    expect(hinted.scene.orientations).toEqual(base.scene.orientations);
    expect(hinted.layout.diagnostics?.ignoredHints).toBe(1);
  });
});

describe("DC voltage overlay", () => {
  it("renders only mapped nets, never unknown nets as 0 V", async () => {
    const text = divider;
    const result = await api.generateSchematic(text);
    const hints: api.ElectricalLayoutHints = {
      nodes: {
        VDD: { voltage: 5 },
        n1: { voltage: 3.3 },
        n2: { voltage: 1.7 },
        unknown_node: { voltage: 9 },
        "0": { voltage: Number.NaN },
      },
    };
    const labels = api.buildVoltageOverlay(result.scene, hints);
    const names = labels.map(l => l.netName).sort();
    expect(names).toEqual(["VDD", "n1", "n2"]);
    const n2 = labels.find(l => l.netName === "n2")!;
    expect(n2.text).toBe("1.700 V");
    expect(n2.label).toContain("n2");
    expect(api.buildVoltageOverlay(result.scene, {
      nodes: { n1: { voltage: 0 } },
    })[0].text).toBe("0 V");
  });

  it("is excluded from export by default and opt-in with full-precision tooltips", async () => {
    const result = await api.generateSchematic(divider);
    const base = api.renderSchematicSvg(result.scene);
    expect(base.svg).not.toContain("nd-voltage-overlay");
    const hints: api.ElectricalLayoutHints = {
      nodes: { VDD: { voltage: 5 }, n1: { voltage: 0.7124 }, n2: { voltage: -1.23 } },
    };
    const withOverlay = api.renderSchematicSvg(result.scene, {
      showNodeVoltages: true,
      electricalHints: hints,
      theme: "dark",
    });
    expect(withOverlay.svg).toContain("nd-voltage-overlay");
    expect(withOverlay.svg).toContain("712.4 mV");
    expect(withOverlay.svg).toContain("-1.230 V");
    expect(withOverlay.svg).toContain("<title>");
    expect(withOverlay.svg).not.toContain("unknown_node");
  });

  it("works independently when OP-guided placement is off", async () => {
    const r = await api.generateSchematic(divider, {
      layout: { electricalHints: { nodes: { VDD: { voltage: 5 } } } },
    });
    expect(r.layout.diagnostics?.operatingPoint).toBe("valid");
    const labels = api.buildVoltageOverlay(r.scene, {
      nodes: { VDD: { voltage: 5 }, "0": { voltage: 0 } },
    });
    expect(labels.length).toBe(2);
    const xs = labels.map(l => l.x);
    expect(Number.isFinite(xs[0])).toBe(true);
  });
});

describe("OP-guided placement", () => {
  it("orients and stacks a divider chain from node potentials", async () => {
    const circuit = api.loadCircuit(divider);
    const r = await api.layoutCircuit(circuit, {
      electricalHints: {
        nodes: { VDD: { voltage: 5 }, n2: { voltage: 1.7 }, n1: { voltage: 3.3 }, "0": { voltage: 0 } },
        influence: "balanced",
      },
    });
    expect(r.engine).toBe("semantic");
    expect(r.orientations?.R2?.rot).toBe(180);
    expect(r.positions.R1.y).toBeLessThan(r.positions.R2.y);
    expect(r.positions.R2.y).toBeLessThan(r.positions.R3.y);
    expect(r.positions.R1.x).toBeCloseTo(r.positions.R2.x, 1);
    expect(r.positions.R2.x).toBeCloseTo(r.positions.R3.x, 1);
    expect(r.diagnostics?.opOrientations).toBeGreaterThanOrEqual(2);
    expect(r.diagnostics?.opOrderingRelations).toBeGreaterThanOrEqual(2);
    const scene = api.buildScene(circuit, r);
    checkDrawing(scene);
    for (const d of scene.devices) {
      expect(d.terminals).toEqual(circuit.devices.find(x => x.id === d.id)!.terminals);
    }
  });

  it("is deterministic for tiny voltage perturbations below the deadband", async () => {
    const circuit = api.loadCircuit(divider);
    const a = await api.layoutCircuit(circuit, {
      electricalHints: { nodes: { VDD: { voltage: 5 }, n2: { voltage: 1.7 }, n1: { voltage: 3.3 }, "0": { voltage: 0 } } },
    });
    const b = await api.layoutCircuit(circuit, {
      electricalHints: { nodes: { VDD: { voltage: 5 }, n2: { voltage: 1.7000000001 }, n1: { voltage: 3.3000000001 }, "0": { voltage: 0 } } },
    });
    expect(b.positions).toEqual(a.positions);
    expect(b.orientations).toEqual(a.orientations);
    for (const [net, wire] of a.wires) expect(b.wires.get(net)?.polylines).toEqual(wire.polylines);
  });

  it("preserves semantic pairs even with conflicting OP potentials", async () => {
    const text = example("diff-pair.sp");
    const base = await api.generateSchematic(text);
    const nodes: Record<string, api.ElectricalNodeHint> = {};
    for (const [id, name] of base.circuit.namedNets) {
      nodes[name] = { voltage: id % 2 ? 4 + id * 0.01 : 1 - id * 0.02, confidence: 0.9 };
    }
    const r = await api.generateSchematic(text, { layout: { electricalHints: { nodes, influence: "high" } } });
    expect(r.layout.engine).toBe("semantic");
    const pairs = r.layout.structures?.filter(s => s.kind === "differential-pair") ?? [];
    expect(pairs.length).toBeGreaterThan(0);
    for (const pair of pairs) {
      expect(r.scene.positions[pair.devices[0]].y).toBeCloseTo(r.scene.positions[pair.devices[1]].y, 1);
    }
    expect(r.layout.diagnostics?.semanticGroupsPreserved).toBe(r.layout.diagnostics?.semanticGroups);
    checkDrawing(r.scene);
  });
});

describe("vertical row budget", () => {
  it("folds a long semantic chain horizontally and keeps connectivity", async () => {
    const circuit = api.loadCircuit(chain, { vdd: "VDD", gnd: "0" } as never);
    const base = await api.layoutCircuit(circuit);
    const baseScene = api.buildScene(circuit, base);
    const baseRows = new Set(baseScene.devices.map(d => Math.round(baseScene.positions[d.id].y))).size;

    for (const mode of ["soft", "strict"] as const) {
      const r = await api.layoutCircuit(circuit, { verticalPlacement: { maxRows: 3, mode } });
      expect(r.engine).toBe("semantic");
      expect(r.diagnostics?.requestedRows).toBe(3);
      expect(r.diagnostics?.actualRows).toBeLessThanOrEqual(3);
      expect(r.diagnostics?.rowLimitSatisfied).toBe(true);
      expect(r.diagnostics?.rowViolations).toBe(0);
      expect(r.diagnostics?.strictFailure).toBeUndefined();
      expect(r.diagnostics?.requestedRows).toBeLessThan(baseRows);
      const scene = api.buildScene(circuit, r);
      checkDrawing(scene);
      const xs = new Set(scene.devices.map(d => Math.round(scene.positions[d.id].x)));
      expect(xs.size).toBeGreaterThan(1);
    }
  });

  it("rejects invalid maxRows through the public API", async () => {
    const circuit = api.loadCircuit(chain);
    for (const maxRows of [0, -2, 2.5, Number.NaN]) {
      await expect(api.layoutCircuit(circuit, { verticalPlacement: { maxRows } })).rejects.toThrow(RangeError);
    }
  });

  it("reflows the ELK path and re-routes without overlaps", async () => {
    const circuit = api.loadCircuit(chain);
    const r = await api.layoutCircuit(circuit, { engine: "elk", verticalPlacement: { maxRows: 2, mode: "strict" } });
    expect(r.engine).toBe("elk");
    expect(r.diagnostics?.rowLimitApplied).toBe(true);
    expect(r.diagnostics?.actualRows).toBeLessThanOrEqual(2);
    expect(r.diagnostics?.rowLimitSatisfied).toBe(true);
    const scene = api.buildScene(circuit, r);
    checkDrawing(scene);
  });
});
