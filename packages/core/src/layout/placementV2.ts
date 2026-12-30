/**
 * placementV2.ts — supply-oriented semantic placement (layout v2).
 *
 * Pure, deterministic placement pipeline:
 *   analyze structures/supplies/OP relations -> build placement units ->
 *   vertical constraints -> natural height -> candidate geometries ->
 *   pre-route quality ranking -> (routed finalists are evaluated by
 *   semanticV2.ts).
 *
 * The public legacy path in placement.ts is intentionally untouched; v2 is
 * only selected when `layoutShape` is provided.
 */

import type { AnalogDevice } from "../model/types";
import type { AnalogStructure } from "./topology";
import { indexBy, transistor } from "./topology";
import type { DeviceOrientationLike, Point } from "./engine";
import {
  deviceElectricalHint,
  deviceHintApplies,
  electricalDeadband,
  hintedRailKind,
  influenceConfidenceThreshold,
  principalTerminalNames,
  type ElectricalInfluence,
  type PlacementCostBreakdown,
  type ResolvedElectricalHints,
  type RowLimitMode,
  type SupplyProvenanceEntry,
  type SupplyRailRole,
} from "./electrical";
import type { SupplyAnalysis } from "./supply";
import type { LayoutShape } from "./electrical";
import { naturalCompare } from "./compare";

export interface PlacementV2Options {
  shape: LayoutShape;
  /** Natural candidate only unless an active limit (or wide search) asks
   *  for folded candidates. */
  maxRows?: number;
  mode?: RowLimitMode;
  nodeNode?: number;
  betweenLayers?: number;
  hiddenMosBulkKeys?: Set<string>;
  /** v3-only OP terminal-role/fanout refinement; frozen v2 leaves it off. */
  opRefine?: boolean;
}

export interface PlacementNode {
  key: string;
  device: AnalogDevice;
  kind: AnalogDevice["kind"];
  /** Graphical template size. */
  w: number;
  h: number;
  axisPin: { dx: number; dy: number } | undefined;
  isTransistor: boolean;
  family: string;
  high: boolean;
  gateNet: number;
  diode: boolean;
  /** Conduction-axis net ids after supply/polarity orientation (before
   *  horizontal symmetric flips). */
  top: number;
  bottom: number;
  topTerminal: string;
  bottomTerminal: string;
}

export interface StackEdge {
  a: string;
  b: string;
  /** a is above b. */
  weight: number;
  mandatory: boolean;
  source: "structure" | "conduction" | "op" | "pair";
  key: string;
}

export interface PlacementRelationInternal {
  id: string;
  kind: "local-orientation" | "branch-order" | "group-order" | "rail-boundary";
  devices: string[];
  nets: number[];
  domain?: string;
  expected: string;
  confidence: number;
  source: "op" | "structure" | "topology" | "rail";
  accepted: boolean;
  reason?: string;
  /** Internal check used on the final scene. */
  check:
    | { type: "orientation"; key: string; rot: 0 | 90 | 180 | 270 }
    | { type: "above"; upper: string; lower: string }
    | { type: "same-level"; keys: string[] }
    | { type: "rail-boundary"; net: number; role: SupplyRailRole };
}

export interface ColumnSegment {
  id: string;
  columnId: string;
  /** Base column index in the ordered non-tail / tail list. */
  baseOrder: number;
  members: string[];
  rows: Map<string, number>;
  /** Global level band used by this segment. */
  band: number;
  structural: boolean;
  tail: boolean;
}

export interface PlacementModel {
  nodes: Map<string, PlacementNode>;
  keys: string[];
  structures: AnalogStructure[];
  supply: SupplyAnalysis;
  electrical?: ResolvedElectricalHints;
  influence: ElectricalInfluence;
  pitch: number;
  height: number;
  unitOf: Map<string, string>;
  levelOf: Map<string, number>;
  naturalRows: number;
  structuralMinRows: number;
  acceptedEdges: StackEdge[];
  rejectedEdges: StackEdge[];
  conflicts: string[];
  tails: Map<string, string[]>;
  tailKeys: Set<string>;
  columns: Array<{ id: string; members: string[]; tail: boolean; order: number }>;
  flows: Array<{ a: string; b: string; weight: number; directed: boolean }>;
  pairColumns: Array<{ a: string; b: string }>;
  relations: PlacementRelationInternal[];
  opOrientations: number;
  opOrderingRelations: number;
  opRejectedRelations: number;
  structureEdges: Array<{ a: string; b: string }>;
  orientationBase: Record<string, DeviceOrientationLike>;
}

export interface PlacementGeometry {
  centers: Map<string, Point>;
  orientations: Record<string, DeviceOrientationLike>;
  pitch: number;
  height: number;
  rows: number;
  targetRows?: number;
  segments: ColumnSegment[];
  rowOf: Map<string, number>;
  /** Base x slot index of each device segment. */
  xOf: Map<string, number>;
  split: boolean;
  issue?: string;
}

export const V2_COST_WEIGHTS = {
  /** One violated mandatory/structural expectation. */
  structural: 100,
  /** One violated accepted OP relation (normalized by accepted count). */
  voltage: 30,
  /** One routed/proxy crossing. */
  crossings: 2.5,
  /** Wire length in px (normalized by device symbol scale below). */
  wireLength: 0.01,
  /** One bend. */
  bends: 0.2,
  /** Directed signal flow going right-to-left (normalized). */
  signalDirection: 10,
  /** One row above the structural minimum (shape-dependent). */
  height: 5,
  /** Normalized excess whitespace fraction. */
  excessWhitespace: 4,
  /** Reserved for the seeded quadratic row excess (0..). */
  softRowExcess: 12,
} as const;

const AXIS_TOP_FALLBACK = { dx: 20, dy: 0 };
const snap10 = (n: number) => Math.round(n / 10) * 10;

function transformPin(
  pin: { dx: number; dy: number },
  w: number,
  h: number,
  orient?: DeviceOrientationLike,
): { dx: number; dy: number } {
  if (!orient || (orient.rot === 0 && orient.flip === "none")) return { dx: pin.dx, dy: pin.dy };
  const cx = w / 2, cy = h / 2;
  let x = pin.dx - cx, y = pin.dy - cy;
  if (orient.rot === 90) { const nx = -y; y = x; x = nx; }
  else if (orient.rot === 180) { x = -x; y = -y; }
  else if (orient.rot === 270) { const nx = y; y = -x; x = nx; }
  if (orient.flip === "h") x = -x;
  if (orient.flip === "v") y = -y;
  return { dx: x + cx, dy: y + cy };
}

function defaultOrientation(o?: DeviceOrientationLike): DeviceOrientationLike {
  return { rot: o?.rot ?? 0, flip: o?.flip ?? "none" };
}

function orientationKey(o?: DeviceOrientationLike): string {
  return `${o?.rot ?? 0}/${o?.flip ?? "none"}`;
}

class DSU {
  private parent = new Map<string, string>();
  find(k: string): string {
    const p = this.parent.get(k);
    if (!p) { this.parent.set(k, k); return k; }
    if (p === k) return k;
    const root = this.find(p);
    this.parent.set(k, root);
    return root;
  }
  union(a: string, b: string): boolean {
    const ra = this.find(a), rb = this.find(b);
    if (ra === rb) return false;
    if (naturalCompare(ra, rb) <= 0) this.parent.set(rb, ra);
    else this.parent.set(ra, rb);
    return true;
  }
}

