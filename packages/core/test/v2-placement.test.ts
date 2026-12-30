import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as api from "../src/index";
import { inspectDrawing } from "../../../scripts/inspect-drawing.mjs";

const example = (file: string) => readFileSync(join("examples", file), "utf8");

const divider = [
  "V1 VDD 0 5",
  "R1 VDD n1 1k",
  "R2 n2 n1 1k",
  "R3 n2 0 1k",
].join("\n");

function parallel(branches: number, depth: number) {
  const lines = ["V1 VDD 0 5"];
  for (let b = 0; b < branches; b++) {
    let prev = "VDD";
    for (let j = 0; j < depth; j++) {
      const next = j === depth - 1 ? "0" : `n${b}_${j}`;
      lines.push(`R${b}_${j} ${prev} ${next} 1k`);
      prev = next;
    }
  }
  return lines.join("\n");
}

function syntheticHints(
  circuit: api.CircuitModel,
  influence: api.ElectricalInfluence = "balanced",
  confidence = 0.95,
): api.ElectricalLayoutHints {
  const nodes: Record<string, api.ElectricalNodeHint> = {};
  for (const [id, name] of circuit.namedNets.entries()) {
    const folded = name.toLowerCase();
    const voltage =
      folded === "0" || folded === "vss" || folded === "gnd" || folded === "vee" || folded === "avss" ? 0
        : folded === "vdd" || folded === "vcc" || folded === "avdd" || folded === "dvdd" || folded === "vin" ? 5
          : Number((((id * 37) % 41) / 10 + 0.2).toFixed(1));
    nodes[name] = { voltage, confidence };
  }
  return { nodes, influence, referenceVoltage: 0, supplyVoltage: 5 };
}

function checkDrawing(scene: api.SchematicScene, hiddenBulk = new Set<string>()) {
  const report = inspectDrawing(scene, api);
  expect(report.errors.filter((error: string) =>
    ![...hiddenBulk].some((key) => error === `${key}.B missing anchor`))).toEqual([]);
  expect(report.contacts).toBe(0);
  expect(report.overlaps).toBe(0);
  expect(report.intrusions).toBe(0);
  const doc = api.sceneToLayoutDocument(scene);
  const source = new Map(doc.instances.map((n) => [n.id, n.sourceKey]));
  for (const d of [...scene.devices, ...scene.layout.blockDevices]) {
    const key = api.deviceKey(d);
    for (const t of d.terminals) {
      if (t.name === "B" && hiddenBulk.has(key)) continue;
      const nets = doc.nets.filter((n) => n.terminals.some((p) =>
        source.get(p.instance) === key && p.pin === t.name));
      expect(nets.map((n) => n.id)).toEqual([`net-${t.netId}`]);
    }
  }
  return report;
}

function electricalSignature(scene: api.SchematicScene) {
  return {
    devices: scene.devices
      .map((device) => ({
        key: api.deviceKey(device),
        kind: device.kind,
        terminals: device.terminals.map((terminal) => ({
          name: terminal.name,
          netId: terminal.netId,
        })),
      }))
      .sort((a, b) => a.key.localeCompare(b.key, "en")),
    namedNets: [...scene.namedNets.entries()].sort((a, b) => a[0] - b[0]),
    ports: scene.ports
      .map((port) => ({ netId: port.netId, name: port.name, direction: port.direction }))
      .sort((a, b) => a.netId - b.netId),
  };
}

function geometrySignature(scene: api.SchematicScene) {
  return {
    positions: scene.positions,
    orientations: scene.orientations,
    wires: [...scene.wires.entries()].map(([net, wire]) => [
      net,
      wire.polylines,
      wire.junctions,
    ]),
  };
}

async function run(text: string, opts: api.LayoutOptions) {
  const circuit = api.loadCircuit(text);
  const layout = await api.layoutCircuit(circuit, opts);
  const scene = api.buildScene(circuit, layout);
  return { circuit, layout, scene };
}

