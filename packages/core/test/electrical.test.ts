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
    const base = await api.generateSchematic(divider);
    expect(base.layout.diagnostics?.operatingPoint).toBe("off");
    const labels = api.buildVoltageOverlay(base.scene, {
      nodes: { VDD: { voltage: 5 }, n1: { voltage: 3.3 }, n2: { voltage: 1.7 }, "0": { voltage: 0 } },
    });
    expect(labels.map(l => l.netName).sort()).toEqual(["0", "VDD", "n1", "n2"]);
    // Overlay hints alone never alter the placement.
    const again = await api.generateSchematic(divider);
    expect(again.scene.positions).toEqual(base.scene.positions);
    expect(again.scene.orientations).toEqual(base.scene.orientations);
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
    for (const influence of ["low", "balanced", "high"] as const) {
      const r = await api.generateSchematic(text, { layout: { electricalHints: { nodes, influence } } });
      expect(r.layout.engine).toBe("semantic");
      expect(r.layout.diagnostics?.influence).toBe(influence);
      const pairs = r.layout.structures?.filter(s => s.kind === "differential-pair") ?? [];
      expect(pairs.length).toBeGreaterThan(0);
      for (const pair of pairs) {
        expect(r.scene.positions[pair.devices[0]].y).toBeCloseTo(r.scene.positions[pair.devices[1]].y, 1);
      }
      expect(r.layout.diagnostics?.semanticGroupsPreserved).toBe(r.layout.diagnostics?.semanticGroups);
      checkDrawing(r.scene);
    }
  });

  it("places supply-referenced mirrors at the top and ground/0.7 V bias devices at the bottom", async () => {
    const stack = [
      "V1 VCC_1 GND_1 20",
      "M1 d1 d1 VCC_1 VCC_1 pch w=4u l=1u",
      "M2 out d1 VCC_1 VCC_1 pch w=4u l=1u",
      "I1 VCC_1 bias 10u",
      "Q1 bias bias GND_1 npn",
      "R1 d1 GND_1 10k",
      "R2 out GND_1 10k",
      "R3 bias GND_1 1k",
      "R0 n0 GND_1 1k",
    ].join("\n");
    const circuit = api.loadCircuit(stack, { format: "spice" });
    const railOptions = { vdd: "VCC", gnd: "GND" };
    const baseHints: api.ElectricalLayoutHints = {
      nodes: {
        VCC_1: { voltage: 20 },
        GND_1: { voltage: 0 },
        d1: { voltage: 18 },
        out: { voltage: 10 },
        bias: { voltage: 0.7 },
        n0: { voltage: 0 },
      },
      referenceVoltage: 0,
      supplyVoltage: 20,
    };
    const baseline = await api.layoutCircuit(circuit, { engine: "semantic", ...railOptions });
    const baselineScene = api.buildScene(circuit, baseline);
    const centerY = (scene: api.SchematicScene, key: string) =>
      scene.positions[key].y + scene.nodes.find((node) => node.key === key)!.size.h / 2;
    const deviceKeys = circuit.devices.map((device) => api.deviceKey(device));

    for (const influence of ["balanced", "high"] as const) {
      const layout = await api.layoutCircuit(circuit, {
        engine: "semantic",
        ...railOptions,
        electricalHints: { ...baseHints, influence },
      });
      const scene = api.buildScene(circuit, layout);
      const y = (key: string) => centerY(scene, key);

      // The 20 V source and the PMOS mirror referenced to it sit at the top.
      expect(y("V1")).toBeLessThanOrEqual(Math.min(...deviceKeys.map(y)) + 1);
      expect(y("M1")).toBeCloseTo(y("M2"), 1);
      expect(y("M1")).toBeLessThanOrEqual(y("V1") + 1);
      expect(y("M1")).toBeLessThan(y("R1") - 1);
      // The 0 V ground-referenced device sits at the bottom, below the 0.7 V
      // bias transistor and its ground resistor, which sit just above it.
      expect(y("Q1")).toBeCloseTo(y("R3"), 1);
      expect(y("Q1")).toBeGreaterThan(y("R1") + 1);
      expect(deviceKeys.filter((key) => y(key) > y("Q1") + 1)).toEqual(["R0"]);
      expect(y("R0")).toBeGreaterThan(Math.max(...deviceKeys.map(y)) - 1);

      // VCC_1/GND_1 become real supply symbols only under active OP guidance,
      // and their symbol kinds follow the resolved potential rather than the
      // legacy vdd/gnd names.
      const supplies = scene.nodes
        .filter((node) => node.kind === "power")
        .map((node) => ({ key: node.key, kind: node.powerKind, label: node.label }))
        .sort((a, b) => a.key.localeCompare(b.key, "en"));
      expect(supplies).toEqual([
        { key: "GND_1:2", kind: "gnd", label: "GND_1" },
        { key: "VCC_1:1", kind: "vcc", label: "VCC_1" },
      ]);
      expect(centerY(scene, "VCC_1:1")).toBeLessThan(y("V1"));
      expect(centerY(scene, "GND_1:2")).toBeGreaterThan(y("R0"));
      checkDrawing(scene);

      const repeat = await api.layoutCircuit(circuit, {
        engine: "semantic",
        ...railOptions,
        electricalHints: { ...baseHints, influence },
      });
      expect(repeat.positions).toEqual(layout.positions);
      expect(repeat.orientations).toEqual(layout.orientations);
    }

    // Low influence is orientation-only: no vertical remap and no OP-derived
    // rail symbols, so every device keeps its baseline row.
    const low = await api.layoutCircuit(circuit, {
      engine: "semantic",
      ...railOptions,
      electricalHints: { ...baseHints, influence: "low" },
    });
    const lowScene = api.buildScene(circuit, low);
    expect(lowScene.nodes.filter((node) => node.kind === "power")).toEqual([]);
    for (const key of deviceKeys) {
      expect(centerY(lowScene, key)).toBeCloseTo(centerY(baselineScene, key), 1);
    }
  }, 30_000);

  it("folds the vertical OP placement into a row budget without losing connectivity", async () => {
    const stack = [
      "V1 VCC_1 GND_1 20",
      "M1 d1 d1 VCC_1 VCC_1 pch w=4u l=1u",
      "M2 out d1 VCC_1 VCC_1 pch w=4u l=1u",
      "I1 VCC_1 bias 10u",
      "Q1 bias bias GND_1 npn",
      "R1 d1 GND_1 10k",
      "R2 out GND_1 10k",
      "R3 bias GND_1 1k",
      "R0 n0 GND_1 1k",
    ].join("\n");
    const circuit = api.loadCircuit(stack, { format: "spice" });
    const hints: api.ElectricalLayoutHints = {
      nodes: {
        VCC_1: { voltage: 20 },
        GND_1: { voltage: 0 },
        d1: { voltage: 18 },
        out: { voltage: 10 },
        bias: { voltage: 0.7 },
        n0: { voltage: 0 },
      },
      influence: "high",
      referenceVoltage: 0,
      supplyVoltage: 20,
    };
    for (const mode of ["soft", "strict"] as const) {
      const layout = await api.layoutCircuit(circuit, {
        engine: "semantic",
        vdd: "VCC",
        gnd: "GND",
        electricalHints: hints,
        verticalPlacement: { maxRows: 3, mode },
      });
      expect(layout.diagnostics?.requestedRows).toBe(3);
      expect(layout.diagnostics?.rowLimitMode).toBe(mode);
      expect(layout.diagnostics?.rowLimitSatisfied).toBe(true);
      expect(layout.diagnostics?.rowViolations).toBe(0);
      expect(layout.diagnostics?.strictFailure).toBeUndefined();
      expect(layout.diagnostics?.actualRows).toBeLessThanOrEqual(3);
      expect(layout.diagnostics?.semanticGroupsPreserved).toBe(layout.diagnostics?.semanticGroups);
      checkDrawing(api.buildScene(circuit, layout));
    }
  }, 30_000);

  it("applies confidence thresholds per influence preset", async () => {
    const circuit = api.loadCircuit(divider);
    const hintsAt = (confidence: number): api.ElectricalLayoutHints => ({
      nodes: {
        VDD: { voltage: 5, confidence: 1 },
        n1: { voltage: 3.3, confidence },
        n2: { voltage: 1.7, confidence },
        "0": { voltage: 0, confidence: 1 },
      },
    });
    const mid = 0.6;
    const low = await api.layoutCircuit(circuit, { electricalHints: { ...hintsAt(mid), influence: "low" } });
    const balanced = await api.layoutCircuit(circuit, { electricalHints: { ...hintsAt(mid), influence: "balanced" } });
    const high = await api.layoutCircuit(circuit, { electricalHints: { ...hintsAt(mid), influence: "high" } });
    expect(low.orientations?.R2?.rot).not.toBe(180);
    expect(balanced.orientations?.R2?.rot).toBe(180);
    expect(high.orientations?.R2?.rot).toBe(180);
    expect(low.diagnostics?.opOrientations).toBeLessThan(balanced.diagnostics!.opOrientations);

    const weak = 0.3;
    const weakBalanced = await api.layoutCircuit(circuit, { electricalHints: { ...hintsAt(weak), influence: "balanced" } });
    const weakHigh = await api.layoutCircuit(circuit, { electricalHints: { ...hintsAt(weak), influence: "high" } });
    expect(weakBalanced.orientations?.R2?.rot).not.toBe(180);
    expect(weakHigh.orientations?.R2?.rot).toBe(180);
    expect(weakHigh.diagnostics?.opOrientations).toBeGreaterThan(weakBalanced.diagnostics!.opOrientations);
  });

  it("uses stronger global ordering at high influence without breaking supplies or semantics", async () => {
    const stages = [
      "V1 VDD 0 5",
      ".model NMOD NMOS level=1",
      "M1 d1 in 0 0 NMOD",
      "R1 VDD d1 10k",
      "M2 d2 d1 0 0 NMOD",
      "R2 VDD d2 10k",
    ].join("\n");
    const circuit = api.loadCircuit(stages);
    const hints: api.ElectricalLayoutHints = {
      nodes: {
        VDD: { voltage: 5, confidence: 1 },
        "0": { voltage: 0, confidence: 1 },
        in: { voltage: 2, confidence: 1 },
        d1: { voltage: 4.5, confidence: 1 },
        d2: { voltage: 0.5, confidence: 1 },
      },
    };
    const low = await api.layoutCircuit(circuit, { electricalHints: { ...hints, influence: "low" } });
    const balanced = await api.layoutCircuit(circuit, { electricalHints: { ...hints, influence: "balanced" } });
    const high = await api.layoutCircuit(circuit, { electricalHints: { ...hints, influence: "high" } });
    // High influence overturns the weak signal-flow ordering based on the
    // voltage potential; low/balanced keep the baseline flow order.
    expect(balanced.positions.R1.x).toBe(low.positions.R1.x);
    expect(high.positions.R1.x).not.toBe(balanced.positions.R1.x);
    expect(high.positions.R1.x).toBeGreaterThan(high.positions.R2.x);
    for (const influence of ["low", "balanced", "high"] as const) {
      const r = await api.layoutCircuit(circuit, { electricalHints: { ...hints, influence } });
      const scene = api.buildScene(circuit, r);
      checkDrawing(scene);
      // Supply source stays on the left of the circuit blocks.
      expect(r.positions.V1.x).toBeLessThan(Math.min(r.positions.M1.x, r.positions.M2.x));
    }
  });

  it("round-trips JSON options deterministically", async () => {
    const circuit = api.loadCircuit(divider);
    const options = JSON.parse(JSON.stringify({
      electricalHints: {
        nodes: { VDD: { voltage: 5 }, n1: { voltage: 3.3 }, n2: { voltage: 1.7 }, "0": { voltage: 0 } },
        influence: "balanced",
        referenceVoltage: 0,
        supplyVoltage: 5,
      },
      verticalPlacement: { maxRows: 2, mode: "strict" },
    })) as api.AnalogLayoutOptions;
    const a = await api.layoutCircuit(circuit, options);
    const b = await api.layoutCircuit(circuit, options);
    expect(b.positions).toEqual(a.positions);
    expect(b.orientations).toEqual(a.orientations);
    const stripTiming = (d: api.LayoutDiagnostics | undefined) => {
      const { placementMs: _p, routingMs: _r, ...rest } = d ?? ({} as api.LayoutDiagnostics);
      return rest;
    };
    expect(stripTiming(b.diagnostics)).toEqual(stripTiming(a.diagnostics));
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

  it("reports strict and soft failures when locked devices exceed the row budget", async () => {
    const circuit = api.loadCircuit(chain);
    const locked = new Set(["R1", "R2", "R3"]);
    const strict = await api.layoutCircuit(circuit, {
      excludeKeys: locked,
      verticalPlacement: { maxRows: 2, mode: "strict" },
    });
    expect(strict.diagnostics?.requestedRows).toBe(2);
    expect(strict.diagnostics?.actualRows).toBeGreaterThan(2);
    expect(strict.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(strict.diagnostics?.strictFailure).toBe(true);
    expect(strict.diagnostics?.rowViolations).toBeGreaterThanOrEqual(1);
    expect(strict.diagnostics?.warnings.some(w => w.includes("Strict row limit"))).toBe(true);
    const soft = await api.layoutCircuit(circuit, {
      excludeKeys: locked,
      verticalPlacement: { maxRows: 2, mode: "soft" },
    });
    expect(soft.diagnostics?.strictFailure).toBeUndefined();
    expect(soft.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(soft.diagnostics?.rowLimitMode).toBe("soft");
    expect(soft.diagnostics?.warnings.some(w => w.includes("Soft row limit"))).toBe(true);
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
