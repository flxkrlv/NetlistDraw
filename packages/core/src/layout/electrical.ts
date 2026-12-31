/**
 * electrical.ts — precomputed electrical hints for placement and overlays.
 *
 * NetlistDraw never solves a circuit and never reads simulator files. The host
 * (CLI, standalone GUI or MMO-CHIP-A) passes already simulated node voltages
 * through the public `ElectricalLayoutHints` API. This module resolves them
 * deterministically against the circuit's own net names.
 */

import type { AnalogDevice } from "../model/types";
import type { DeviceOrientationLike } from "./engine";
import { railKind, type RailNames } from "./topology";

export type ElectricalInfluence = "low" | "balanced" | "high";
export type RowLimitMode = "soft" | "strict";
/** Supply-oriented placement policy. `undefined` keeps the legacy path. */
export type LayoutShape = "analog" | "compact" | "wide";

export type SupplyRailRole = "top" | "bottom" | "reference";
export type SupplyProvenanceKind = "explicit" | "name" | "topology" | "op" | "structure";

export interface SupplyProvenanceEntry {
  kind: SupplyProvenanceKind;
  confidence: number;
  detail?: string;
}

export interface SupplyRailDiagnostic {
  netId: number;
  name: string;
  role: SupplyRailRole;
  provenance: SupplyProvenanceEntry[];
  connections: number;
}

export interface SupplyDomainDiagnostic {
  id: string;
  topRails: number[];
  bottomRails: number[];
  referenceRails: number[];
  devices: string[];
  provenance: Record<string, SupplyProvenanceEntry>;
}

export interface PlacementRelationDiagnostic {
  kind: "local-orientation" | "branch-order" | "group-order" | "rail-boundary";
  devices: string[];
  nets: number[];
  domain?: string;
  expected: string;
  confidence: number;
  source: "op" | "structure" | "topology" | "rail";
  accepted: boolean;
  satisfied?: boolean;
  reason?: string;
}

export interface PlacementCostBreakdown {
  structuralPenalty: number;
  voltagePenalty: number;
  crossings: number;
  wireLength: number;
  bends: number;
  signalDirection: number;
  heightPreference: number;
  excessWhitespace: number;
  softRowExcess: number;
  total: number;
}

export interface PlacementCandidateDiagnostic {
  /** Weighted pre-route proxy; compare against cost after routing. */
  preCost?: PlacementCostBreakdown;
  contacts?: number;
  id: string;
  targetRows: number;
  actualRows: number;
  width: number;
  height: number;
  accepted: boolean;
  reason?: string;
  cost?: PlacementCostBreakdown;
  routed: boolean;
  /** Normalized geometry signature (translation/empty-margin free). */
  geometrySignature?: string;
}

export interface PlacementRequestDiagnostic {
  requestedRows?: number;
  mode?: RowLimitMode;
  /** True when the requested limit/constraint is binding on the baseline. */
  binding: boolean;
  /** True when a fresh search (rather than baseline passthrough) ran. */
  searchAttempted: boolean;
  /** True when selected geometry differs from the unbounded baseline. */
  geometryChanged: boolean;
  satisfied: boolean;
}

