import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as api from "../src/index";
import { measureWireGeometry } from "../src/layout/placementV2";

const example = (file: string) => readFileSync(join("examples", file), "utf8");

const p13 = `* PMOS differential pair with NMOS active load and PMOS tail
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
V1 VDD 0 5
V2 inn 0 2.4
V3 inp 0 2.6
V4 vbiasn 0 1.0
V5 vbiasp 0 4.0
M3 tail vbiasp VDD VDD pch w=80u l=1u
M1 d1 inp tail VDD pch w=60u l=1u
M2 d2 inn tail VDD pch w=60u l=1u
M4 d1 d1 0 0 nch w=40u l=1u
M5 d2 d1 0 0 nch w=40u l=1u
Rload d2 0 100k
.op
.end
`;

function parallel(depths: number[]) {
  const lines = ["V1 VDD 0 5"];
  depths.forEach((depth, b) => {
    let prev = "VDD";
    for (let j = 0; j < depth; j++) {
      const next = j === depth - 1 ? "0" : `n${b}_${j}`;
      lines.push(`R${b}_${j} ${prev} ${next} 1k`);
      prev = next;
    }
  });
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

async function run(text: string, opts: api.LayoutOptions) {
  const circuit = api.loadCircuit(text);
  const layout = await api.layoutCircuit(circuit, opts);
  const scene = api.buildScene(circuit, layout);
  return { circuit, layout, scene };
}

function sceneSignature(scene: api.SchematicScene) {
  return {
    positions: scene.positions,
    orientations: scene.orientations,
    wires: [...scene.wires.entries()].map(([net, wire]) => [net, wire.polylines, wire.junctions]),
  };
}

function checkConnectivity(scene: api.SchematicScene) {
  for (const p of Object.values(scene.positions)) {
    expect(Number.isFinite(p.x)).toBe(true);
    expect(Number.isFinite(p.y)).toBe(true);
  }
  expect(scene.layout.bbox.width).toBeGreaterThan(0);
  expect(scene.layout.bbox.height).toBeGreaterThan(0);
  const doc = api.sceneToLayoutDocument(scene);
  const source = new Map(doc.instances.map((n) => [n.id, n.sourceKey]));
  for (const d of [...scene.devices, ...scene.layout.blockDevices]) {
    const key = api.deviceKey(d);
    expect(scene.positions[key]).toBeDefined();
    for (const t of d.terminals) {
      const nets = doc.nets.filter((n) => n.terminals.some((p) =>
        source.get(p.instance) === key && p.pin === t.name));
      expect(nets.map((n) => n.id)).toEqual([`net-${t.netId}`]);
    }
  }
}

function sceneRows(scene: api.SchematicScene): number {
  const ys = scene.devices.map((d) => {
    const key = api.deviceKey(d);
    const p = scene.positions[key]!;
    const s = scene.layout.sizes?.[key] ?? { w: 30, h: 40 };
    return p.y + s.h / 2;
  }).sort((a, b) => a - b);
  if (!ys.length) return 0;
  let rows = 1;
  for (let i = 1; i < ys.length; i++) if (ys[i] - ys[i - 1] > 20) rows++;
  return rows;
}

describe("v3 placement: C1 no modulo folding", () => {
  it("removes band/modulo folding and v2 solver calls from the v3 path", async () => {
    const v3 = readFileSync("packages/core/src/layout/placementV3.ts", "utf8");
    const semantic = readFileSync("packages/core/src/layout/semanticV3.ts", "utf8");
    const stripComments = (source: string) =>
      source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    for (const raw of [v3, semantic]) {
      const source = stripComments(raw);
      expect(source).not.toMatch(/\bfloor\s*\(/);
      expect(source).not.toMatch(/level\s*-\s*band\s*\*/);
      expect(source).not.toMatch(/level\s*%\s*T\b/);
      expect(source).not.toMatch(/solvePlacementGeometry\s*\(/);
      expect(source).not.toMatch(/\bxSlot\s*=/);
    }
    expect(semantic).toContain("solvePlacementGeometryV3(");
    const circuit = api.loadCircuit(parallel([3, 3]));
    const layout = await api.layoutCircuit(circuit, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3",
    });
    expect(layout.diagnostics?.placementVersion).toBe("v3");
    expect(layout.diagnostics?.layoutShape).toBe("analog");
    expect(layout.diagnostics?.search?.backendFallbackReason).toBeUndefined();
  });

  it("labels legacy fallback explicitly instead of claiming v3", async () => {
    const r = await run(example("opamp-2stage.sp"), {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3",
      excludeKeys: new Set(["M1"]),
      verticalPlacement: { maxRows: 1, mode: "strict" },
    });
    expect(r.layout.diagnostics?.placementVersion).toBe("v1");
    expect(r.layout.diagnostics?.layoutShape).toBe("legacy");
    expect(r.layout.diagnostics?.search?.requestedShape).toBe("analog");
    expect(r.layout.diagnostics?.search?.backendFallbackReason).toMatch(/missing-locked-coords/);
    expect(r.layout.diagnostics?.strictFailure).toBe(true);
    expect(r.layout.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(r.layout.diagnostics?.search?.strictFailureKind).toBe("missing-locked-coords");
    // The excluded key has no stored coordinates, so the fallback must not
    // pretend it was placed; other devices remain drawable.
    expect(r.scene.positions.M1).toBeUndefined();
    expect(r.scene.positions.M2).toBeDefined();
  }, 30_000);
});

describe("v3 placement: C2 target heights and shapes", () => {
  it("searches above natural=3 and produces distinct normalized geometries for targets 3..7", async () => {
    const r = await run(example("amschem/AMSchem-LDO-medium-02.scs"), {
      engine: "semantic", layoutShape: "compact", placementVersion: "v3", rails: "continuous",
    });
    const s = r.layout.diagnostics?.search!;
    expect(s.naturalHeight).toBe(3);
    expect(s.searchedAboveNatural).toBe(true);
    for (const t of [3, 4, 5, 6, 7]) expect(s.targetRowsSearched).toContain(t);
    const cands = s.candidates.filter((c) => c.targetRows >= 3 && c.targetRows <= 7);
    const byTarget = new Map(cands.map((c) => [c.targetRows, c.geometrySignature]));
    for (const t of [3, 4, 5, 6, 7]) expect(byTarget.get(t)).toBeTruthy();
    const sigs = new Set([3, 4, 5, 6, 7].map((t) => byTarget.get(t)));
    expect(sigs.size).toBeGreaterThanOrEqual(4);
    expect(s.distinctGeometries).toBeGreaterThanOrEqual(4);
    // T is not a no-op: the geometry at 5 rows is not a padded copy of 3 rows.
    expect(byTarget.get(5)).not.toBe(byTarget.get(3));
    expect(byTarget.get(4)).not.toBe(byTarget.get(3));
    checkConnectivity(r.scene);
  }, 60_000);

  it("keeps an inactive limit identical to the unbounded baseline scene and backend", async () => {
    const text = example("diff-pair.sp");
    const baseline = await run(text, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
    });
    const rows = baseline.layout.diagnostics!.actualRows!;
    const sig = sceneSignature(baseline.scene);
    for (const maxRows of [rows, rows + 1, rows + 5]) {
      for (const mode of ["soft", "strict"] as const) {
        const r = await run(text, {
          engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
          verticalPlacement: { maxRows, mode },
        });
        expect(r.layout.diagnostics?.backend).toBe(baseline.layout.diagnostics?.backend);
        expect(sceneSignature(r.scene)).toEqual(sig);
        expect(r.layout.diagnostics?.rowLimitSatisfied).toBe(true);
        expect(r.layout.diagnostics?.search?.request?.searchAttempted).toBe(false);
        expect(r.layout.diagnostics?.search?.request?.geometryChanged).toBe(false);
        expect(r.layout.diagnostics?.search?.request?.binding).toBe(false);
      }
    }
  }, 60_000);

  it("differentiates Analog, Compact and Wide policies", async () => {
    const r = await run(example("amschem/AMSchem-DIDO-medium-02.scs"), {
      engine: "semantic", placementVersion: "v3", rails: "continuous",
    });
    const shapes = {} as Record<"analog" | "compact" | "wide", Awaited<ReturnType<typeof run>>>;
    for (const shape of ["analog", "compact", "wide"] as const) {
      shapes[shape] = await run(example("amschem/AMSchem-DIDO-medium-02.scs"), {
        engine: "semantic", layoutShape: shape, placementVersion: "v3", rails: "continuous",
      });
      expect(shapes[shape].layout.diagnostics?.layoutShape).toBe(shape);
      checkConnectivity(shapes[shape].scene);
    }
    const sigs = new Set(["analog", "compact", "wide"].map((s) =>
      JSON.stringify(sceneSignature(shapes[s as "analog"].scene).positions)));
    expect(sigs.size).toBeGreaterThanOrEqual(2);
    expect(shapes.wide.layout.diagnostics!.actualRows!)
      .toBeLessThanOrEqual(shapes.analog.layout.diagnostics!.actualRows!);
    const targets = Object.fromEntries(["analog", "compact", "wide"].map((shape) =>
      [shape, shapes[shape as "analog"].layout.diagnostics?.search?.targetRowsSearched ?? []]));
    expect(targets.wide.every((t: number) => t <= shapes.analog.layout.diagnostics!.search!.baselineRows)).toBe(true);
    expect(targets.analog.some((t: number) => t > shapes.analog.layout.diagnostics!.search!.naturalHeight)).toBe(true);
  }, 60_000);
});

describe("v3 placement: C3 2D packing and refinement", () => {
  it("shares an X column between two short groups at different Y next to a tall stack", async () => {
    const r = await run(parallel([1, 1, 3]), {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
    });
    const pos = r.layout.positions;
    const ra = pos["R0_0"], rb = pos["R1_0"], rc0 = pos["RC0"] ?? pos["R2_0"];
    expect(ra).toBeDefined();
    expect(rb).toBeDefined();
    expect(rc0).toBeDefined();
    expect(ra.x).toBe(rb.x);
    expect(ra.y).not.toBe(rb.y);
    // The tall stack occupies a different X with three distinct Y rows.
    expect(rc0.x).not.toBe(ra.x);
    const tallKeys = r.circuit.devices.map(api.deviceKey).filter((k) => k.startsWith("R2_"));
    const tallY = tallKeys.map((k) => pos[k].y);
    expect(new Set(tallY).size).toBe(3);
    expect(new Set(tallY).size).toBeGreaterThan(1);
    expect(r.layout.diagnostics?.actualRows).toBeGreaterThanOrEqual(3);
    checkConnectivity(r.scene);
  }, 30_000);

  it("height 3 -> 5 reduces width and wire length while preserving structure", async () => {
    const r3 = await run(p13, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
      verticalPlacement: { maxRows: 3, mode: "strict" },
    });
    const r5 = await run(p13, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
      verticalPlacement: { maxRows: 5, mode: "strict" },
    });
    expect(r3.layout.diagnostics?.strictFailure).toBeUndefined();
    expect(r5.layout.diagnostics?.strictFailure).toBeUndefined();
    expect(r3.layout.diagnostics?.actualRows).toBe(3);
    // maxRows is an upper bound, not a requirement to fill every row: the
    // free solution may settle on 4 or 5 rows inside the 5-row budget.
    expect(r5.layout.diagnostics?.actualRows).toBeGreaterThan(3);
    expect(r5.layout.diagnostics?.actualRows).toBeLessThanOrEqual(5);
    expect(r5.scene.layout.bbox.width).toBeLessThan(r3.scene.layout.bbox.width);
    expect(r5.scene.layout.bbox.height).toBeGreaterThan(r3.scene.layout.bbox.height);
    const w3 = measureWireGeometry(r3.layout.wires);
    const w5 = measureWireGeometry(r5.layout.wires);
    expect(w5.wireLength).toBeLessThan(w3.wireLength);
    expect(w5.crossings).toBeLessThanOrEqual(w3.crossings);
    expect(r5.layout.diagnostics!.semanticGroupsPreserved!)
      .toBeGreaterThanOrEqual(r3.layout.diagnostics!.semanticGroupsPreserved!);
    checkConnectivity(r3.scene);
    checkConnectivity(r5.scene);
  }, 60_000);

  it("deterministic refinement (including adjacent column swaps) reduces cost", async () => {
    // A saturated 2D packing (cascode-mirror at natural height) stays
    // deterministic and never worsens under refinement.
    const cascode = await run(example("cascode-mirror.sp"), {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
    });
    const cascodeRepeat = await run(example("cascode-mirror.sp"), {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
    });
    expect(sceneSignature(cascode.scene)).toEqual(sceneSignature(cascodeRepeat.scene));
    const cref = cascode.layout.diagnostics?.search?.refinement;
    expect(cref).toBeDefined();
    expect(cref!.afterCost).toBeLessThanOrEqual(cref!.beforeCost);
    expect(cref!.triedMoves).toBeLessThanOrEqual(240);
    checkConnectivity(cascode.scene);

    // An adjacent column swap is accepted only when it lowers cost; here it
    // also reduces the placement wire-length and crossings proxies.
    const a = await run(p13, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
    });
    const b = await run(p13, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
    });
    expect(sceneSignature(a.scene)).toEqual(sceneSignature(b.scene));
    const ref = a.layout.diagnostics?.search?.refinement;
    expect(ref).toBeDefined();
    expect(ref!.afterCost).toBeLessThan(ref!.beforeCost);
    expect(ref!.acceptedMoves).toBeGreaterThan(0);
    expect(ref!.swapMoves).toBeGreaterThanOrEqual(1);
    expect(ref!.afterWireLength!).toBeLessThan(ref!.beforeWireLength!);
    expect(ref!.triedMoves).toBeLessThanOrEqual(240);
    checkConnectivity(a.scene);
  }, 30_000);
});

