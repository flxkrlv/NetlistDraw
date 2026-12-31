import { describe, expect, it } from "vitest";
import * as api from "../src/index";
import type { DeviceOperatingPoint } from "../src/index";

const circuit = [
  "V1 VDD 0 5",
  ".model nm nmos level=1",
  "M1 out in 0 0 nm",
  "R1 VDD out 10k",
  "V2 in 0 2",
  ".model qp pnp",
  "Q1 out in VDD qp",
  "R2 out 0 1k",
].join("\n");

const scope = JSON.stringify({ kind: "full", name: "test" });

function point(overrides: Partial<DeviceOperatingPoint> = {}): DeviceOperatingPoint {
  return {
    scope,
    path: "M1",
    deviceKey: "M1",
    model: "nm",
    polarity: "nmos",
    contacts: { D: { netId: 2, voltage: 3 }, G: { netId: 1, voltage: 2 }, S: { netId: 0, voltage: 0 }, B: { netId: 0, voltage: 0 } },
    differences: { VGS: 2, VDS: 3, VDSminusVGS: 1, VBS: 0 },
    parameters: { id: 1.2e-3, vdsat: 0.4, gm: 2e-3 },
    region: "saturation",
    source: "model-derived",
    confidence: "high",
    reason: "vds >= vgs - vth",
    missing: [],
    warnings: [],
    ...overrides,
  };
}