/** Build the reusable placement model once per layout call. */
export function buildPlacementModel(args: {
  devices: AnalogDevice[];
  names: Map<number, string>;
  structures: AnalogStructure[];
  supply: SupplyAnalysis;
  electrical?: ResolvedElectricalHints;
  holes: Array<{ key: string; template: { width: number; height: number; pins: Array<{ pid: string; dx: number; dy: number; position: string }> } }>;
  opts: Pick<PlacementV2Options, "nodeNode" | "betweenLayers" | "shape" | "opRefine"> & {
    vdd?: string;
    gnd?: string;
    engine?: string;
    rails?: string;
    verticalPlacement?: { maxRows?: number; mode?: RowLimitMode };
  };
}): PlacementModel | undefined {
  const { devices, names, structures, supply, electrical, opts, holes } = args;
  const templateByKey = new Map(holes.map(h => [h.key, h.template]));
  const influence: ElectricalInfluence = electrical?.influence ?? "balanced";
  const confidenceThreshold = influenceConfidenceThreshold(influence);
  const rails = supply.byNet;
  const railRole = (id: number): SupplyRailRole | undefined => rails.get(id)?.role;
  const legacyRailKind = (id: number): "vcc" | "gnd" | undefined => {
    const role = railRole(id);
    if (role === "top") return "vcc";
    if (role === "bottom" || role === "reference") return "gnd";
    return hintedRailKind(names.get(id) ?? "", id, opts, electrical);
  };
  const feedNets = new Set(devices.filter(d => d.kind === "voltage_source" &&
    hintedRailKind(names.get(d.terminals[1]?.netId ?? -1) ?? "", d.terminals[1]?.netId ?? -1, opts, electrical) === "gnd" &&
    devices.filter(q => {
      const t = transistor(q);
      return t?.high && t.source === d.terminals[0]?.netId;
    }).length >= 2).map(d => d.terminals[0].netId));
  const rail = (id: number) => legacyRailKind(id) ?? (feedNets.has(id) ? "vcc" : undefined);

  const nodes = new Map<string, PlacementNode>();
  const orientationBase: Record<string, DeviceOrientationLike> = {};
  const sorted = [...devices].sort((a, b) =>
    naturalCompare(a.instanceName ?? a.id, b.instanceName ?? b.id));

  // Topology-only net distance to the upper/lower supply anchors. Used to
  // orient passive devices (which have no polarity of their own) so a series
  // chain stacks top-to-bottom even when its netlist terminal order is
  // reversed. Never uses voltage, never overrides OP orientation.
  const topAnchors = new Set<number>();
  const bottomAnchors = new Set<number>();
  for (const r of supply.rails) {
    if (r.role === "top") topAnchors.add(r.netId);
    else bottomAnchors.add(r.netId);
  }
  for (const id of feedNets) topAnchors.add(id);
  for (const id of topAnchors) bottomAnchors.delete(id);
  const netAdj = new Map<number, Set<number>>();
  const linkNets = (a: number, b: number) => {
    if (a < 0 || b < 0 || a === b) return;
    const la = netAdj.get(a) ?? new Set<number>();
    la.add(b); netAdj.set(a, la);
    const lb = netAdj.get(b) ?? new Set<number>();
    lb.add(a); netAdj.set(b, lb);
  };
  for (const d of sorted) {
    // Sources only connect a rail to another net; treating them as passive
    // chain edges would make a supply rail look one step from the opposite
    // anchor through the voltage source.
    if (d.kind === "voltage_source" || d.kind === "current_source") continue;
    const tr = transistor(d);
    if (tr) { linkNets(tr.source, tr.drain); continue; }
    const pair = principalTerminalNames(d);
    if (!pair) continue;
    const a = d.terminals.find(x => x.name.toUpperCase() === pair[0].toUpperCase())?.netId ?? -1;
    const b = d.terminals.find(x => x.name.toUpperCase() === pair[1].toUpperCase())?.netId ?? -1;
    linkNets(a, b);
  }
  // Distance from the upper supply anchors along the conduction graph,
  // never traversing through lower supply anchors. A tap/branch that ends
  // at ground must not become a shortcut that reverses the main chain.
  const netDistances = (anchors: Set<number>, stopAt: Set<number>): Map<number, number> => {
    const dist = new Map<number, number>();
    const queue: number[] = [];
    for (const id of [...anchors].sort((a, b) => a - b)) {
      if (dist.has(id)) continue;
      dist.set(id, 0); queue.push(id);
    }
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head];
      if (stopAt.has(cur) && dist.get(cur)! > 0) continue;
      const nexts = [...(netAdj.get(cur) ?? [])].sort((a, b) => a - b);
      for (const next of nexts) {
        if (dist.has(next)) continue;
        dist.set(next, dist.get(cur)! + 1);
        if (!stopAt.has(next)) queue.push(next);
      }
    }
    return dist;
  };
  const topNetDist = netDistances(topAnchors, bottomAnchors);
  let opOrientations = 0;
  const relations: PlacementRelationInternal[] = [];
  const devicePotentials = new Map<string, { value: number; confidence: number; top: number; bottom: number }>();

  for (const d of sorted) {
    const key = d.instanceName ?? d.id;
    const template = templateByKey.get(key);
    if (!template) return undefined;
    const t = transistor(d);
    const pe = t ? undefined : deviceElectricalHint(d, electrical);
    let top = t?.top ?? d.terminals[0]?.netId ?? -1;
    let bottom = t?.bottom ?? d.terminals[1]?.netId ?? -1;
    let topTerminal = t?.high ? "S" : "D";
    let bottomTerminal = t?.high ? "D" : "S";
    if (!t) {
      const pair = principalTerminalNames(d);
      if (pair) { topTerminal = pair[0]; bottomTerminal = pair[1]; }
      const topTerm = d.terminals.find(x => x.name.toUpperCase() === topTerminal.toUpperCase());
      const bottomTerm = d.terminals.find(x => x.name.toUpperCase() === bottomTerminal.toUpperCase());
      if (topTerm) top = topTerm.netId;
      if (bottomTerm) bottom = bottomTerm.netId;
    }
    if (!t && deviceHintApplies(pe, influence)) {
      const prev = orientationBase[key];
      orientationBase[key] = { ...(pe.orientation) };
      // Preserve an already chosen structural orientation only for equal
      // (indecisive) hints; decisive hints drive local orientation.
      void prev;
      top = pe.topNetId;
      bottom = pe.bottomNetId;
      topTerminal = pe.topTerminal;
      bottomTerminal = pe.bottomTerminal;
      opOrientations++;
      relations.push({
        id: `orient:${key}`,
        kind: "local-orientation",
        devices: [key],
        nets: [top, bottom].filter(n => n >= 0),
        domain: supply.domainByDevice.get(key) ?? "main",
        expected: `${pe.topTerminal} above ${pe.bottomTerminal}`,
        confidence: pe.confidence,
        source: "op",
        accepted: true,
        check: { type: "orientation", key, rot: pe.orientation.rot },
      });
    } else if (!t && bottom !== top) {
      const topIsRail = rail(top), bottomIsRail = rail(bottom);
      let swapPassive = bottomIsRail === "vcc" || (topIsRail === "gnd" && !bottomIsRail);
      if (!swapPassive && !topIsRail && !bottomIsRail) {
        // Orient by conduction depth from the upper supply anchors. Lower
        // anchors terminate the search and never act as transit nodes.
        const dt = topNetDist.get(top), db = topNetDist.get(bottom);
        if (dt !== undefined && db !== undefined && dt !== db) {
          swapPassive = db < dt;
        }
      }
      if (swapPassive) {
        [top, bottom] = [bottom, top];
        [topTerminal, bottomTerminal] = [bottomTerminal, topTerminal];
        orientationBase[key] = { rot: 180, flip: "none" };
      }
    }
    // Transistor D/S ordering is intrinsic to the symbol; still record the
    // expected potential order for diagnostics when OP is usable.
    if (t && electrical?.active) {
      const pair = principalTerminalNames(d);
      if (pair) {
        const termA = d.terminals.find(x => x.name.toUpperCase() === pair[0].toUpperCase());
        const termB = d.terminals.find(x => x.name.toUpperCase() === pair[1].toUpperCase());
        const hA = termA && termA.netId >= 0 ? electrical.nodes.get(termA.netId) : undefined;
        const hB = termB && termB.netId >= 0 ? electrical.nodes.get(termB.netId) : undefined;
        if (hA && hB && hA.confidence >= confidenceThreshold && hB.confidence >= confidenceThreshold) {
          const order = hA.voltage - hB.voltage;
          const band = electricalDeadband(hA.voltage, hB.voltage);
          if (Math.abs(order) > band) {
            const expectedTopTerminal = order > 0 ? pair[0] : pair[1];
            const actualTopTerminal = t.high ? "S" : "D";
            const agrees = expectedTopTerminal.toUpperCase() === actualTopTerminal;
            relations.push({
              id: `orient:${key}`,
              kind: "local-orientation",
              devices: [key],
              nets: [top, bottom].filter(n => n >= 0),
              domain: supply.domainByDevice.get(key) ?? "main",
              expected: `${expectedTopTerminal} above ${actualTopTerminal}`,
              confidence: Math.min(hA.confidence, hB.confidence),
              source: "op",
              accepted: agrees,
              reason: agrees ? undefined : "device polarity keeps the graphical top terminal",
              check: { type: "orientation", key, rot: 0 },
            });
          }
        }
      }
    }
    const axis = template.pins.find(p => p.position === "top");
    nodes.set(key, {
      key,
      device: d,
      kind: d.kind,
      w: template.width,
      h: template.height,
      axisPin: axis ? { dx: axis.dx, dy: axis.dy } : undefined,
      isTransistor: !!t,
      family: t?.family ?? d.kind,
      high: t?.high ?? false,
      gateNet: t?.gate ?? -1,
      diode: t?.diode ?? false,
      top,
      bottom,
      topTerminal,
      bottomTerminal,
    });
  }
  const keys = [...nodes.keys()];

  // Device potentials from principal-terminal OP hints.
  if (electrical?.active) {
    for (const node of nodes.values()) {
      const pair = principalTerminalNames(node.device);
      if (!pair) continue;
      const values: Array<{ v: number; c: number }> = [];
      for (const name of pair) {
        const term = node.device.terminals.find(t => t.name.toUpperCase() === name.toUpperCase());
        if (!term || term.netId < 0) continue;
        const hint = electrical.nodes.get(term.netId);
        if (!hint || hint.confidence < confidenceThreshold || !Number.isFinite(hint.voltage)) continue;
        values.push({ v: hint.voltage, c: hint.confidence });
      }
      if (values.length) {
        devicePotentials.set(node.key, {
          value: values.reduce((s, x) => s + x.v, 0) / values.length,
          confidence: Math.min(...values.map(x => x.c)),
          top: node.top,
          bottom: node.bottom,
        });
      }
    }
  }

  // Equality units.
  const eq = new DSU();
  for (const k of keys) eq.find(k);
  const unitOf = new Map<string, string>();
  const unite = (a: string, b: string) => { if (nodes.has(a) && nodes.has(b)) eq.union(a, b); };
  const tails = new Map<string, string[]>();
  const tailKeys = new Set<string>();
  const stackEdges: StackEdge[] = [];
  const structureEdges: Array<{ a: string; b: string }> = [];
  const addStack = (a: string, b: string, weight: number, mandatory: boolean, source: StackEdge["source"]) => {
    if (a === b || !nodes.has(a) || !nodes.has(b)) return;
    stackEdges.push({ a, b, weight, mandatory, source, key: `${a}>${b}` });
    if (source === "structure" || source === "pair") structureEdges.push({ a, b });
  };
  for (const m of structures) {
    const [a, b, c, d] = m.devices;
    switch (m.kind) {
      case "differential-pair": {
        unite(a, b);
        const na = nodes.get(a);
        if (!na) break;
        const high = na.high;
        if (c) {
          const tail = c;
          tailKeys.add(tail);
          tails.set(tail, [a, b]);
          if (high) {
            addStack(tail, a, 10, true, "pair");
            addStack(tail, b, 10, true, "pair");
          } else {
            addStack(a, tail, 10, true, "pair");
            addStack(b, tail, 10, true, "pair");
          }
        }
        break;
      }
      case "active-load": {
        if (!c || !d) break;
        unite(c, d);
        const na = nodes.get(a);
        if (!na) break;
        if (na.high) { addStack(a, c, 10, true, "structure"); addStack(b, d, 10, true, "structure"); }
        else { addStack(c, a, 10, true, "structure"); addStack(d, b, 10, true, "structure"); }
        break;
      }
      case "cascode": case "inverter": case "gain-stage":
        if (b) addStack(a, b, 9, true, "structure");
        if (c) for (let i = 1; i < m.devices.length; i++) addStack(m.devices[i - 1], m.devices[i], 9, true, "structure");
        break;
      case "cross-coupled": case "current-mirror": case "cascode-mirror": case "shared-bias":
        for (const k of m.devices.slice(1)) unite(m.devices[0], k);
        break;
      default:
        break;
    }
  }
  for (const k of keys) unitOf.set(k, eq.find(k));

  // Conduction stacks from top/bottom nets (never gates/bulk, never rails,
  // never high-fanout buses, never differential-pair tails).
  const tops = indexBy(keys.map(k => nodes.get(k)!), n => n.top);
  const bottoms = indexBy(keys.map(k => nodes.get(k)!), n => n.bottom);
  const netSize = new Map<number, number>();
  for (const n of nodes.values()) {
    for (const id of [n.top, n.bottom, n.gateNet]) if (id >= 0) netSize.set(id, (netSize.get(id) ?? 0) + 1);
  }
  const isSourceNode = (n: PlacementNode) =>
    n.kind === "voltage_source" || n.kind === "current_source";
  for (const [net, above] of bottoms) {
    if (net < 0 || rail(net)) continue;
    const below = tops.get(net) ?? [];
    if (!below.length || above.length * below.length > 8) continue;
    for (const a of above) {
      if (tailKeys.has(a.key) || isSourceNode(a)) continue;
      for (const b of below) {
        if (a.key === b.key || tailKeys.has(b.key) || isSourceNode(b)) continue;
        const ua = unitOf.get(a.key), ub = unitOf.get(b.key);
        if (ua && ub && ua === ub) continue;
        const weight = a.isTransistor && b.isTransistor ? 7
          : a.kind === "capacitor" || b.kind === "capacitor" ? 2 : 5;
        addStack(a.key, b.key, weight, true, "conduction");
      }
    }
  }
  // Stimulus/input sources: keep at most a soft same-row preference only if
  // the source drives a gate; never create a stack by itself.
  for (const node of nodes.values()) {
    if (node.kind !== "voltage_source" || rail(node.top)) continue;
    // no row equality; ordering flow handles left placement.
  }

  // OP branch-order relations for connected devices in the same domain.
  // v3 (opRefine) refines this graph before geometry: a shared net alone is
  // not proof of vertical order. Terminal roles/kinds decide whether a pair
  // can carry a current sequence; frozen v2 keeps the original heuristic.
  const opEdges: StackEdge[] = [];
  if (electrical?.active && devicePotentials.size >= 2 && influence !== "low") {
    const membersByNet = new Map<number, Array<{ key: string; terminal: string }>>();
    for (const node of nodes.values()) {
      for (const t of node.device.terminals) {
        if (t.netId < 0) continue;
        const list = membersByNet.get(t.netId) ?? [];
        list.push({ key: node.key, terminal: t.name.toUpperCase() });
        membersByNet.set(t.netId, list);
      }
    }
    const seenPairs = new Set<string>();
    const consider = (ka: string, kb: string, net: number, roleFactor = 1) => {
      if (ka === kb || !nodes.has(ka) || !nodes.has(kb)) return;
      const ua = unitOf.get(ka), ub = unitOf.get(kb);
      if (ua && ub && ua === ub) return; // structural equality wins
      const pa = devicePotentials.get(ka), pb = devicePotentials.get(kb);
      if (!pa || !pb) return;
      const da = supply.domainByDevice.get(ka) ?? "main";
      const db = supply.domainByDevice.get(kb) ?? "main";
      if (da !== db) return;
      const band = electricalDeadband(pa.value, pb.value);
      if (Math.abs(pa.value - pb.value) <= band) return;
      const pairKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seenPairs.has(pairKey)) return;
      seenPairs.add(pairKey);
      // Skip structural parent/child pairs; those are already mandatory.
      const alreadyStack = stackEdges.some(e =>
        (e.a === ka && e.b === kb) || (e.a === kb && e.b === ka));
      const upper = pa.value > pb.value ? ka : kb;
      const lower = upper === ka ? kb : ka;
      const confidence = Math.min(pa.confidence, pb.confidence);
      const id = `branch:${upper}>${lower}`;
      if (alreadyStack) {
        const consistent = stackEdges.some(e => e.a === upper && e.b === lower);
        relations.push({
          id,
          kind: "branch-order",
          devices: [upper, lower],
          nets: [net],
          domain: da,
          expected: `${upper} above ${lower}`,
          confidence,
          source: "op",
          accepted: consistent,
          reason: consistent ? undefined : "mandatory structure order overrides OP",
          check: { type: "above", upper, lower },
        });
        if (!consistent) return;
      } else {
        relations.push({
          id,
          kind: "branch-order",
          devices: [upper, lower],
          nets: [net],
          domain: da,
          expected: `${upper} above ${lower}`,
          confidence,
          source: "op",
          accepted: true,
          check: { type: "above", upper, lower },
        });
      }
      const edge: StackEdge = {
        a: upper,
        b: lower,
        weight: Math.max(1, Math.round(confidence * 4 * roleFactor * (influence === "high" ? 2 : 1))),
        mandatory: false,
        source: "op",
        key: id,
      };
      stackEdges.push(edge);
      opEdges.push(edge);
    };
    const terminalRole = (node: PlacementNode, terminal: string): {
      role: "control" | "bulk" | "conduction" | "other";
      token: string;
    } => {
      const up = terminal.toUpperCase();
      const kind = node.device.kind;
      if (kind === "mos" || kind === "jfet_n" || kind === "jfet_p") {
        if (up === "G") return { role: "control", token: up };
        if (up === "B") return { role: "bulk", token: up };
        if (up === "D" || up === "S") return { role: "conduction", token: up };
        return { role: "other", token: up };
      }
      if (kind === "bjt_npn" || kind === "bjt_pnp") {
        if (up === "B") return { role: "control", token: up };
        if (up === "C" || up === "E") return { role: "conduction", token: up };
        return { role: "other", token: up };
      }
      if (kind === "diode" || kind === "zener" || kind === "schottky") {
        if (up === "A" || up === "K") return { role: "conduction", token: up };
        if (up === "PLUS" || up === "MINUS") return { role: "conduction", token: up };
        return { role: "other", token: up };
      }
      if (kind === "resistor" || kind === "capacitor" || kind === "inductor"
        || kind === "voltage_source" || kind === "current_source") {
        if (up === "PLUS" || up === "MINUS") return { role: "conduction", token: up };
        return { role: "other", token: up };
      }
      return { role: "other", token: up };
    };
    /** v3 pair evidence: returns a weight factor (0 = not evidence). */
    const opPairFactor = (
      a: { key: string; terminals: string[] },
      b: { key: string; terminals: string[] },
    ): number => {
      const na = nodes.get(a.key), nb = nodes.get(b.key);
      if (!na || !nb) return 0;
      const rolesA = a.terminals.map(t => terminalRole(na, t)).filter(r => r.role !== "bulk");
      const rolesB = b.terminals.map(t => terminalRole(nb, t)).filter(r => r.role !== "bulk");
      // A bulk-only tie (MOS body / BJT substrate bulk) never orders current.
      if (!rolesA.length || !rolesB.length) return 0;
      const aHasControl = rolesA.some(r => r.role === "control");
      const bHasControl = rolesB.some(r => r.role === "control");
      const aCond = rolesA.filter(r => r.role === "conduction");
      const bCond = rolesB.filter(r => r.role === "conduction");
      const aOther = rolesA.some(r => r.role === "other");
      const bOther = rolesB.some(r => r.role === "other");
      // Control-control (G-G, B-B at BJT) has no current sequence.
      if (aHasControl && !aCond.length && bHasControl && !bCond.length) return 0;
      // Conduction-conduction is strong only when the two terminals play
      // different conduction roles (D-S, C-E, resistor PLUS-MINUS, A-K).
      if (aCond.length && bCond.length) {
        let different = false;
        for (const ra of aCond) for (const rb of bCond) {
          if (ra.token !== rb.token) different = true;
        }
        if (different) return 1;
      }
      // A control terminal tied to a conduction terminal is contextual:
      // diode-connected devices, mirror bias and feedback (gate/base to
      // drain/collector) are useful but weaker than series conduction.
      const controlToConduction = (ctrl: PlacementNode, condNode: PlacementNode, condRoles: typeof aCond): number => {
        if (!condRoles.length) return 0;
        // Only D/C/PLUS-like upper conduction terminals carry bias/feedback
        // context; gate-to-source or base-to-emitter is not a branch order.
        const contextual = condRoles.some(r => r.token === "D" || r.token === "C" || r.token === "A" || r.token === "PLUS");
        if (!contextual) return 0;
        // Require a concrete context: the conduction device is diode-connected
        // (its own control terminal shares this net) or the control device is
        // a transistor. This keeps arbitrary shared nets out.
        const diodeConnected = condNode.gateNet >= 0 && condNode.device.terminals.some(t =>
          t.name.toUpperCase() === (condNode.family.startsWith("bjt") ? "B" : "G")
          && t.netId === condNode.gateNet
          && (t.netId === condNode.top || t.netId === condNode.bottom));
        const controlDevice = ctrl.isTransistor;
        if (diodeConnected) return 0.5;
        if (controlDevice) return 0.35;
        return 0;
      };
      if (aHasControl && bCond.length) return controlToConduction(na, nb, bCond);
      if (bHasControl && aCond.length) return controlToConduction(nb, na, aCond);
      if (aOther || bOther) return 0;
      return 0;
    };
    for (const [net, members] of membersByNet) {
      if (net < 0 || rail(net)) continue;
      // Group per device while keeping every terminal on the net so a
      // diode-connected device contributes both its control and conduction
      // roles. No arbitrary fanout exclusion: important structures stay in
      // the graph even above 8 shared pins; comparisons are bounded by
      // relevant neighbours instead.
      const grouped = new Map<string, { key: string; terminals: string[] }>();
      for (const m of members) {
        const entry = grouped.get(m.key) ?? { key: m.key, terminals: [] };
        if (!entry.terminals.includes(m.terminal)) entry.terminals.push(m.terminal);
        grouped.set(m.key, entry);
      }
      const unique = [...grouped.values()]
        .sort((a, b) => naturalCompare(a.key, b.key));
      if (!unique.length) continue;
      const pairs: Array<[typeof unique[number], typeof unique[number]]> = [];
      if (!opts.opRefine) {
        if (unique.length > 8) continue;
        for (let i = 0; i < unique.length; i++)
          for (let j = i + 1; j < unique.length; j++) pairs.push([unique[i], unique[j]]);
      } else if (unique.length <= 12) {
        for (let i = 0; i < unique.length; i++)
          for (let j = i + 1; j < unique.length; j++) pairs.push([unique[i], unique[j]]);
      } else {
        // High-fanout net: compare each member only with its nearest
        // potential neighbours (plus deterministic tie-breakers), bounding
        // work at O(n * K) instead of all pairs.
        const chosen = new Map<string, [typeof unique[number], typeof unique[number]]>();
        const K = 4;
        const SCAN_LIMIT = 32;
        for (const a of unique) {
          const pa = devicePotentials.get(a.key);
          if (!pa) continue;
          const ordered = unique
            .filter(b => b.key !== a.key && devicePotentials.has(b.key))
            .sort((b, c) => {
              const pb = devicePotentials.get(b.key)!, pc = devicePotentials.get(c.key)!;
              return Math.abs(pa.value - pb.value) - Math.abs(pa.value - pc.value)
                || naturalCompare(b.key, c.key);
            });
          let taken = 0;
          for (const b of ordered.slice(0, SCAN_LIMIT)) {
            if (taken >= K) break;
            // Role/kind compatibility filter: only take neighbours that can
            // actually carry a branch-order relation (conduction roles etc).
            if (opPairFactor(a, b) <= 0) continue;
            const [first, second] = naturalCompare(a.key, b.key) <= 0 ? [a, b] : [b, a];
            chosen.set(`${first.key}|\u0000|${second.key}`, [first, second]);
            taken++;
          }
        }
        pairs.push(...[...chosen.entries()].sort((x, y) => naturalCompare(x[0], y[0])).map(([, p]) => p));
      }
      for (const [a, b] of pairs) {
        if (!opts.opRefine) {
          consider(a.key, b.key, net);
          continue;
        }
        const factor = opPairFactor(a, b);
        if (factor <= 0) continue;
        consider(a.key, b.key, net, factor);
      }
    }
  }

  // Accept edges greedily as a DAG (mandatory sorted before optional by
  // weight/confidence, stable key). Dropped optional edges = rejected
  // relations; dropped mandatory edges are reported conflicts.
  const unitRoots = new Map<string, string>();
  for (const k of keys) unitRoots.set(unitOf.get(k)!, unitOf.get(k)!);
  const unitEdge = new Map<string, StackEdge[]>();
  const rootOf = (k: string) => unitOf.get(k) ?? k;
  const adjs = new Map<string, Map<string, StackEdge>>();
  for (const root of unitRoots.values()) adjs.set(root, new Map());
  const sortedEdges = [...stackEdges].sort((x, y) => {
    if (x.mandatory !== y.mandatory) return x.mandatory ? -1 : 1;
    if (y.weight !== x.weight) return y.weight - x.weight;
    return naturalCompare(x.key, y.key);
  });
  const reaches = (from: string, to: string): boolean => {
    if (from === to) return true;
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur === to) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const next of adjs.get(cur)?.keys() ?? []) stack.push(next);
    }
    return false;
  };
  const acceptedEdges: StackEdge[] = [];
  const rejectedEdges: StackEdge[] = [];
  const conflicts: string[] = [];
  for (const edge of sortedEdges) {
    const ra = rootOf(edge.a), rb = rootOf(edge.b);
    if (ra === rb) {
      if (edge.source === "op") {
        rejectedEdges.push(edge);
        const rel = relations.find(r => r.id === `branch:${edge.a}>${edge.b}`);
        if (rel) { rel.accepted = false; rel.reason = "devices are structurally aligned"; }
      }
      continue;
    }
    // Adding ra -> rb creates a cycle when rb already reaches ra.
    if (reaches(rb, ra)) {
      rejectedEdges.push(edge);
      if (edge.mandatory) {
        conflicts.push(`Mandatory ordering cycle broken at ${edge.key} (${edge.source}).`);
      }
      if (edge.source === "op") {
        const rel = relations.find(r => r.id === `branch:${edge.a}>${edge.b}`);
        if (rel) { rel.accepted = false; rel.reason = "cycle with mandatory/confirmed ordering"; }
      }
      continue;
    }
    adjs.get(ra)!.set(rb, edge);
    acceptedEdges.push(edge);
  }

  // Longest path levels on DAG.
  const roots = [...unitRoots.values()];
  const indegree = new Map<string, number>(roots.map(r => [r, 0]));
  for (const root of roots) for (const next of adjs.get(root)!.keys()) indegree.set(next, (indegree.get(next) ?? 0) + 1);
  const levelByRoot = new Map<string, number>(roots.map(r => [r, 0]));
  const queue = roots.filter(r => indegree.get(r) === 0)
    .sort((a, b) => naturalCompare(a, b));
  const order: string[] = [];
  while (queue.length) {
    const cur = queue.shift()!;
    order.push(cur);
    const nexts = [...adjs.get(cur)!.keys()].sort((a, b) => naturalCompare(a, b));
    for (const next of nexts) {
      levelByRoot.set(next, Math.max(levelByRoot.get(next) ?? 0, (levelByRoot.get(cur) ?? 0) + 1));
      indegree.set(next, (indegree.get(next) ?? 1) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
    queue.sort((a, b) => naturalCompare(a, b));
  }
  // Any root not emitted (should not happen after cycle rejection) stays at 0.
  const levelOf = new Map<string, number>();
  for (const k of keys) levelOf.set(k, levelByRoot.get(rootOf(k)) ?? 0);
  // Stimulus sources are not series conduction elements. Align an isolated
  // source row with the devices its non-rail nets control so its return lead
  // does not have to span the whole sheet.
  const sourceHasStack = new Set<string>();
  for (const e of acceptedEdges) {
    if (!e.mandatory) continue;
    sourceHasStack.add(e.a); sourceHasStack.add(e.b);
  }
  for (const node of nodes.values()) {
    if (!isSourceNode(node) || sourceHasStack.has(node.key)) continue;
    const nonRailNets = new Set<number>();
    for (const t of node.device.terminals) {
      if (t.netId >= 0 && !rail(t.netId)) nonRailNets.add(t.netId);
    }
    const peerLevels: number[] = [];
    for (const other of nodes.values()) {
      if (other.key === node.key || isSourceNode(other)) continue;
      if (other.device.terminals.some(t => t.netId >= 0 && nonRailNets.has(t.netId))) {
        const lvl = levelOf.get(other.key);
        if (lvl !== undefined) peerLevels.push(lvl);
      }
    }
    if (!peerLevels.length) continue;
    peerLevels.sort((a, b) => a - b);
    const target = peerLevels[Math.round((peerLevels.length - 1) / 2)];
    if (target !== undefined) levelOf.set(node.key, target);
  }
  const naturalRows = keys.length ? Math.max(...keys.map(k => levelOf.get(k)!)) + 1 : 0;

  // A unique full-height series backbone (a chain or ladder with taps) is a
  // structural stack: it must keep top-to-bottom order and cannot be folded
  // to satisfy a row limit. Equal-length parallel branches are intentionally
  // not protected, so wide/compact shapes may fold them without a second
  // shelf caused by column count.
  const mandatoryNext = new Map<string, string[]>();
  const mandatoryPrev = new Map<string, string[]>();
  const mandatorySeen = new Set<string>();
  for (const edge of acceptedEdges) {
    if (!edge.mandatory) continue;
    const pairKey = `${edge.a}\u0000${edge.b}`;
    if (mandatorySeen.has(pairKey)) continue;
    mandatorySeen.add(pairKey);
    const nexts = mandatoryNext.get(edge.a) ?? [];
    nexts.push(edge.b); mandatoryNext.set(edge.a, nexts);
    const prevs = mandatoryPrev.get(edge.b) ?? [];
    prevs.push(edge.a); mandatoryPrev.set(edge.b, prevs);
  }
  const topoKeys = [...keys].sort((a, b) => (levelOf.get(a)! - levelOf.get(b)!)
    || naturalCompare(a, b));
  const forwardLen = new Map<string, number>();
  const forwardCount = new Map<string, number>();
  const forwardPred = new Map<string, string | undefined>();
  for (const k of topoKeys) {
    const prevs = mandatoryPrev.get(k) ?? [];
    let best = 1, count = 1, pred: string | undefined;
    let found = false;
    for (const p of prevs) {
      const candidate = (forwardLen.get(p) ?? 1) + 1;
      if (!found || candidate > best) {
        found = true; best = candidate; count = forwardCount.get(p) ?? 1; pred = p;
      } else if (candidate === best) {
        count = Math.min(2, count + (forwardCount.get(p) ?? 1));
        pred = undefined;
      }
    }
    forwardLen.set(k, best);
    forwardCount.set(k, count);
    forwardPred.set(k, pred);
  }
  const longestPathLength = keys.length ? Math.max(...keys.map(k => forwardLen.get(k) ?? 1)) : 0;
  let longestPathCount = 0;
  let longestPathEnd: string | undefined;
  for (const k of topoKeys) {
    if ((forwardLen.get(k) ?? 1) !== longestPathLength) continue;
    const hasNext = (mandatoryNext.get(k) ?? []).some(n => (forwardLen.get(n) ?? 1) > (forwardLen.get(k) ?? 1));
    if (hasNext)	continue;
    longestPathCount += forwardCount.get(k) ?? 1;
    if (longestPathCount === 1) longestPathEnd = k;
  }
  const protectedPath: string[] = [];
  if (longestPathCount === 1 && longestPathLength >= 4 && longestPathEnd) {
    let cur: string | undefined = longestPathEnd;
    while (cur) {
      protectedPath.push(cur);
      cur = forwardPred.get(cur);
    }
    protectedPath.reverse();
    for (let i = 1; i < protectedPath.length; i++) {
      structureEdges.push({ a: protectedPath[i - 1], b: protectedPath[i] });
    }
  }

  // Structural minimum depth: longest mandatory structural path.
  const structuralAdjs = new Map<string, Set<string>>();
  for (const k of keys) structuralAdjs.set(rootOf(k), new Set());
  for (const edge of acceptedEdges) {
    if (!edge.mandatory || edge.source === "conduction") continue;
    structuralAdjs.get(rootOf(edge.a))?.add(rootOf(edge.b));
  }
  const structMemo = new Map<string, number>();
  const structDepth = (r: string, stack = new Set<string>()): number => {
    if (structMemo.has(r)) return structMemo.get(r)!;
    if (stack.has(r)) return 0;
    stack.add(r);
    let best = 0;
    for (const next of structuralAdjs.get(r) ?? []) best = Math.max(best, 1 + structDepth(next, stack));
    stack.delete(r);
    structMemo.set(r, best);
    return best;
  };
  let maxStructDepth = 0;
  for (const r of roots) maxStructDepth = Math.max(maxStructDepth, structDepth(r));
  const structuralMinRows = keys.length
    ? Math.max(maxStructDepth + 1, protectedPath.length)
    : 0;

  // Columns: union vertical stack neighbours from structural matches (not
  // the differential-pair tail, which is centered between the pair) and
  // 1-to-1 conduction chains. A column can hold at most one device per row,
  // so a union that would put two devices at the same level is rejected.
  // This keeps branching structures (for example folded-cascode branches
  // that share a folding node) in separate columns instead of overlapping.
  const colDsu = new DSU();
  for (const k of keys) colDsu.find(k);
  const columnLevels = new Map<string, Set<number>>();
  for (const k of keys) {
    const root = colDsu.find(k);
    const set = columnLevels.get(root) ?? new Set<number>();
    set.add(levelOf.get(k)!);
    columnLevels.set(root, set);
  }
  const unionSameRowFree = (a: string, b: string): boolean => {
    const ra = colDsu.find(a), rb = colDsu.find(b);
    if (ra === rb) return false;
    const la = columnLevels.get(ra) ?? new Set<number>();
    const lb = columnLevels.get(rb) ?? new Set<number>();
    for (const lvl of lb) if (la.has(lvl)) return false;
    if (!colDsu.union(ra, rb)) return false;
    const root = colDsu.find(ra);
    columnLevels.delete(ra);
    columnLevels.delete(rb);
    columnLevels.set(root, new Set([...la, ...lb]));
    return true;
  };
  const structuralColumnEdges = acceptedEdges
    .filter(edge => edge.mandatory && edge.source === "structure")
    .map((edge, index) => ({
      a: edge.a,
      b: edge.b,
      index,
      levelDiff: Math.abs((levelOf.get(edge.a) ?? 0) - (levelOf.get(edge.b) ?? 0)),
    }))
    .filter(edge => edge.a !== edge.b && levelOf.has(edge.a) && levelOf.has(edge.b))
    .sort((x, y) => x.levelDiff - y.levelDiff || x.index - y.index);
  for (const edge of structuralColumnEdges) unionSameRowFree(edge.a, edge.b);
  // Additional 1-to-1 conduction unions (covers resistor ladders; does not
  // merge branching topologies).
  for (const [net, above] of bottoms) {
    if (net < 0 || rail(net)) continue;
    const below = tops.get(net) ?? [];
    if (above.length !== 1 || below.length !== 1) continue;
    const a = above[0], b = below[0];
    if (a.key === b.key || tailKeys.has(a.key) || tailKeys.has(b.key)) continue;
    unionSameRowFree(a.key, b.key);
  }
  // The protected series backbone stays in one column through tap nodes.
  for (let i = 1; i < protectedPath.length; i++) {
    unionSameRowFree(protectedPath[i - 1], protectedPath[i]);
  }
  const columnMap = new Map<string, string[]>();
  for (const k of keys) {
    const root = colDsu.find(k);
    const list = columnMap.get(root) ?? [];
    list.push(k);
    columnMap.set(root, list);
  }
  const columnsRaw = [...columnMap.entries()].map(([id, members]) => ({
    id,
    members: members.sort((a, b) => (levelOf.get(a)! - levelOf.get(b)!)
      || naturalCompare(a, b)),
    tail: members.some(k => tailKeys.has(k)),
    order: 0,
  }));
  const columnOfKey = new Map<string, string>();
  for (const c of columnsRaw) for (const k of c.members) columnOfKey.set(k, c.id);

  // Flows between non-tail columns (directed driver -> controlled gate).
  const nonTail = columnsRaw.filter(c => !c.tail);
  const membersByNet = new Map<number, Array<{ key: string; terminal: string; node: PlacementNode }>>();
  for (const node of nodes.values()) {
    for (const t of node.device.terminals) {
      if (t.netId < 0) continue;
      const list = membersByNet.get(t.netId) ?? [];
      list.push({ key: node.key, terminal: t.name.toUpperCase(), node });
      membersByNet.set(t.netId, list);
    }
  }
  const flowMap = new Map<string, { a: string; b: string; weight: number; directed: boolean }>();
  for (const node of nodes.values()) {
    const colA = columnOfKey.get(node.key);
    if (!colA || columnsRaw.find(c => c.id === colA)?.tail) continue;
    for (const net of [node.top, node.bottom]) {
      if (net < 0 || rail(net)) continue;
      const members = membersByNet.get(net) ?? [];
      for (const member of members) {
        if (member.key === node.key) continue;
        const colB = columnOfKey.get(member.key);
        if (!colB || colB === colA || columnsRaw.find(c => c.id === colB)?.tail) continue;
        const q = member.node;
        const directed = q.isTransistor && q.gateNet === net && !q.diode;
        // Legacy semantics: p's conduction net tied to q's gate means p drives q.
        const upperDirected = directed || (member.terminal === "G" && node.isTransistor && !node.diode && false);
        const key = `${colA}->${colB}:${upperDirected ? 1 : 0}`;
        const prev = flowMap.get(key);
        if (prev) prev.weight += upperDirected ? 4 : 1;
        else flowMap.set(key, { a: colA, b: colB, weight: upperDirected ? 4 : 1, directed: upperDirected });
      }
    }
  }
  // Gate driver flows (p conduction -> q gate already covered above via
  // member.terminal==="G" on the same net). Also add undirected flows for
  // source/control shared nets so connected columns stay near each other.
  for (const [net, members] of membersByNet) {
    if (net < 0 || rail(net)) continue;
    const uniqueCols = [...new Set(members.map(m => columnOfKey.get(m.key))
      .filter((c): c is string => !!c && !columnsRaw.find(cc => cc.id === c)?.tail))];
    if (uniqueCols.length < 2 || uniqueCols.length > 8) continue;
    for (let i = 0; i < uniqueCols.length; i++) for (let j = i + 1; j < uniqueCols.length; j++) {
      const a = uniqueCols[i], b = uniqueCols[j];
      if (flowMap.has(`${a}->${b}:1`) || flowMap.has(`${a}->${b}:0`)
        || flowMap.has(`${b}->${a}:1`) || flowMap.has(`${b}->${a}:0`)) continue;
      flowMap.set(`${a}->${b}:0`, { a, b, weight: 0.5, directed: false });
    }
  }
  // Weak proximity flows from stimulus sources to the supply rails they
  // connect, so a rail-to-rail source does not drift away from the local
  // rail group and stretch its bus. Domain bottom/reference rails are weighted
  // lower because their tracks already span the whole domain.
  for (const node of nodes.values()) {
    if (!isSourceNode(node)) continue;
    const colA = columnOfKey.get(node.key);
    if (!colA || columnsRaw.find(c => c.id === colA)?.tail) continue;
    for (const t of node.device.terminals) {
      const net = t.netId;
      if (net < 0 || !rails.has(net)) continue;
      const role = rails.get(net)?.role;
      const weight = role === "top" ? 4 : role === "bottom" ? 0.2 : 0.25;
      for (const member of membersByNet.get(net) ?? []) {
        if (member.key === node.key) continue;
        const colB = columnOfKey.get(member.key);
        if (!colB || colB === colA || columnsRaw.find(c => c.id === colB)?.tail) continue;
        const forward = `${colA}->${colB}:0`;
        const backward = `${colB}->${colA}:0`;
        if (flowMap.has(forward) || flowMap.has(backward)) continue;
        flowMap.set(forward, { a: colA, b: colB, weight, directed: false });
      }
    }
  }
  const flows = [...flowMap.values()];
  const pairColumns: Array<{ a: string; b: string }> = [];
  for (const m of structures) {
    if (m.kind !== "differential-pair") continue;
    const ca = columnOfKey.get(m.devices[0]), cb = columnOfKey.get(m.devices[1]);
    if (ca && cb && ca !== cb) pairColumns.push({ a: ca, b: cb });
  }
  // Matched devices (mirrors, shared bias, cross-coupled pairs) must stay in
  // adjacent columns; unrelated passives/voltage sources may otherwise be
  // ordered between them and break visual grouping.
  const structuralGroups = structures
    .filter(m => m.kind === "current-mirror" || m.kind === "cascode-mirror"
      || m.kind === "shared-bias" || m.kind === "cross-coupled")
    .map(m => [...new Set(m.devices.map(k => columnOfKey.get(k))
      .filter((id): id is string => !!id && !columnsRaw.find(c => c.id === id)?.tail))])
    .filter(ids => ids.length >= 2);

  // Precompute numeric indexes once so the insertion-sweep cost evaluator
  // does no per-candidate Map/string allocations.
  const colIndexById = new Map<string, number>();
  nonTail.forEach((c, i) => colIndexById.set(c.id, i));
  const indexedFlows: Array<{ a: number; b: number; w: number; dir: boolean }> = [];
  for (const f of flows) {
    const a = colIndexById.get(f.a), b = colIndexById.get(f.b);
    if (a === undefined || b === undefined) continue;
    indexedFlows.push({ a, b, w: f.weight, dir: f.directed });
  }
  const pairIdx: number[] = [];
  for (const m of structures) {
    if (m.kind !== "differential-pair") continue;
    const c = columnOfKey.get(m.devices[0]);
    if (!c) continue;
    const idx = colIndexById.get(c);
    if (idx !== undefined) pairIdx.push(idx);
  }
  const sourceIdx: number[] = [];
  for (const node of nodes.values()) {
    if (node.kind !== "voltage_source" || rail(node.top)) continue;
    const c = columnOfKey.get(node.key);
    if (!c) continue;
    const idx = colIndexById.get(c);
    if (idx !== undefined) sourceIdx.push(idx);
  }
  const evalOrder = (pos: number[]): number => {
    let score = 0;
    for (let k = 0; k < indexedFlows.length; k++) {
      const f = indexedFlows[k];
      const ia = pos[f.a], ib = pos[f.b];
      if (ia < 0 || ib < 0) continue;
      const dx = ib - ia;
      score += f.w * (Math.abs(dx) + (f.dir && dx < 0 ? 2 : 0));
    }
    for (let k = 0; k < pairIdx.length; k++) {
      const p = pos[pairIdx[k]];
      if (p >= 0) score += p * 2;
    }
    for (let k = 0; k < sourceIdx.length; k++) {
      const p = pos[sourceIdx[k]];
      if (p >= 0) score += p * 30;
    }
    return score;
  };
  // Order non-tail columns with deterministic insertion sweeps.
  const orderColumns = (initial: typeof nonTail) => {
    const n = nonTail.length;
    const orderIdx = initial.map(c => colIndexById.get(c.id)!);
    const pos = new Array<number>(n).fill(-1);
    for (let i = 0; i < orderIdx.length; i++) pos[orderIdx[i]] = i;
    for (let pass = 0; pass < 2; pass++) {
      const snapshot = [...orderIdx];
      for (const col of snapshot) {
        const curIndex = pos[col];
        let best = curIndex;
        let bestScore = evalOrder(pos);
        orderIdx.splice(curIndex, 1);
        for (let k = curIndex; k < orderIdx.length; k++) pos[orderIdx[k]] = k;
        pos[col] = -1;
        const radius = orderIdx.length > 40 ? 5 : orderIdx.length;
        const start = Math.max(0, curIndex - radius);
        const end = Math.min(orderIdx.length, curIndex + radius);
        for (let i = start; i <= end; i++) {
          orderIdx.splice(i, 0, col);
          for (let k = i; k < orderIdx.length; k++) pos[orderIdx[k]] = k;
          const score = evalOrder(pos);
          if (score < bestScore) { best = i; bestScore = score; }
          orderIdx.splice(i, 1);
          for (let k = i; k < orderIdx.length; k++) pos[orderIdx[k]] = k;
          pos[col] = -1;
        }
        orderIdx.splice(best, 0, col);
        for (let k = best; k < orderIdx.length; k++) pos[orderIdx[k]] = k;
      }
    }
    const order = orderIdx.map(i => nonTail[i]);
    // Keep matched-structure columns contiguous at their earliest slot.
    for (const groupIds of structuralGroups) {
      const present = order.filter(c => groupIds.includes(c.id));
      if (present.length < 2) continue;
      const indices = present.map(c => order.indexOf(c));
      const minIndex = Math.min(...indices);
      if (Math.max(...indices) - minIndex === present.length - 1) continue;
      const before = order.slice(0, minIndex);
      const after = order.slice(minIndex).filter(c => !groupIds.includes(c.id));
      order.splice(0, order.length, ...before, ...present, ...after);
    }
    // Keep differential-pair columns adjacent in a stable direction.
    for (const pair of pairColumns) {
      const ia = order.findIndex(c => c.id === pair.a);
      const ib = order.findIndex(c => c.id === pair.b);
      if (ia < 0 || ib < 0 || Math.abs(ia - ib) === 1) continue;
      const wanted = order[ia];
      const other = order.splice(ib, 1)[0];
      const insertAt = Math.min(order.length, order.findIndex(c => c.id === wanted.id) + 1);
      order.splice(insertAt, 0, other);
    }
    return order;
  };
  const seedA = [...nonTail].sort((a, b) =>
    naturalCompare(a.members[0], b.members[0]));
  const orderedA = orderColumns(seedA);
  const orderedB = orderColumns([...orderedA].reverse());
  const costSimple = (list: typeof nonTail) => {
    const x = new Map(list.map((c, i) => [c.id, i]));
    let score = 0;
    for (const f of flows) {
      const ia = x.get(f.a), ib = x.get(f.b);
      if (ia === undefined || ib === undefined) continue;
      const dx = ib - ia;
      score += f.weight * (Math.abs(dx) + (f.directed && dx < 0 ? 2 : 0));
    }
    return score;
  };
  const ordered = costSimple(orderedB) + 1e-6 < costSimple(orderedA) ? orderedB : orderedA;
  const columns = [
    ...ordered.map((c, i) => ({ ...c, order: i })),
    ...columnsRaw.filter(c => c.tail).sort((a, b) =>
      naturalCompare(a.members[0], b.members[0])).map((c, i) => ({ ...c, order: ordered.length + i })),
  ];

  // Validate structure edges are in accepted deterministic order.
  const pitch = Math.max(180, Math.ceil((145 + (opts.nodeNode ?? 35)) / 20) * 20);
  const height = Math.max(120, Math.ceil((110 + (opts.betweenLayers ?? 5)) / 10) * 10);
  return {
    nodes,
    keys,
    structures,
    supply,
    electrical,
    influence,
    pitch,
    height: opts.shape === "compact" ? Math.max(100, height - 10) : height,
    unitOf,
    levelOf,
    naturalRows,
    structuralMinRows,
    acceptedEdges,
    rejectedEdges,
    conflicts,
    tails,
    tailKeys,
    columns,
    flows,
    pairColumns,
    relations,
    opOrientations,
    opOrderingRelations: relations.filter(r => r.source === "op" && r.accepted && r.kind !== "local-orientation").length,
    opRejectedRelations: relations.filter(r => r.source === "op" && !r.accepted).length,
    structureEdges,
    orientationBase,
  };
}

/** Generate a geometry for a target row limit (undefined = natural height).
 *  Splitting history never mutates an existing geometry. */
export function solvePlacementGeometry(
  model: PlacementModel,
  targetRows: number | undefined,
): PlacementGeometry | undefined {
  const T = targetRows;
  if (T !== undefined && T < model.structuralMinRows) {
    return undefined;
  }
  const columns = model.columns;
  // Assign segments to every column.
  const segments: ColumnSegment[] = [];
  const segmentByKey = new Map<string, ColumnSegment>();
  const columnSegments = new Map<string, ColumnSegment[]>();
  const structuralEdgeSet = new Set(model.structureEdges.map(e => `${e.a}\u0000${e.b}`));
  const hasStructuralEdge = (members: string[]) => {
    const set = new Set(members);
    return model.structureEdges.some(e => set.has(e.a) && set.has(e.b));
  };
  for (const col of columns) {
    const members = col.members;
    const levels = members.map(k => model.levelOf.get(k)!);
    const minL = Math.min(...levels), maxL = Math.max(...levels);
    const colSegs: ColumnSegment[] = [];
    if (T === undefined || col.tail || !hasStructuralEdge(members) && maxL - minL < T) {
      // Natural single segment (tail too; tail is centered separately).
      const start = T === undefined ? 0 : Math.floor(minL / T) * T;
      const rows = new Map<string, number>();
      for (const k of members) rows.set(k, Math.max(0, model.levelOf.get(k)! - start));
      const seg: ColumnSegment = {
        id: `${col.id}#0`,
        columnId: col.id,
        baseOrder: col.order,
        members: [...members],
        rows,
        band: 0,
        structural: hasStructuralEdge(members),
        tail: col.tail,
      };
      colSegs.push(seg);
    } else if (hasStructuralEdge(members)) {
      if (maxL - minL >= T) {
        // Structural stack cannot be broken to fit the requested rows.
        return undefined;
      }
      let start = Math.floor(minL / T) * T;
      if (maxL - start >= T) start = Math.max(0, maxL - T + 1);
      const rows = new Map<string, number>();
      for (const k of members) rows.set(k, model.levelOf.get(k)! - start);
      colSegs.push({
        id: `${col.id}#0`, columnId: col.id, baseOrder: col.order, members: [...members],
        rows, band: 0, structural: true, tail: false,
      });
    } else {
      // Free column: fold by global row bands of height T.
      const byBand = new Map<number, string[]>();
      for (const k of members) {
        const band = Math.floor(model.levelOf.get(k)! / T);
        const list = byBand.get(band) ?? [];
        list.push(k);
        byBand.set(band, list);
      }
      const bands = [...byBand.keys()].sort((a, b) => a - b);
      for (const band of bands) {
        const list = [...byBand.get(band)!].sort((a, b) =>
          (model.levelOf.get(a)! - model.levelOf.get(b)!)
          || naturalCompare(a, b));
        const rows = new Map<string, number>();
        for (const k of list) rows.set(k, model.levelOf.get(k)! - band * T);
        colSegs.push({
          id: `${col.id}#${band}`, columnId: col.id, baseOrder: col.order,
          members: list, rows, band, structural: false, tail: false,
        });
      }
    }
    for (const seg of colSegs) {
      segments.push(seg);
      columnSegments.set(col.id, [...(columnSegments.get(col.id) ?? []), seg]);
      for (const k of seg.members) segmentByKey.set(k, seg);
    }
  }
  if (!segmentByKey.size) return undefined;

  // Assign x order: non-tail segments per base column (segments adjacent),
  // tail segments excluded then placed at pair midpoint.
  const orderedSegments = segments.filter(s => !s.tail).sort((a, b) =>
    a.baseOrder - b.baseOrder || a.band - b.band || naturalCompare(a.id, b.id));
  const xSlot = new Map<string, number>();
  orderedSegments.forEach((seg, i) => xSlot.set(seg.id, i));
  const tailSegments = segments.filter(s => s.tail);
  const centerOfSegment = (seg: ColumnSegment): number => {
    if (!seg.tail) return xSlot.get(seg.id)! * model.pitch;
    // Tail column includes the tail device's pair; center between the pair's
    // virtual columns. Fall back to a free slot after the non-tail columns.
    for (const k of seg.members) {
      const pair = model.tails.get(k);
      if (!pair) continue;
      const sa = segmentByKey.get(pair[0]), sb = segmentByKey.get(pair[1]);
      if (!sa || !sb) continue;
      const xa = sa.tail ? 0 : xSlot.get(sa.id)! * model.pitch;
      const xb = sb.tail ? 0 : xSlot.get(sb.id)! * model.pitch;
      if (!sa.tail && !sb.tail) return snap10((xa + xb) / 2);
    }
    return undefined as unknown as number;
  };
  let tailFallback = orderedSegments.length;
  const segX = new Map<string, number>();
  for (const seg of orderedSegments) segX.set(seg.id, xSlot.get(seg.id)! * model.pitch);
  for (const seg of tailSegments) {
    const center = centerOfSegment(seg);
    segX.set(seg.id, Number.isFinite(center) ? center : (tailFallback++) * model.pitch + model.pitch / 2);
  }

  // Orientation base + structural horizontal flips using x centers.
  const centers = new Map<string, Point>();
  const xCenterOf = new Map<string, number>();
  const rowOf = new Map<string, number>();
  for (const seg of segments) {
    const x = segX.get(seg.id)!;
    for (const k of seg.members) {
      const row = seg.rows.get(k) ?? 0;
      rowOf.set(k, row);
      xCenterOf.set(k, x);
      centers.set(k, { x, y: row * model.height });
    }
  }
  const orientations: Record<string, DeviceOrientationLike> = {};
  for (const [k, o] of Object.entries(model.orientationBase)) orientations[k] = { ...o };
  const flip = (key: string, right: boolean) => {
    const existing = orientations[key];
    if (right) orientations[key] = { rot: existing?.rot ?? 0, flip: "h" };
    else if (existing && existing.rot) orientations[key] = { rot: existing.rot, flip: "none" };
    else delete orientations[key];
  };
  for (const m of model.structures) {
    if (m.kind !== "current-mirror" && m.kind !== "cascode-mirror"
      && m.kind !== "shared-bias" && m.kind !== "cross-coupled") continue;
    const xs = m.devices.map(k => centers.get(k)?.x).filter((x): x is number => x !== undefined);
    if (xs.length < 2) continue;
    const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
    for (const k of m.devices) {
      const x = centers.get(k)?.x;
      if (x !== undefined) flip(k, x < mid);
    }
  }
  for (const m of model.structures) {
    if (m.kind !== "differential-pair") continue;
    const [a, b] = m.devices;
    const xa = centers.get(a)?.x, xb = centers.get(b)?.x;
    if (xa === undefined || xb === undefined || xa === xb) continue;
    const reverse = xa > xb;
    flip(a, reverse);
    flip(b, !reverse);
  }
  const rowsSeen = new Set([...rowOf.values()]);
  const rows = rowsSeen.size;
  return {
    centers,
    orientations,
    pitch: model.pitch,
    height: model.height,
    rows,
    targetRows: T,
    segments,
    rowOf,
    xOf: new Map([...xCenterOf.entries()].map(([k, x]) => [k, x / model.pitch])),
    split: segments.length > columns.length,
  };
}

export interface PlacementCostContext {
  limitRows?: number;
  mode?: RowLimitMode;
  /** Routed metrics override the pre-route proxy. */
  routed?: {
    wireLength: number;
    crossings: number;
    bends: number;
  };
}

/** Evaluate the documented quality function on a geometry (proxy or routed). */
export function computePlacementCost(
  model: PlacementModel,
  geometry: PlacementGeometry,
  shape: LayoutShape,
  context: PlacementCostContext = {},
): {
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
} {
  const netPins = new Map<number, Point[]>();
  const pinPoint = (key: string, terminal: string): Point | undefined => {
    const node = model.nodes.get(key);
    const c = geometry.centers.get(key);
    if (!node || !c) return undefined;
    const t = node.device.terminals.find(x => x.name === terminal);
    if (!t) return undefined;
    const local = pinForTerminalLocal(node, terminal);
    const orient = geometry.orientations[key];
    const axisTransform = transformPin(node.axisPin ?? AXIS_TOP_FALLBACK, node.w, node.h, orient);
    const tx = c.x - axisTransform.dx, ty = c.y - node.h / 2;
    if (!local) return { x: c.x, y: c.y };
    const p = transformPin(local, node.w, node.h, orient);
    return { x: tx + p.dx, y: ty + p.dy };
  };
  for (const node of model.nodes.values()) {
    for (const t of node.device.terminals) {
      if (t.netId < 0) continue;
      if (model.supply.byNet.has(t.netId)) continue;
      if (t.name.toUpperCase() === "B") continue;
      const p = pinPoint(node.key, t.name);
      if (!p) continue;
      const list = netPins.get(t.netId) ?? [];
      list.push(p);
      netPins.set(t.netId, list);
    }
  }
  let hpwl = 0;
  let crossingsProxy = 0;
  const boxes: Array<{ net: number; l: number; r: number; t: number; b: number }> = [];
  for (const [net, pins] of netPins) {
    if (pins.length < 2) continue;
    const xs = pins.map(p => p.x), ys = pins.map(p => p.y);
    const l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys);
    hpwl += (r - l) + (b - t);
    boxes.push({ net, l, r, t, b });
  }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (Math.min(a.r, b.r) > Math.max(a.l, b.l) && Math.min(a.b, b.b) > Math.max(a.t, b.t)) {
      // Ignore bounding box overlap that shares only one dimension or is
      // trivially nested; it is only a deterministic proxy.
      crossingsProxy++;
    }
  }
  // Structural expectations at geometry level: equality rows, stack order,
  // tail centering, pair adjacency.
  let structuralViolations = 0, structuralTotal = 0;
  for (const m of model.structures) {
    const keys = m.devices.filter(k => geometry.centers.has(k));
    if (keys.length < 2) continue;
    if (m.kind === "differential-pair") {
      structuralTotal++;
      const [a, b] = keys;
      const ya = geometry.centers.get(a)!.y, yb = geometry.centers.get(b)!.y;
      if (Math.abs(ya - yb) > 1) structuralViolations++;
      const tail = m.devices[2];
      if (tail && geometry.centers.has(tail)) {
        structuralTotal++;
        const tx = geometry.centers.get(tail)!.x;
        const mid = (geometry.centers.get(a)!.x + geometry.centers.get(b)!.x) / 2;
        if (Math.abs(tx - mid) > 1) structuralViolations++;
      }
    } else if (m.kind === "active-load") {
      structuralTotal++;
      const [a, b, c, d] = keys;
      if (a && b && Math.abs(geometry.centers.get(a)!.y - geometry.centers.get(b)!.y) > 1) structuralViolations++;
      if (c && d && Math.abs(geometry.centers.get(c)!.y - geometry.centers.get(d)!.y) > 1) structuralViolations++;
    } else if (m.kind === "cascode" || m.kind === "inverter" || m.kind === "gain-stage") {
      structuralTotal++;
      for (let i = 1; i < keys.length; i++) {
        const yu = geometry.centers.get(keys[i - 1])!.y;
        const yl = geometry.centers.get(keys[i])!.y;
        if (!(yu < yl - 1 || (yu === yl && geometry.centers.get(keys[i - 1])!.x < geometry.centers.get(keys[i])!.x))) {
          // Natural top-to-bottom stack.
          if (!(yu < yl - 1)) structuralViolations++;
        }
      }
    } else if (m.kind === "current-mirror" || m.kind === "cascode-mirror"
      || m.kind === "cross-coupled" || m.kind === "shared-bias") {
      structuralTotal++;
      const y0 = geometry.centers.get(keys[0])!.y;
      for (let i = 1; i < keys.length; i++) {
        const yi = geometry.centers.get(keys[i])!.y;
        // Same level or vertical stack continuation is allowed; scan
        // diagonal drift is a violation.
        if (Math.abs(yi - y0) > model.height * 0.5
          && !geometry.segments.some(s => s.members.includes(keys[0]) && s.members.includes(keys[i]))) {
          structuralViolations++;
          break;
        }
      }
    }
  }
  // Vertical structural edges.
  for (const edge of model.structureEdges) {
    structuralTotal++;
    const ua = geometry.centers.get(edge.a), ub = geometry.centers.get(edge.b);
    if (!ua || !ub) continue;
    const rowA = geometry.rowOf.get(edge.a) ?? 0;
    const rowB = geometry.rowOf.get(edge.b) ?? 0;
    const segA = geometry.segments.find(s => s.members.includes(edge.a));
    const segB = geometry.segments.find(s => s.members.includes(edge.b));
    if (segA && segB && segA === segB) {
      if (rowA >= rowB) structuralViolations++;
    } else if (segA && segB) {
      // Split vertical structures are not allowed in the solver; be strict
      // here as a safety net.
      structuralViolations++;
    }
  }
  const structuralPenalty = structuralTotal ? structuralViolations / structuralTotal : 0;

  // OP relations evaluated on the geometry.
  let opViolations = 0, opAccepted = 0;
  for (const rel of model.relations) {
    if (!rel.accepted) continue;
    opAccepted++;
    if (!relationSatisfied(rel, geometry, model)) opViolations++;
  }
  const voltagePenalty = opAccepted ? opViolations / opAccepted : 0;

  // Directed signal flow backwards penalty (column x order).
  let dirWeight = 0, dirBack = 0;
  for (const f of model.flows) {
    if (!f.directed) continue;
    const a = columnXOf(model, geometry, f.a);
    const b = columnXOf(model, geometry, f.b);
    if (a === undefined || b === undefined) continue;
    dirWeight += f.weight;
    if (b < a) dirBack += f.weight;
  }
  const signalDirection = dirWeight ? dirBack / dirWeight : 0;

  const rows = geometry.rows;
  const shapeHeightWeight = shape === "wide" ? V2_COST_WEIGHTS.height * 2.0
    : shape === "compact" ? V2_COST_WEIGHTS.height * 0.4 : 0;
  const heightPreference = Math.max(0, rows - model.structuralMinRows) * shapeHeightWeight;

  // Whitespace: bounding box area vs occupied symbol footprint.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let symbolArea = 0;
  for (const node of model.nodes.values()) {
    const c = geometry.centers.get(node.key);
    if (!c) continue;
    minX = Math.min(minX, c.x - node.w / 2); maxX = Math.max(maxX, c.x + node.w / 2);
    minY = Math.min(minY, c.y - node.h / 2); maxY = Math.max(maxY, c.y + node.h / 2);
    symbolArea += node.w * node.h;
  }
  const area = Number.isFinite(minX) ? Math.max(1, (maxX - minX) * (maxY - minY)) : 1;
  const excessWhitespace = Math.max(0, 1 - symbolArea / area);
  const limit = context.limitRows;
  const softRowExcess = limit !== undefined ? Math.max(0, geometry.rows - limit) ** 2 : 0;

  const wireLengthRaw = context.routed?.wireLength ?? hpwl;
  const crossingsRaw = context.routed?.crossings ?? crossingsProxy;
  const bendsRaw = context.routed?.bends ?? 0;
  const deviceScale = Math.max(1, model.nodes.size);
  const wireLengthTerm = (wireLengthRaw / deviceScale) * V2_COST_WEIGHTS.wireLength;

  const breakdown = {
    structuralPenalty: structuralPenalty * V2_COST_WEIGHTS.structural,
    voltagePenalty: voltagePenalty * V2_COST_WEIGHTS.voltage,
    crossings: crossingsRaw * V2_COST_WEIGHTS.crossings,
    wireLength: wireLengthTerm,
    bends: bendsRaw * V2_COST_WEIGHTS.bends,
    signalDirection: signalDirection * V2_COST_WEIGHTS.signalDirection,
    heightPreference,
    excessWhitespace: excessWhitespace * V2_COST_WEIGHTS.excessWhitespace,
    softRowExcess: softRowExcess * V2_COST_WEIGHTS.softRowExcess,
    total: 0,
  };
  breakdown.total = breakdown.structuralPenalty + breakdown.voltagePenalty
    + breakdown.crossings + breakdown.wireLength + breakdown.bends
    + breakdown.signalDirection + breakdown.heightPreference
    + breakdown.excessWhitespace + breakdown.softRowExcess;
  return breakdown;
}

