import type { CSSProperties } from "react";
import {
  instancePoint,
  operatingRegionColor,
  operatingRegionFamily,
  operatingRegionTone,
  regionCodes,
  type DeviceOperatingPoint,
  type OperatingRegionFamily,
  type OperatingRegionTone,
} from "netlistdraw";

/**
 * Operating-region presentation for the interactive canvas.
 *
 * All state (region, code, contacts, differences, parameters, confidence)
 * comes from the host-supplied DeviceOperatingPoint; this module only formats
 * and lays out. It never reclassifies a transistor or invents a value.
 */

export type RegionCode = "0" | "1" | "2" | "3" | "4" | "?";

export interface RegionCodeInfo {
  name: string;
  description: string;
}

export interface OperatingRegionStrings {
  legendTitle: string;
  families: Record<OperatingRegionFamily, string>;
  codes: Record<OperatingRegionFamily, Record<string, RegionCodeInfo>>;
  classified: string;
  unknownCount: string;
  cutoffCount: string;
  cardTitle: string;
  key: string;
  path: string;
  type: string;
  model: string;
  code: string;
  meaning: string;
  source: string;
  confidence: string;
  contacts: string;
  differences: string;
  parameters: string;
  currents: string;
  criterion: string;
  margin: string;
  channel: string;
  missing: string;
  warnings: string;
  noData: string;
  noContacts: string;
  unknownReason: string;
  sourceLabels: Record<string, string>;
  confidenceLabels: Record<string, string>;
  channelLabels: Record<string, string>;
  cutoffNote: string;
  breakdownWarning: string;
  estimatedNote: string;
  noDataNotice: string;
  colorOnlyLabel: string;
  unitVolt: string;
  unitAmp: string;
  unitSiemens: string;
  unitKelvin: string;
  decimalSeparator: string;
  contactNames: Record<string, string>;
  paramNames: Record<string, string>;
}

const EN_CODES: OperatingRegionStrings["codes"] = {
  mos: {
    "0": { name: "Cutoff", description: "Channel practically does not conduct at the current bias." },
    "1": { name: "Linear / triode", description: "Channel is in the linear (ohmic) region." },
    "2": { name: "Saturation", description: "Channel is in saturation; usually desired for amplification." },
    "3": { name: "Weak inversion", description: "Subthreshold operation confirmed by the model data." },
    "4": { name: "Breakdown", description: "Confirmed breakdown sign from a supported model." },
    "?": { name: "Unknown", description: "Insufficient data, boundary, conflict or unsupported model." },
  },
  bjt: {
    "0": { name: "Cutoff", description: "Neither junction is significantly forward biased." },
    "1": { name: "Forward active", description: "Base-emitter forward, base-collector reverse biased." },
    "2": { name: "Saturation", description: "Both junctions are forward biased." },
    "3": { name: "Reverse active", description: "Base-collector forward, base-emitter reverse biased." },
    "4": { name: "Breakdown", description: "Confirmed breakdown sign from a supported model." },
    "?": { name: "Unknown", description: "Insufficient data, boundary, conflict or unsupported model." },
  },
};