export interface PlacementSearchDiagnostic {
  shape: LayoutShape | "legacy";
  requestedShape?: LayoutShape;
  backendRequested: "auto" | "semantic" | "elk";
  backendSelected: "semantic" | "elk" | "grid";
  backendFallbackReason?: string;
  naturalHeight: number;
  baselineRows: number;
  selectedHeight?: number;
  logicalRows: number;
  candidateCount: number;
  routedFinalists: number;
  selectedCandidate?: string;
  dominanceFiltered: number;
  cost?: PlacementCostBreakdown;
  request: PlacementRequestDiagnostic;
  candidates: PlacementCandidateDiagnostic[];
  supplyRails: SupplyRailDiagnostic[];
  supplyDomains: SupplyDomainDiagnostic[];
  supplyConflicts: string[];
  railMode: string;
  railModeEffective: Record<string, string>;
  /** Per-net explanation of the rail mode decision (auto vs explicit). */
  railReasons?: Record<string, string>;
  opRelations: {
    accepted: number;
    rejected: number;
    violations: number;
    /** Per-relation evidence/acceptance/reason for diagnostics and tests. */
    details?: Array<{
      kind: string;
      devices: string[];
      nets: number[];
      domain?: string;
      expected: string;
      confidence: number;
      accepted: boolean;
      satisfied: boolean;
      reason?: string;
    }>;
  };
  lockedRowsVerified?: boolean;
  /** Target heights evaluated by the free/limited search (includes > natural). */
  targetRowsSearched?: number[];
  /** Distinct normalized geometries produced by the search. */
  distinctGeometries?: number;
  /** True when at least one searched target height exceeded naturalRows. */
  searchedAboveNatural?: boolean;
  /** Deterministic refinement outcome for the selected geometry. */
  refinement?: {
    beforeCost: number;
    afterCost: number;
    beforeWireLength?: number;
    afterWireLength?: number;
    beforeCrossings?: number;
    afterCrossings?: number;
    acceptedMoves: number;
    triedMoves: number;
    swapMoves: number;
  };
  /** Per-candidate Soft guard decisions (before dominance/selection). */
  softGuard?: Array<{
    id: string;
    targetRows: number;
    actualRows: number;
    decision: "accepted" | "rejected" | "baseline";
    reason?: string;
  }>;
  strictFailureReason?: string;
  /** Machine-readable Strict failure class. */
  strictFailureKind?: "proven-conflict" | "search-exhausted" | "missing-locked-coords" | "unsupported-backend";
  timings: {
    analysisMs: number;
    candidatesMs: number;
    routingMs: number;
    totalMs: number;
  };
}

export interface ElectricalNodeHint {
  /** DC node voltage in volts. */
  voltage: number;
  /** Heuristic placement confidence in [0, 1]. Defaults to 1. */
  confidence?: number;
  /** Free-form diagnostics from the producer, preserved for the report. */
  warnings?: string[];
}

export interface ElectricalLayoutHints {
  nodes: Record<string, ElectricalNodeHint>;
  influence?: ElectricalInfluence;
  referenceVoltage?: number;
  supplyVoltage?: number;
  /**
   * Optional explicit net aliases: simulator/testbench node name → circuit
   * net name. Matching remains exact (case-insensitive) — never substring.
   */
  aliases?: Record<string, string | string[]>;
}

export interface VerticalPlacementOptions {
  /** Maximum number of device rows between the supply rails. */
  maxRows?: number;
  /** `soft` allows documented exceptions; `strict` must satisfy the limit. */
  mode?: RowLimitMode;
}

export interface IgnoredElectricalHint {
  name: string;
  reason: string;
}

export interface ResolvedNodeHint {
  netId: number;
  name: string;
  voltage: number;
  confidence: number;
  warnings: string[];
}

export interface ResolvedElectricalHints {
  influence: ElectricalInfluence;
  referenceVoltage?: number;
  supplyVoltage?: number;
  /** Usable hints by circuit net id. */
  nodes: Map<number, ResolvedNodeHint>;
  mappedNets: number;
  totalNets: number;
  usableHints: number;
  ignoredHints: number;
  ignored: IgnoredElectricalHint[];
  warnings: string[];
  confidenceWarnings: string[];
  /** True when at least one hint resolved to a circuit net. */
  active: boolean;
}

/** Absolute and relative deadband below which a voltage difference is noise. */
const ABS_DEADBAND = 1e-4;
const REL_DEADBAND = 1e-4;
const SAME_VOLTAGE_REL = 1e-9;

/** Canonical exact net key: strips simulator vector suffixes, unescapes,
 * trims and folds case. No prefix/substring matching is performed. */