describe("operating-region core contract", () => {
  it("keeps application codes independent from simulator numbers", () => {
    expect(api.regionCodes).toMatchObject({
      cutoff: 0, linear: 1, forwardActive: 1, saturation: 2,
      weakInversion: 3, reverseActive: 3, breakdown: 4, unknown: "?",
    });
    const mos = api.operatingRegionCode(point({ simulatorRegion: 3, region: "saturation" }));
    expect(mos).toBe("2");
    expect(api.operatingRegionCode(point({ region: "unknown" }))).toBe("?");
    expect(api.operatingRegionCode(point({ region: "cutoff", boundary: true }))).toBe("0");
    expect(api.operatingRegionFamily("pnp")).toBe("bjt");
    expect(api.operatingRegionFamily("pmos")).toBe("mos");
  });

  it("reserves red only for confirmed cutoff and flags breakdown separately", () => {
    const dark = api.operatingRegionPalette("dark");
    const cutoff = api.operatingRegionTone(point({ region: "cutoff", source: "simulator", confidence: "high" }));
    expect(cutoff).toBe("cutoff");
    expect(api.operatingRegionColor(point({ region: "cutoff", source: "simulator", confidence: "high" }), "dark")).toBe(dark.cutoff);
    expect(api.operatingRegionTone(point({ region: "cutoff", source: "estimated", confidence: "low" }))).toBe("unknown");
    expect(api.operatingRegionTone(point({ region: "cutoff", boundary: true }))).toBe("unknown");
    expect(api.operatingRegionTone(point({ region: "cutoff", source: "unknown", confidence: "none" }))).toBe("unknown");
    expect(api.operatingRegionTone(point({ region: "breakdown", source: "model-derived", confidence: "high" }))).toBe("breakdown");
    expect(api.operatingRegionTone(point({ polarity: "npn", region: "forwardActive" }))).toBe("gain");
    expect(api.operatingRegionTone(point({ polarity: "npn", region: "saturation" }))).toBe("linear");
    expect(api.operatingRegionTone(point({ polarity: "npn", region: "reverseActive" }))).toBe("reverse");
    expect(api.operatingRegionTone(point({ region: "weakInversion" }))).toBe("weak");
  });

  it("collapses only unique instances and reports missing / estimated state", () => {
    const p = point();
    expect(api.instancePoint([p], scope, "M1")).toBe(p);
    expect(api.instancePoint([p], scope, "M1", "m1")).toBe(p);
    expect(api.instancePoint([p], "other", "M1")).toBeUndefined();
    expect(api.instancePoint([p, { ...p, path: "x1/M1" }], scope, "M1")).toBeUndefined();
  });

  it("places badges away from symbols, labels and wires", async () => {
    const result = await api.generateSchematic(circuit);
    const mosNode = result.scene.nodes.find((n) => n.kind === "device" && n.device?.kind === "mos");
    expect(mosNode).toBeTruthy();
    const bjtNode = result.scene.nodes.find((n) => n.kind === "device" && n.device?.kind === "bjt_pnp");
    const points = [
      point({ deviceKey: mosNode!.key, path: mosNode!.key }),
      point({ deviceKey: bjtNode?.key ?? "Q1", path: bjtNode?.key ?? "Q1", polarity: "pnp", region: "forwardActive", model: "qp" }),
    ];
    const badges = api.placeOperatingRegionBadges({
      nodes: result.scene.nodes,
      positions: result.scene.positions,
      orientations: result.scene.orientations,
      wires: result.scene.wires,
      points,
      scope,
    });
    expect(badges.has(mosNode!.key)).toBe(true);
    const box = badges.get(mosNode!.key)!;
    expect(box.right - box.left).toBe(26);
    expect(box.bottom - box.top).toBe(18);
    // Badge never overlaps its own symbol body.
    const pos = result.scene.positions[mosNode!.key];
    const size = mosNode!.size;
    const overlaps = box.left < pos.x + size.w && box.right > pos.x && box.top < pos.y + size.h && box.bottom > pos.y;
    expect(overlaps).toBe(false);
    // Polarity/device mismatch and non-transistor symbols are ignored.
    const wrong = api.placeOperatingRegionBadges({
      nodes: result.scene.nodes,
      positions: result.scene.positions,
      orientations: result.scene.orientations,
      wires: result.scene.wires,
      points: [point({ deviceKey: mosNode!.key, path: mosNode!.key, polarity: "npn" })],
      scope,
    });
    expect(wrong.size).toBe(0);
  });

  it("emits the overlay only when opted in and keeps standard SVG unchanged", async () => {
    const result = await api.generateSchematic(circuit);
    const mosKey = result.scene.nodes.find((n) => n.kind === "device" && n.device?.kind === "mos")!.key;
    const points = [point({ deviceKey: mosKey, path: mosKey, region: "saturation" })];
    const base = api.renderSchematicSvg(result.scene);
    const withRegions = api.renderSchematicSvg(result.scene, {
      operatingRegions: { points, scope },
    });
    expect(base.svg).not.toContain("nd-operating-region-overlay");
    expect(base.svg).not.toContain("data-region-badge");
    expect(withRegions.svg).toContain("nd-operating-region-overlay");
    expect(withRegions.svg).toContain(`data-region-badge="${mosKey}"`);
    expect(withRegions.svg).toContain(`data-region-code="2"`);
    expect(withRegions.svg).not.toContain("data-region-outline");
    const colored = api.renderSchematicSvg(result.scene, {
      operatingRegions: { points, scope, showCodes: false, color: true },
    });
    expect(colored.svg).toContain("data-region-outline");
    expect(colored.svg).not.toContain("data-region-badge");
    const unknown = api.renderSchematicSvg(result.scene, {
      operatingRegions: { points: [point({ deviceKey: mosKey, path: mosKey, region: "unknown" })], scope },
    });
    expect(unknown.svg).toContain(`data-region-code="?"`);
    const breakdown = api.renderSchematicSvg(result.scene, {
      operatingRegions: { points: [point({ deviceKey: mosKey, path: mosKey, region: "breakdown" })], scope },
    });
    expect(breakdown.svg).toContain(`data-region-tone="breakdown"`);
    expect(breakdown.svg).toContain("!");
    const stale = api.renderSchematicSvg(result.scene, {
      operatingRegions: { points, scope: "other" },
    });
    expect(stale.svg).not.toContain("data-region-badge");
  });
});
