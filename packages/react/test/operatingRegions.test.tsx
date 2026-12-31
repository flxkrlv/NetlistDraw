import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeviceOperatingPoint } from "netlistdraw";
import {
  OperatingRegionCard,
  OperatingRegionLegend,
  DEFAULT_OPERATING_REGION_STRINGS,
  mergeOperatingRegionStrings,
  regionCodeForPoint,
  regionCodeInfo,
  regionCardModel,
  formatRegionSI,
  matchRegionPoints,
  clampRegionCardPosition,
} from "../src/operatingRegions";

const scope = JSON.stringify({ kind: "full", name: "demo" });

function point(overrides: Partial<DeviceOperatingPoint> = {}): DeviceOperatingPoint {
  return {
    scope,
    path: "M1",
    deviceKey: "M1",
    model: "nmos1",
    polarity: "nmos",
    contacts: { D: { netId: 2, voltage: 3.2 }, G: { netId: 1, voltage: 1.8 }, S: { netId: 0, voltage: 0 } },
    differences: { VGS: 1.8, VDS: 3.2, VDSminusVGS: 1.4 },
    parameters: { id: 1.2e-3, vdsat: 0.4, gm: 2e-3, temperatureK: 300 },
    region: "saturation",
    channel: "saturation",
    saturationMargin: 1.2,
    source: "model-derived",
    confidence: "high",
    reason: "vds >= vgs - vth",
    missing: [],
    warnings: [],
    ...overrides,
  };
}