export function canonicalNetKey(name: string): string {
  let s = String(name ?? "").trim();
  for (let i = 0; i < 3; i++) {
    const wrapped = /^[vi]\s*\(\s*(.*?)\s*\)$/i.exec(s) ?? /^\(\s*(.*?)\s*\)$/.exec(s);
    if (!wrapped) break;
    s = wrapped[1].trim();
  }
  // SPICE escaped identifiers: `\node\ name` / `net\:1` denote literal text.
  s = s.replace(/\\(.)/g, "$1");
  return s.trim().toLowerCase();
}

/** Minimum hint confidence required before a preset acts on a device or net.
 *  Low only trusts strong hints; high accepts weaker hints and carries more
 *  global placement weight. */
export function influenceConfidenceThreshold(influence: ElectricalInfluence): number {
  if (influence === "low") return 0.85;
  if (influence === "high") return 0.2;
  return 0.5;
}

/** Normalized potential relative to the reference/supply span. Returns
 *  `undefined` when the span is zero or too small for a meaningful ratio.
 *  Values outside 0..1 are preserved (negative/boosted rails are valid). */
export function relativeVoltage(
  voltage: number,
  referenceVoltage: number | undefined,
  supplyVoltage: number | undefined,
): number | undefined {
  if (!isFiniteNumber(voltage) || referenceVoltage === undefined || supplyVoltage === undefined) return undefined;
  const span = supplyVoltage - referenceVoltage;
  if (!isFiniteNumber(span) || Math.abs(span) <= electricalDeadband(referenceVoltage, supplyVoltage)) return undefined;
  return (voltage - referenceVoltage) / span;
}

/** Relative potential of a node sampled at `referenceVoltage` and
 *  `supplyVoltage`, falling back to the observed node min/max span when the
 *  host did not provide explicit rail voltages. */
export function nodeRelativePotential(
  voltage: number,
  resolved: ResolvedElectricalHints,
): number | undefined {
  let ref = resolved.referenceVoltage;
  let supply = resolved.supplyVoltage;
  if (ref === undefined || supply === undefined) {
    const values = [...resolved.nodes.values()].map(n => n.voltage).filter(isFiniteNumber);
    if (!values.length) return undefined;
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    if (ref === undefined) ref = lo;
    if (supply === undefined) supply = hi;
  }
  return relativeVoltage(voltage, ref, supply);
}

export function deviceHintApplies(
  hint: DeviceElectricalHint | undefined,
  influence: ElectricalInfluence,
): hint is DeviceElectricalHint {
  return !!hint && hint.decisive && hint.confidence >= influenceConfidenceThreshold(influence);
}

/** Supply/reference-like names that may acquire a suffix in extracted
 *  schematics (`VCC_1`, `GND_1`, `VDD:core`, ...). */
const HINTED_RAIL_NAME = /^(vdd|vcc|gnd|vss|vee)(?:[_:.\-].*)?$/i;

/** Classify a resolved rail from its DC operating point alone. The host's
 *  reference/supply span defines the ends; only hints passing the influence
 *  confidence threshold count. Returns undefined without a usable span. */
export function potentialRailKind(
  netId: number,
  resolved: ResolvedElectricalHints | undefined,
): "vcc" | "gnd" | undefined {
  if (!resolved?.active) return undefined;
  const hint = resolved.nodes.get(netId);
  if (!hint || hint.confidence < influenceConfidenceThreshold(resolved.influence)) return undefined;
  const potential = nodeRelativePotential(hint.voltage, resolved);
  if (potential === undefined) return undefined;
  if (potential <= 1e-3) return "gnd";
  if (potential >= 1 - 1e-3) return "vcc";
  return undefined;
}

/** Legacy rail-name classification, extended only while OP guidance is active
 *  (balanced/high) for supply-named nets whose voltage sits at a rail. */