describe("v3 placement: Soft guard and Strict taxonomy", () => {
  it("applies the Soft guard per candidate before dominance/selection (three decisions)", () => {
    const baseline = { rows: 3, wireLength: 1000, width: 1000, structuralPenalty: 0, crossings: 10 };
    const reject = api.softGuardDecisionV3(baseline, {
      rows: 2, wireLength: 1300, width: 1000, structuralPenalty: 0, crossings: 10,
    });
    expect(reject.decision).toBe("reject");
    expect(reject.reason).toMatch(/2-row|1-row|soft guard/);
    const accept = api.softGuardDecisionV3(baseline, {
      rows: 2, wireLength: 1050, width: 900, structuralPenalty: 0, crossings: 10,
    });
    expect(accept.decision).toBe("accept");
    const third = api.softGuardDecisionV3(baseline, {
      rows: 3, wireLength: 1000, width: 1000, structuralPenalty: 0, crossings: 10,
    });
    expect(third.decision).toBe("baseline");
    // A width-only blow-up is rejected too, unless structure/crossings improve.
    expect(api.softGuardDecisionV3(baseline, {
      rows: 2, wireLength: 1000, width: 1300, structuralPenalty: 0, crossings: 10,
    }).decision).toBe("reject");
    expect(api.softGuardDecisionV3(baseline, {
      rows: 2, wireLength: 1000, width: 1300, structuralPenalty: 0, crossings: 9,
    }).decision).toBe("accept");
    expect(api.softGuardDecisionV3(baseline, {
      rows: 2, wireLength: 1000, width: 1300, structuralPenalty: -0.1, crossings: 10,
    }).decision).toBe("accept");
  });

  it("keeps Soft baseline with explicit guard reasons and never marks a failure as Strict success", async () => {
    // opamp-2stage natural height is 6 in v3, so a 3-row limit is active: the
    // 3-row candidate exists but the Soft guard rejects its blow-up.
    const r = await run(example("opamp-2stage.sp"), {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
      verticalPlacement: { maxRows: 3, mode: "soft" },
    });
    const s = r.layout.diagnostics?.search!;
    expect(r.layout.diagnostics?.strictFailure).toBeUndefined();
    expect(s.request.satisfied).toBe(false);
    expect(s.softGuard).toBeTruthy();
    expect(s.softGuard!.some((g) => g.decision === "rejected" && /soft guard/.test(g.reason ?? ""))).toBe(true);
    expect(s.softGuard!.some((g) => g.decision === "baseline")).toBe(true);
    expect(r.layout.diagnostics?.warnings.join(" ")).toMatch(/Soft row limit 3 exceeded|Soft row limit/);
    const selected = s.selectedCandidate;
    expect(s.softGuard!.find((g) => g.id === selected)?.decision).not.toBe("rejected");
    checkConnectivity(r.scene);
  }, 30_000);

  it("classifies proven conflict, search exhaustion, missing lock coordinates and unsupported backend", async () => {
    // Proven structural conflict.
    const structural = await run(example("opamp-2stage.sp"), {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3",
      verticalPlacement: { maxRows: 2, mode: "strict" },
    });
    expect(structural.layout.diagnostics?.strictFailure).toBe(true);
    expect(structural.layout.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(structural.layout.diagnostics?.search?.strictFailureKind).toBe("proven-conflict");
    expect(structural.layout.diagnostics?.actualRows).toBeGreaterThan(2);
    expect(sceneRows(structural.scene)).toBe(structural.layout.diagnostics?.actualRows);

    // Locked conflict and two locks at one Y = one row.
    const text = "R1 VDD 0 1k\nR2 VDD 0 2k";
    const circuit = api.loadCircuit(text);
    const keys = circuit.devices.map(api.deviceKey);
    const same = await run(text, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3",
      excludeKeys: new Set(keys),
      lockedPositions: { [keys[0]]: { x: 120, y: 90 }, [keys[1]]: { x: 320, y: 90 } },
      verticalPlacement: { maxRows: 1, mode: "strict" },
    });
    expect(same.layout.diagnostics?.strictFailure).toBeUndefined();
    expect(same.layout.diagnostics?.actualRows).toBe(1);
    expect(same.layout.diagnostics?.rowLimitSatisfied).toBe(true);
    const diff = await run(text, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3",
      excludeKeys: new Set(keys),
      lockedPositions: { [keys[0]]: { x: 120, y: 90 }, [keys[1]]: { x: 320, y: 290 } },
      verticalPlacement: { maxRows: 1, mode: "strict" },
    });
    expect(diff.layout.diagnostics?.strictFailure).toBe(true);
    expect(diff.layout.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(diff.layout.diagnostics?.actualRows).toBeGreaterThan(1);
    expect(diff.layout.diagnostics?.search?.strictFailureKind).toBe("proven-conflict");
    expect(diff.layout.diagnostics?.search?.lockedRowsVerified).toBe(true);
    expect(diff.layout.diagnostics?.search?.strictFailureReason).toMatch(/locked device/i);

    // Search exhausted (structural minimum 1, but no candidate fits 1).
    const exhausted = await run(example("rc-ladder.sp"), {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
      verticalPlacement: { maxRows: 1, mode: "strict" },
    });
    expect(exhausted.layout.diagnostics?.strictFailure).toBe(true);
    expect(exhausted.layout.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(exhausted.layout.diagnostics?.search?.strictFailureKind).toBe("search-exhausted");
    expect(exhausted.layout.diagnostics?.search?.strictFailureReason).toMatch(/search-exhausted/);

    // Unsupported backend: a non-DOWN direction is rejected by the semantic
    // v3 path (hierarchical devices are supported there) and falls back
    // explicitly instead of claiming a Strict success.
    const unsupported = await run(example("lmv341-hier.sp"), {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3",
      direction: "UP",
      verticalPlacement: { maxRows: 1, mode: "strict" },
    });
    expect(unsupported.layout.diagnostics?.placementVersion).toBe("v1");
    expect(unsupported.layout.diagnostics?.strictFailure).toBe(true);
    expect(unsupported.layout.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(unsupported.layout.diagnostics?.search?.strictFailureKind).toBe("unsupported-backend");
  }, 90_000);

  it("Strict failure never reports success and keeps measured rows on the final scene", async () => {
    for (const [file, limit] of [["rc-ladder.sp", 1], ["diff-pair.sp", 1], ["nand2.sp", 2]] as const) {
      const r = await run(example(file), {
        engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
        verticalPlacement: { maxRows: limit, mode: "strict" },
      });
      const d = r.layout.diagnostics!;
      expect(d.strictFailure).toBe(true);
      expect(d.rowLimitSatisfied).toBe(false);
      expect(d.rowViolations).toBeGreaterThan(0);
      expect(d.actualRows).toBeGreaterThan(limit);
      expect(sceneRows(r.scene)).toBe(d.actualRows);
    }
  }, 60_000);
});

describe("v3 placement: D3 rails policy", () => {
  it("Auto is global continuous for one confirmed domain and distributed for multiple domains", async () => {
    const single = await run(example("diff-pair.sp"), {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "auto",
    });
    const s = single.layout.diagnostics?.search!;
    expect(Object.values(s.railModeEffective)).toEqual(
      Object.values(s.railModeEffective).map(() => "continuous"));
    const singleTopKey = Object.keys(s.railModeEffective).find((k) => /^vdd:/i.test(k))!;
    expect(singleTopKey).toBeTruthy();
    expect(s.railReasons?.[singleTopKey]).toMatch(/single confirmed domain.*global continuous/);
    expect(s.railReasons?.[singleTopKey]).toMatch(/vdd/i);
    for (const net of Object.keys(s.railModeEffective)) {
      expect(s.railReasons?.[net]).toBeTruthy();
    }
    expect(single.layout.powers.length).toBe(2);

    const multiText = [
      "V1 AVDD AGND 3.3",
      "V2 DVDD DGND 1.8",
      "R1 AVDD an 10k",
      "R2 an AGND 10k",
      "R3 DVDD dn 10k",
      "R4 dn DGND 10k",
      "R5 AVDD DGND 100k",
    ].join("\n");
    const multi = await run(multiText, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "auto",
    });
    const m = multi.layout.diagnostics?.search!;
    expect(Object.keys(m.railModeEffective).length).toBeGreaterThanOrEqual(4);
    expect(Object.values(m.railModeEffective).every((v) => v === "distributed")).toBe(true);
    const multiTopKey = Object.keys(m.railModeEffective).find((k) => /^avdd:/i.test(k))!;
    expect(multiTopKey).toBeTruthy();
    expect(m.railReasons?.[multiTopKey]).toMatch(/2 supply domains.*local\/distributed/);
    for (const [net, mode] of Object.entries(m.railModeEffective)) {
      expect(m.railReasons?.[net]).toBeTruthy();
      expect(["continuous", "distributed"]).toContain(mode);
    }
    expect(multi.layout.powers.length).toBeGreaterThan(4);
    checkConnectivity(multi.scene);
  }, 60_000);

  it("explicit Global/Distributed overrides Auto and Vref/boosted nodes never become rails", async () => {
    const multiText = [
      "V1 AVDD AGND 3.3", "V2 DVDD DGND 1.8",
      "R1 AVDD an 10k", "R2 an AGND 10k",
      "R3 DVDD dn 10k", "R4 dn DGND 10k",
      "R5 AVDD DGND 100k",
    ].join("\n");
    const global = await run(multiText, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "continuous",
    });
    const g = global.layout.diagnostics?.search!;
    expect(Object.values(g.railModeEffective).every((v) => v === "continuous")).toBe(true);
    const globalKey = Object.keys(g.railModeEffective).find((k) => /^avdd:/i.test(k))!;
    expect(globalKey).toBeTruthy();
    expect(g.railReasons?.[globalKey]).toMatch(/explicit global continuous/);

    const specialText = [
      "V1 VDD 0 5",
      "R1 VDD vref 10k", "R2 vref 0 10k",
      "C1 BOOST 0 1u", "C2 gate_boost 0 1u",
      "R3 VDD gate_boost 10k", "R4 VDD out 10k", "R5 out 0 10k",
    ].join("\n");
    const circuit = api.loadCircuit(specialText);
    const hints = syntheticHints(circuit);
    hints.nodes.vref = { voltage: 4.9, confidence: 0.99 };
    hints.nodes.gate_boost = { voltage: 8, confidence: 0.99 };
    hints.nodes.out = { voltage: 4.8, confidence: 0.99 };
    const dist = await run(specialText, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", rails: "distributed",
      electricalHints: hints,
    });
    const d = dist.layout.diagnostics?.search!;
    const rails = d.supplyRails.map((r) => r.name);
    expect(rails).toContain("VDD");
    expect(rails).toContain("0");
    for (const excluded of ["vref", "BOOST", "gate_boost", "out"]) expect(rails).not.toContain(excluded);
    const distKey = Object.keys(d.railModeEffective).find((k) => /^vdd:/i.test(k))!;
    expect(distKey).toBeTruthy();
    expect(d.railModeEffective[distKey]).toBe("distributed");
    expect(d.railReasons?.[distKey]).toMatch(/explicit distributed/);
    checkConnectivity(dist.scene);
  }, 60_000);
});