describe("operating-region presentation", () => {
  it("format strategies and localized strings", () => {
    expect(formatRegionSI(1.2, "V")).toBe("1.20 V");
    expect(formatRegionSI(0.0012, "A")).toBe("1.20 mA");
    expect(formatRegionSI(1.2e-6, "A")).toBe("1.20 µA");
    expect(formatRegionSI(0, "V")).toBe("0.00 V");
    expect(formatRegionSI(-1.5, "V")).toBe("−1.50 V");
    expect(formatRegionSI(1.2, "V", DEFAULT_OPERATING_REGION_STRINGS, { signed: true })).toBe("+1.20 V");
    expect(formatRegionSI(300, "K")).toBe("300.0 K");
    expect(formatRegionSI(undefined, "V")).toBe("no data");
    const ru = mergeOperatingRegionStrings(DEFAULT_OPERATING_REGION_STRINGS, {
      noData: "нет данных",
      decimalSeparator: ",",
      unitVolt: " В",
    });
    expect(formatRegionSI(1.2, "V", ru)).toBe("1,20 В");
    expect(mergeOperatingRegionStrings(DEFAULT_OPERATING_REGION_STRINGS, {
      codes: { mos: { "0": { name: "Отсечка", description: "Закрыт" } } },
    }).codes.mos["0"].name).toBe("Отсечка");
    // Unspecified codes stay intact.
    expect(mergeOperatingRegionStrings(DEFAULT_OPERATING_REGION_STRINGS, {
      codes: { mos: { "0": { name: "Отсечка", description: "Закрыт" } } },
    }).codes.mos["1"].name).toBe("Linear / triode");
  });

  it("uses family-specific semantic codes without raw simulator numbers", () => {
    expect(regionCodeForPoint(point({ region: "saturation" }))).toBe("2");
    expect(regionCodeForPoint(point({ region: "weakInversion" }))).toBe("3");
    expect(regionCodeForPoint(point({ region: "cutoff" }))).toBe("0");
    expect(regionCodeForPoint(point({ region: "breakdown" }))).toBe("4");
    expect(regionCodeForPoint(point({ region: "unknown" }))).toBe("?");
    const bjt = point({ polarity: "pnp", region: "forwardActive" });
    expect(regionCodeForPoint(bjt)).toBe("1");
    expect(regionCodeForPoint(point({ polarity: "npn", region: "reverseActive" }))).toBe("3");
    const info = regionCodeInfo(DEFAULT_OPERATING_REGION_STRINGS, bjt);
    expect(info.name).toBe("Forward active");
    const mosInfo = regionCodeInfo(DEFAULT_OPERATING_REGION_STRINGS, point({ region: "saturation" }));
    expect(mosInfo.name).toBe("Saturation");
    const unknownInfo = regionCodeInfo(DEFAULT_OPERATING_REGION_STRINGS, point({ region: "unknown" }));
    expect(unknownInfo.name).toBe("Unknown");
  });

  it("builds the card from supplied fields and renders it without pointer capture", () => {
    const p = point({ simulatorRegion: 7 });
    const model = regionCardModel(p);
    expect(model.code).toBe("2");
    expect(model.tone).toBe("gain");
    expect(model.marginText).toBe("+1.20 V");
    expect(model.channelLabel).toBe("saturation");
    expect(model.contacts).toHaveLength(3);
    expect(model.currents.map((c) => c.name)).toEqual(["id"]);
    expect(model.parameters.map((c) => c.name)).toContain("vdsat");
    const html = renderToStaticMarkup(
      <OperatingRegionCard
        point={p}
        namedNets={new Map([[2, "out"], [1, "in"], [0, "0"]])}
        theme="dark"
      />,
    );
    expect(html).toContain("data-operating-region-card=\"M1\"");
    expect(html).toContain("data-operating-region-code=\"2\"");
    expect(html).toContain("data-region-tone=\"gain\"");
    expect(html).toContain("role=\"tooltip\"");
    expect(html).toContain("pointer-events:none");
    expect(html).toContain("Saturation");
    expect(html).toContain("out");
    expect(html).toContain("1.20 mA");
    expect(html).toContain("400.0 mV");
    expect(html).toContain("+1.20 V");
    expect(html).toContain("model-derived / high");
    // Raw simulator region numbers are never shown in the UI.
    expect(html).not.toContain("simulatorRegion");
  });

  it("distinguishes a bipolar base from a MOS bulk and marks estimates", () => {
    const html = renderToStaticMarkup(<OperatingRegionCard point={point({
      polarity: "pnp", region: "forwardActive", source: "estimated", contacts: { B: { netId: 2, voltage: 1 } },
    })} />);
    expect(html).toContain("Base");
    expect(html).not.toContain("Bulk");
    expect(html).toContain("≈1");
  });

  it("shows breakdown warning, cutoff note and estimates", () => {
    const breakdown = renderToStaticMarkup(<OperatingRegionCard point={point({ region: "breakdown", polarity: "npn" })} />);
    expect(breakdown).toContain("data-region-tone=\"breakdown\"");
    expect(breakdown).toContain("Confirmed breakdown");
    expect(breakdown).toContain("⚠");
    const estimated = renderToStaticMarkup(<OperatingRegionCard point={point({
      region: "cutoff", source: "estimated", confidence: "low",
    })} />);
    expect(estimated).toContain("data-region-tone=\"unknown\"");
    expect(estimated).toContain("Estimated from model parameters");
    expect(estimated).not.toContain("data-region-tone=\"cutoff\"");
    const confirmed = renderToStaticMarkup(<OperatingRegionCard point={point({
      region: "cutoff", source: "simulator", confidence: "high",
    })} />);
    expect(confirmed).toContain("data-region-tone=\"cutoff\"");
    expect(confirmed).toContain("Cutoff at this operating point");
    const unknown = renderToStaticMarkup(<OperatingRegionCard point={point({
      region: "unknown", missing: ["vth"], warnings: ["boundary"], reason: "",
    })} />);
    expect(unknown).toContain("data-operating-region-code=\"?\"");
    expect(unknown).toContain("vth");
    expect(unknown).toContain("boundary");
    expect(unknown).toContain("Unknown");
  });

  it("renders family-specific legend rows, counts, notice and color-only label", () => {
    const mosPoints = [point(), point({ deviceKey: "M2", path: "M2", region: "cutoff", source: "simulator", confidence: "high" }), point({ deviceKey: "M3", path: "M3", region: "unknown" })];
    const html = renderToStaticMarkup(
      <OperatingRegionLegend
        points={mosPoints}
        keys={["M1", "M2", "M3"]}
        scope={scope}
        showCodes
        color
      />,
    );
    expect(html).toContain("data-region-legend=\"true\"");
    expect(html).toContain("Operating regions");
    expect(html).toContain("data-region-family=\"mos\"");
    expect(html).not.toContain("data-region-family=\"bjt\"");
    expect(html).toContain("Classified: 2");
    expect(html).toContain("Unknown: 1");
    expect(html).toContain("Cutoff: 1");
    expect(html).toContain("Linear / triode");
    expect(html).toContain("Weak inversion");
    const bjtHtml = renderToStaticMarkup(
      <OperatingRegionLegend
        points={[point({ polarity: "npn", region: "reverseActive", deviceKey: "Q1", path: "Q1" })]}
        keys={["Q1"]}
        scope={scope}
        showCodes={false}
        color
        strings={{ colorOnlyLabel: "Только цвет" }}
      />,
    );
    expect(bjtHtml).toContain("data-region-family=\"bjt\"");
    expect(bjtHtml).not.toContain("data-region-family=\"mos\"");
    expect(bjtHtml).toContain("Только цвет");
    expect(bjtHtml).not.toContain(">0<");
    const empty = renderToStaticMarkup(
      <OperatingRegionLegend
        points={[]}
        keys={[]}
        scope={scope}
        showCodes
        color={false}
        notice="No fresh operating point data."
      />,
    );
    expect(empty).toContain("No fresh operating point data.");
    expect(empty).not.toContain("data-region-family");
  });

  it("matches exact scope and clamps card inside viewport", () => {
    const points = [point(), point({ scope: "other", deviceKey: "M2", path: "M2" })];
    const matched = matchRegionPoints(points, scope, ["M1", "M2", "M3"]);
    expect([...matched.keys()]).toEqual(["M1"]);
    expect(matchRegionPoints(points, "other", ["M1", "M2"]).get("M2")).toBeTruthy();
    expect(matchRegionPoints(points, undefined, ["M1"]).size).toBe(0);
    expect(clampRegionCardPosition({ x: 10, y: 10 }, { width: 800, height: 600 })).toEqual({ left: 24, top: 8 });
    expect(clampRegionCardPosition({ x: 790, y: 590 }, { width: 800, height: 600 }, { width: 300, height: 200 }))
      .toEqual({ left: 492, top: 392 });
  });
});