export const DEFAULT_OPERATING_REGION_STRINGS: OperatingRegionStrings = {
  legendTitle: "Operating regions",
  families: { mos: "MOSFET", bjt: "BJT" },
  codes: EN_CODES,
  classified: "Classified: {{count}}",
  unknownCount: "Unknown: {{count}}",
  cutoffCount: "Cutoff: {{count}}",
  cardTitle: "Operating point",
  key: "Device",
  path: "Path",
  type: "Type",
  model: "Model",
  code: "Region",
  meaning: "Meaning",
  source: "Source / confidence",
  confidence: "Confidence",
  contacts: "Contacts",
  differences: "Terminal differences",
  parameters: "Parameters",
  currents: "Currents",
  criterion: "Decision criterion",
  margin: "Saturation margin",
  channel: "VDS channel",
  missing: "Missing data",
  warnings: "Warnings",
  noData: "no data",
  noContacts: "No contact data.",
  unknownReason: "Reason",
  sourceLabels: {
    simulator: "simulator",
    "model-derived": "model-derived",
    estimated: "estimated",
    unknown: "unknown",
  },
  confidenceLabels: { high: "high", medium: "medium", low: "low", none: "none" },
  channelLabels: { linear: "linear", saturation: "saturation", boundary: "boundary" },
  cutoffNote: "Cutoff at this operating point. Check the bias if conduction was expected.",
  breakdownWarning: "Confirmed breakdown sign. Check the voltage limits of the device.",
  estimatedNote: "Estimated from model parameters; treat with caution.",
  noDataNotice: "No fresh operating point data. Run DC Operating Point to show regions.",
  colorOnlyLabel: "Operating-region color outline; open the device card for the exact code.",
  unitVolt: " V",
  unitAmp: " A",
  unitSiemens: " S",
  unitKelvin: " K",
  decimalSeparator: ".",
  contactNames: { D: "Drain", G: "Gate", S: "Source", B: "Bulk", C: "Collector", E: "Emitter" },
  paramNames: {
    id: "Drain current",
    ic: "Collector current",
    ib: "Base current",
    von: "VON",
    vdsat: "VDSAT",
    gm: "gm",
    gds: "gds",
    gpi: "gpi",
    gmu: "gmu",
    vbe: "VBE (internal)",
    vbc: "VBC (internal)",
    temperatureK: "Temperature",
  },
};

/** Shallow override for top-level keys and two-level maps. */
export function mergeOperatingRegionStrings(
  base: OperatingRegionStrings = DEFAULT_OPERATING_REGION_STRINGS,
  override?: Partial<OperatingRegionStrings>,
): OperatingRegionStrings {
  if (!override) return base;
  const out: OperatingRegionStrings = { ...base };
  for (const key of Object.keys(override) as Array<keyof OperatingRegionStrings>) {
    const value = override[key];
    if (value === undefined) continue;
    if (key === "codes" && value && typeof value === "object") {
      const codes = value as Partial<OperatingRegionStrings["codes"]>;
      out.codes = {
        mos: { ...base.codes.mos, ...(codes.mos ?? {}) },
        bjt: { ...base.codes.bjt, ...(codes.bjt ?? {}) },
      };
    } else {
      (out as unknown as Record<string, unknown>)[key] =
        typeof value === "object" && value !== null && !Array.isArray(value)
          ? { ...(base[key] as object), ...value }
          : value;
    }
  }
  return out;
}

export function regionCodeForPoint(point: Pick<DeviceOperatingPoint, "region" | "polarity" | "boundary">): RegionCode {
  const code = regionCodes[point.region as keyof typeof regionCodes];
  if (code === undefined) return "?";
  return String(code) as RegionCode;
}

export function regionFamilyOf(point: Pick<DeviceOperatingPoint, "polarity">): OperatingRegionFamily {
  return operatingRegionFamily(point.polarity);
}

export function regionCodeInfo(
  strings: OperatingRegionStrings,
  point: Pick<DeviceOperatingPoint, "region" | "polarity" | "boundary">,
): RegionCodeInfo {
  const family = regionFamilyOf(point);
  const code = regionCodeForPoint(point);
  return strings.codes[family][code] ?? strings.codes[family]["?"];
}

export function templateReplace(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) =>
    key in vars ? String(vars[key]) : match);
}