function columnXOf(model: PlacementModel, geometry: PlacementGeometry, columnId: string): number | undefined {
  const seg = geometry.segments.find(s => s.columnId === columnId && !s.tail);
  if (seg) return segXOf(model, geometry, seg);
  // Tail columns are centered; use their x if needed.
  const tail = geometry.segments.find(s => s.columnId === columnId);
  if (!tail) return undefined;
  const key = tail.members[0];
  return geometry.centers.get(key)?.x;
}

function segXOf(model: PlacementModel, geometry: PlacementGeometry, seg: ColumnSegment): number | undefined {
  const key = seg.members[0];
  return geometry.centers.get(key)?.x;
}

function pinForTerminalLocal(node: PlacementNode, terminal: string): { dx: number; dy: number } | undefined {
  // Minimal pin map usage; actual pin lookup is done by semanticV2 when
  // routing. For proxy metrics, the center plus a small deterministic offset
  // is sufficient; exact pin positions come from the routed scene.
  void node; void terminal;
  return undefined;
}

/** Evaluate an OP/diagnostic relation on a final geometry. */
export function relationSatisfied(
  rel: PlacementRelationInternal,
  geometry: PlacementGeometry,
  _model?: PlacementModel,
): boolean {
  switch (rel.check.type) {
    case "orientation": {
      const o = geometry.orientations[rel.check.key];
      return (o?.rot ?? 0) === rel.check.rot;
    }
    case "above": {
      const up = geometry.centers.get(rel.check.upper), lo = geometry.centers.get(rel.check.lower);
      const ru = geometry.rowOf.get(rel.check.upper), rl = geometry.rowOf.get(rel.check.lower);
      if (!up || !lo || ru === undefined || rl === undefined) return false;
      if (ru !== rl) return ru < rl;
      return up.x < lo.x;
    }
    case "same-level": {
      const vals = rel.check.keys.map(k => geometry.rowOf.get(k));
      if (vals.some(v => v === undefined)) return false;
      return new Set(vals).size === 1;
    }
    case "rail-boundary":
      return true;
  }
}