export function hintedRailKind(
  name: string,
  netId: number,
  opts: RailNames,
  resolved?: ResolvedElectricalHints,
): "vcc" | "gnd" | undefined {
  const named = railKind(name, opts);
  if (named) return named;
  if (!resolved?.active || resolved.influence === "low") return undefined;
  if (!HINTED_RAIL_NAME.test(name.trim())) return undefined;
  return potentialRailKind(netId, resolved);
}

export function validateVerticalPlacement(options: VerticalPlacementOptions | undefined): void {
  if (options === undefined) return;
  if (options === null || typeof options !== "object") {
    throw new TypeError("verticalPlacement must be an object");
  }
  const { maxRows, mode } = options;
  if (maxRows !== undefined) {
    if (typeof maxRows !== "number" || !Number.isFinite(maxRows) || !Number.isInteger(maxRows) || maxRows < 1) {
      throw new RangeError("verticalPlacement.maxRows must be a positive integer");
    }
  }
  if (mode !== undefined && mode !== "soft" && mode !== "strict") {
    throw new RangeError('verticalPlacement.mode must be "soft" or "strict"');
  }
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function sameVoltage(a: number, b: number): boolean {
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= SAME_VOLTAGE_REL * scale;
}

/** Resolve hints against the circuit's own nets. Ambiguous, duplicate-conflict
 * and non-finite entries are ignored and reported with explicit reasons. */
export function resolveElectricalHints(
  hints: ElectricalLayoutHints | undefined,
  devices: AnalogDevice[],
  namedNets: Map<number, string>,
): ResolvedElectricalHints {
  const influence: ElectricalInfluence =
    hints?.influence === "low" || hints?.influence === "high" ? hints.influence : "balanced";
  const warnings: string[] = [];
  const ignored: IgnoredElectricalHint[] = [];
  const confidenceWarnings: string[] = [];
  const nodes = new Map<number, ResolvedNodeHint>();
  const totalNets = new Set<number>();
  for (const d of devices) for (const t of d.terminals) if (t.netId >= 0) totalNets.add(t.netId);

  if (!hints) {
    return {
      influence, referenceVoltage: undefined, supplyVoltage: undefined, nodes,
      mappedNets: 0, totalNets: totalNets.size, usableHints: 0, ignoredHints: 0,
      ignored, warnings, confidenceWarnings, active: false,
    };
  }
  if (hints.influence !== undefined && hints.influence !== "low" && hints.influence !== "balanced" && hints.influence !== "high") {
    warnings.push(`Unknown electrical influence "${String(hints.influence)}"; using "balanced".`);
  }
  if (hints.referenceVoltage !== undefined && !isFiniteNumber(hints.referenceVoltage)) {
    warnings.push("referenceVoltage is not finite and was ignored.");
  }
  if (hints.supplyVoltage !== undefined && !isFiniteNumber(hints.supplyVoltage)) {
    warnings.push("supplyVoltage is not finite and was ignored.");
  }
  const referenceVoltage = isFiniteNumber(hints.referenceVoltage) ? hints.referenceVoltage : undefined;
  const supplyVoltage = isFiniteNumber(hints.supplyVoltage) ? hints.supplyVoltage : undefined;
  if (referenceVoltage !== undefined && supplyVoltage !== undefined
    && Math.abs(supplyVoltage - referenceVoltage) <= ABS_DEADBAND) {
    warnings.push("supplyVoltage and referenceVoltage are nearly equal; normalized voltage is not scaled.");
  }

  // Circuit net index: canonical name → net ids. Duplicate canonical names
  // are ambiguous and never matched.
  const circuit = new Map<string, number[]>();
  for (const [id, name] of namedNets) {
    const key = canonicalNetKey(name);
    if (!key) continue;
    const list = circuit.get(key);
    if (list) { if (!list.includes(id)) list.push(id); }
    else circuit.set(key, [id]);
  }

  // Alias index: canonical source → canonical target.
  const aliasTargets = new Map<string, string[]>();
  for (const [from, to] of Object.entries(hints.aliases ?? {})) {
    const key = canonicalNetKey(from);
    if (!key) continue;
    const list = aliasTargets.get(key) ?? [];
    for (const raw of Array.isArray(to) ? to : [to]) {
      const target = canonicalNetKey(raw);
      if (target && !list.includes(target)) list.push(target);
    }
    aliasTargets.set(key, list);
  }

  const rawNodes = hints.nodes && typeof hints.nodes === "object" ? hints.nodes : {};
  const candidates = new Map<number, Array<{ name: string; voltage: number; confidence: number; warnings: string[] }>>();
  let usableHints = 0;
  let ignoredHints = 0;
  const ignore = (name: string, reason: string) => { ignoredHints++; ignored.push({ name, reason }); };
  const keys = Object.keys(rawNodes).sort((a, b) => a.localeCompare(b, "en"));

  for (const name of keys) {
    const raw = rawNodes[name];
    if (!raw || typeof raw !== "object") { ignore(name, "invalid hint entry"); continue; }
    const voltage = (raw as ElectricalNodeHint).voltage;
    if (!isFiniteNumber(voltage)) { ignore(name, "non-finite voltage"); continue; }
    const rawConfidence = (raw as ElectricalNodeHint).confidence;
    let confidence = rawConfidence === undefined ? 1 : rawConfidence;
    if (!isFiniteNumber(confidence)) { ignore(name, "non-finite confidence"); continue; }
    if (confidence < 0) confidence = 0;
    if (confidence > 1) confidence = 1;
    if (confidence <= 0) { ignore(name, "zero confidence"); continue; }
    const hintWarnings = Array.isArray((raw as ElectricalNodeHint).warnings)
      ? (raw as ElectricalNodeHint).warnings!.filter(w => typeof w === "string") : [];
    if (confidence < 0.5) confidenceWarnings.push(`${name}: low confidence ${confidence.toFixed(2)}`);
    for (const w of hintWarnings) confidenceWarnings.push(`${name}: ${w}`);

    const key = canonicalNetKey(name);
    if (!key) { ignore(name, "empty net name"); continue; }
    let targets: string[];
    const aliased = aliasTargets.get(key);
    if (aliased) {
      if (aliased.length !== 1) { ignore(name, "ambiguous alias target"); continue; }
      targets = aliased;
    } else {
      targets = [key];
    }
    const targetKey = targets[0];
    if (!circuit.has(targetKey)) {
      ignore(name, "no exact circuit net match");
      continue;
    }
    const ids = circuit.get(targetKey)!;
    if (ids.length !== 1) { ignore(name, "ambiguous circuit net name"); continue; }
    const netId = ids[0];
    const list = candidates.get(netId) ?? [];
    list.push({ name, voltage, confidence, warnings: hintWarnings });
    candidates.set(netId, list);
  }

  const mapped = new Set<number>();
  for (const [netId, list] of [...candidates.entries()].sort((a, b) => a[0] - b[0])) {
    const base = list[0];
    if (list.some(c => !sameVoltage(c.voltage, base.voltage))) {
      for (const c of list) ignore(c.name, "conflicting duplicate hints for one net");
      continue;
    }
    const confidence = Math.max(...list.map(c => c.confidence));
    const allWarnings = [...new Set(list.flatMap(c => c.warnings))];
    nodes.set(netId, {
      netId,
      name: namedNets.get(netId) ?? `net${netId}`,
      voltage: base.voltage,
      confidence,
      warnings: allWarnings,
    });
    mapped.add(netId);
    usableHints += list.length;
  }

  // Resolve lingering warnings for matched hints only.
  const allValues = [...nodes.values()];
  if (allValues.length > 1 && allValues.every(n => sameVoltage(n.voltage, allValues[0].voltage))) {
    gatespanWarning(confidenceWarnings);
  }
  return {
    influence, referenceVoltage, supplyVoltage, nodes,
    mappedNets: mapped.size, totalNets: totalNets.size,
    usableHints, ignoredHints, ignored, warnings, confidenceWarnings,
    active: nodes.size > 0,
  };
}

function gatespanWarning(list: string[]) {
  list.push("all resolved nodes have the same potential (zero voltage span)");
}

/** Compare two node voltages outside the deterministic noise deadband. */
export function voltageOrder(a: number, b: number): -1 | 0 | 1 {
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  const gap = a - b;
  const band = ABS_DEADBAND + REL_DEADBAND * scale;
  if (Math.abs(gap) <= band) return 0;
  return gap > 0 ? 1 : -1;
}

export function electricalDeadband(a: number, b: number): number {
  return ABS_DEADBAND + REL_DEADBAND * Math.max(1, Math.abs(a), Math.abs(b));
}

/** Principal current-carrying terminals per device family. Gate/base/bulk
 * never participate in the vertical range estimate. */
export function principalTerminalNames(device: AnalogDevice): [string, string] | undefined {
  switch (device.kind) {
    case "mos":
    case "jfet_n":
    case "jfet_p":
      return ["D", "S"];
    case "bjt_npn":
    case "bjt_pnp":
      return ["C", "E"];
    case "resistor":
    case "capacitor":
    case "inductor":
    case "voltage_source":
    case "current_source":
      return ["PLUS", "MINUS"];
    case "diode":
    case "zener":
    case "schottky": {
      const names = new Set(device.terminals.map(t => t.name.toUpperCase()));
      if (names.has("A") || names.has("K")) return ["A", "K"];
      return ["PLUS", "MINUS"];
    }
    default:
      return undefined;
  }
}

export interface DeviceElectricalHint {
  key: string;
  kind: AnalogDevice["kind"];
  /** Preferred principal terminal on top (higher DC potential). */
  topTerminal: string;
  /** Preferred principal terminal on bottom. */
  bottomTerminal: string;
  topNetId: number;
  bottomNetId: number;
  topVoltage: number;
  bottomVoltage: number;
  vHigh: number;
  vLow: number;
  vCenter: number;
  voltageSpan: number;
  /** Minimum confidence of the two principal terminal hints. */
  confidence: number;
  /** True when the voltage difference exceeds the noise deadband. */
  decisive: boolean;
  /** Graphical rotation only — terminal names and nets are never changed. */
  orientation: DeviceOrientationLike;
  /** Ordering-only devices (passives) may use OP as a strong local hint. */
  passive: boolean;
}

function terminalNet(device: AnalogDevice, name: string): number | undefined {
  const term = device.terminals.find(t => t.name.toUpperCase() === name.toUpperCase());
  return term && term.netId >= 0 ? term.netId : undefined;
}

/** Extract the principal two-terminal DC state of a device from resolved hints. */
export function deviceElectricalHint(
  device: AnalogDevice,
  resolved: ResolvedElectricalHints | undefined,
): DeviceElectricalHint | undefined {
  if (!resolved?.active) return undefined;
  const pair = principalTerminalNames(device);
  if (!pair) return undefined;
  const first = device.terminals.find(t => t.name.toUpperCase() === pair[0].toUpperCase());
  const second = device.terminals.find(t => t.name.toUpperCase() === pair[1].toUpperCase());
  if (!first || !second) return undefined;
  const h1 = resolved.nodes.get(first.netId);
  const h2 = resolved.nodes.get(second.netId);
  if (!h1 || !h2) return undefined;
  const order = voltageOrder(h1.voltage, h2.voltage);
  const highIsFirst = order >= 0;
  const top = highIsFirst ? first : second;
  const bottom = highIsFirst ? second : first;
  const vHigh = Math.max(h1.voltage, h2.voltage);
  const vLow = Math.min(h1.voltage, h2.voltage);
  const defaultTop = device.terminals[0];
  const topIsDefault = defaultTop && defaultTop.name.toUpperCase() === top.name.toUpperCase();
  return {
    key: device.instanceName ?? device.id,
    kind: device.kind,
    topTerminal: top.name,
    bottomTerminal: bottom.name,
    topNetId: top.netId,
    bottomNetId: bottom.netId,
    topVoltage: highIsFirst ? h1.voltage : h2.voltage,
    bottomVoltage: highIsFirst ? h2.voltage : h1.voltage,
    vHigh,
    vLow,
    vCenter: (vHigh + vLow) / 2,
    voltageSpan: vHigh - vLow,
    confidence: Math.min(h1.confidence, h2.confidence),
    decisive: order !== 0,
    orientation: { rot: topIsDefault ? 0 : 180, flip: "none" },
    passive: device.kind === "resistor" || device.kind === "capacitor" || device.kind === "inductor",
  };
}

export interface LayoutDiagnostics {
  components?: import("./components").ComponentReport;
  strategy: string;
  operatingPoint: "off" | "valid" | "partial" | "unavailable";
  backend: "semantic" | "elk" | "grid";
  mappedNets: number;
  totalNets: number;
  usableHints: number;
  ignoredHints: number;
  ignored: IgnoredElectricalHint[];
  influence?: ElectricalInfluence;
  requestedRows?: number;
  actualRows: number;
  rowLimitMode?: RowLimitMode;
  rowLimitSatisfied: boolean;
  rowLimitApplied: boolean;
  rowViolations: number;
  opOrientations: number;
  opOrderingRelations: number;
  semanticGroups: number;
  semanticGroupsPreserved: number;
  placementMs: number;
  routingMs: number;
  warnings: string[];
  confidenceWarnings: string[];
  strictFailure?: boolean;
  /** Supply-oriented v2 placement metadata. Absent on legacy results. */
  layoutShape?: LayoutShape | "legacy";
  placementVersion?: "v1" | "v2" | "v3";
  search?: PlacementSearchDiagnostic;
}

export function operatingPointStatus(
  hints: ElectricalLayoutHints | undefined,
  resolved: ResolvedElectricalHints,
): LayoutDiagnostics["operatingPoint"] {
  if (!hints) return "off";
  if (!resolved.active) return "unavailable";
  const lowConfidence = resolved.confidenceWarnings.some(w => w.includes("low confidence"));
  return resolved.ignoredHints > 0 || lowConfidence || resolved.warnings.length > 0 ? "partial" : "valid";
}

/** Auto-unit DC voltage formatting with a bounded number of significant digits. */
export function formatVoltage(voltage: number): string {
  if (!isFiniteNumber(voltage)) return "—";
  if (voltage === 0) return "0 V";
  const a = Math.abs(voltage);
  let factor = 1, unit = "V";
  if (a < 1e-3) { factor = 1e9; unit = "nV"; }
  else if (a < 1) { factor = 1e3; unit = "mV"; }
  else if (a >= 1e3) { factor = 1e-3; unit = "kV"; }
  const m = Math.abs(voltage) * factor;
  let decimals: number;
  if (m >= 100) decimals = 1;
  else if (m >= 10) decimals = 2;
  else decimals = 3;
  const sign = voltage < 0 ? "-" : "";
  return `${sign}${m.toFixed(decimals)} ${unit}`;
}

/** Full precision value for tooltips. */
export function formatVoltageFull(voltage: number): string {
  if (!isFiniteNumber(voltage)) return "unknown";
  if (voltage === 0) return "0 V";
  const a = Math.abs(voltage);
  const exponent = Math.floor(Math.log10(a));
  let factor = 1, unit = "V";
  if (exponent < -6) { factor = 1e9; unit = "nV"; }
  else if (exponent < -3) { factor = 1e6; unit = "µV"; }
  else if (exponent < 0) { factor = 1e3; unit = "mV"; }
  else if (exponent >= 3) { factor = 1e-3; unit = "kV"; }
  const m = voltage * factor;
  const text = Number(m.toPrecision(12)).toString();
  return `${text} ${unit}`;
}