/** Automatic SI prefix with restrained precision, e.g. 1.2 V -> "1.20 V". */
export function formatRegionSI(
  value: number | undefined,
  unit: "V" | "A" | "S" | "K" | "",
  strings: OperatingRegionStrings = DEFAULT_OPERATING_REGION_STRINGS,
  opts: { signed?: boolean } = {},
): string {
  if (value === undefined || !Number.isFinite(value)) return strings.noData;
  const unitText = unit === "V" ? strings.unitVolt : unit === "A" ? strings.unitAmp
    : unit === "S" ? strings.unitSiemens : unit === "K" ? strings.unitKelvin : unit;
  const sep = strings.decimalSeparator;
  const abs = Math.abs(value);
  const sign = value < 0 ? "−" : opts.signed && value > 0 ? "+" : "";
  if (abs === 0) return `${sign}0${sep}00${unitText}`;
  if (unit === "K") return `${sign}${value.toFixed(1).replace(".", sep)}${unitText}`;
  const prefixes: Array<{ factor: number; prefix: string }> = [
    { factor: 1e9, prefix: "G" }, { factor: 1e6, prefix: "M" }, { factor: 1e3, prefix: "k" },
    { factor: 1, prefix: "" }, { factor: 1e-3, prefix: "m" }, { factor: 1e-6, prefix: "µ" },
    { factor: 1e-9, prefix: "n" }, { factor: 1e-12, prefix: "p" },
  ];
  let chosen = prefixes[prefixes.length - 1];
  for (const entry of prefixes) {
    if (abs >= entry.factor * 0.9995) { chosen = entry; break; }
  }
  const scaled = abs / chosen.factor;
  const decimals = scaled >= 100 ? 1 : 2;
  const text = scaled.toFixed(decimals);
  // Keep two significant decimals for small values without trailing noise.
  const unitSuffix = chosen.prefix ? ` ${chosen.prefix}${unitText.trim()}` : unitText;
  return `${sign}${text.replace(".", sep)}${unitSuffix}`;
}

export function formatRegionVoltage(value: number | undefined,
  strings: OperatingRegionStrings = DEFAULT_OPERATING_REGION_STRINGS): string {
  return formatRegionSI(value, "V", strings);
}

const PARAMETER_UNITS: Record<string, "V" | "A" | "S" | "K" | ""> = {
  id: "A", ic: "A", ib: "A",
  gm: "S", gds: "S", gpi: "S", gmu: "S",
  von: "V", vdsat: "V", vbe: "V", vbc: "V",
  temperatureK: "K",
};

/** Ordered card sections; every value comes from the supplied point. */
export function regionCardModel(
  point: DeviceOperatingPoint,
  strings: OperatingRegionStrings = DEFAULT_OPERATING_REGION_STRINGS,
) {
  const family = regionFamilyOf(point);
  const info = regionCodeInfo(strings, point);
  const contacts = Object.entries(point.contacts).map(([name, contact]) => ({
    name,
    label: strings.contactNames[name] ?? name,
    netId: contact.netId,
    voltage: contact.voltage,
  }));
  const differences = Object.entries(point.differences).map(([name, value]) => ({
    name,
    text: formatRegionSI(value, "V", strings, { signed: false }),
  }));
  const parameterKeys = Object.keys(point.parameters);
  const currentNames = new Set(["id", "ic", "ib"]);
  const currents = parameterKeys.filter((name) => currentNames.has(name)).map((name) => ({
    name,
    label: strings.paramNames[name] ?? name,
    text: formatRegionSI(point.parameters[name], PARAMETER_UNITS[name] ?? "A", strings),
  }));
  const parameters = parameterKeys.filter((name) => !currentNames.has(name)).map((name) => ({
    name,
    label: strings.paramNames[name] ?? name,
    text: formatRegionSI(point.parameters[name], PARAMETER_UNITS[name] ?? "", strings),
  }));
  return {
    family,
    info,
    code: regionCodeForPoint(point),
    tone: operatingRegionTone(point),
    supertype: point.polarity.toUpperCase(),
    sourceLabel: strings.sourceLabels[point.source] ?? point.source,
    confidenceLabel: strings.confidenceLabels[point.confidence] ?? point.confidence,
    channelLabel: point.channel ? strings.channelLabels[point.channel] ?? point.channel : undefined,
    marginText: typeof point.saturationMargin === "number"
      ? formatRegionSI(point.saturationMargin, "V", strings, { signed: true })
      : undefined,
    contacts,
    differences,
    currents,
    parameters,
  };
}