/** Candidate target heights for a shape/limit combination. */
export function candidateTargetRows(
  model: PlacementModel,
  shape: LayoutShape,
  maxRows: number | undefined,
): { targets: number[]; baselineRows: number; binding: boolean; infeasible?: string } {
  const baselineRows = model.naturalRows;
  const minRows = Math.max(1, model.structuralMinRows);
  if (maxRows === undefined) {
    const set = new Set<number>([baselineRows]);
    const add = (t: number) => { if (t >= minRows && t <= baselineRows) set.add(t); };
    if (shape === "wide") {
      // Wide prefers horizontal development and lower height: try the
      // half-height and 3/4-height splits; the cost function still decides.
      add(Math.ceil(baselineRows / 2));
      add(Math.ceil((baselineRows * 3) / 4));
      add(baselineRows - 1);
    } else {
      // Analog and Compact start at the natural height and try a small
      // number of nearby tighter heights. The documented cost terms decide;
      // the natural candidate remains the control point.
      add(baselineRows - 1);
      if (baselineRows >= 6) add(baselineRows - 2);
    }
    return {
      targets: [...set].sort((a, b) => a - b),
      baselineRows,
      binding: false,
    };
  }
  if (maxRows >= baselineRows) {
    return { targets: [baselineRows], baselineRows, binding: false };
  }
  const feasible = maxRows >= model.structuralMinRows && maxRows >= 1;
  const targets = new Set<number>();
  targets.add(baselineRows); // Soft may keep the baseline; Strict filters it.
  if (feasible) {
    targets.add(maxRows);
    if (maxRows > 1) targets.add(maxRows - 1);
    // Include a clearly smaller option (for example 8 rows for a 15-row
    // limit) so the search is not limited to N and N-1.
    const half = Math.max(minRows, Math.ceil(maxRows / 2));
    if (half < maxRows - 1) targets.add(half);
  }
  if (!feasible) {
    return {
      targets: [baselineRows],
      baselineRows,
      binding: true,
      infeasible: `Mandatory structural depth ${model.structuralMinRows} exceeds limit ${maxRows}.`,
    };
  }
  return {
    targets: [...targets].filter(t => t >= 1 && t <= baselineRows).sort((a, b) => a - b),
    baselineRows,
    binding: true,
  };
}