describe("v2 supply-oriented placement: baseline and row limits", () => {
  it("lays out 14x8 analog, compact and wide deterministically and without drawing defects", async () => {
    const text = parallel(14, 8);
    for (const shape of ["analog", "compact", "wide"] as const) {
      const a = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: shape });
      const b = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: shape });
      expect(a.layout.diagnostics?.placementVersion).toBe("v2");
      expect(a.layout.diagnostics?.layoutShape).toBe(shape);
      expect(a.layout.diagnostics?.backend).toBe("semantic");
      expect(a.layout.diagnostics?.actualRows).toBeGreaterThan(0);
      expect(electricalSignature(a.scene)).toEqual(electricalSignature(b.scene));
      expect(geometrySignature(a.scene)).toEqual(geometrySignature(b.scene));
      checkDrawing(a.scene);
    }
    const analog = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "analog" });
    const wide = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "wide" });
    expect(wide.layout.diagnostics!.actualRows).toBeLessThan(analog.layout.diagnostics!.actualRows);
    expect(wide.layout.bbox.width).toBeGreaterThanOrEqual(analog.layout.bbox.width);
    expect(wide.layout.diagnostics?.search?.railModeEffective).toMatchObject({
      "VDD:1": "continuous",
      "0:2": "continuous",
    });
  }, 60_000);

  it("keeps the unbounded baseline as a control point for limits at or above baseline rows", async () => {
    const text = parallel(14, 8);
    const baseline = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "analog" });
    const baselineRows = baseline.layout.diagnostics!.actualRows;
    expect(baselineRows).toBeLessThanOrEqual(15);
    const baselineSig = geometrySignature(baseline.scene);
    for (const maxRows of [20, 16, 15, 14, 13, 12, 11, 10, 9, 8]) {
      if (maxRows < baselineRows) continue;
      for (const mode of ["soft", "strict"] as const) {
        const r = await run(text, {
          engine: "semantic",
          placementVersion: "v2", layoutShape: "analog",
          verticalPlacement: { maxRows, mode },
        });
        expect(geometrySignature(r.scene)).toEqual(baselineSig);
        expect(r.layout.diagnostics?.backend).toBe(baseline.layout.diagnostics?.backend);
        expect(r.layout.diagnostics?.actualRows).toBeLessThanOrEqual(maxRows);
        expect(r.layout.diagnostics?.rowLimitSatisfied).toBe(true);
        expect(r.layout.diagnostics?.search?.request.searchAttempted).toBe(false);
        expect(r.layout.diagnostics?.search?.request.geometryChanged).toBe(false);
        expect(r.layout.diagnostics?.search?.request.binding).toBe(false);
      }
    }
  }, 60_000);

  it("Soft keeps baseline with an explicit reason while Strict selects a fitting, different geometry", async () => {
    const text = parallel(14, 8);
    const baseline = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "analog" });
    const baselineRows = baseline.layout.diagnostics!.actualRows;
    expect(baselineRows).toBe(8);
    const soft = await run(text, {
      engine: "semantic",
      placementVersion: "v2", layoutShape: "analog",
      verticalPlacement: { maxRows: 7, mode: "soft" },
    });
    expect(soft.layout.diagnostics?.actualRows).toBe(8);
    expect(soft.layout.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(soft.layout.diagnostics?.strictFailure).toBeUndefined();
    expect(soft.layout.diagnostics?.warnings.join(" ")).toMatch(/Soft row limit 7 exceeded/i);
    expect(geometrySignature(soft.scene)).toEqual(geometrySignature(baseline.scene));
    checkDrawing(soft.scene);

    const strict = await run(text, {
      engine: "semantic",
      placementVersion: "v2", layoutShape: "analog",
      verticalPlacement: { maxRows: 7, mode: "strict" },
    });
    expect(strict.layout.diagnostics?.actualRows).toBeLessThanOrEqual(7);
    expect(strict.layout.diagnostics?.rowLimitSatisfied).toBe(true);
    expect(strict.layout.diagnostics?.strictFailure).toBeUndefined();
    expect(strict.layout.diagnostics?.search?.request.geometryChanged).toBe(true);
    expect(geometrySignature(strict.scene)).not.toEqual(geometrySignature(baseline.scene));
    checkDrawing(strict.scene);
  }, 60_000);

  it("reports an explicit strict failure for an impossible structural limit", async () => {
    const r = await run(example("opamp-2stage.sp"), {
      engine: "semantic",
      placementVersion: "v2", layoutShape: "analog",
      verticalPlacement: { maxRows: 1, mode: "strict" },
    });
    expect(r.layout.diagnostics?.strictFailure).toBe(true);
    expect(r.layout.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(r.layout.diagnostics?.rowLimitMode).toBe("strict");
    expect(r.layout.diagnostics?.search?.strictFailureReason).toMatch(/Mandatory structural depth|No candidate/);
    expect(r.layout.diagnostics?.warnings.join(" ")).toMatch(/Strict row limit 1/);
    expect(checkDrawing(r.scene)).toBeTruthy();
  }, 30_000);

  it("keeps same-level branches of a folded cascode in separate columns without overlap", async () => {
    const text = [
      "V1 VDD 0 5",
      "V2 inp 0 2.5",
      "V3 inn 0 2.5",
      "V4 vbiasn 0 1.0",
      "V5 vbiasp 0 4.0",
      "V6 vcascp 0 3.4",
      "V7 vcascn 0 1.5",
      "M0 tail vbiasn 0 0 nch w=80u l=1u",
      "M1 f1 inp tail 0 nch w=80u l=1u",
      "M2 f2 inn tail 0 nch w=80u l=1u",
      "M3 p1 vbiasp VDD VDD pch w=60u l=1u",
      "M4 p2 vbiasp VDD VDD pch w=60u l=1u",
      "M5 f1 vcascp p1 p1 pch w=60u l=1u",
      "M6 f2 vcascp p2 p2 pch w=60u l=1u",
      "M7 c1 vcascn f1 0 nch w=60u l=1u",
      "M8 c2 vcascn f2 0 nch w=60u l=1u",
      "M9 c1 c1 0 0 nch w=60u l=1u",
      "M10 c2 c1 0 0 nch w=60u l=1u",
      "Rload c2 0 100k",
      "Cc c1 c2 1p",
      ".model nch nmos level=1 vto=0.7 kp=120u lambda=0.02",
      ".model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02",
    ].join("\n");
    const r = await run(text, { engine: "semantic", rails: "continuous", placementVersion: "v2", layoutShape: "analog" });
    expect(r.layout.diagnostics?.placementVersion).toBe("v2");
    expect(r.layout.diagnostics?.layoutShape).toBe("analog");
    expect(r.layout.diagnostics?.search?.backendFallbackReason).toBeUndefined();
    expect(r.layout.diagnostics?.actualRows).toBe(4);
    checkDrawing(r.scene);
  }, 30_000);

  it("keeps divider, bridge and floating nodes valid and stable at a sufficient limit", async () => {
    const bridge = [
      "V1 VDD 0 5",
      "R1 VDD a 1k",
      "R2 VDD b 1k",
      "R3 a 0 1k",
      "R4 b 0 1k",
      "R5 a b 1k",
    ].join("\n");
    const floating = [
      "V1 VDD 0 5",
      "R1 VDD n1 1k",
      "R2 n1 0 1k",
      "C1 floatA floatB 1u",
      "R3 floatC floatD 10k",
    ].join("\n");
    for (const text of [divider, bridge, floating]) {
      const auto = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "analog" });
      const limited = await run(text, {
        engine: "semantic",
        placementVersion: "v2", layoutShape: "analog",
        verticalPlacement: { maxRows: 6, mode: "strict" },
      });
      expect(limited.layout.diagnostics?.backend).toBe(auto.layout.diagnostics?.backend);
      expect(geometrySignature(limited.scene)).toEqual(geometrySignature(auto.scene));
      checkDrawing(auto.scene);
      checkDrawing(limited.scene);
    }
    const dividerAuto = await run(divider, { engine: "semantic", placementVersion: "v2", layoutShape: "analog" });
    expect(dividerAuto.layout.diagnostics?.actualRows).toBe(3);
  }, 30_000);

  it("preserves locked devices and counts locked rows from actual positions for Strict", async () => {
    const text = "R1 VDD 0 1k\nR2 VDD 0 2k";
    const circuit = api.loadCircuit(text);
    const keys = circuit.devices.map(api.deviceKey);
    expect(keys).toHaveLength(2);
    const sameRow = {
      [keys[0]]: { x: 120, y: 90 },
      [keys[1]]: { x: 320, y: 90 },
    };
    const r1 = await run(text, {
      placementVersion: "v2", layoutShape: "analog",
      excludeKeys: new Set(keys),
      lockedPositions: sameRow,
      verticalPlacement: { maxRows: 1, mode: "strict" },
    });
    for (const [key, pos] of Object.entries(sameRow)) {
      expect(r1.layout.positions[key]).toEqual(pos);
    }
    expect(r1.layout.diagnostics?.actualRows).toBe(1);
    expect(r1.layout.diagnostics?.rowLimitSatisfied).toBe(true);
    expect(r1.layout.diagnostics?.search?.lockedRowsVerified).toBe(true);
    checkDrawing(r1.scene);

    const differentRows = {
      [keys[0]]: { x: 120, y: 90 },
      [keys[1]]: { x: 320, y: 290 },
    };
    const r2 = await run(text, {
      placementVersion: "v2", layoutShape: "analog",
      excludeKeys: new Set(keys),
      lockedPositions: differentRows,
      verticalPlacement: { maxRows: 1, mode: "strict" },
    });
    for (const [key, pos] of Object.entries(differentRows)) {
      expect(r2.layout.positions[key]).toEqual(pos);
    }
    expect(r2.layout.diagnostics?.actualRows).toBeGreaterThan(1);
    expect(r2.layout.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(r2.layout.diagnostics?.strictFailure).toBe(true);
    expect(r2.layout.diagnostics?.search?.lockedRowsVerified).toBe(true);
    checkDrawing(r2.scene);
  }, 30_000);

  it("falls back explicitly without claiming a verified Strict result when locks have no coordinates", async () => {
    const r = await run(parallel(2, 3), {
      placementVersion: "v2", layoutShape: "analog",
      excludeKeys: new Set(["R0_0"]),
      verticalPlacement: { maxRows: 1, mode: "strict" },
    });
    expect(r.layout.diagnostics?.layoutShape).toBe("legacy");
    expect(r.layout.diagnostics?.placementVersion).toBe("v1");
    expect(r.layout.diagnostics?.search?.requestedShape).toBe("analog");
    expect(r.layout.diagnostics?.search?.backendFallbackReason).toBeTruthy();
    expect(r.layout.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(r.layout.diagnostics?.strictFailure).toBe(true);
    expect(r.layout.diagnostics?.search?.request.satisfied).toBe(false);
  }, 30_000);
});