export interface RegionInspectProps {
  point: DeviceOperatingPoint;
  strings?: Partial<OperatingRegionStrings>;
  namedNets?: Map<number, string>;
  slot?: string | number;
  theme?: "light" | "dark";
}

/** Compact DOM card shown inside the viewport; pointer-events are disabled. */
export function OperatingRegionCard({
  point,
  strings: override,
  namedNets,
  slot = 0,
  theme = "dark",
}: RegionInspectProps) {
  const strings = mergeOperatingRegionStrings(DEFAULT_OPERATING_REGION_STRINGS, override);
  const model = regionCardModel(point, strings);
  const color = operatingRegionColor(point, theme);
  const rowStyle: CSSProperties = { display: "flex", justifyContent: "space-between", gap: 10 };
  const sectionStyle: CSSProperties = {
    marginTop: 6, paddingTop: 5, borderTop: "1px solid var(--l2, rgba(127,127,127,0.25))",
  };
  return (
    <div
      className="nd-region-card"
      role="tooltip"
      data-operating-region-card={point.deviceKey}
      data-operating-region-code={model.code}
      data-region-tone={model.tone}
      data-region-shift={slot}
      style={{
        position: "relative",
        zIndex: 6,
        maxWidth: "min(340px, calc(100vw - 16px))",
        maxHeight: "min(420px, 70vh)",
        overflow: "auto",
        pointerEvents: "none",
        padding: "8px 10px",
        borderRadius: 6,
        background: "var(--card, #1e2430)",
        color: "var(--ink, #e8edf5)",
        border: "1px solid var(--l2, rgba(127,127,127,0.35))",
        boxShadow: "0 4px 16px rgba(0,0,0,0.35)",
        fontSize: 11,
        lineHeight: 1.4,
        overflowWrap: "anywhere",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
        <span style={{
          display: "inline-flex", alignItems: "center", justifyContent: "center",
          minWidth: 18, height: 16, padding: "0 3px", borderRadius: 5,
          border: `1px solid ${color}`, color, fontWeight: 700,
        }}>{model.code}</span>
        <strong>{point.deviceKey}</strong>
        <span style={{ color }}>{model.supertype} · {model.info.name}</span>
      </div>
      <div style={rowStyle}><span>{strings.key}</span><span>{point.deviceKey}</span></div>
      <div style={rowStyle}><span>{strings.path}</span><code>{point.path}</code></div>
      <div style={rowStyle}><span>{strings.type}</span><span>{model.supertype}</span></div>
      <div style={rowStyle}><span>{strings.model}</span><code>{point.model}</code></div>
      <div style={rowStyle}><span>{strings.code}</span><span>{model.code} — {model.info.name}</span></div>
      <div style={{ marginTop: 2, color: "var(--ink2, inherit)" }}>{model.info.description}</div>
      <div style={rowStyle}><span>{strings.source}</span><span>{model.sourceLabel} / {model.confidenceLabel}</span></div>
      {model.channelLabel && (
        <div style={rowStyle}><span>{strings.channel}</span><span>{model.channelLabel}</span></div>
      )}
      {model.marginText && (
        <div style={rowStyle}><span>{strings.margin}</span><span>Δsat = {model.marginText}</span></div>
      )}
      {model.tone === "cutoff" && (
        <div style={{ marginTop: 4, color: "var(--warn, #f59e0b)" }}>{strings.cutoffNote}</div>
      )}
      {model.tone === "breakdown" && (
        <div style={{ marginTop: 4, color }}>⚠ {strings.breakdownWarning}</div>
      )}
      {(point.source === "estimated" || point.confidence === "medium" || point.confidence === "low") && (
        <div style={{ marginTop: 4, color: "var(--ink3, inherit)" }}>{strings.estimatedNote}</div>
      )}
      <div style={sectionStyle}>
        <strong>{strings.contacts}</strong>
        {model.contacts.length === 0 ? <div>{strings.noContacts}</div> : model.contacts.map((contact) => (
          <div key={contact.name} style={rowStyle}>
            <span>{contact.name} · {contact.label}{namedNets?.get(contact.netId) ? ` (${namedNets.get(contact.netId)})` : ` (net ${contact.netId})`}</span>
            <span>{formatRegionVoltage(contact.voltage, strings)}</span>
          </div>
        ))}
      </div>
      <div style={sectionStyle}>
        <strong>{strings.differences}</strong>
        {model.differences.length === 0 ? <div>{strings.noData}</div> : model.differences.map((d) => (
          <div key={d.name} style={rowStyle}><span>{d.name}</span><span>{d.text}</span></div>
        ))}
      </div>
      <div style={sectionStyle}>
        <strong>{strings.currents}</strong>
        {model.currents.length === 0 ? <div>{strings.noData}</div> : model.currents.map((c) => (
          <div key={c.name} style={rowStyle}><span>{c.name} · {c.label}</span><span>{c.text}</span></div>
        ))}
      </div>
      <div style={sectionStyle}>
        <strong>{strings.parameters}</strong>
        {model.parameters.length === 0 ? <div>{strings.noData}</div> : model.parameters.map((p) => (
          <div key={p.name} style={rowStyle}><span>{p.name} · {p.label}</span><span>{p.text}</span></div>
        ))}
      </div>
      <div style={sectionStyle}>
        <strong>{strings.criterion}</strong>
        <div>{point.reason || strings.unknownReason}</div>
        {point.missing.length > 0 && (
          <div style={{ marginTop: 3 }}>{strings.missing}: {point.missing.join(", ")}</div>
        )}
        {point.warnings.length > 0 && (
          <div style={{ marginTop: 3 }}>{strings.warnings}: {point.warnings.join("; ")}</div>
        )}
      </div>
    </div>
  );
}

export interface RegionLegendProps {
  points: readonly DeviceOperatingPoint[];
  keys: readonly string[];
  scope?: string;
  showCodes: boolean;
  color: boolean;
  theme?: "light" | "dark";
  strings?: Partial<OperatingRegionStrings>;
  notice?: string | null;
}

/** Family-specific legend with present families and real counts. */
export function OperatingRegionLegend({
  points,
  keys,
  scope,
  showCodes,
  color,
  theme = "dark",
  strings: override,
  notice,
}: RegionLegendProps) {
  const strings = mergeOperatingRegionStrings(DEFAULT_OPERATING_REGION_STRINGS, override);
  const matched: DeviceOperatingPoint[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    const point = scope !== undefined
      ? instancePoint(points, scope, key)
      : points.find((p) => p.deviceKey === key);
    if (!point || seen.has(key)) continue;
    seen.add(key);
    matched.push(point);
  }
  if (!matched.length && !notice) return null;
  const families = new Set(matched.map(regionFamilyOf));
  const classified = matched.filter((p) => regionCodeForPoint(p) !== "?").length;
  const unknown = matched.length - classified;
  const cutoff = matched.filter((p) => p.region === "cutoff").length;
  const palette = {
    cutoff: operatingRegionColor({ region: "cutoff", polarity: "nmos", source: "model-derived", confidence: "high" }, theme),
    breakdown: operatingRegionColor({ region: "breakdown", polarity: "nmos", source: "model-derived", confidence: "high" }, theme),
    gain: operatingRegionColor({ region: "saturation", polarity: "nmos", source: "model-derived", confidence: "high" }, theme),
    linear: operatingRegionColor({ region: "linear", polarity: "nmos", source: "model-derived", confidence: "high" }, theme),
    weak: operatingRegionColor({ region: "weakInversion", polarity: "nmos", source: "model-derived", confidence: "high" }, theme),
    reverse: operatingRegionColor({ region: "reverseActive", polarity: "npn", source: "estimated", confidence: "medium" }, theme),
    unknown: operatingRegionColor({ region: "unknown", polarity: "nmos", source: "unknown", confidence: "none" }, theme),
  };
  const rowTone = (family: OperatingRegionFamily, code: string): OperatingRegionTone => {
    if (code === "0") return "cutoff";
    if (code === "4") return "breakdown";
    if (code === "?") return "unknown";
    if (family === "mos") return code === "1" ? "linear" : code === "2" ? "gain" : "weak";
    return code === "1" ? "gain" : code === "2" ? "linear" : "reverse";
  };
  return (
    <details
      className="nd-region-legend"
      open
      data-region-legend="true"
      style={{
        position: "absolute", top: 42, left: 6, zIndex: 4, maxWidth: "min(360px, calc(100% - 12px))",
        maxHeight: "55%", overflow: "auto", padding: "4px 7px", borderRadius: 6,
        background: "var(--card, #1e2430)", color: "var(--ink, #e8edf5)",
        border: "1px solid var(--l2, rgba(127,127,127,0.35))", fontSize: 10, lineHeight: 1.35,
      }}
    >
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>{strings.legendTitle}</summary>
      {notice && <div role="status" style={{ marginTop: 3, color: "var(--warn, #f59e0b)" }}>{notice}</div>}
      {matched.length === 0 ? null : (
        <>
          <div style={{ marginTop: 3, color: "var(--ink3, inherit)" }}>
            {templateReplace(strings.classified, { count: classified })} ·{" "}
            {templateReplace(strings.unknownCount, { count: unknown })} ·{" "}
            {templateReplace(strings.cutoffCount, { count: cutoff })}
          </div>
          {(["mos", "bjt"] as const).filter((f) => families.has(f)).map((family) => (
            <div key={family} style={{ marginTop: 4 }} data-region-family={family}>
              <strong>{strings.families[family]}</strong>
              {(["0", "1", "2", "3", "4", "?"] as const).map((code) => {
                const info = strings.codes[family][code];
                const tone = rowTone(family, code);
                return (
                  <div key={code} style={{ display: "flex", gap: 5, alignItems: "baseline" }}>
                    {color && (
                      <span aria-hidden="true" style={{
                        flex: "0 0 auto", width: 8, height: 8, borderRadius: 2,
                        border: `1px solid ${palette[tone]}`, background: palette[tone],
                      }} />
                    )}
                    {showCodes && <code style={{ minWidth: 10 }}>{code}</code>}
                    <span><strong>{info.name}</strong> — {info.description}</span>
                  </div>
                );
              })}
            </div>
          ))}
          {!showCodes && color && (
            <div style={{ marginTop: 3, color: "var(--ink3, inherit)" }}>{strings.colorOnlyLabel}</div>
          )}
        </>
      )}
    </details>
  );
}

/** Badge placement helper shared by the canvas; returns matched point per key. */
export function matchRegionPoints(
  points: readonly DeviceOperatingPoint[] | undefined,
  scope: string | undefined,
  keys: readonly string[],
): Map<string, DeviceOperatingPoint> {
  const out = new Map<string, DeviceOperatingPoint>();
  if (!points?.length || scope === undefined) return out;
  for (const key of keys) {
    const point = instancePoint(points, scope, key);
    if (point) out.set(key, point);
  }
  return out;
}

/** Screen position for the card near a device, clamped inside the host viewport. */
export function clampRegionCardPosition(
  anchor: { x: number; y: number },
  viewport: { width: number; height: number },
  card: { width?: number; height?: number } = {},
): { left: number; top: number } {
  const width = card.width ?? 320;
  const height = card.height ?? 260;
  const left = Math.min(Math.max(8, anchor.x + 14), Math.max(8, viewport.width - width - 8));
  const top = Math.min(Math.max(8, anchor.y - 20), Math.max(8, viewport.height - height - 8));
  return { left, top };
}