describe("v3 placement: D2 OP constraint refinement", () => {
  function ladder(fanout: number) {
    const top = Math.floor(fanout / 2);
    const bottom = fanout - top;
    const lines = ["V1 VDD 0 5"];
    for (let i = 0; i < top; i++) lines.push(`MUP${i} VDD g${i} mid 0 nch w=10u l=1u`);
    for (let i = 0; i < bottom; i++) lines.push(`MLO${i} mid g${100 + i} 0 0 nch w=10u l=1u`);
    lines.push(".model nch nmos level=1 vto=0.7 kp=120u lambda=0.02");
    return lines.join("\n");
  }
  function ladderHints(circuit: api.CircuitModel): api.ElectricalLayoutHints {
    const nodes: Record<string, api.ElectricalNodeHint> = {
      VDD: { voltage: 5, confidence: 0.99 },
      "0": { voltage: 0, confidence: 0.99 },
      mid: { voltage: 2.5, confidence: 0.99 },
    };
    for (const [id, name] of circuit.namedNets.entries()) {
      if (/^g\d+$/i.test(name)) nodes[name] = { voltage: 0.5 + ((id * 37) % 40) / 10, confidence: 0.95 };
    }
    return { nodes, influence: "balanced" };
  }

  it("retains D-S branch-order evidence on fanout 8, 9 and bounded >12 nets", async () => {
    for (const fanout of [8, 9, 14]) {
      const text = ladder(fanout);
      const circuit = api.loadCircuit(text);
      const r = await run(text, {
        engine: "semantic", layoutShape: "analog", placementVersion: "v3",
        electricalHints: ladderHints(circuit),
      });
      const details = r.layout.diagnostics?.search?.opRelations.details ?? [];
      const midId = [...circuit.namedNets.entries()].find(([, n]) => n === "mid")![0];
      const midRel = details.filter((d) =>
        d.kind === "branch-order" && d.nets.includes(midId) && d.accepted && d.devices.length === 2);
      expect(midRel.length).toBeGreaterThan(0);
      for (const rel of midRel) {
        expect(rel.expected).toMatch(/ above /);
      }
      checkConnectivity(r.scene);
    }
  }, 90_000);

  it("rejects G-G, BJT B-B and bulk-only ties as branch-order evidence", async () => {
    const nmos = ["V1 VDD 0 5"];
    for (let i = 0; i < 9; i++) {
      nmos.push(`R${i} VDD d${i} 1k`);
      nmos.push(`M${i} d${i} gb 0 0 nch w=10u l=1u`);
    }
    nmos.push(".model nch nmos level=1 vto=0.7 kp=120u lambda=0.02");
    const nmosCircuit = api.loadCircuit(nmos.join("\n"));
    const hints: Record<string, api.ElectricalNodeHint> = {
      VDD: { voltage: 5, confidence: 0.99 }, "0": { voltage: 0, confidence: 0.99 },
      gb: { voltage: 1.2, confidence: 0.95 },
    };
    for (let i = 0; i < 9; i++) hints[`d${i}`] = { voltage: 1 + i * 0.3, confidence: 0.95 };
    const r = await run(nmos.join("\n"), {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3",
      electricalHints: { nodes: hints, influence: "balanced" },
    });
    const details = r.layout.diagnostics?.search?.opRelations.details ?? [];
    const gb = [...nmosCircuit.namedNets.entries()].find(([, n]) => n === "gb")![0];
    const body = [...nmosCircuit.namedNets.entries()].find(([, n]) => n === "0")![0];
    expect(details.filter((d) => d.kind === "branch-order" && d.nets.includes(gb))).toEqual([]);
    // Bulk-only net: all MOS bulks share body, but no bulk-bulk order.
    const bulkText = ["V1 VDD 0 5"];
    for (let i = 0; i < 3; i++) {
      bulkText.push(`R${i} VDD d${i} 1k`);
      bulkText.push(`M${i} d${i} g${i} 0 body nch w=10u l=1u`);
    }
    bulkText.push(".model nch nmos level=1 vto=0.7 kp=120u lambda=0.02");
    const bulkCircuit = api.loadCircuit(bulkText.join("\n"));
    const bulkHints: Record<string, api.ElectricalNodeHint> = {
      VDD: { voltage: 5, confidence: 0.99 }, "0": { voltage: 0, confidence: 0.99 },
      body: { voltage: 0.1, confidence: 0.95 },
    };
    for (let i = 0; i < 3; i++) {
      bulkHints[`d${i}`] = { voltage: 1 + i * 0.5, confidence: 0.95 };
      bulkHints[`g${i}`] = { voltage: 1 + i * 0.2, confidence: 0.95 };
    }
    const rb = await run(bulkText.join("\n"), {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3",
      electricalHints: { nodes: bulkHints, influence: "balanced" },
    });
    const bDetails = rb.layout.diagnostics?.search?.opRelations.details ?? [];
    const bodyId = [...bulkCircuit.namedNets.entries()].find(([, n]) => n === "body")![0];
    expect(bDetails.filter((d) => d.kind === "branch-order" && d.nets.includes(bodyId))).toEqual([]);

    const bjt = ["V1 VDD 0 5"];
    for (let i = 0; i < 3; i++) {
      bjt.push(`R${i} VDD c${i} 1k`);
      bjt.push(`Q${i} c${i} bias\tb 0 npn`);
      bjt.push(`.model npn npn level=1 bf=100 is=1e-14`);
    }
    // De-duplicate model once.
    const bjtText = bjt.filter((l, i) => !l.startsWith(".model") || i === bjt.lastIndexOf(bjt.find((x) => x.startsWith(".model"))!)).join("\n");
    const bjtCircuit = api.loadCircuit(bjtText);
    const bjtHints: Record<string, api.ElectricalNodeHint> = {
      VDD: { voltage: 5, confidence: 0.99 }, "0": { voltage: 0, confidence: 0.99 },
      bias: { voltage: 0.7, confidence: 0.95 }, "b": { voltage: 0.7, confidence: 0.95 },
    };
    for (let i = 0; i < 3; i++) bjtHints[`c${i}`] = { voltage: 1 + i * 0.7, confidence: 0.95 };
    const rq = await run(bjtText, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3",
      electricalHints: { nodes: bjtHints, influence: "balanced" },
    });
    const qDetails = rq.layout.diagnostics?.search?.opRelations.details ?? [];
    const biasId = [...bjtCircuit.namedNets.entries()].find(([, n]) => n === "bias" || n === "b")![0];
    expect(qDetails.filter((d) => d.kind === "branch-order" && d.nets.includes(biasId))).toEqual([]);
  }, 90_000);

  it("Low keeps reliable local orientation while Balanced adds global branch order", async () => {
    const text = example("opamp-2stage.sp");
    const circuit = api.loadCircuit(text);
    const lowHints = syntheticHints(circuit, "low", 0.95);
    const balHints = syntheticHints(circuit, "balanced", 0.95);
    const low = await run(text, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", electricalHints: lowHints,
    });
    const balanced = await run(text, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3", electricalHints: balHints,
    });
    expect(low.layout.diagnostics?.influence).toBe("low");
    expect(balanced.layout.diagnostics?.influence).toBe("balanced");
    const lowRelations = low.layout.diagnostics?.search?.opRelations.details ?? [];
    const balRelations = balanced.layout.diagnostics?.search?.opRelations.details ?? [];
    expect(lowRelations.some((r) => r.kind === "local-orientation" && r.accepted)).toBe(true);
    expect(lowRelations.filter((r) => r.kind === "branch-order")).toEqual([]);
    expect(balRelations.filter((r) => r.kind === "branch-order" && r.accepted).length).toBeGreaterThan(0);
    expect(balanced.layout.diagnostics?.opOrientations)
      .toBeGreaterThanOrEqual(low.layout.diagnostics?.opOrientations ?? 0);
    // OP Off must remain identical to empty/unusable hints.
    const off = await run(text, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3",
    });
    const empty = await run(text, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3",
      electricalHints: { nodes: {} },
    });
    const unusable = await run(text, {
      engine: "semantic", layoutShape: "analog", placementVersion: "v3",
      electricalHints: {
        nodes: { missingNet: { voltage: 2, confidence: 0.9 }, inp: { voltage: Number.NaN, confidence: 0.9 } },
        influence: "balanced",
      },
    });
    expect(sceneSignature(empty.scene)).toEqual(sceneSignature(off.scene));
    expect(sceneSignature(unusable.scene)).toEqual(sceneSignature(off.scene));
    checkConnectivity(low.scene);
    checkConnectivity(balanced.scene);
  }, 90_000);
});