describe("v2 supply domains and rails", () => {
  it("recognizes 0/-5 V, +/-V with separate reference and keeps Vref/boosted nodes off the rails", async () => {
    const negativeText = [
      "V1 0 VEE 5",
      "R1 0 n1 1k",
      "R2 n1 VEE 1k",
    ].join("\n");
    const negativeCircuit = api.loadCircuit(negativeText);
    const negative = api.analyzeSupplyDomains(
      negativeCircuit.devices, negativeCircuit.namedNets, {}, undefined,
    );
    expect(negative.rails.map(r => [r.name, r.role])).toEqual([
      ["0", "top"],
      ["VEE", "bottom"],
    ]);

    const dualText = [
      "V1 VDD 0 5",
      "V1N VSS 0 -5",
      "R1 VDD out 1k",
      "R2 out VSS 1k",
      "R3 out GND 1k",
    ].join("\n");
    const dualCircuit = api.loadCircuit(dualText);
    const dual = api.analyzeSupplyDomains(
      dualCircuit.devices, dualCircuit.namedNets, {}, undefined,
    );
    const roles = Object.fromEntries(dual.rails.map(r => [r.name, r.role]));
    expect(roles.VDD).toBe("top");
    expect(roles.VSS).toBe("bottom");
    expect(roles.GND).toBe("reference");

    const specialText = [
      "V1 VDD 0 5",
      "R1 VDD vref 10k",
      "R2 vref 0 10k",
      "C1 BOOST 0 1u",
      "C2 gate_boost 0 1u",
      "R3 VDD gate_boost 10k",
      "R4 VDD out 10k",
      "R5 out 0 10k",
    ].join("\n");
    const specialCircuit = api.loadCircuit(specialText);
    const noOp = api.analyzeSupplyDomains(
      specialCircuit.devices, specialCircuit.namedNets, {}, undefined,
    );
    const names = noOp.rails.map(r => r.name).sort();
    expect(names).toContain("VDD");
    expect(names).toContain("0");
    for (const excluded of ["vref", "BOOST", "gate_boost", "out"]) {
      expect(names).not.toContain(excluded);
    }
    // High voltage hints alone never turn a signal/reference node into a rail.
    const hints = syntheticHints(specialCircuit);
    hints.nodes.vref = { voltage: 4.9, confidence: 0.99 };
    hints.nodes.gate_boost = { voltage: 8.0, confidence: 0.99 };
    hints.nodes.out = { voltage: 4.8, confidence: 0.99 };
    const withOp = await run(specialText, {
      engine: "semantic",
      placementVersion: "v2", layoutShape: "analog",
      electricalHints: hints,
    });
    const rails = withOp.layout.diagnostics?.search?.supplyRails.map(r => r.name) ?? [];
    for (const excluded of ["vref", "BOOST", "gate_boost", "out"]) {
      expect(rails).not.toContain(excluded);
    }
    const vdd = withOp.layout.diagnostics?.search?.supplyRails.find(r => r.name === "VDD");
    expect(vdd?.provenance.some(p => p.kind === "name")).toBe(true);
    expect(vdd?.provenance.some(p => p.kind === "op")).toBe(true);
  }, 30_000);

  it("separates analog and digital domains and reports cross-domain devices without merging nets", async () => {
    const text = [
      "V1 AVDD AGND 3.3",
      "V2 DVDD DGND 1.8",
      "R1 AVDD an 10k",
      "R2 an AGND 10k",
      "R3 DVDD dn 10k",
      "R4 dn DGND 10k",
      "R5 AVDD DGND 100k",
    ].join("\n");
    const circuit = api.loadCircuit(text);
    const analysis = api.analyzeSupplyDomains(
      circuit.devices, circuit.namedNets, {}, undefined,
    );
    const domains = Object.fromEntries(analysis.domains.map(d => [d.id, d]));
    expect(domains.analog).toBeDefined();
    expect(domains.digital).toBeDefined();
    expect(domains.analog.devices).toContain("R5");
    expect(analysis.conflicts.join(" ")).toMatch(/multiple supply domains/i);
    const ids = analysis.rails.map(r => r.netId);
    expect(new Set(ids).size).toBe(ids.length);
    const avdd = analysis.rails.find(r => r.name === "AVDD")!;
    const dvdd = analysis.rails.find(r => r.name === "DVDD")!;
    expect(avdd.netId).not.toBe(dvdd.netId);
    expect(avdd.role).toBe("top");
    expect(dvdd.role).toBe("top");
    expect(analysis.rails.find(r => r.name === "AGND")?.role).toBe("bottom");
    expect(analysis.rails.find(r => r.name === "DGND")?.role).toBe("bottom");

    const layout = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "analog" });
    expect(layout.layout.diagnostics?.search?.supplyConflicts.join(" ")).toMatch(/multiple supply domains/i);
    checkDrawing(layout.scene);
  }, 30_000);

  it("never coalesces distinct nets with the same rail name", async () => {
    const circuit = api.loadCircuit(divider);
    const names = new Map(circuit.namedNets);
    const vddId = [...names.entries()].find(([, name]) => name === "VDD")![0];
    const other = [...names.entries()].find(([, name]) => name === "n1")![0];
    names.set(other, "VDD");
    const analysis = api.analyzeSupplyDomains(circuit.devices, names, {}, undefined);
    const vdds = analysis.rails.filter(r => r.name === "VDD");
    expect(vdds.map(r => r.netId).sort()).toEqual([vddId, other].sort((a, b) => a - b));
    expect(analysis.conflicts.join(" ")).toMatch(/distinct nets/i);
  });

  it("keeps Auto continuous on a large single-domain circuit, exposes explicit modes and single-tap leads", async () => {
    const text = parallel(14, 8);
    const auto = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "analog", rails: "auto" });
    const cont = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "analog", rails: "continuous" });
    expect(auto.layout.diagnostics?.search?.railModeEffective).toEqual(
      cont.layout.diagnostics?.search?.railModeEffective,
    );
    expect(auto.layout.diagnostics?.search?.railModeEffective["VDD:1"]).toBe("continuous");
    expect(geometrySignature(auto.scene)).toEqual(geometrySignature(cont.scene));
    const contPowers = cont.layout.powers;
    expect(contPowers).toHaveLength(2);
    expect(contPowers.filter(p => p.instanceName?.startsWith("VDD"))).toHaveLength(1);
    const deviceMinY = Math.min(...cont.scene.devices.map(d =>
      cont.layout.positions[api.deviceKey(d)].y + cont.layout.sizes[api.deviceKey(d)].h / 2));
    const deviceMaxY = Math.max(...cont.scene.devices.map(d =>
      cont.layout.positions[api.deviceKey(d)].y + cont.layout.sizes[api.deviceKey(d)].h / 2));
    const vddSymbol = contPowers.find(p => p.instanceName?.startsWith("VDD"))!;
    const gndSymbol = contPowers.find(p => p.instanceName?.startsWith("0:"))!;
    expect(vddSymbol).toBeDefined();
    expect(gndSymbol).toBeDefined();
    const cy = (p: { x: number; y: number }, k: string) => p.y + (cont.layout.sizes[k]?.h ?? 30) / 2;
    expect(cy(cont.layout.positions[api.deviceKey(vddSymbol)], api.deviceKey(vddSymbol))).toBeLessThan(deviceMinY);
    expect(cy(cont.layout.positions[api.deviceKey(gndSymbol)], api.deviceKey(gndSymbol))).toBeGreaterThan(deviceMaxY);

    const dist = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "analog", rails: "distributed" });
    expect(dist.layout.diagnostics?.search?.railModeEffective["VDD:1"]).toBe("distributed");
    expect(dist.layout.powers.length).toBeGreaterThan(2);
    checkDrawing(dist.scene);

    const single = await run("R1 VDD 0 1k", { engine: "semantic", placementVersion: "v2", layoutShape: "analog" });
    expect(single.layout.powers).toHaveLength(2);
    const vddKey = single.layout.powers.find(p => p.instanceName?.startsWith("VDD"))!.instanceName!;
    expect(single.layout.powers.some(p => p.instanceName === vddKey)).toBe(true);
    checkDrawing(single.scene);
  }, 60_000);

  it("records explicit supply provenance conflicts with OP hints", async () => {
    const circuit = api.loadCircuit(divider);
    const hints: api.ElectricalLayoutHints = {
      nodes: {
        VDD: { voltage: 0, confidence: 0.99 },
        "0": { voltage: 5, confidence: 0.99 },
      },
      influence: "balanced",
    };
    const r = await run(divider, {
      engine: "semantic",
      placementVersion: "v2", layoutShape: "analog",
      vdd: "VDD",
      gnd: "0",
      electricalHints: hints,
    });
    expect(r.layout.diagnostics?.search?.supplyRails.find(r => r.name === "VDD")?.role).toBe("top");
    expect(r.layout.diagnostics?.search?.supplyRails.find(r => r.name === "0")?.role).toBe("bottom");
    expect(r.layout.diagnostics?.warnings.join(" ")).toMatch(/conflicts with OP ordering/i);
  });
});