/** Ordered x columns of a geometry for signal-flow diagnostics. */
export function columnXMap(model: PlacementModel, geometry: PlacementGeometry): Map<string, number> {
  const out = new Map<string, number>();
  for (const col of model.columns) {
    const x = columnXOf(model, geometry, col.id);
    if (x !== undefined) out.set(col.id, x);
  }
  return out;
}

/** Dominance filter: keep only candidates not dominated by another. */
export function dominanceFilter<T extends { cost: PlacementCostBreakdown }>(items: T[]): { kept: T[]; filtered: number } {
  const kept: T[] = [];
  let filtered = 0;
  const keys: Array<keyof PlacementCostBreakdown> = [
    "structuralPenalty", "voltagePenalty", "crossings", "wireLength", "bends",
    "signalDirection", "heightPreference", "excessWhitespace", "softRowExcess",
  ];
  for (let i = 0; i < items.length; i++) {
    let dominated = false;
    for (let j = 0; j < items.length; j++) {
      if (i === j) continue;
      const a = items[j].cost, b = items[i].cost;
      const noWorse = keys.every(k => a[k] <= b[k] + 1e-9);
      const better = keys.some(k => a[k] < b[k] - 1e-9);
      if (noWorse && better) { dominated = true; break; }
      if (noWorse && !better) {
        // Exact tie: keep deterministic first by total then caller order.
        if (j < i) { dominated = true; break; }
      }
    }
    if (dominated) filtered++;
    else kept.push(items[i]);
  }
  return { kept, filtered };
}

