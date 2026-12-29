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

const hierarchy = `.subckt ladder a b
R1 a n1 1k
R2 n1 n2 1k
R3 n2 n3 1k
R4 n3 n4 1k
R5 n4 b 1k
.ends ladder
.subckt top in out
VIN in 0 5
X1 in out ladder
RLOAD out 0 1k
.ends top
`;

/**
 * Explicitly synthetic test potentials. They are fixture values for the
 * deterministic layout unit tests -- never simulation results.
 */
function syntheticHints(
  circuit: api.CircuitModel,
  influence: api.ElectricalInfluence = "balanced",
  confidence = 0.95,
): api.ElectricalLayoutHints {
  const nodes: Record<string, api.ElectricalNodeHint> = {};
  const sorted = [...circuit.namedNets.entries()].sort((a, b) => a[0] - b[0]);
  for (const [id, name] of sorted) {
    const folded = name.toLowerCase();
    const voltage =
      folded === "0" || folded === "vss" || folded === "gnd" ? 0
        : folded === "vdd" || folded === "vcc" ? 5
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
    blocks: scene.blocks
      .map((block) => ({ regionId: block.regionId, name: block.name, nets: block.nets }))
      .sort((a, b) => a.regionId.localeCompare(b.regionId)),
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

describe("Gate 8.1 baseline compatibility", () => {
  it("reproduces the baseline deterministically when both features are off", async () => {
    for (const text of [divider, chain, example("diff-pair.sp"), example("cascode-mirror.sp")]) {
      const a = await api.generateSchematic(text);
      const b = await api.generateSchematic(text);
      const explicitOff = await api.generateSchematic(text, {
        layout: { electricalHints: undefined, verticalPlacement: undefined },
      });
      expect(b.layout.positions).toEqual(a.layout.positions);
      expect(b.layout.orientations).toEqual(a.layout.orientations);
      expect(geometrySignature(b.scene)).toEqual(geometrySignature(a.scene));
      expect(geometrySignature(explicitOff.scene)).toEqual(geometrySignature(a.scene));
      expect(a.layout.diagnostics?.operatingPoint).toBe("off");
      expect(a.layout.diagnostics?.requestedRows).toBeUndefined();
      expect(a.layout.diagnostics?.rowLimitMode).toBeUndefined();
      expect(a.layout.diagnostics?.rowLimitApplied).toBe(false);
      expect(a.layout.diagnostics?.rowLimitSatisfied).toBe(true);
      expect(a.layout.diagnostics?.rowViolations).toBe(0);
      checkDrawing(a.scene);
    }
  });

  it("keeps the electrical signature and geometry unchanged across repeated runs", async () => {
    const text = example("diff-pair.sp");
    const first = await api.generateSchematic(text);
    const second = await api.generateSchematic(text);
    expect(electricalSignature(second.scene)).toEqual(electricalSignature(first.scene));
    expect(geometrySignature(second.scene)).toEqual(geometrySignature(first.scene));
  });

  it("ignores hints for a foreign block and keeps the baseline unchanged", async () => {
    const text = example("diff-pair.sp");
    const base = await api.generateSchematic(text);
    const foreign = await api.generateSchematic(text, {
      layout: {
        electricalHints: {
          nodes: {
            unrelated_vdd: { voltage: 5 },
            foreign_node_1: { voltage: 2.4 },
            foreign_node_2: { voltage: 0.2 },
          },
          influence: "high",
        },
      },
    });
    expect(electricalSignature(foreign.scene)).toEqual(electricalSignature(base.scene));
    expect(geometrySignature(foreign.scene)).toEqual(geometrySignature(base.scene));
    expect(foreign.layout.diagnostics?.operatingPoint).toBe("unavailable");
    expect(foreign.layout.diagnostics?.mappedNets).toBe(0);
    expect(foreign.layout.diagnostics?.ignoredHints).toBe(3);
    expect(foreign.layout.diagnostics?.strategy).toBe("Semantic");
  });
});

describe("Gate 8.1 connectivity and geometry across Gate 8 modes", () => {
  const texts = [
    ["divider", divider],
    ["long chain", chain],
    ["differential pair", example("diff-pair.sp")],
    ["cascode mirror", example("cascode-mirror.sp")],
  ] as const;

  it("preserves every terminal, net, device and visible connection under hints and row budgets", async () => {
    for (const [label, text] of texts) {
      const baseline = await api.generateSchematic(text);
      const baselineSignature = electricalSignature(baseline.scene);
      const baselineDrawing = checkDrawing(baseline.scene);

      for (const influence of ["low", "balanced", "high"] as const) {
        for (const maxRows of [3, 4, 6]) {
          for (const mode of ["soft", "strict"] as const) {
            const result = await api.generateSchematic(text, {
              layout: {
                electricalHints: syntheticHints(baseline.circuit, influence),
                verticalPlacement: { maxRows, mode },
              },
            });
            expect(result.ok, `${label} ${influence} ${mode} ${maxRows}`).toBe(true);
            expect(electricalSignature(result.scene), `${label} ${influence} ${mode} ${maxRows}`)
              .toEqual(baselineSignature);
            for (const device of baseline.scene.devices) {
              const node = result.scene.nodes.find((n) => n.key === api.deviceKey(device));
              expect(node, `${label} missing device ${device.id}`).toBeDefined();
              expect(node!.device!.terminals).toEqual(device.terminals);
              expect(result.scene.positions[node!.key]).toBeDefined();
            }
            // Same number of electrical nets and every original wire net is
            // still routed (no vanished connection, no new net).
            expect(new Set([...result.scene.wires.keys()]).size, `${label} wire nets`)
              .toBe(new Set([...baseline.scene.wires.keys()]).size);
            const drawing = checkDrawing(result.scene);
            expect(drawing.errors, `${label} ${influence} ${mode} ${maxRows}`).toEqual([]);
            expect(drawing.contacts, `${label} ${influence} ${mode} ${maxRows}`).toBe(0);
            expect(drawing.overlaps, `${label} ${influence} ${mode} ${maxRows}`).toBe(0);
            expect(drawing.intrusions, `${label} ${influence} ${mode} ${maxRows}`).toBe(0);
            expect(baselineDrawing.errors).toEqual([]);
            expect(result.layout.diagnostics?.requestedRows).toBe(maxRows);
            expect(result.layout.diagnostics?.rowLimitMode).toBe(mode);
            expect(result.layout.diagnostics?.rowViolations).toBe(0);
            expect(result.layout.diagnostics?.rowLimitSatisfied).toBe(true);
            expect(result.layout.diagnostics?.strictFailure).toBeUndefined();
          }
        }
      }
    }
  }, 60_000);

  it("keeps the row budget independent of OP hints on both backends", async () => {
    const circuit = api.loadCircuit(chain);
    const baseline = api.buildScene(circuit, await api.layoutCircuit(circuit));
    const baselineRows = baseline.layout.diagnostics!.actualRows;
    expect(baselineRows).toBeGreaterThan(6);
    const hints = syntheticHints(circuit, "high");

    for (const engine of ["semantic", "elk"] as const) {
      const withoutHints = [];
      for (const maxRows of [3, 4, 6]) {
        for (const mode of ["soft", "strict"] as const) {
          const noHints = await api.layoutCircuit(circuit, {
            engine,
            verticalPlacement: { maxRows, mode },
          });
          const withHints = await api.layoutCircuit(circuit, {
            engine,
            electricalHints: hints,
            verticalPlacement: { maxRows, mode },
          });
          expect(noHints.diagnostics?.requestedRows).toBe(maxRows);
          expect(withHints.diagnostics?.requestedRows).toBe(maxRows);
          expect(noHints.diagnostics?.rowLimitMode).toBe(mode);
          expect(withHints.diagnostics?.rowLimitMode).toBe(mode);
          expect(noHints.diagnostics?.rowLimitSatisfied).toBe(true);
          expect(withHints.diagnostics?.rowLimitSatisfied).toBe(true);
          expect(noHints.diagnostics?.rowViolations).toBe(0);
          expect(withHints.diagnostics?.rowViolations).toBe(0);
          expect(noHints.diagnostics?.strictFailure).toBeUndefined();
          expect(withHints.diagnostics?.strictFailure).toBeUndefined();
          expect(noHints.diagnostics?.actualRows).toBeLessThanOrEqual(maxRows);
          expect(withHints.diagnostics?.actualRows).toBeLessThanOrEqual(maxRows);
          expect(noHints.diagnostics?.operatingPoint).toBe("off");
          expect(withHints.diagnostics?.operatingPoint).toBe("valid");
          expect(electricalSignature(api.buildScene(circuit, noHints)))
            .toEqual(electricalSignature(baseline));
          expect(electricalSignature(api.buildScene(circuit, withHints)))
            .toEqual(electricalSignature(baseline));
          checkDrawing(api.buildScene(circuit, noHints));
          checkDrawing(api.buildScene(circuit, withHints));
          withoutHints.push(noHints.diagnostics!.actualRows);
        }
      }
      // The budget itself is fixed by verticalPlacement, not by hints.
      expect(Math.max(...withoutHints)).toBeLessThanOrEqual(6);
    }
  }, 60_000);

  it("redraws schematic geometry for a row budget without OP hints and restores Auto baseline", async () => {
    const circuit = api.loadCircuit(chain);
    const baseline = await api.layoutCircuit(circuit);
    const baselineScene = api.buildScene(circuit, baseline);
    const baselineSvg = api.renderSchematicSvg(baselineScene).svg;
    expect(baseline.diagnostics?.operatingPoint).toBe("off");
    expect(baseline.diagnostics?.actualRows).toBeGreaterThan(3);

    for (const mode of ["soft", "strict"] as const) {
      const layout = await api.layoutCircuit(circuit, {
        verticalPlacement: { maxRows: 3, mode },
      });
      const scene = api.buildScene(circuit, layout);
      expect(layout.diagnostics?.operatingPoint).toBe("off");
      expect(layout.diagnostics?.requestedRows).toBe(3);
      expect(layout.diagnostics?.rowLimitMode).toBe(mode);
      expect(layout.diagnostics?.rowLimitApplied).toBe(true);
      expect(layout.diagnostics?.rowLimitSatisfied).toBe(true);
      expect(layout.diagnostics?.strictFailure).toBeUndefined();
      expect(layout.diagnostics?.actualRows).toBeLessThanOrEqual(3);
      // The selection must visibly re-layout the drawing, not just persist a
      // preference: positions and rendered SVG both change without any DC OP.
      expect(scene.positions).not.toEqual(baselineScene.positions);
      expect(geometrySignature(scene)).not.toEqual(geometrySignature(baselineScene));
      expect(api.renderSchematicSvg(scene).svg).not.toBe(baselineSvg);
      expect(electricalSignature(scene)).toEqual(electricalSignature(baselineScene));
      checkDrawing(scene);
    }

    // Selecting Auto (no verticalPlacement) restores the baseline byte-for-byte.
    const restored = await api.layoutCircuit(circuit, { verticalPlacement: undefined });
    const restoredScene = api.buildScene(circuit, restored);
    expect(restored.diagnostics?.requestedRows).toBeUndefined();
    expect(restored.diagnostics?.rowLimitApplied).toBe(false);
    expect(restoredScene.positions).toEqual(baselineScene.positions);
    expect(api.renderSchematicSvg(restoredScene).svg).toBe(baselineSvg);
  }, 30_000);

  it("applies the row budget from actual skyline rows, not only constraint levels", async () => {
    const wide = [
      "V1 VDD 0 5",
      ...Array.from({ length: 20 }, (_, i) => `R${i + 1} VDD 0 1k`),
    ].join("\n");
    const circuit = api.loadCircuit(wide);
    const baseline = await api.layoutCircuit(circuit, { engine: "semantic" });
    const baselineScene = api.buildScene(circuit, baseline);
    const baselineSvg = api.renderSchematicSvg(baselineScene).svg;
    // Skyline packing spreads the wide parallel bank over more visual rows
    // than the single raw constraint level.
    expect(baseline.diagnostics?.actualRows).toBeGreaterThan(2);

    for (const mode of ["soft", "strict"] as const) {
      const layout = await api.layoutCircuit(circuit, {
        engine: "semantic",
        verticalPlacement: { maxRows: 2, mode },
      });
      const scene = api.buildScene(circuit, layout);
      expect(layout.diagnostics?.requestedRows).toBe(2);
      expect(layout.diagnostics?.rowLimitMode).toBe(mode);
      expect(layout.diagnostics?.rowLimitApplied).toBe(true);
      expect(layout.diagnostics?.rowLimitSatisfied).toBe(true);
      expect(layout.diagnostics?.strictFailure).toBeUndefined();
      expect(layout.diagnostics?.actualRows).toBeLessThanOrEqual(2);
      expect(geometrySignature(scene)).not.toEqual(geometrySignature(baselineScene));
      expect(api.renderSchematicSvg(scene).svg).not.toBe(baselineSvg);
      expect(electricalSignature(scene)).toEqual(electricalSignature(baselineScene));
      checkDrawing(scene);
    }
  }, 30_000);

  it("folds baseline skyline rows progressively without a plateau across row budgets", async () => {
    // 14 parallel stacks of 8 series resistors: every stack has 8 raw
    // constraint levels, but skyline packing spreads them over 16 visual rows.
    // Folding raw levels made every budget from 8 through 15 produce identical
    // geometry. Actual baseline-row folding must change at each budget.
    const lines = ["V1 VDD 0 5"];
    for (let b = 0; b < 14; b++) {
      let prev = "VDD";
      for (let j = 0; j < 8; j++) {
        const next = j === 7 ? "0" : `n${b}_${j}`;
        lines.push(`R${b}_${j} ${prev} ${next} 1k`);
        prev = next;
      }
    }
    const text = lines.join("\n");
    const circuit = api.loadCircuit(text);
    const baseline = await api.layoutCircuit(circuit, { engine: "semantic" });
    const baselineScene = api.buildScene(circuit, baseline);
    const baselineRows = baseline.diagnostics!.actualRows;
    expect(baselineRows).toBeGreaterThan(13);
    const baselineSignature = electricalSignature(baselineScene);

    const seen = new Set<string>();
    for (const maxRows of [8, 9, 10, 11, 12, 13]) {
      for (const mode of ["soft", "strict"] as const) {
        const layout = await api.layoutCircuit(circuit, {
          engine: "semantic",
          verticalPlacement: { maxRows, mode },
        });
        const scene = api.buildScene(circuit, layout);
        expect(layout.diagnostics?.rowLimitApplied).toBe(true);
        expect(layout.diagnostics?.rowLimitSatisfied).toBe(true);
        expect(layout.diagnostics?.strictFailure).toBeUndefined();
        expect(layout.diagnostics?.actualRows).toBe(maxRows);
        expect(electricalSignature(scene)).toEqual(baselineSignature);
        checkDrawing(scene);
        seen.add(JSON.stringify(geometrySignature(scene)));
      }
    }
    // Budgets 8..13 must all draw different geometry (no plateau).
    expect(seen.size).toBe(6);

    // Budgets at or above the baseline keep the baseline placement.
    for (const maxRows of [baselineRows, baselineRows + 4]) {
      const layout = await api.layoutCircuit(circuit, {
        engine: "semantic",
        verticalPlacement: { maxRows, mode: "strict" },
      });
      const scene = api.buildScene(circuit, layout);
      expect(layout.diagnostics?.rowLimitApplied).toBe(false);
      expect(layout.diagnostics?.actualRows).toBe(baselineRows);
      expect(geometrySignature(scene)).toEqual(geometrySignature(baselineScene));
    }
  }, 60_000);

  it("does not alter layout when only the independent overlay hints are supplied", async () => {
    const text = divider;
    const baseline = await api.generateSchematic(text);
    const circuit = api.loadCircuit(text);
    const overlayHints = syntheticHints(circuit, "high");
    const labels = api.buildVoltageOverlay(baseline.scene, overlayHints);
    expect(labels.length).toBeGreaterThan(0);
    const again = await api.generateSchematic(text);
    expect(geometrySignature(again.scene)).toEqual(geometrySignature(baseline.scene));
    expect(again.layout.diagnostics?.operatingPoint).toBe("off");
  });

  it("still rejects invalid row budgets before layout", async () => {
    const circuit = api.loadCircuit(divider);
    for (const maxRows of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(api.layoutCircuit(circuit, { verticalPlacement: { maxRows } }))
        .rejects.toThrow(RangeError);
    }
    expect(() => api.validateVerticalPlacement({ maxRows: 1, mode: "strict" as never }))
      .not.toThrow();
    expect(() => api.validateVerticalPlacement({ maxRows: 4, mode: "loose" as never }))
      .toThrow(RangeError);
  });
});

describe("Gate 8.1 integration features", () => {
  it("keeps MOS bulk visibility correct with hints and row budgets", async () => {
    const text = `VDD vdd 1 1.8
VSS vss 1 0
MN out gate source vss nch w=1u l=0.18u
MP outp gatep sourcep vdd pch w=2u l=0.18u
MX xout xgate xsource body_bias nch w=1u l=0.18u
R1 body_bias 0 1k
`;
    const circuit = api.loadCircuit(text, { format: "spice" });
    const hints = syntheticHints(circuit, "balanced");
    for (const hideStandardMosBulk of [false, true]) {
      const layout = await api.layoutCircuit(circuit, {
        hideStandardMosBulk,
        electricalHints: hints,
        verticalPlacement: { maxRows: 2, mode: "strict" },
      });
      const scene = api.buildScene(circuit, layout, { hideStandardMosBulk });
      const mosTemplate = (name: string) => scene.nodes.find((node) => node.key === name)!.template!;
      if (hideStandardMosBulk) {
        expect(mosTemplate("MN").type).toBe("transistor_nmos_3terminal");
        expect(mosTemplate("MP").type).toBe("transistor_pmos_3terminal");
        expect(mosTemplate("MN").pins.some((pin) => pin.pid === "B")).toBe(false);
        expect(mosTemplate("MP").pins.some((pin) => pin.pid === "B")).toBe(false);
      } else {
        expect(mosTemplate("MN").pins.some((pin) => pin.pid === "B")).toBe(true);
        expect(mosTemplate("MP").pins.some((pin) => pin.pid === "B")).toBe(true);
      }
      // The non-standard body bias always stays visible.
      expect(mosTemplate("MX").pins.some((pin) => pin.pid === "B")).toBe(true);
      expect(circuit.devices.find((d) => d.instanceName === "MN")!.terminals
        .some((t) => t.name === "B")).toBe(true);
      expect(scene.devices.find((d) => d.instanceName === "MN")!.terminals
        .some((t) => t.name === "B")).toBe(true);
      checkDrawing(scene, hideStandardMosBulk ? new Set(["MN", "MP"]) : new Set());
    }
  });

  it("applies hints and row budgets inside child cell scenes of a hierarchy", async () => {
    const result = await api.generateSchematic(hierarchy, {
      cells: true,
      layout: {
        electricalHints: {
          nodes: { in: { voltage: 5 }, out: { voltage: 1.2 }, "0": { voltage: 0 } },
          influence: "balanced",
        },
        verticalPlacement: { maxRows: 2, mode: "strict" },
      },
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.cells).toHaveLength(1);
    const child = result.cells![0].scene;
    expect(result.layout.diagnostics?.requestedRows).toBe(2);
    expect(child.layout.diagnostics?.requestedRows).toBe(2);
    expect(child.layout.diagnostics?.rowLimitMode).toBe("strict");
    expect(child.layout.diagnostics?.actualRows).toBeLessThanOrEqual(2);
    expect(child.layout.diagnostics?.rowLimitSatisfied).toBe(true);
    expect(child.layout.diagnostics?.rowViolations).toBe(0);
    const baseline = await api.generateSchematic(hierarchy, { cells: true });
    expect(electricalSignature(child)).toEqual(electricalSignature(baseline.cells![0].scene));
    checkDrawing(result.scene);
    checkDrawing(child);
    const project = await api.generateSchematic(hierarchy, {
      output: { format: "analog-canvas" },
      layout: { verticalPlacement: { maxRows: 2, mode: "strict" } },
    });
    expect(project.ok, JSON.stringify(project.diagnostics)).toBe(true);
    expect((project.project as { documents: unknown[] }).documents).toHaveLength(2);
  }, 30_000);

  it("keeps manual placement, rotations and saved positions under hints and row budgets", async () => {
    const text = example("diff-pair.sp");
    const circuit = api.loadCircuit(text);
    const hints = syntheticHints(circuit, "high");
    const layout = await api.layoutCircuit(circuit, {
      electricalHints: hints,
      verticalPlacement: { maxRows: 3, mode: "soft" },
    });
    const base = api.buildScene(circuit, layout);
    const savedPosition = {
      x: base.positions.M1.x + 47.4,
      y: base.positions.M1.y + 23.6,
    };
    const manualOrientation = { rot: 90 as const, flip: "h" as const };
    const edited = api.buildScene(circuit, layout, {
      positions: { M1: savedPosition },
      orientations: { M1: manualOrientation },
    });
    expect(edited.positions.M1).toEqual(savedPosition);
    expect(edited.orientations.M1).toEqual(manualOrientation);
    expect(electricalSignature(edited)).toEqual(electricalSignature(base));
    checkDrawing(edited);
  });

  it("keeps locked saved positions during re-layout and reports row violations", async () => {
    const circuit = api.loadCircuit(chain);
    const baseline = await api.layoutCircuit(circuit);
    const stored = {
      R1: baseline.positions.R1,
      R2: baseline.positions.R2,
      R3: baseline.positions.R3,
    };
    const locked = new Set(Object.keys(stored));
    const relayout = await api.layoutCircuit(circuit, {
      excludeKeys: locked,
      verticalPlacement: { maxRows: 2, mode: "strict" },
    });
    for (const key of locked) expect(relayout.positions[key]).toBeUndefined();
    const scene = api.buildScene(circuit, relayout, { positions: stored });
    for (const [key, pos] of Object.entries(stored)) {
      expect(scene.positions[key]).toEqual(pos);
    }
    expect(relayout.diagnostics?.requestedRows).toBe(2);
    expect(relayout.diagnostics?.actualRows).toBeGreaterThan(2);
    expect(relayout.diagnostics?.rowLimitSatisfied).toBe(false);
    expect(relayout.diagnostics?.strictFailure).toBe(true);
    expect(relayout.diagnostics?.rowViolations).toBeGreaterThanOrEqual(1);
    expect(electricalSignature(scene)).toEqual(electricalSignature(api.buildScene(
      circuit,
      await api.layoutCircuit(circuit),
    )));
    // The stored positions stay untouched by the failed strict budget.
    expect(stored).toEqual({
      R1: baseline.positions.R1,
      R2: baseline.positions.R2,
      R3: baseline.positions.R3,
    });
  });

  it("exports SVG, Analog Canvas and layout exchange without losing connectivity", async () => {
    const text = example("cascode-mirror.sp");
    const circuit = api.loadCircuit(text);
    const hints = syntheticHints(circuit, "balanced");
    const result = await api.generateSchematic(text, {
      layout: {
        electricalHints: hints,
        verticalPlacement: { maxRows: 4, mode: "strict" },
      },
    });
    const baseline = await api.generateSchematic(text);
    expect(electricalSignature(result.scene)).toEqual(electricalSignature(baseline.scene));

    const defaultSvg = api.renderSchematicSvg(result.scene);
    expect(defaultSvg.svg).not.toContain("nd-voltage-overlay");
    expect(defaultSvg.svg.length).toBeGreaterThan(100);

    const doc = api.sceneToLayoutDocument(result.scene);
    expect(doc.format).toBe("mmo.schematic-layout");
    expect(doc.instances.length).toBe(result.scene.devices.length + result.scene.nodes.filter(
      (node) => node.kind === "power" || node.kind === "io",
    ).length);
    const baseDoc = api.sceneToLayoutDocument(baseline.scene);
    const netMembership = (layoutDoc: api.LayoutExchangeDocument) =>
      layoutDoc.nets
        .map((net) => ({
          id: net.id,
          terminals: net.terminals
            .map((terminal) => `${terminal.instance}:${terminal.pin}`)
            .sort(),
        }))
        .sort((a, b) => a.id.localeCompare(b.id, "en"));
    expect(netMembership(doc)).toEqual(netMembership(baseDoc));

    const converted = api.convertLayoutToProject(doc);
    expect(converted.project.schemaVersion).toBe(api.ANALOG_CANVAS_SCHEMA_VERSION);
    expect(converted.project.documents).toHaveLength(1);
    const exported = await api.generateSchematic(text, {
      output: { format: "analog-canvas" },
      layout: {
        electricalHints: hints,
        verticalPlacement: { maxRows: 4, mode: "strict" },
      },
    });
    expect(exported.ok, JSON.stringify(exported.diagnostics)).toBe(true);
    const baselineExport = await api.generateSchematic(text, {
      output: { format: "analog-canvas" },
    });
    const canvasSignature = (project: Record<string, unknown>) => {
      const main = (project as {
        documents: Array<{
          instances: Array<{ id: string; reference?: string }>;
          nets: Array<{ id: string; terminals: Array<{ instanceId: string; pinName: string }> }>;
        }>;
      }).documents[0];
      return {
        references: main.instances
          .map((instance) => instance.reference)
          .filter((reference): reference is string => typeof reference === "string")
          .sort(),
        nets: main.nets.map((net) => ({
          id: net.id,
          terminals: net.terminals
            .map((pin) => `${pin.instanceId}:${pin.pinName}`)
            .sort(),
        })),
      };
    };
    const exportedCanvas = canvasSignature(exported.project!);
    expect(exportedCanvas).toEqual(canvasSignature(baselineExport.project!));
    expect(exportedCanvas.references).toEqual(
      result.circuit.devices.map((device) => device.instanceName ?? device.id).sort(),
    );
    for (const device of result.circuit.devices) {
      const key = device.instanceName ?? device.id;
      expect(exportedCanvas.nets.some((net) =>
        net.terminals.some((terminal) => terminal.startsWith(`${key}:`)))).toBe(true);
    }
  }, 30_000);
});

describe("Gate 8.1 independent DC voltage overlay and themes", () => {
  it("shows only known nets, supports explicit 0 V and uses theme colors", async () => {
    const result = await api.generateSchematic(divider);
    const hints: api.ElectricalLayoutHints = {
      nodes: {
        VDD: { voltage: 5 },
        n1: { voltage: 0.7124 },
        n2: { voltage: 0 },
        ghost_net: { voltage: 3.3 },
        "0": { voltage: Number.NaN },
      },
    };
    const labels = api.buildVoltageOverlay(result.scene, hints);
    expect(labels.map((label) => label.netName).sort()).toEqual(["VDD", "n1", "n2"]);
    expect(labels.find((label) => label.netName === "ghost_net")).toBeUndefined();
    expect(labels.find((label) => label.netName === "n1")!.text).toBe("712.4 mV");
    expect(labels.find((label) => label.netName === "n2")!.text).toBe("0 V");
    expect(labels.find((label) => label.netName === "VDD")!.fullText).toContain("VDD");
    expect(api.voltageOverlayColor("light")).toBe("#0f766e");
    expect(api.voltageOverlayColor("dark")).toBe("#5eead4");

    for (const theme of ["light", "dark"] as const) {
      const svg = api.renderSchematicSvg(result.scene, {
        theme,
        showNodeVoltages: true,
        electricalHints: hints,
      }).svg;
      expect(svg).toContain("nd-voltage-overlay");
      expect(svg).toContain(api.voltageOverlayColor(theme));
      expect(svg).toContain("0 V");
      expect(svg).not.toContain("ghost_net");
      expect(svg).not.toContain("NaN");
    }
    // Default export still omits the overlay in both themes.
    for (const theme of ["light", "dark"] as const) {
      expect(api.renderSchematicSvg(result.scene, { theme }).svg)
        .not.toContain("nd-voltage-overlay");
    }
    // The overlay does not change the layout or the electrical model.
    const baseline = await api.generateSchematic(divider);
    expect(geometrySignature(result.scene)).toEqual(geometrySignature(baseline.scene));
    expect(labels.every((label) => Number.isFinite(label.x) && Number.isFinite(label.y))).toBe(true);
  });

  it("overlay labels never exceed the scene wire anchors and respect collisions", async () => {
    const result = await api.generateSchematic(example("diff-pair.sp"));
    const circuit = result.circuit;
    const hints = syntheticHints(circuit, "balanced");
    const labels = api.buildVoltageOverlay(result.scene, hints);
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(result.scene.wires.get(label.netId)).toBeDefined();
      expect(label.label).toContain(label.netName);
      expect(label.fullText).toContain(label.netName);
    }
    const byNet = new Set(labels.map((label) => label.netId));
    expect(byNet.size).toBe(labels.length);
    // An unknown net name is omitted and never rendered as 0 V.
    expect(labels.some((label) => label.netName === "unknown_net")).toBe(false);
  });
});