describe("v2 OP-guided placement", () => {
  it("produces identical geometry when hints are absent, empty or unusable", async () => {
    const text = example("opamp-2stage.sp");
    const off = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "analog" });
    const empty = await run(text, {
      engine: "semantic",
      placementVersion: "v2", layoutShape: "analog",
      electricalHints: { nodes: {} },
    });
    const unusable = await run(text, {
      engine: "semantic",
      placementVersion: "v2", layoutShape: "analog",
      electricalHints: {
        nodes: {
          missingNet: { voltage: 2, confidence: 0.9 },
          inp: { voltage: Number.NaN, confidence: 0.9 },
          vdd: { voltage: 5, confidence: 0.1 },
        },
        influence: "balanced",
      },
    });
    expect(geometrySignature(empty.scene)).toEqual(geometrySignature(off.scene));
    expect(geometrySignature(unusable.scene)).toEqual(geometrySignature(off.scene));
    expect(unusable.layout.diagnostics?.usableHints ?? 0).toBeLessThan(2);
    expect(unusable.layout.diagnostics?.search?.opRelations.accepted).toBe(0);
  }, 30_000);

  it("does not invent relations for equal potentials or sort the whole sheet by voltage", async () => {
    const text = example("opamp-2stage.sp");
    const circuit = api.loadCircuit(text);
    const off = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "analog" });
    const nodes: Record<string, api.ElectricalNodeHint> = {};
    for (const name of circuit.namedNets.values()) nodes[name] = { voltage: 2.5, confidence: 0.99 };
    const equal = await run(text, {
      engine: "semantic",
      placementVersion: "v2", layoutShape: "analog",
      electricalHints: { nodes, influence: "high" },
    });
    expect(geometrySignature(equal.scene)).toEqual(geometrySignature(off.scene));
    expect(equal.layout.diagnostics?.search?.opRelations.accepted).toBe(0);
  }, 30_000);

  it("keeps Low/Balanced/High deterministic, reports influence and residual violations", async () => {
    const text = example("opamp-2stage.sp");
    const circuit = api.loadCircuit(text);
    for (const influence of ["low", "balanced", "high"] as const) {
      const hints = syntheticHints(circuit, influence);
      const a = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "analog", electricalHints: hints });
      const b = await run(text, { engine: "semantic", placementVersion: "v2", layoutShape: "analog", electricalHints: hints });
      expect(a.layout.diagnostics?.influence).toBe(influence);
      expect(a.layout.diagnostics?.search?.opRelations.violations).toBeGreaterThanOrEqual(0);
      expect(a.layout.diagnostics?.search?.opRelations.accepted).toBeGreaterThanOrEqual(0);
      expect(geometrySignature(a.scene)).toEqual(geometrySignature(b.scene));
      checkDrawing(a.scene);
    }
  }, 60_000);

  it("fixes local passive orientation from reliable OP hints before geometry", async () => {
    const text = [
      "V1 VDD 0 5",
      "R1 VDD out 1k",
      "R2 out 0 1k",
    ].join("\n");
    const circuit = api.loadCircuit(text);
    const hints = syntheticHints(circuit, "balanced");
    const r = await run(text, {
      engine: "semantic",
      placementVersion: "v2", layoutShape: "analog",
      electricalHints: hints,
    });
    const out = [...circuit.namedNets.entries()].find(([, n]) => n === "out")![0];
    const r1 = r.scene.devices.find(d => api.deviceKey(d) === "R1")!;
    const r2 = r.scene.devices.find(d => api.deviceKey(d) === "R2")!;
    expect(r1.terminals.find(t => t.netId === out)).toBeDefined();
    expect(r2.terminals.find(t => t.netId === out)).toBeDefined();
    expect(r.layout.diagnostics?.search?.opRelations.violations).toBe(0);
    checkDrawing(r.scene);
  }, 30_000);
});