/** Compute routed wire metrics: merged collinear lengths, proper crossings,
 *  and bend count. */
export function measureWireGeometry(wires: Map<number, { polylines: Point[][] }>): {
  wireLength: number;
  crossings: number;
  bends: number;
} {
  let wireLength = 0;
  let bends = 0;
  const segments: Array<{ net: number; x1: number; y1: number; x2: number; y2: number }> = [];
  for (const [net, wire] of wires) {
    for (const line of wire.polylines) {
      const clean = simplifyPoints(line);
      if (clean.length < 2) continue;
      bends += Math.max(0, clean.length - 2);
      for (let i = 1; i < clean.length; i++) {
        const a = clean[i - 1], b = clean[i];
        if (a.x === b.x && a.y === b.y) continue;
        wireLength += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
        segments.push({ net, x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      }
    }
  }
  let crossings = 0;
  for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) {
    const a = segments[i], b = segments[j];
    if (a.net === b.net) continue;
    const aH = a.y1 === a.y2, bH = b.y1 === b.y2;
    if (aH === bH) continue;
    const h = aH ? a : b, v = aH ? b : a;
    const hx1 = Math.min(h.x1, h.x2), hx2 = Math.max(h.x1, h.x2);
    const vy1 = Math.min(v.y1, v.y2), vy2 = Math.max(v.y1, v.y2);
    if (h.y1 > vy1 && h.y1 < vy2 && v.x1 > hx1 && v.x1 < hx2) crossings++;
  }
  return { wireLength, crossings, bends };
}

function simplifyPoints(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const b = out[out.length - 1], a = out[out.length - 2];
    if (b && b.x === p.x && b.y === p.y) continue;
    if (a && b && ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y))) out.pop();
    out.push(p);
  }
  return out;
}

/** Short human-readable summary of accepted/rejected OP relations. */
export function opRelationSummary(model: PlacementModel, geometry: PlacementGeometry): {
  accepted: number;
  rejected: number;
  violations: number;
  details: Array<{
    kind: string; devices: string[]; nets: number[]; domain?: string;
    expected: string; confidence: number; accepted: boolean; satisfied: boolean; reason?: string;
  }>;
} {
  let accepted = 0, rejected = 0, violations = 0;
  const details = model.relations.map(rel => {
    const satisfied = rel.accepted ? relationSatisfied(rel, geometry, model) : false;
    if (rel.accepted) {
      accepted++;
      if (!satisfied) violations++;
    } else rejected++;
    return {
      kind: rel.kind,
      devices: rel.devices,
      nets: rel.nets,
      domain: rel.domain,
      expected: rel.expected,
      confidence: rel.confidence,
      accepted: rel.accepted,
      satisfied,
      reason: rel.reason,
    };
  });
  return { accepted, rejected, violations, details };
}

export type { SupplyProvenanceEntry, SupplyRailRole };
