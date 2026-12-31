/**
 * interactiveAnalogLayout.ts — Layout + routing engine for the
 * interactive analog schematic.
 *
 * Initial layout mirrors the STATIC netlist2svg pipeline (quality
 * parity): each device becomes an ELK node with PORTS at the skin's
 * pin anchors (`portConstraints: FIXED_POS`, same trick as
 * netlist.tsx), hyperedges split into binary driver→consumer edges,
 * ELK layered runs with ORTHOGONAL routing and direction DOWN — and we
 * keep the layout DATA (positions + edge polylines) instead of
 * rendering an SVG string.
 *
 * Drag-time re-routing is LOCAL and synchronous: only the nets
 * touched by the moved device are re-routed, through a scored L/Z
 * candidate router (picks the candidate with least device-bbox
 * overlap). ELK is never run per-frame.
 *
 * Locked devices: elkjs 0.11.1 cannot pin individual nodes (verified
 * empirically — `fixed` keeps coords but never routes edges; layered
 * re-layers everything), so locked devices are EXCLUDED from the ELK
 * graph and their wires are re-routed locally.
 */

import ELK from "elkjs/lib/elk.bundled.js";
import type { AnalogDevice } from "../model/types";
import {
  templateForDevice,
  pinForTerminal,
  mosType,
  type SymbolTable,
} from "../symbols/templates";
import { computeJunctions, type PlacedEdge } from "./junctions";
import { semanticLayout } from "./semantic";
import { semanticLayoutV2 } from "./semanticV2";
import { semanticLayoutV3 } from "./semanticV3";
import { analyzeSupplyDomains, type SupplyAnalysis } from "./supply";
import { railKind, type AnalogStructure } from "./topology";
import type { LayoutStrategy, LayoutDirection, CompactionLevel } from "../symbols/skin";
import {
  resolveElectricalHints,
  validateVerticalPlacement,
  operatingPointStatus,
  deviceElectricalHint,
  deviceHintApplies,
  hintedRailKind,
  type ElectricalLayoutHints,
  type VerticalPlacementOptions,
  type LayoutDiagnostics,
  type LayoutShape,
  type ResolvedElectricalHints,
} from "./electrical";
import { TreeRouter, type Access, type Tree } from "./treeRouter";

// ── Public types ─────────────────────────────────────────────────

export type Point = { x: number; y: number };

export interface Obstacle {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WireData {
  polylines: Point[][];
  junctions: Point[];
  /** Per-edge trace for surgical re-route. When present, only edges
   *  touching a moved device are re-routed; others stay pixel-identical
   *  to the ELK pass. Optional — absent → full re-route. */
  edges?: TracedEdge[];
}

/** One routed edge of a net: the orthogonal wire connecting two device
 *  terminals (or a device terminal to a synthetic hub). `fromKey`/`toKey`
 *  are device keys; `"__hub__"` marks a synthetic N-terminal hub. */
export interface TracedEdge {
  id: string;
  netId: number;
  fromKey: string;
  toKey: string;
  /** Terminal name at each end (from the port id) — used by surgical
   *  re-route to pick the correct pin anchor. */
  fromTerminal: string;
  toTerminal: string;
  polylines: Point[][];
}

/** Anchor paired with its device key + terminal so local routing can
 *  build per-edge traces (surgical re-route). */
export interface AnchorInfo {
  point: Point;
  deviceKey: string;
  terminal: string;
}

export interface InteractiveLayoutResult {
  components?: import("./components").ComponentReport;
  engine?: "semantic" | "elk" | "grid";
  orientations?: Record<string, DeviceOrientationLike>;
  structures?: AnalogStructure[];
  /** Includes every graphical occurrence of a distributed supply. */
  powers?: AnalogDevice[];
  /** Supply symbol kind per power node key as resolved during placement. */
  powerKinds?: Record<string, "vcc" | "gnd">;
  /** Top-left position per node key (devices + VDD/GND + io pins). */
  positions: Record<string, Point>;
  sizes: Record<string, { w: number; h: number }>;
  /** Per-net routed wires (ELK ortho routes on initial layout). */
  wires: Map<number, WireData>;
  bbox: { width: number; height: number };
  /** True when ELK failed and grid fallback was used. */
  usedFallback: boolean;
  /** ELK settings actually applied — same as requested unless ELK kept
   *  failing and the auto-degrade stepped them down. */
  applied?: { strategy: LayoutStrategy; direction: LayoutDirection; compaction: CompactionLevel };
  /** Real, computed placement/electrical diagnostics (optional on legacy results). */
  diagnostics?: LayoutDiagnostics;
}

export interface AnalogLayoutOptions {
  separateIndependentGroups?: boolean;
  experimentalV4?: boolean;
  engine?: "auto" | "semantic" | "elk";
  rails?: "auto" | "continuous" | "distributed";
  vdd?: string;
  gnd?: string;
  /** Emit inputExt io-pin nodes for die-level named nets. */
  showIo?: boolean;
  /** Explicit io net ids (from collectDieWideAnalogDevices). */
  ioNetIds?: Set<number>;
  /** Node keys excluded from ELK placement (locked devices — elkjs
   *  cannot pin individual nodes). Their terminals still count as net
   *  members, so wires re-route locally to their stored anchors. */
  excludeKeys?: Set<string>;
  /** ELK layered node placement strategy (default BRANDES_KOEPF). */
  strategy?: LayoutStrategy;
  /** Layout flow direction (default DOWN — VDD top, GND bottom). */
  direction?: LayoutDirection;
  /** Post-compaction level 0-4 (0=off, 1=LUT, 2=scanline,
   *  3=scanline+sweep, 4=pocket). Default 2, matching the static view. */
  compaction?: CompactionLevel;
  /** Gap between adjacent devices (elk.spacing.nodeNode). Static default 35. */
  nodeNode?: number;
  /** Gap between device layers (elk.layered.spacing.nodeNodeBetweenLayers).
   *  Static default 5. */
  betweenLayers?: number;
  /** Gap between wire and wire (elk.spacing.edgeEdge). Undefined → ELK default. */
  edgeEdge?: number;
  /** Gap between wire and device (elk.spacing.edgeNode). Undefined → ELK default. */
  edgeNode?: number;
  /** Prefer straight edges over balanced placement (elk.layered.nodePlacement.favorStraightEdges).
   *  Always passed explicitly so `false` overrides ELK's orthogonal auto-default
   *  of true. Default true (best for orthogonal schematic layout). */
  favorStraightEdges?: boolean;
  /** Visual-only B pins omitted from the layout graph; net membership stays intact. */
  hiddenMosBulkTerminals?: Set<string>;
  /** Hierarchy blocks (floorplan regions) collapsed into subcircuit
   *  rectangles. When present they are laid out as `kind:"block"` nodes. */
  blocks?: HierarchyBlock[];
  /** Block boundary pins (external nets of the currently-open region).
   *  Rendered as inputExt/outputExt pseudo-devices at the layout edges. */
  blockPins?: Array<{ netId: number; name: string; direction?: "input" | "output" }>;
  /** Precomputed DC operating-point hints (serializable, optional). */
  electricalHints?: ElectricalLayoutHints;
  /** Placement-stage vertical row budget (optional, independent of hints). */
  verticalPlacement?: VerticalPlacementOptions;
  /** Supply-oriented placement shape. Omitted keeps the legacy path. */
  layoutShape?: LayoutShape;
  /** Semantic placement implementation. Omitted selects v3 (production);
   *  "v2" reproduces the frozen v2 solver for comparison. */
  placementVersion?: "v2" | "v3";
  /** Locked device top-left positions (same coordinate contract as
   *  `result.positions`). v2/v3 keep these devices fixed and count their
   *  actual rows when verifying a row limit. */
  lockedPositions?: Record<string, Point>;
}

/**
 * Port specs for a hierarchy block: one West (input) / East (output) stub
 * per external net. Mirror of the static block diagram.
 */
export function blockPorts(b: HierarchyBlock): NodePortSpec[] {
  const size = blockSize(b);
  return blockPortStubs(b, size).map((s) => ({
    pid: s.terminal,
    x: s.dx,
    y: s.dy,
    side: s.isInput ? "WEST" : "EAST",
    netId: b.nets.find((n) => `${n.direction === "input" ? "in" : "out"}_${n.formalName ?? n.name}` === s.terminal)!.netId,
    terminal: s.terminal,
  }));
}

/** Read an optional spacing option, falling back to a per-key default. */
function spacingOf(v: number | undefined, dflt: number): string {
  return v == null ? String(dflt) : String(v);
}

// ── Hierarchy blocks (floorplan regions as subcircuit rectangles) ──

/** A floorplan region collapsed into a schematic block. */
export interface HierarchyBlock {
  /** Region id — becomes the node key (deviceKey = `blk:<regionId>`). */
  regionId: string;
  /** Display name (region.name or id). */
  name: string;
  /** External nets this block exposes as ports:
   *  direction input → pin on the LEFT (WEST), output → RIGHT (EAST). */
  nets: Array<{ netId: number; name: string; formalName?: string; direction?: "input" | "output" }>;
  /** Supply bindings omitted from the drawing, but required to export a Cell call. */
  supplyNets?: HierarchyBlock["nets"];
}

/**
 * A hierarchy block whose child Cell the exporter can emit. The block node
 * only names what it stands for; the region keeps its own devices, its
 * external nets (the Cell's ports) and the layout slot of its canvas view.
 */
export interface HierarchyCellInput {
  /** Stable id shared with the block's `blk:<id>` node key. */
  id: string;
  /** Display name of the block. */
  name: string;
  /** Devices the region contains. */
  devices: AnalogDevice[];
  /** External nets: one Cell pin per entry. */
  pins: HierarchyBlock["nets"];
  /** Persisted layout slot of the region view (`scopeKey(...)`). */
  layoutScopeKey: string;
}

/** Layout height of a block with `n` ports (rows stacked 18px). */
function blockHeight(portCount: number): number {
  return Math.max(48, 22 + portCount * 20);
}
const BLOCK_MIN_WIDTH = 90;
const BLOCK_MAX_WIDTH = 260;

/**
 * Sized block box: width scales with the longest label (block name + port
 * net names) so text fits, height from the number of ports. A small extra
 * pad keeps labels off the box edge (the ELK nodeNode gap is measured from
 * this outer box, so neighbours never touch the rendered block).
 */
export function blockSize(b: HierarchyBlock): { w: number; h: number } {
  const h = blockHeight(b.nets.length) + 12;
  let maxLen = b.name.length;
  for (const n of b.nets) maxLen = Math.max(maxLen, n.name.length);
  // ~7px per glyph at 8-9px font with a small fixed padding + side pad.
  const w = Math.max(BLOCK_MIN_WIDTH, Math.min(BLOCK_MAX_WIDTH, 40 + maxLen * 7 + 16));
  return { w, h };
}

/** Block-relative port stubs: positions + direction, reused by canvas labels. */
export interface BlockPortStub {
  terminal: string;
  netName: string;
  dx: number;
  dy: number;
  isInput: boolean;
}

/** Port stubs for a hierarchy block (inputs left / outputs right). */
export function blockPortStubs(b: HierarchyBlock, size: { w: number; h: number }): BlockPortStub[] {
  const ins = b.nets.filter((n) => n.direction === "input");
  // Netlists declare interface order but not pin direction. Direction stays
  // absent; the existing block-art convention places untyped pins on the
  // output side without claiming that their electrical direction is output.
  const outs = b.nets.filter((n) => n.direction !== "input");
  const inStep = ins.length > 0 ? (size.h - 22) / (ins.length + 1) : 0;
  const outStep = outs.length > 0 ? (size.h - 22) / (outs.length + 1) : 0;
  const stubs: BlockPortStub[] = [];
  ins.forEach((n, i) => stubs.push({ terminal: `in_${n.formalName ?? n.name}`, netName: n.name, dx: 0, dy: 22 + (i + 1) * inStep, isInput: true }));
  outs.forEach((n, i) => stubs.push({ terminal: `out_${n.formalName ?? n.name}`, netName: n.name, dx: size.w, dy: 22 + (i + 1) * outStep, isInput: false }));
  return stubs;
}

/**
 * Build synthetic AnalogDevice nodes for hierarchy blocks. Each block owns
 * terminals named `in_<net>` / `out_<net>` (the canvas routes wires against
 * these + the port lookup), and devicePorts() maps them to WEST/EAST pins.
 */
export function blockDevices(blocks: HierarchyBlock[]): AnalogDevice[] {
  return blocks.map((b) => ({
    id: `blk:${b.regionId}`,
    kind: "block",
    instanceName: `blk:${b.regionId}`,
    layer: "metal1",
    bbox: { x: 0, y: 0, width: 1, height: 1 },
    geometry: {},
    terminals: b.nets.map((n) => ({
      name: `${n.direction === "input" ? "in" : "out"}_${n.formalName ?? n.name}`,
      netId: n.netId,
    })),
  }) as unknown as AnalogDevice);
}

/** Device-key prefix for hierarchy blocks. */
export function isBlockKey(key: string): boolean {
  return key.startsWith("blk:");
}

/** True when the device is a synthetic hierarchy block (not a real device). */
export function isBlockDevice(d: AnalogDevice): boolean {
  return (d.kind as string) === "block";
}

/**
 * External nets of each region: nets used by the region AND (used elsewhere
 * OR a die IO pin). Mirrors the static block diagram's port selection —
 * only cross-region / io nets become block ports.
 */
export function regionExternalNets(
  floorplanDevices: Map<string, AnalogDevice[]>,
  unassigned: AnalogDevice[],
  ioNetIds: Set<number>,
  namedNets: Map<number, string>,
  props: { vdd: string; gnd: string },
  regionNames?: Map<string, string>,
): HierarchyBlock[] {
  const blocks: HierarchyBlock[] = [];
  const usedElsewhere = new Set<number>();
  for (const d of unassigned) {
    for (const t of d.terminals) if (t.netId >= 0) usedElsewhere.add(t.netId);
  }
  const regionNetSets = new Map<string, Set<number>>();
  for (const [rid, devs] of floorplanDevices) {
    const s = new Set<number>();
    for (const d of devs) for (const t of d.terminals) if (t.netId >= 0) s.add(t.netId);
    regionNetSets.set(rid, s);
  }
  const regimeIds = [...regionNetSets.keys()];
  for (let i = 0; i < regimeIds.length; i++) {
    const nets = regionNetSets.get(regimeIds[i])!;
    for (const netId of nets) {
      for (let j = i + 1; j < regimeIds.length; j++) {
        if (regionNetSets.get(regimeIds[j])!.has(netId)) { usedElsewhere.add(netId); break; }
      }
    }
  }

  for (const [rid, devs] of floorplanDevices) {
    if (devs.length === 0) continue;
    const regionNets = regionNetSets.get(rid)!;
    const nets: HierarchyBlock["nets"] = [];
    for (const netId of regionNets) {
      const name = namedNets.get(netId);
      if (!name) continue;
      if (name === props.vdd || name === props.gnd) continue; // global power, not a block port
      if (!usedElsewhere.has(netId) && !ioNetIds.has(netId)) continue; // region-local
      const direction = inferBlockPortDirection(devs, netId);
      nets.push({ netId, name, direction });
    }
    if (nets.length === 0) continue;
    const displayName = regionNames?.get(rid) ?? rid;
    blocks.push({ regionId: rid, name: displayName, nets });
  }
  return blocks;
}

function inferBlockPortDirection(
  regionDevices: AnalogDevice[],
  netId: number,
): "input" | "output" {
  let hasGate = false;
  let hasPassive = false;
  for (const d of regionDevices) {
    for (const t of d.terminals) {
      if (t.netId !== netId) continue;
      if (d.kind === "mos" && t.name === "G") hasGate = true;
      else if ((d.kind === "bjt_npn" || d.kind === "bjt_pnp") && t.name === "B") hasGate = true;
      else if ((d.kind === "jfet_n" || d.kind === "jfet_p") && t.name === "G") hasGate = true;
      else hasPassive = true;
    }
  }
  if (hasGate && hasPassive) return "output"; // inout — treat as output pin
  if (hasGate) return "input";
  return "output";
}

/** Defaults kept aligned with the static skin's <s:layoutEngine>. */
export const INTERACTIVE_ELK_DEFAULTS = {
  nodeNode: 35,
  betweenLayers: 5,
  edgeEdge: 10,
  edgeNode: 12,
} as const;

// ── ELK singleton (same pattern as netlist.tsx) ──────────────────

type ElkLike = { layout: (graph: unknown) => Promise<any> };
const elk: ElkLike = new (ELK as unknown as { new (): ElkLike })();

// ── Device → node helpers ────────────────────────────────────────

export function deviceKey(d: AnalogDevice): string {
  return d.instanceName ?? d.id;
}

interface NodePortSpec {
  pid: string;
  x: number;
  y: number;
  side: string;
  netId: number;
  /** Terminal name (e.g. "D", "S", "G") — used to match the right port
   *  when a device has multiple terminals on the same net. */
  terminal: string;
}

/** All wired terminals of a device as ELK port specs (skin anchors). */
function devicePorts(d: AnalogDevice, table: SymbolTable, opts: AnalogLayoutOptions): NodePortSpec[] {
  const template = templateForDevice(table, d);
  if (!template) return [];
  const sideOf = (pos: string): string =>
    pos === "top" ? "NORTH" : pos === "bottom" ? "SOUTH" : pos === "left" ? "WEST" : "EAST";
  const out: NodePortSpec[] = [];
  for (const term of d.terminals) {
    if (term.netId < 0) continue;
    if (
      term.name.toUpperCase() === "B" &&
      opts.hiddenMosBulkTerminals?.has(`${deviceKey(d)}\u0000B`)
    ) continue;
    const pin = pinForTerminal(d, term.name, template);
    if (!pin) continue;
    out.push({
      pid: pin.pid,
      x: pin.dx,
      y: pin.dy,
      side: sideOf(pin.position),
      netId: term.netId,
      terminal: term.name,
    });
  }
  return out;
}

/** Synthesized power devices: one symbol per power-net. If multiple
 *  netIds share the same power name (e.g. two "GDD nets — common for
 *  substrate connections that aren't wire-connected), a SEPARATE symbol is
 *  created per netId with a unique key ("GND:109"). This avoids key
 *  collisions in positions/portsByKey and lets the user see distinct
 *  power domains. Each symbol has a single terminal. */
export function powerDevices(
  devices: AnalogDevice[],
  namedNets: Map<number, string>,
  opts: AnalogLayoutOptions,
  electrical?: ResolvedElectricalHints,
): AnalogDevice[] {
  const used = new Set<number>();
  for (const b of opts.blocks ?? []) for (const n of b.nets) used.add(n.netId);
  for (const d of devices) for (const t of d.terminals) if (t.netId >= 0) used.add(t.netId);
  const out: AnalogDevice[] = [];
  for (const [netId, name] of namedNets) {
    if (!used.has(netId)) continue;
    if (hintedRailKind(name, netId, opts, electrical)) {
      out.push({
        id: `${name}:${netId}`,
        kind: "power",
        instanceName: `${name}:${netId}`,
        layer: "metal1",
        bbox: { x: 0, y: 0, width: 1, height: 1 },
        terminals: [{ name: "PLUS", netId }],
      } as unknown as AnalogDevice);
    }
  }
  return out;
}

/** Nets that are die-level io (named, not power). */
export function ioNetList(
  devices: AnalogDevice[],
  namedNets: Map<number, string>,
  opts: AnalogLayoutOptions,
): Array<{ netId: number; name: string }> {
  if (!opts.showIo) return [];
  const used = new Set<number>();
  for (const b of opts.blocks ?? []) for (const n of b.nets) used.add(n.netId);
  for (const d of devices) for (const t of d.terminals) if (t.netId >= 0) used.add(t.netId);
  const out: Array<{ netId: number; name: string }> = [];
  for (const [netId, name] of namedNets) {
    if (!used.has(netId)) continue;
    if (railKind(name, opts)) continue;
    if (opts.ioNetIds && !opts.ioNetIds.has(netId)) continue;
    out.push({ netId, name });
  }
  return out;
}

/** Terminal→net membership index used by drag re-routing. */
export function buildNetIndex(
  devices: AnalogDevice[],
  opts: AnalogLayoutOptions,
  extraDevices: AnalogDevice[] = [],
): Map<number, Array<{ deviceKey: string; terminal: string }>> {
  const index = new Map<number, Array<{ deviceKey: string; terminal: string }>>();
  const all = [...devices, ...extraDevices];
  for (const d of all) {
    const key = deviceKey(d);
    for (const term of d.terminals) {
      if (term.netId < 0) continue;
      let list = index.get(term.netId);
      if (!list) index.set(term.netId, (list = []));
      list.push({ deviceKey: key, terminal: term.name });
    }
  }
  return index;
}

/**
 * Port role of a terminal, mirroring the STATIC netlist2svg convention
 * (derived from the vendored bundle's classification):
 *
 *   - skin pin `s:position` top → input, bottom → output;
 *   - left/right pins → the explicit `port_directions` netlist2svgFormat
 *     assigns (NMOS D input / S output; PMOS S input / D output; BJT
 *     E output; JFET S output; MOS G/B and BJT B input);
 *   - power: vcc (A bottom) is the driver of its rail, gnd (A top) is a
 *     SINK (the rail is driven by e.g. NMOS S terminals);
 *   - io pseudo-nodes are inputExt = input.
 *
 * Undefined role → device is neither a driver nor consumer in ELK edge
 * terms, but still participates in the final routing (bridge/fallback).
 */
export type PortRole = "input" | "output" | undefined;

function roleFromPosition(position: string, d: AnalogDevice): PortRole {
  // The STATIC bundle classifies pins by skin position first:
  //   top → input, bottom → output
  // and only left/right pins go through explicit port_directions
  // (netlist2svgFormat: MOS G/B input, BJT B input, JFET G input;
  //  passive/diode left → input, right → output as ELK default).
  if (position === "top") return "input";
  if (position === "bottom") return "output";
  const kind = d.kind;
  if (kind === "mos") return "input"; // G/B are always inputs
  if (kind === "bjt_npn" || kind === "bjt_pnp") return "input"; // B left
  if (kind === "jfet_n" || kind === "jfet_p") return "input"; // G left
  // passives/diodes/generic with left/right pins: ELK position default
  return position === "left" ? "input" : "output";
}

/** Driver terminal of a net: prefer a port-directions "output" pin
 *  (NMOS S, PMOS D, BJT E), else the first terminal. Mirrors the
 *  port_directions netlist2svgFormat assigns for the static view.
 *  Kept for fallback path (bridge routing) only; edge building uses
 *  `portRole` (static multi-driver convention). */
function driverOf(netTerminals: Array<{ deviceKey: string; device: AnalogDevice; terminal: string }>): string {
  for (const t of netTerminals) {
    const kind = t.device.kind;
    if (kind === "mos") {
      const isP = mosType(t.device) === "pmos";
      if (t.terminal === (isP ? "D" : "S")) return t.deviceKey;
    } else if (kind === "bjt_npn" || kind === "bjt_pnp") {
      if (t.terminal === "E") return t.deviceKey;
    } else if (kind === "jfet_n" || kind === "jfet_p") {
      if (t.terminal === "S") return t.deviceKey;
    }
  }
  return netTerminals[0]?.deviceKey ?? "";
}

/** Fan-out guard for power rails / bus nets: a net with N drivers × M
 *  consumers would otherwise issue N×M ELK edges and both explode the
 *  graph and risk a layered-crash. Above this product we collapse to a
 *  single (hub) driver → all consumers, matching how a rail is drawn. */
const MAX_EDGES_PER_NET = 48;

// ── ELK graph build + run ────────────────────────────────────────

const POWER_TEMPLATE_SIZE = { vcc: { w: 20, h: 30 }, gnd: { w: 20, h: 30 }, io: { w: 30, h: 20 } };

/** Run the full ELK-with-ports layout (async).
 *
 * Settings degradation: ELK layered with BRANDES_KOEPF + heavy
 * post-compaction is known to throw on some large graphs (same as the
 * static view). Instead of dropping straight to grid we step the
 * requested settings down — compaction requested→0, then strategy
 * BRANDES_KOEPF→INTERACTIVE→SIMPLE — and only fall back to grid if
 * everything fails. The settings actually applied are reported in
 * `result.applied` so the UI can show the degradation. */
export async function runInteractiveLayout(
  devices: AnalogDevice[],
  namedNets: Map<number, string>,
  table: SymbolTable,
  opts: AnalogLayoutOptions = {},
): Promise<InteractiveLayoutResult> {
  validateVerticalPlacement(opts.verticalPlacement);
  const electrical = resolveElectricalHints(opts.electricalHints, devices, namedNets);
  const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  if ((opts.engine ?? (opts.strategy ? "elk" : "auto")) !== "elk") {
    if (opts.layoutShape !== undefined) {
      const semantic = opts.placementVersion === "v2"
        ? semanticLayoutV2(devices, namedNets, table, opts)
        : semanticLayoutV3(devices, namedNets, table, opts);
      if (semantic) return semantic;
    }
    const layout = semanticLayout(devices, namedNets, table, opts);
    if (layout) {
      const version = opts.placementVersion === "v2" ? "v2" : "v3";
      const lockedMissing = [...(opts.excludeKeys ?? [])].some(key =>
        devices.some(d => deviceKey(d) === key) && !(key in (opts.lockedPositions ?? {})));
      const reason = lockedMissing
        ? `missing-locked-coords: ${version} cannot place excluded keys without stored coordinates; legacy semantic path used`
        : (opts.direction && opts.direction !== "DOWN") || opts.blockPins?.length
          || devices.some(d => d.terminals.length < 2)
          ? `unsupported-backend: ${version} does not support this direction/block-pin/device shape; legacy semantic path used`
          : `supply-oriented ${version} declined or was not selected; legacy semantic path used`;
      return annotateFallbackDiagnostics(
        layout, opts, devices, namedNets, electrical, reason,
      );
    }
  }
  const strategy = opts.strategy ?? "BRANDES_KOEPF";
  const direction = opts.direction ?? "DOWN";
  const requestedCompaction = opts.compaction ?? 2;
  const strategyOrder: LayoutStrategy[] =
    strategy === "BRANDES_KOEPF" ? ["BRANDES_KOEPF", "INTERACTIVE", "SIMPLE"]
    : strategy === "INTERACTIVE" ? ["INTERACTIVE", "SIMPLE"]
    : ["SIMPLE"];

  for (let si = 0; si < strategyOrder.length; si++) {
    const s = strategyOrder[si];
    // Later (fallback) strategies start from a moderate compaction so a
    // catastrophic graph doesn't burn through every level again.
    const startCompaction = si === 0 ? requestedCompaction : Math.min(requestedCompaction, 2);
    for (let c = startCompaction; c >= 0; c--) {
      try {
        const elkStarted = clock();
        const res = await elkInteractiveLayout(devices, namedNets, table, {
          ...opts,
          strategy: s,
          direction,
          compaction: c as CompactionLevel,
        });
        const elkMs = clock() - elkStarted;
        res.applied = { strategy: s, direction, compaction: c as CompactionLevel };
        res.engine = "elk";
        return finalizeNonSemanticLayout(res, devices, namedNets, table, opts, electrical, elkMs);
      } catch (err) {
        console.warn(
          `[interactiveAnalogLayout] ELK failed (strategy=${s}, compaction=${c}, direction=${direction}), degrading:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }
  console.warn("[interactiveAnalogLayout] all ELK settings failed — grid fallback");
  const grid = gridFallback(devices, namedNets, table, opts);
  return finalizeNonSemanticLayout(grid, devices, namedNets, table, opts, electrical, 0);
}

/** Row cluster index for devices in an arbitrary (ELK/grid) placement. */
function countDeviceRows(
  devices: AnalogDevice[],
  positions: Record<string, Point>,
  sizes: Record<string, { w: number; h: number }>,
): { rows: number; rowsByKey: Map<string, number>; clusters: number[] } {
  const entries = devices
    .map(d => {
      const key = deviceKey(d);
      const p = positions[key];
      const s = sizes[key] ?? { w: 30, h: 40 };
      return p ? { key, y: p.y + s.h / 2, h: s.h } : undefined;
    })
    .filter((e): e is { key: string; y: number; h: number } => !!e);
  if (!entries.length) return { rows: 0, rowsByKey: new Map(), clusters: [] };
  const avgH = entries.reduce((s, e) => s + e.h, 0) / entries.length;
  const eps = Math.max(15, avgH * 0.35);
  const sorted = [...entries].sort((a, b) => a.y - b.y || a.key.localeCompare(b.key));
  const clusters: number[] = [];
  const rowsByKey = new Map<string, number>();
  let row = -1, last = -Infinity;
  for (const e of sorted) {
    if (row < 0 || e.y - last > eps) {
      row++;
      clusters.push(e.y);
    }
    rowsByKey.set(e.key, row);
    last = e.y;
  }
  return { rows: row + 1, rowsByKey, clusters };
}

/** Apply OP rotations and the placement-stage row budget to an ELK/grid
 * layout, then re-route because pin anchors moved. When neither feature is
 * active the result is returned unchanged apart from computed diagnostics. */
function finalizeNonSemanticLayout(
  result: InteractiveLayoutResult,
  devices: AnalogDevice[],
  namedNets: Map<number, string>,
  table: SymbolTable,
  opts: AnalogLayoutOptions,
  electrical: ResolvedElectricalHints,
  baseMs: number,
): InteractiveLayoutResult {
  const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const started = clock();
  const positions = result.positions;
  const sizes = result.sizes;
  const diagnosticsWarnings = [...electrical.warnings];
  const requestedRows = opts.verticalPlacement?.maxRows;
  const rowMode = opts.verticalPlacement?.mode ?? "soft";

  // OP rotations are graphical only and stay limited to two-terminal devices.
  let opOrientations = 0;
  let orientationsChanged = false;
  let orientations: Record<string, DeviceOrientationLike> | undefined = result.orientations
    ? { ...result.orientations } : undefined;
  for (const d of devices) {
    if (d.kind === "mos" || d.kind === "bjt_npn" || d.kind === "bjt_pnp") continue;
    const key = deviceKey(d);
    if (!positions[key]) continue;
    const pe = deviceElectricalHint(d, electrical);
    if (!deviceHintApplies(pe, electrical.influence)) continue;
    opOrientations++;
    const next = pe.orientation;
    const prev = orientations?.[key];
    const prevRot = prev?.rot ?? 0;
    const prevFlip = prev?.flip ?? "none";
    if (prevRot !== next.rot || prevFlip !== next.flip) orientationsChanged = true;
    if (!prev || prevRot !== next.rot || prevFlip !== next.flip) {
      orientations = orientations ?? {};
      orientations[key] = next;
    }
  }
  if (orientations) result.orientations = orientations;

  // Row budget: reflow at row boundaries when the placement exceeds maxRows.
  let rowLimitApplied = false;
  let reflowed = false;
  const before = countDeviceRows(devices, positions, sizes);
  if (requestedRows !== undefined && before.rows > requestedRows) {
    rowLimitApplied = true;
    reflowed = reflowDeviceRows(result, devices, opts, requestedRows);
    if (reflowed) repositionAuxiliaryNodes(result, devices, namedNets, opts);
  }

  let wiresUpdated = false;
  if (orientationsChanged || reflowed) {
    const wires = rerouteNonSemantic(result, devices, namedNets, table, opts);
    if (wires) {
      result.wires = wires;
      let maxX = 0, maxY = 0;
      for (const [key, p] of Object.entries(result.positions)) {
        maxX = Math.max(maxX, p.x + (result.sizes[key]?.w ?? 30));
        maxY = Math.max(maxY, p.y + (result.sizes[key]?.h ?? 40));
      }
      result.bbox = { width: maxX + 16, height: maxY + 16 };
      wiresUpdated = true;
    }
  }
  const after = countDeviceRows(devices, result.positions, result.sizes);
  // Locked devices are excluded from the fresh placement (their stored
  // positions live in the host store). Each locked device can occupy a
  // distinct row, so use their count as a conservative lower bound.
  const lockedCount = devices.filter(d => opts.excludeKeys?.has(deviceKey(d))).length;
  const reportedRows = Math.max(after.rows, lockedCount);
  const rowLimitSatisfied = requestedRows === undefined || reportedRows <= requestedRows;
  const strictFailure = requestedRows !== undefined && rowMode === "strict" && !rowLimitSatisfied;
  if (strictFailure) diagnosticsWarnings.push(`Strict row limit ${requestedRows} could not be satisfied (actual ${reportedRows}).`);
  else if (requestedRows !== undefined && !rowLimitSatisfied) {
    diagnosticsWarnings.push(`Soft row limit ${requestedRows} exceeded (actual ${reportedRows}); locked devices or constraints could not be folded.`);
  }
  const placementMs = baseMs + (clock() - started);
  const backend = result.engine === "grid" ? "grid" : result.usedFallback ? "grid" : "elk";
  const diagnostics: LayoutDiagnostics = {
    strategy: electrical.active ? (backend === "grid" ? "Grid + OP" : "ELK + OP") : (backend === "grid" ? "Grid" : "ELK"),
    operatingPoint: operatingPointStatus(opts.electricalHints, electrical),
    backend,
    mappedNets: electrical.mappedNets,
    totalNets: electrical.totalNets,
    usableHints: electrical.usableHints,
    ignoredHints: electrical.ignoredHints,
    ignored: electrical.ignored,
    influence: electrical.active ? electrical.influence : undefined,
    requestedRows,
    actualRows: reportedRows,
    rowLimitMode: requestedRows !== undefined ? rowMode : undefined,
    rowLimitSatisfied,
    rowLimitApplied,
    rowViolations: requestedRows === undefined ? 0 : Math.max(0, reportedRows - requestedRows),
    opOrientations,
    opOrderingRelations: 0,
    semanticGroups: 0,
    semanticGroupsPreserved: 0,
    placementMs,
    routingMs: wiresUpdated ? clock() - started : 0,
    warnings: diagnosticsWarnings,
    confidenceWarnings: electrical.confidenceWarnings,
    ...(strictFailure ? { strictFailure: true } : {}),
  };
  result.diagnostics = diagnostics;
  const fallbackVersion = opts.placementVersion === "v2" ? "v2" : "v3";
  const fallbackLockedMissing = [...(opts.excludeKeys ?? [])].some(key =>
    devices.some(d => deviceKey(d) === key) && !(key in (opts.lockedPositions ?? {})));
  const fallbackReason = opts.engine === "elk"
    ? "explicit ELK backend requested; supply-oriented v2 placement does not run on ELK"
    : fallbackLockedMissing
      ? `missing-locked-coords: ${fallbackVersion} cannot place excluded keys without stored coordinates; ELK/grid fallback used`
      : (opts.direction && opts.direction !== "DOWN") || opts.blockPins?.length
        || devices.some(d => d.terminals.length < 2)
        ? `unsupported-backend: ${fallbackVersion} does not support this direction/block-pin/device shape; ELK/grid fallback used`
        : "ELK/grid fallback; supply-oriented v2 placement declined or was not selected";
  return annotateFallbackDiagnostics(
    result, opts, devices, namedNets, electrical, fallbackReason,
  );
}

/** Mark a legacy/ELK/grid fallback explicitly when a layout shape was
 * requested. Never reports a verified Strict result when the legacy path
 * relied on row folding or exceeded the limit. */
function annotateFallbackDiagnostics(
  result: InteractiveLayoutResult,
  opts: AnalogLayoutOptions,
  devices: AnalogDevice[],
  namedNets: Map<number, string>,
  electrical: ResolvedElectricalHints,
  reason: string,
): InteractiveLayoutResult {
  const shape = opts.layoutShape;
  const d = result.diagnostics;
  if (shape === undefined || !d) return result;
  const requestedRows = opts.verticalPlacement?.maxRows;
  const mode = opts.verticalPlacement?.mode;
  const strict = mode === "strict" && requestedRows !== undefined;
  const actualRows = d.actualRows;
  const within = requestedRows === undefined || actualRows <= requestedRows;
  const legacyFold = d.rowLimitApplied === true;
  const satisfied = within && !(strict && legacyFold);
  const strictFailed = strict && !satisfied;
  // Locked devices keep their stored Y coordinates across backends. If they
  // already occupy more rows than Strict allows, the limit is provably
  // impossible even when v3 declined before producing its own diagnostics.
  const validLocks = Object.entries(opts.lockedPositions ?? {})
    .filter(([key, p]) => devices.some(device => deviceKey(device) === key) && Number.isFinite(p?.y));
  const lockedRows = new Set(validLocks.map(([, p]) => Math.round(p.y))).size;
  const lockedRowConflict = strictFailed && requestedRows !== undefined
    && validLocks.length > 0 && lockedRows > requestedRows
    && reason.includes("declined or was not selected");
  if (strictFailed) {
    d.strictFailure = true;
    d.rowLimitSatisfied = false;
    d.warnings = [
      ...d.warnings,
      lockedRowConflict
        ? `Strict row limit ${requestedRows} is impossible: ${validLocks.length} locked device(s) occupy ${lockedRows} rows at stored Y coordinates (${reason})`
        : `Strict row limit ${requestedRows} is not verified in legacy fallback (${reason})`
          + `${legacyFold ? "; legacy row folding is not accepted as a Strict v2 result" : `; actual ${actualRows}`}.`,
    ];
  }
  let supply: SupplyAnalysis;
  try {
    supply = analyzeSupplyDomains(devices, namedNets, opts, electrical);
  } catch {
    supply = { rails: [], domains: [], conflicts: [], byNet: new Map(), domainByDevice: new Map() };
  }
  d.layoutShape = "legacy";
  d.placementVersion = "v1";
  d.search = {
    shape: "legacy",
    requestedShape: shape,
    backendRequested: opts.engine ?? "auto",
    backendSelected: d.backend,
    backendFallbackReason: reason,
    naturalHeight: actualRows,
    baselineRows: actualRows,
    selectedHeight: actualRows,
    logicalRows: actualRows,
    candidateCount: 1,
    routedFinalists: 1,
    selectedCandidate: "legacy-fallback",
    dominanceFiltered: 0,
    request: {
      requestedRows,
      mode: requestedRows !== undefined ? mode : undefined,
      binding: requestedRows !== undefined && !within,
      searchAttempted: false,
      geometryChanged: false,
      satisfied,
    },
    candidates: [{
      id: "legacy-fallback",
      targetRows: actualRows,
      actualRows,
      width: result.bbox.width,
      height: result.bbox.height,
      accepted: satisfied,
      reason: strictFailed ? reason : undefined,
      routed: true,
    }],
    supplyRails: supply.rails.map(r => ({
      netId: r.netId,
      name: r.name,
      role: r.role,
      provenance: r.provenance,
      connections: r.connections,
    })),
    supplyDomains: supply.domains.map(dom => ({
      id: dom.id,
      topRails: dom.topRails,
      bottomRails: dom.bottomRails,
      referenceRails: dom.referenceRails,
      devices: dom.devices,
      provenance: dom.provenance,
    })),
    supplyConflicts: supply.conflicts,
    railMode: opts.rails ?? "auto",
    railModeEffective: {},
    opRelations: { accepted: d.opOrderingRelations, rejected: 0, violations: 0 },
    ...(strictFailed ? {
      strictFailureReason: lockedRowConflict
        ? `proven-conflict: ${validLocks.length} locked device(s) occupy ${lockedRows} rows at stored Y coordinates, exceeding Strict limit ${requestedRows}`
        : reason.startsWith("missing-locked-coords")
          ? reason
          : reason.startsWith("unsupported-backend")
            ? reason
            : `legacy-fallback: ${reason}`,
      strictFailureKind: (lockedRowConflict
        ? "proven-conflict"
        : reason.startsWith("missing-locked-coords")
          ? "missing-locked-coords"
          : "unsupported-backend") as NonNullable<NonNullable<LayoutDiagnostics["search"]>["strictFailureKind"]>,
    } : {}),
    timings: { analysisMs: 0, candidatesMs: 0, routingMs: d.routingMs, totalMs: d.placementMs + d.routingMs },
  };
  return result;
}

/** Fold an over-tall arbitrary placement into horizontal chunks at whole-row
 * boundaries. Locked devices stay untouched at their stored positions. */
function reflowDeviceRows(
  result: InteractiveLayoutResult,
  devices: AnalogDevice[],
  opts: AnalogLayoutOptions,
  maxRows: number,
): boolean {
  const { positions, sizes } = result;
  const locked = opts.excludeKeys ?? new Set<string>();
  const movable = devices.filter(d => positions[deviceKey(d)] && !locked.has(deviceKey(d)));
  if (movable.length < 2) return false;
  const rowInfo = countDeviceRows(movable, positions, sizes);
  if (rowInfo.rows <= maxRows) return false;

  // Column clusters by x centre preserve the existing left-to-right branches.
  const entries = movable.map(d => {
    const key = deviceKey(d);
    const p = positions[key];
    const s = sizes[key] ?? { w: 30, h: 40 };
    return { key, cx: p.x + s.w / 2, cy: p.y + s.h / 2, w: s.w, h: s.h };
  });
  const avgW = entries.reduce((s, e) => s + e.w, 0) / entries.length;
  const avgH = entries.reduce((s, e) => s + e.h, 0) / entries.length;
  const xEps = Math.max(20, avgW * 0.6);
  const sortedX = [...entries].sort((a, b) => a.cx - b.cx || a.key.localeCompare(b.key));
  const colOf = new Map<string, number>();
  let col = -1, lastX = -Infinity;
  for (const e of sortedX) {
    if (col < 0 || e.cx - lastX > xEps) col++;
    colOf.set(e.key, col);
    lastX = e.cx;
  }
  const columns = col + 1;
  const levels = [...new Set(rowInfo.rowsByKey.values())].sort((a, b) => a - b);
  const rowIndex = new Map(levels.map((v, i) => [v, i]));

  const pitch = Math.max(180, Math.ceil((145 + (opts.nodeNode ?? 35)) / 20) * 20);
  const height = Math.max(120, Math.ceil((110 + (opts.betweenLayers ?? 5)) / 10) * 10);
  let originX = 60;
  let originY = 60;
  if (locked.size) {
    let maxRight = -Infinity, minTop = Infinity;
    for (const key of locked) {
      const p = positions[key];
      if (!p) continue;
      maxRight = Math.max(maxRight, p.x + (sizes[key]?.w ?? 30));
      minTop = Math.min(minTop, p.y);
    }
    if (Number.isFinite(maxRight)) originX = Math.ceil((maxRight + 100) / 10) * 10;
    if (Number.isFinite(minTop)) originY = Math.floor(minTop / 10) * 10;
  }
  // Chunk-major emission: each chunk is a horizontal band of columns, so a
  // long vertical chain is read left-to-right across chunk blocks.
  const maxChunk = Math.max(...entries.map(e => Math.floor(rowIndex.get(rowInfo.rowsByKey.get(e.key)!)! / maxRows)));
  const byCol = new Map<number, typeof entries>();
  for (const e of entries) {
    const list = byCol.get(colOf.get(e.key)!) ?? [];
    list.push(e);
    byCol.set(colOf.get(e.key)!, list);
  }
  for (const list of byCol.values()) list.sort((a, b) => rowInfo.rowsByKey.get(a.key)! - rowInfo.rowsByKey.get(b.key)! || a.key.localeCompare(b.key));
  let outCol = 0;
  for (let chunk = 0; chunk <= maxChunk; chunk++) {
    for (let c = 0; c < columns; c++) {
      const list = byCol.get(c) ?? [];
      const chunkEntries = list.filter(e => Math.floor(rowIndex.get(rowInfo.rowsByKey.get(e.key)!)! / maxRows) === chunk);
      if (!chunkEntries.length) continue;
      // Keep one device per row per emitted column; duplicate rows become
      // adjacent sub-columns rather than overlapping.
      const byRow = new Map<number, typeof entries>();
      for (const e of chunkEntries) {
        const row = rowIndex.get(rowInfo.rowsByKey.get(e.key)!)! % maxRows;
        const group = byRow.get(row) ?? [];
        group.push(e);
        byRow.set(row, group);
      }
      const maxParallel = Math.max(...[...byRow.values()].map(g => g.length));
      for (let pass = 0; pass < maxParallel; pass++) {
        const slot = chunkEntries.filter(e => {
          const row = rowIndex.get(rowInfo.rowsByKey.get(e.key)!)! % maxRows;
          const group = byRow.get(row)!;
          return group[pass] === e;
        }).sort((a, b) => rowInfo.rowsByKey.get(a.key)! - rowInfo.rowsByKey.get(b.key)!);
        if (!slot.length) continue;
        const x = originX + outCol * pitch;
        outCol++;
        for (const e of slot) {
          const row = rowIndex.get(rowInfo.rowsByKey.get(e.key)!)! % maxRows;
          const s = sizes[e.key] ?? { w: 30, h: 40 };
          positions[e.key] = {
            x: Math.round(x + (pitch - s.w) / 2),
            y: Math.round(originY + row * height + (height - s.h) / 2),
          };
        }
      }
    }
  }
  return true;
}

/** Re-anchor power/io/block-pin/block nodes around a reflowed device area. */
function repositionAuxiliaryNodes(
  result: InteractiveLayoutResult,
  devices: AnalogDevice[],
  namedNets: Map<number, string>,
  opts: AnalogLayoutOptions,
) {
  const { positions, sizes } = result;
  const deviceKeys = new Set(devices.map(deviceKey));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const key of deviceKeys) {
    const p = positions[key];
    if (!p) continue;
    const s = sizes[key] ?? { w: 30, h: 40 };
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + s.w); maxY = Math.max(maxY, p.y + s.h);
  }
  if (!Number.isFinite(minX)) return;
  const netCenters = new Map<number, Point[]>();
  for (const d of devices) {
    const p = positions[deviceKey(d)];
    if (!p) continue;
    const s = sizes[deviceKey(d)] ?? { w: 30, h: 40 };
    for (const t of d.terminals) {
      if (t.netId < 0) continue;
      const list = netCenters.get(t.netId) ?? [];
      list.push({ x: p.x + s.w / 2, y: p.y + s.h / 2 });
      netCenters.set(t.netId, list);
    }
  }
  const anchorOf = (netId: number, fallbackX: number, fallbackY: number): Point => {
    const list = netCenters.get(netId);
    if (!list?.length) return { x: fallbackX, y: fallbackY };
    return {
      x: (Math.min(...list.map(p => p.x)) + Math.max(...list.map(p => p.x))) / 2,
      y: (Math.min(...list.map(p => p.y)) + Math.max(...list.map(p => p.y))) / 2,
    };
  };
  for (const power of powerDevices(devices, namedNets, opts)) {
    const key = deviceKey(power);
    if (!(key in positions)) continue;
    const net = power.terminals[0].netId;
    const low = railKind(namedNets.get(net) ?? "", opts) === "gnd";
    const c = anchorOf(net, (minX + maxX) / 2, low ? maxY : minY);
    const x = Math.round(c.x / 10) * 10;
    const y = low ? maxY + 50 : minY - 50;
    positions[key] = { x: x - 10, y: y + (low ? 25 : -40) };
    sizes[key] = { w: 20, h: 30 };
  }
  for (const io of ioNetList(devices, namedNets, opts)) {
    const key = `io:${io.netId}`;
    if (!(key in positions)) continue;
    const c = anchorOf(io.netId, maxX + 80, (minY + maxY) / 2);
    positions[key] = { x: Math.round((maxX + 80) / 10) * 10, y: Math.round(c.y / 10) * 10 - 10 };
    sizes[key] = { w: 30, h: 20 };
  }
  for (const bp of opts.blockPins ?? []) {
    const key = `bp:${bp.netId}`;
    if (!(key in positions)) continue;
    const isInput = bp.direction === "input";
    const c = anchorOf(bp.netId, (minX + maxX) / 2, (minY + maxY) / 2);
    positions[key] = {
      x: Math.round((isInput ? minX - 100 : maxX + 70) / 10) * 10,
      y: Math.round(c.y / 10) * 10 - 10,
    };
    sizes[key] = { w: 30, h: 20 };
  }
  if (opts.blocks?.length) {
    const x = Math.round((maxX + 160) / 10) * 10;
    let y = Math.round(minY / 10) * 10;
    for (const block of opts.blocks) {
      const key = `blk:${block.regionId}`;
      if (!(key in positions)) continue;
      const size = blockSize(block);
      positions[key] = { x, y };
      sizes[key] = size;
      y += size.h + 60;
    }
  }
}

/** Re-route every net after an OP rotation or row reflow using the same
 * local obstacle-aware router as the grid fallback. */
function rerouteNonSemantic(
  result: InteractiveLayoutResult,
  devices: AnalogDevice[],
  namedNets: Map<number, string>,
  table: SymbolTable,
  opts: AnalogLayoutOptions,
): Map<number, WireData> | undefined {
  const { positions, sizes } = result;
  const orientations = result.orientations ?? {};
  type PostAccess = Access & { anchor: AnchorInfo };
  const accesses = new Map<number, PostAccess[]>();
  const add = (netId: number, info: PostAccess) => {
    if (netId < 0) return;
    const list = accesses.get(netId) ?? [];
    list.push(info);
    accesses.set(netId, list);
  };
  const snap = (n: number) => Math.round(n / 10) * 10;
  for (const d of devices) {
    const key = deviceKey(d);
    const pos = positions[key];
    const template = templateForDevice(table, d);
    if (!pos || !template) continue;
    const o = orientations[key];
    const w = template.width, h = template.height;
    const cx = pos.x + w / 2, cy = pos.y + h / 2;
    for (const t of d.terminals) {
      if (t.netId < 0) continue;
      if (t.name.toUpperCase() === "B" && opts.hiddenMosBulkTerminals?.has(`${key}\u0000B`)) continue;
      const local = pinForTerminal(d, t.name, template);
      if (!local) continue;
      const tp = transformPin(local, w, h, o);
      const pin = { x: pos.x + tp.dx, y: pos.y + tp.dy };
      const end = Math.abs(pin.x - cx) < 0.01
        ? { x: snap(cx), y: snap(cy + Math.sign(pin.y - cy || 1) * 30) }
        : { x: snap(cx + Math.sign(pin.x - cx) * (local.position === "left" ? 40 : 20)), y: snap(cy) };
      add(t.netId, {
        key, terminal: t.name, pin, end,
        anchor: { point: pin, deviceKey: key, terminal: t.name },
      });
    }
  }
  const deviceObstacles = Object.entries(positions).map(([key, p]) =>
    deviceObstacle(p, sizes[key] ?? { w: 30, h: 40 }, orientations[key]),
  );
  let minBoxY = Infinity, maxBoxY = -Infinity;
  for (const b of deviceObstacles) { minBoxY = Math.min(minBoxY, b.y); maxBoxY = Math.max(maxBoxY, b.y + b.h); }
  const railTop = Number.isFinite(minBoxY) ? Math.floor((minBoxY - 60) / 10) * 10 : 0;
  const railBottom = Number.isFinite(maxBoxY) ? Math.ceil((maxBoxY + 60) / 10) * 10 : 0;
  for (const power of powerDevices(devices, namedNets, opts)) {
    const key = deviceKey(power);
    const pos = positions[key];
    if (!pos) continue;
    const low = railKind(namedNets.get(power.terminals[0].netId) ?? "", opts) === "gnd";
    const pin = { x: snap(pos.x + 10), y: pos.y + (low ? -15 : 30) };
    const end = { x: pin.x, y: low ? railBottom : railTop };
    add(power.terminals[0].netId, {
      key, terminal: "PLUS", pin, end,
      anchor: { point: pin, deviceKey: key, terminal: "PLUS" },
    });
  }
  for (const io of ioNetList(devices, namedNets, opts)) {
    const key = `io:${io.netId}`;
    const pos = positions[key];
    if (!pos) continue;
    const pin = { x: snap(pos.x + 30), y: snap(pos.y + 10) };
    const end = { x: pin.x + 20, y: pin.y };
    add(io.netId, {
      key, terminal: "Y", pin, end,
      anchor: { point: pin, deviceKey: key, terminal: "Y" },
    });
  }
  for (const bp of opts.blockPins ?? []) {
    const key = `bp:${bp.netId}`;
    const pos = positions[key];
    if (!pos) continue;
    const isInput = bp.direction === "input";
    const pin = { x: snap(pos.x + (isInput ? 0 : 30)), y: snap(pos.y + 10) };
    const end = { x: pin.x + (isInput ? -20 : 20), y: pin.y };
    add(bp.netId, {
      key, terminal: isInput ? "A" : "Y", pin, end,
      anchor: { point: pin, deviceKey: key, terminal: isInput ? "A" : "Y" },
    });
  }
  for (const block of opts.blocks ?? []) {
    const key = `blk:${block.regionId}`;
    const pos = positions[key];
    if (!pos) continue;
    for (const port of blockPorts(block)) {
      if (port.netId < 0) continue;
      const pin = { x: pos.x + port.x, y: pos.y + port.y };
      const end = { x: snap(pin.x + (port.side === "WEST" ? -20 : 20)), y: snap(pin.y) };
      add(port.netId, {
        key, terminal: port.pid, pin, end,
        anchor: { point: pin, deviceKey: key, terminal: port.pid },
      });
    }
  }
  // Prefer the lattice tree router (orthogonal, junction-aware) when all
  // escape points lie on the 10-unit grid; otherwise use the local router.
  let gridMin = { x: Infinity, y: Infinity }, gridMax = { x: -Infinity, y: -Infinity };
  for (const list of accesses.values()) for (const a of list) {
    for (const p of [a.pin, a.end]) {
      gridMin.x = Math.min(gridMin.x, p.x); gridMin.y = Math.min(gridMin.y, p.y);
      gridMax.x = Math.max(gridMax.x, p.x); gridMax.y = Math.max(gridMax.y, p.y);
    }
  }
  let aligned = Number.isFinite(gridMin.x);
  for (const list of accesses.values()) for (const a of list) {
    if (a.end.x % 10 !== 0 || a.end.y % 10 !== 0) aligned = false;
  }
  if (aligned) {
    const min = { x: Math.floor((gridMin.x - 100) / 10) * 10, y: Math.floor((gridMin.y - 100) / 10) * 10 };
    const max = { x: Math.ceil((gridMax.x + 100) / 10) * 10, y: Math.ceil((gridMax.y + 100) / 10) * 10 };
    const trees: Tree[] = [];
    for (const [net, list] of accesses) {
      const clean = list.filter((a, i, arr) =>
        arr.findIndex(b => Math.abs(a.pin.x - b.pin.x) < 0.5 && Math.abs(a.pin.y - b.pin.y) < 0.5) === i);
      if (clean.length < 2) continue;
      const rail = railKind(namedNets.get(net) ?? "", opts)
        ? clean.find(a => Math.abs(a.pin.x - a.end.x) < 0.01)
        : undefined;
      trees.push({ net, pins: clean, railY: rail ? rail.end.y : undefined });
    }
    const router = new TreeRouter(min, max, 10);
    for (const b of deviceObstacles) router.box(b.x, b.y, b.x + b.w, b.y + b.h);
    const routed = router.route(trees, false) ?? router.route(trees, true);
    if (routed) return routed;
  }
  const wires = new Map<number, WireData>();
  for (const [netId, list] of accesses) {
    const clean = list.map(a => a.anchor).filter((a, i, arr) =>
      arr.findIndex(b => Math.abs(a.point.x - b.point.x) < 0.5 && Math.abs(a.point.y - b.point.y) < 0.5) === i);
    if (clean.length < 2) continue;
    const wire = routeNetLocal(clean, deviceObstacles);
    for (const edge of wire.edges ?? []) {
      edge.netId = netId;
      edge.id = `${netId}:${edge.id}`;
    }
    wire.junctions = computeJunctions([{ id: String(netId), netId, polylines: wire.polylines }]);
    wires.set(netId, wire);
  }
  return wires;
}

/** Build (but do not run) the ELK graph for the interactive layout.
 *  Used by `elkInteractiveLayout`; exported so debug tooling can inspect
 *  exactly which graph ELK chokes on. */
export function buildInteractiveElkGraph(
  devices: AnalogDevice[],
  namedNets: Map<number, string>,
  table: SymbolTable,
  opts: AnalogLayoutOptions,
): { graph: ElkGraphJson; edgeNetId: Map<string, number>; sizes: Record<string, { w: number; h: number }> } {
  const powers = powerDevices(devices, namedNets, opts);
  const ioNets = ioNetList(devices, namedNets, opts);
  const blocks = opts.blocks ?? [];
  const blockDevs = blockDevices(blocks);
  const all = [...devices, ...powers, ...blockDevs];

  // Terminal membership: netId → [{deviceKey, terminal}]
  const netMembers = new Map<number, Array<{ deviceKey: string; device: AnalogDevice; terminal: string }>>();
  const portsByKey = new Map<string, NodePortSpec[]>();
  const sizes: Record<string, { w: number; h: number }> = {};

  for (const d of all) {
    const key = deviceKey(d);
    const template = templateForDevice(table, d);
    const isGnd = railKind(namedNets.get(d.terminals[0]?.netId) ?? "", opts) === "gnd";
    const isBlock = isBlockDevice(d);
    const bIndex = blocks.findIndex((b) => b.regionId === key.slice("blk:".length));
    const size =
      isBlock
        ? blockSize(bIndex >= 0 ? blocks[bIndex] : { regionId: key, name: key, nets: [] })
        : (d.kind as string) === "power"
          ? isGnd ? POWER_TEMPLATE_SIZE.gnd : POWER_TEMPLATE_SIZE.vcc
          : template
            ? { w: template.width, h: template.height }
            : { w: 30, h: 40 };
    sizes[key] = size;

    const ports: NodePortSpec[] = [];
    if ((d.kind as string) === "power") {
      for (const term of d.terminals) {
        if (term.netId < 0) continue;
        // vcc pin A at (10,30) bottom; gnd pin A at (10,-15) top of body.
        ports.push({
          pid: "A",
          x: 10,
          y: isGnd ? -15 : 30,
          side: isGnd ? "NORTH" : "SOUTH",
          netId: term.netId,
          terminal: term.name,
        });
      }
    } else if (isBlock && bIndex >= 0) {
      ports.push(...blockPorts(blocks[bIndex]));
    } else {
      ports.push(...devicePorts(d, table, opts));
    }
    portsByKey.set(key, ports);
    for (const term of d.terminals) {
      if (term.netId < 0) continue;
      let list = netMembers.get(term.netId);
      if (!list) netMembers.set(term.netId, (list = []));
      list.push({ deviceKey: key, device: d, terminal: term.name });
    }
  }

  // IO driver nodes (inputExt, one port EAST)
  for (const io of ioNets) {
    const key = `io:${io.netId}`;
    sizes[key] = POWER_TEMPLATE_SIZE.io;
    portsByKey.set(key, [{ pid: "Y", x: 30, y: 10, side: "EAST", netId: io.netId, terminal: "Y" }]);
    netMembers.set(io.netId, [
      ...(netMembers.get(io.netId) ?? []),
      { deviceKey: key, device: { kind: "__io" } as unknown as AnalogDevice, terminal: "Y" },
    ]);
  }

  // Block boundary pin nodes (inputExt / outputExt)
  // When a subcircuit region is open, these represent the block's external nets
  // as pin symbols at the layout edges — same pattern as die I/O pins.
  // Only include pins for nets that have at least one real device member —
  // otherwise the pin would create a self-loop edge (two pins, no device)
  // which crashes ELK's scanline layout.
  const realDeviceNets = new Set<number>();
  for (const d of devices) for (const t of d.terminals) if (t.netId >= 0) realDeviceNets.add(t.netId);
  const blockPins = (opts.blockPins ?? []).filter((bp) => realDeviceNets.has(bp.netId));
  for (const bp of blockPins) {
    const key = `bp:${bp.netId}`;
    const isInput = bp.direction === "input";
    sizes[key] = POWER_TEMPLATE_SIZE.io; // 30x20
    // input pin (outputExt): port A at (0, 10) on WEST
    // output pin (inputExt): port Y at (30, 10) on EAST
    portsByKey.set(key, [{
      pid: isInput ? "A" : "Y",
      x: isInput ? 0 : 30,
      y: 10,
      side: isInput ? "WEST" : "EAST",
      netId: bp.netId,
      terminal: isInput ? "A" : "Y",
    }]);
    netMembers.set(bp.netId, [
      ...(netMembers.get(bp.netId) ?? []),
      { deviceKey: key, device: { kind: "__blockpin" } as unknown as AnalogDevice, terminal: isInput ? "A" : "Y" },
    ]);
  }

  // ELK children — locked devices (excludeKeys) are NOT laid out by
  // ELK (elkjs cannot pin individual nodes); they stay at stored
  // positions and their nets re-route locally.
  type ElkPort = { id: string; x: number; y: number; width: number; height: number; layoutOptions: Record<string, string> };
  type ElkNode = { id: string; width: number; height: number; ports: ElkPort[]; layoutOptions: Record<string, string> };
  const children: ElkNode[] = [];
  for (const d of all) {
    const key = deviceKey(d);
    if (opts.excludeKeys?.has(key)) continue;
    const size = sizes[key];
    children.push({
      id: key,
      width: size.w,
      height: size.h,
      ports: (portsByKey.get(key) ?? []).map((p, i) => ({
        id: `${key}:${p.terminal}:${i}`,
        x: p.x,
        y: p.y,
        width: 0,
        height: 0,
        layoutOptions: { "port.side": p.side },
      })),
      layoutOptions: { portConstraints: "FIXED_POS" },
    });
  }
  for (const io of ioNets) {
    const key = `io:${io.netId}`;
    children.push({
      id: key,
      width: sizes[key].w,
      height: sizes[key].h,
      ports: [{
        id: `${key}:Y:0`,
        x: 30,
        y: 10,
        width: 0,
        height: 0,
        layoutOptions: { "port.side": "EAST" },
      }],
      layoutOptions: {
        portConstraints: "FIXED_POS",
        "layered.layering.layerConstraint": "FIRST",
      },
    });
  }
  // Block boundary pin nodes — same sizing as IO, placed at layout edges.
  // Input pins (outputExt, port WEST) get WEST ports; output pins
  // (inputExt, port EAST) get EAST ports.  No layerConstraint — ELK
  // positions them naturally via port sides, avoiding scanline crashes
  // on small graphs (1–2 devices).
  for (const bp of blockPins) {
    const key = `bp:${bp.netId}`;
    const isInput = bp.direction === "input";
    const portId = isInput ? "A" : "Y";
    const portX = isInput ? 0 : 30;
    children.push({
      id: key,
      width: sizes[key].w,
      height: sizes[key].h,
      ports: [{
        id: `${key}:${portId}:0`,
        x: portX,
        y: 10,
        width: 0,
        height: 0,
        layoutOptions: { "port.side": isInput ? "WEST" : "EAST" },
      }],
      layoutOptions: {
        portConstraints: "FIXED_POS",
      },
    });
  }

  // Binary edges per (driver, consumer) — hyperedge split (netlist.tsx
  // convention; ELK layered+ORTHOGONAL rejects multi-source/multi-target).
  //
  // STATIC-convention roles (see roleFromPosition): a net's
  // output-role pins are its drivers, input-role pins its consumers;
  // power vcc is the rail driver, gnd a sink. driver→consumer edges
  // mirror the static view. Guards: driverless → pseudo-driver (first
  // member, as static does); consumerless (all pins output — e.g. a
  // bus pulled by NMOS S only) → star bridge from the first driver;
  // huge fan-out (drivers × consumers > MAX_EDGES_PER_NET) collapses to
  // one hub driver → all consumers so power rails don't explode ELK.
  type ElkEdge = { id: string; sources: string[]; targets: string[] };
  const edges: ElkEdge[] = [];
  const edgeNetId = new Map<string, number>();
  let edgeCounter = 0;
  for (const [netId, members] of netMembers) {
    // Look up the ELK port id for a (device, net, terminal). A device can
    // have multiple terminals on the same net (e.g. NMOS S+B on GND), so we
    // must match by terminal name — not just take the first port on the net.
    // Fallback: if terminal-specific match fails (e.g. port created with
    // different terminal name), match by netId alone. This ensures power
    // symbols (single terminal "PLUS") always get their port found.
    const portOf = (deviceKey: string, netId: number, terminal: string): string | undefined => {
      const specs = portsByKey.get(deviceKey) ?? [];
      let spec = specs.find((p) => p.netId === netId && p.terminal === terminal);
      if (!spec) spec = specs.find((p) => p.netId === netId);
      return spec ? `${deviceKey}:${spec.terminal}:${specs.indexOf(spec)}` : undefined;
    };
    const isIoNet = ioNets.some((io) => io.netId === netId);
    const powerDev = powers.find((p) =>
      (p.terminals ?? []).some((t) => t.netId === netId),
    );

    // Role of each routable member (has a port for this terminal, not locked).
    const routable = members.filter((m) => !opts.excludeKeys?.has(m.deviceKey) && !!portOf(m.deviceKey, netId, m.terminal));
    if (routable.length < 2) continue; // nothing to wire

    const roleOf = (m: { deviceKey: string; device: AnalogDevice; terminal: string }): PortRole => {
      if (powerDev && m.deviceKey === deviceKey(powerDev)) {
        // power roles are fixed by rail kind (vcc driver, gnd sink).
        // powerDev.instanceName is "GND:109" — check prefix, not exact match.
        const isGnd = railKind(namedNets.get(netId) ?? "", opts) === "gnd";
        return isGnd ? "input" : "output";
      }
      if (isIoNet && m.deviceKey === `io:${netId}`) return "input"; // inputExt
      // Block boundary pin: outputExt (input pin, terminal A) = consumer,
      // inputExt (output pin, terminal Y) = driver.
      if (m.deviceKey.startsWith("bp:")) {
        return m.terminal === "A" ? "input" : "output";
      }
      // Hierarchy block: in_* is a consumer, out_* is a driver.
      if (isBlockDevice(m.device)) {
        return m.terminal.startsWith("in_") ? "input" : "output";
      }
      // Direct skin pin position (no ELK-side round-trip needed):
      const template = templateForDevice(table, m.device);
      const pin = template ? pinForTerminal(m.device, m.terminal, template) : undefined;
      return roleFromPosition(pin?.position ?? "", m.device);
    };

    let drivers = routable.filter((m) => roleOf(m) === "output");
    let consumers = routable.filter((m) => roleOf(m) === "input");

    // Consumerless net (everything is an output — e.g. NMOS S×N + vcc):
    // star-bridge from the first driver, so the wires still draw.
    if (consumers.length === 0 && drivers.length > 0) {
      const hub = drivers[0];
      consumers = drivers.slice(1);
      drivers = [hub];
    }
    // Driverless net (e.g. VDD rail when the vcc node was dropped/locked):
    // pseudo-driver = first member (static driverless-net convention).
    if (drivers.length === 0 && consumers.length > 0) {
      drivers = [consumers[0]];
      consumers = consumers.slice(1);
    }
    if (drivers.length === 0 || consumers.length === 0) continue;

    // For power nets, every device needs its own edge to the power symbol
    // (the hub). Don't collapse drivers, and restrict consumers to just
    // the power symbol. This preserves the "bus" look and ensures all
    // devices are connected.
    const netName = namedNets.get(netId);
    const isPowerNet = railKind(netName ?? "", opts);
    if (isPowerNet && powerDev) {
      const pKey = deviceKey(powerDev);
      // For power nets, ALL non-power devices are drivers (current flows
      // to/from the power rail). Only the power symbol is the consumer.
      // This ensures every device gets its own edge to the power symbol,
      // regardless of pin position-based role classification.
      const powerConsumer = routable.filter((m) => m.deviceKey === pKey);
      const deviceDrivers = routable.filter((m) => m.deviceKey !== pKey);
      drivers = deviceDrivers;
      consumers = powerConsumer.length > 0 ? powerConsumer : consumers.filter((c) => c.deviceKey === pKey);
      if (drivers.length === 0 || consumers.length === 0) {
        // Fallback to original classification if something went wrong
        drivers = routable.filter((m) => roleOf(m) === "output");
        consumers = routable.filter((m) => roleOf(m) === "input");
      }
    } else {
      // Fan-out guard: collapse to a single hub driver when the full
      // product would blow up the ELK graph on a power/bus rail.
      if (drivers.length * consumers.length > MAX_EDGES_PER_NET) {
        consumers = [...consumers, ...drivers.slice(1)];
        drivers = [drivers[0]];
      }
    }

    const srcPort = portOf(drivers[0].deviceKey, netId, drivers[0].terminal);
    if (!srcPort) continue;
    for (const driver of drivers) {
      const dsrc = portOf(driver.deviceKey, netId, driver.terminal);
      if (!dsrc) continue;
      for (const c of consumers) {
        const dstPort = portOf(c.deviceKey, netId, c.terminal);
        if (!dstPort) continue;
        const id = `e${edgeCounter++}`;
        edges.push({ id, sources: [dsrc], targets: [dstPort] });
        edgeNetId.set(id, netId);
      }
    }
  }

  const graph = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      // Same three user-facing settings the static netlist2svg path
      // exposes (see netlist2svgSkin.buildSkin): placement strategy,
      // direction, post-compaction. Digit compaction values are what
      // the static skin passes; verified accepted by elkjs 0.11.1.
      "elk.direction": opts.direction ?? "DOWN",
      "elk.layered.nodePlacement.strategy": opts.strategy ?? "BRANDES_KOEPF",
      "elk.layered.compaction.postCompaction.strategy": String(opts.compaction ?? 2),
      "elk.edgeRouting": "ORTHOGONAL",
      // Static parity: the vendored netlist2svg.bundle.js forwards ONLY
      // betweenLayers + nodeNode from the skin's layoutEngine; everything
      // else is ELK defaults. Extra spacings/behavior are optional toggles
      // (Netlist Settings) to fine-tune the layout.
      // Automatic hierarchy views need a label lane beside each symbol.
      // Explicit ELK retains its original spacing controls.
      "elk.spacing.nodeNode": blocks.length && opts.engine !== "elk"
        ? String(Math.max(70, opts.nodeNode ?? 0))
        : spacingOf(opts.nodeNode, INTERACTIVE_ELK_DEFAULTS.nodeNode),
      "elk.layered.spacing.nodeNodeBetweenLayers": spacingOf(opts.betweenLayers, INTERACTIVE_ELK_DEFAULTS.betweenLayers),
      ...(opts.edgeEdge != null ? { "elk.spacing.edgeEdge": String(opts.edgeEdge) } : {}),
      ...(opts.edgeNode != null ? { "elk.spacing.edgeNode": String(opts.edgeNode) } : {}),
      "elk.layered.nodePlacement.favorStraightEdges": String(opts.favorStraightEdges),
    },
    children,
    edges,
  };

  return { graph, edgeNetId, sizes };
}

type ElkGraphJson = {
  id: string;
  layoutOptions: Record<string, string>;

  children: Array<{
    id: string;
    width: number;
    height: number;
    ports: Array<{ id: string; x: number; y: number; width: number; height: number; layoutOptions: Record<string, string> }>;
    layoutOptions: Record<string, string>;
  }>;
  edges: Array<{ id: string; sources: string[]; targets: string[] }>;
};

/** True when every coordinate ELK produced is finite: child x/y,
 *  edge section start/bend/end points and the graph bbox. Exported for
 *  regression tests — this is the seam that catches ELK's silent
 *  scanline-compaction garbage before it reaches the canvas/router. */
export function elkResultIsSane(result: unknown): boolean {
  const r = result as {
    width?: number; height?: number;
    children?: Array<{ x?: number; y?: number }>;
    edges?: Array<{ sections?: Array<{ startPoint: Point; endPoint: Point; bendPoints?: Point[] }> }>;
  };
  const finite = (n: unknown): boolean => typeof n === "number" && Number.isFinite(n);
  if (!finite(r.width) || !finite(r.height)) return false;
  for (const c of r.children ?? []) {
    if (!finite(c.x) || !finite(c.y)) return false;
  }
  for (const e of r.edges ?? []) {
    for (const sec of e.sections ?? []) {
      if (!finite(sec.startPoint.x) || !finite(sec.startPoint.y)) return false;
      if (!finite(sec.endPoint.x) || !finite(sec.endPoint.y)) return false;
      for (const b of sec.bendPoints ?? []) {
        if (!finite(b.x) || !finite(b.y)) return false;
      }
    }
  }
  return true;
}

async function elkInteractiveLayout(
  devices: AnalogDevice[],
  namedNets: Map<number, string>,
  table: SymbolTable,
  opts: AnalogLayoutOptions,
): Promise<InteractiveLayoutResult> {
  const built = buildInteractiveElkGraph(devices, namedNets, table, opts);
  const { graph, edgeNetId } = built;
  const sizes = built.sizes;

  // elkjs mutates the submitted port positions during projection.
  const ports = graph.children.flatMap(c => c.ports.map(p => ({ key: c.id, id: p.id, x: p.x, y: p.y })));
  const result = await elk.layout(graph);

  // ELK's GWT backend has a scanline-compaction bug ("Invalid hitboxes for
  // scanline constraint calculation") that usually throws — but on some
  // graph shapes (observed: interactive hierarchy blocks, compaction 1-2)
  // it instead SILENTLY returns non-finite geometry: node.y = Infinity,
  // edge bendPoints = Infinity, result.height = Infinity. Rendering that
  // garbage isn't just cosmetically broken — a later local drag-time
  // re-route would rasterize an INF-length segment with a unit-step loop
  // and hang the tab forever. So validate and degrade like a thrown error.
  if (!elkResultIsSane(result)) {
    throw new Error("ELK returned non-finite layout geometry (scanline compaction bug) — degrading");
  }

  const positions: Record<string, Point> = {};
  for (const child of result.children ?? []) {
    positions[child.id] = { x: child.x ?? 0, y: child.y ?? 0 };
  }

  // Group routed sections per net → polylines → junctions.
  const byNet = new Map<number, PlacedEdge[]>();
  // Per-edge endpoint device keys + terminal names (for surgical re-route).
  // Port ids: regular `${deviceKey}:${term}:${idx}` (e.g. "Q1:B:0"),
  // io pins `io:${netId}:${term}:${idx}` (e.g. "io:123:Y:0"). The io: prefix
  // contains a colon, so split(":")[0] would yield "io" — wrong. Extract
  // the full key (io:123) and the terminal name from the port id.
  const edgeFromKey = new Map<string, string>();
  const edgeToKey = new Map<string, string>();
  const edgeFromTerm = new Map<string, string>();
  const edgeToTerm = new Map<string, string>();
  // ELK projects inset pins onto the box boundary even with FIXED_POS.
  // Extend the orthogonal lead back to the real skin anchor (notably bulk
  // leads and the two diagonals of a BJT).
  const anchors = new Map<string, Point>();
  for (const pin of ports) {
    const origin = positions[pin.key];
    anchors.set(pin.id, { x: origin.x + pin.x, y: origin.y + pin.y });
  }
  // Parse a port id back into (deviceKey, terminal). Port ids are built as
  // `${deviceKey}:${pid}:${idx}` in the ELK graph. The deviceKey itself may
  // contain colons: regular "M_1", io "io:5", power "GND:109". We parse from
  // the right: last segment = idx, second-to-last = pid, rest = deviceKey.
  const deviceKeyFromPort = (portId: string): { key: string; term: string } => {
    const p = String(portId).split(":");
    if (p.length >= 3) {
      const idx = p[p.length - 1];
      const pid = p[p.length - 2];
      const key = p.slice(0, p.length - 2).join(":");
      return { key, term: pid };
    }
    if (p.length === 2) return { key: p[0] ?? "", term: p[1] ?? "" };
    return { key: p[0] ?? "", term: "" };
  };
  for (const e of result.edges ?? []) {
    const netId = edgeNetId.get(e.id);
    if (netId == null) continue;
    const polylines = (e.sections ?? []).map((sec: any) => {
      const pts: Point[] = [{ x: sec.startPoint.x, y: sec.startPoint.y }];
      for (const b of sec.bendPoints ?? []) pts.push({ x: b.x, y: b.y });
      pts.push({ x: sec.endPoint.x, y: sec.endPoint.y });
      const start = anchors.get(e.sources?.[0]), end = anchors.get(e.targets?.[0]);
      if (start && (start.x === pts[0].x || start.y === pts[0].y)) pts[0] = start;
      if (end && (end.x === pts.at(-1)!.x || end.y === pts.at(-1)!.y)) pts[pts.length - 1] = end;
      return pts;
    });
    let list = byNet.get(netId);
    if (!list) byNet.set(netId, (list = []));
    list.push({ id: e.id, polylines, netId });
    if (e.sources?.[0]) {
      const { key, term } = deviceKeyFromPort(e.sources[0]);
      edgeFromKey.set(e.id, key);
      edgeFromTerm.set(e.id, term);
    }
    if (e.targets?.[0]) {
      const { key, term } = deviceKeyFromPort(e.targets[0]);
      edgeToKey.set(e.id, key);
      edgeToTerm.set(e.id, term);
    }
  }
  const wires = new Map<number, WireData>();
  for (const [netId, placed] of byNet) {
    const edges: TracedEdge[] = placed.map((p) => ({
      id: p.id,
      netId,
      fromKey: edgeFromKey.get(p.id) ?? "",
      toKey: edgeToKey.get(p.id) ?? "",
      fromTerminal: edgeFromTerm.get(p.id) ?? "",
      toTerminal: edgeToTerm.get(p.id) ?? "",
      polylines: p.polylines,
    }));
    wires.set(netId, {
      polylines: placed.flatMap((p) => p.polylines),
      junctions: computeJunctions(placed).map((j) => ({ x: j.x, y: j.y })),
      edges,
    });
  }

  return {
    positions,
    sizes,
    wires,
    bbox: { width: result.width ?? 0, height: result.height ?? 0 },
    usedFallback: false,
  };
}

// ── Grid fallback ────────────────────────────────────────────────

/** Deterministic grid placement — used when ELK fails. Wires are then
 *  routed locally (motion keeps working). */
export function gridFallback(
  devices: AnalogDevice[],
  namedNets: Map<number, string>,
  table: SymbolTable,
  opts: AnalogLayoutOptions = {},
): InteractiveLayoutResult {
  const powers = powerDevices(devices, namedNets, opts);
  const blockDevs = blockDevices(opts.blocks ?? []);
  // Block pin pseudo-devices (same filtering as elkInteractiveLayout)
  const realDeviceNets = new Set<number>();
  for (const d of devices) for (const t of d.terminals) if (t.netId >= 0) realDeviceNets.add(t.netId);
  const blockPins = (opts.blockPins ?? []).filter((bp) => realDeviceNets.has(bp.netId));
  const bpDevs: AnalogDevice[] = blockPins.map((bp) => {
    const isInput = bp.direction === "input";
    return {
      id: `bp:${bp.netId}`,
      kind: "__blockpin",
      instanceName: `bp:${bp.netId}`,
      layer: "metal1",
      bbox: { x: 0, y: 0, width: 1, height: 1 },
      geometry: {},
      terminals: [{ name: isInput ? "A" : "Y", netId: bp.netId }],
    } as unknown as AnalogDevice;
  });
  const all = [...powers, ...blockDevs, ...bpDevs, ...devices];
  const positions: Record<string, Point> = {};
  const sizes: Record<string, { w: number; h: number }> = {};
  let maxW = 40;
  let maxH = 60;
  for (const d of all) {
    const t = templateForDevice(table, d);
    if (isBlockDevice(d)) {
      const b = (opts.blocks ?? []).find((x) => x.regionId === d.id.slice("blk:".length));
      const bs = blockSize(b ?? { regionId: d.id, name: d.id, nets: [] });
      maxW = Math.max(maxW, bs.w);
      maxH = Math.max(maxH, bs.h);
    } else if (t) {
      maxW = Math.max(maxW, t.width);
      maxH = Math.max(maxH, t.height);
    }
  }
  const cols = Math.max(1, Math.ceil(Math.sqrt(all.length)));
  const cw = maxW + 48;
  const ch = maxH + 56;
  all.forEach((d, i) => {
    positions[deviceKey(d)] = {
      x: 16 + (i % cols) * cw,
      y: 16 + Math.floor(i / cols) * ch,
    };
    const t = templateForDevice(table, d);
    sizes[deviceKey(d)] = isBlockDevice(d)
      ? blockSize((opts.blocks ?? []).find((b) => b.regionId === d.id.slice("blk:".length)) ?? { regionId: d.id, name: d.id, nets: [] })
      : (d.kind as string) === "power"
        ? ((d.instanceName ?? "").startsWith(opts.gnd ?? "GND") ? POWER_TEMPLATE_SIZE.gnd : POWER_TEMPLATE_SIZE.vcc)
        : (d.kind as string) === "__blockpin" || (d.kind as string) === "__io"
          ? POWER_TEMPLATE_SIZE.io
          : t ? { w: t.width, h: t.height } : { w: 30, h: 40 };
  });

  // Local routing for all nets.
  const wires = new Map<number, WireData>();
  const netIndex = buildNetIndex(devices, opts, powers);
  // Add block members into the net index so local routing covers block ports.
  for (const bd of blockDevs) {
    for (const t of bd.terminals) {
      if (t.netId < 0) continue;
      let list = netIndex.get(t.netId);
      if (!list) netIndex.set(t.netId, (list = []));
      list.push({ deviceKey: deviceKey(bd), terminal: t.name });
    }
  }
  // Add block pin members into the net index.
  for (const bp of blockPins) {
    const key = `bp:${bp.netId}`;
    const isInput = bp.direction === "input";
    let list = netIndex.get(bp.netId);
    if (!list) netIndex.set(bp.netId, (list = []));
    list.push({ deviceKey: key, terminal: isInput ? "A" : "Y" });
  }
  const obstacles: Obstacle[] = Object.entries(positions).map(([key, p]) =>
    deviceObstacle(p, sizes[key] ?? { w: 30, h: 40 }),
  );
  const keySet = new Set(Object.keys(positions));
  const lookups = new Map<string, SymbolPinLookup | undefined>();
  for (const d of all) lookups.set(deviceKey(d), portsForDeviceStatic(devices, powers, table, opts, deviceKey(d)));
  // Block lookups: hand port pins (no skin template).
  for (const bd of blockDevs) {
    const key = deviceKey(bd);
    const b = (opts.blocks ?? []).find((x) => x.regionId === key.slice("blk:".length));
    if (!b) continue;
    const bp = blockPorts(b);
    lookups.set(key, (terminal: string) => {
      const pin = bp.find((p) => p.pid === terminal);
      return pin ? { dx: pin.x, dy: pin.y } : undefined;
    });
  }
  // Block pin lookups (same pin offsets as ELK path).
  for (const bp of blockPins) {
    const key = `bp:${bp.netId}`;
    const isInput = bp.direction === "input";
    lookups.set(key, (terminal: string) => {
      if (isInput && terminal === "A") return { dx: 0, dy: 10 };
      if (!isInput && terminal === "Y") return { dx: 30, dy: 10 };
      return undefined;
    });
  }
  for (const [netId, members] of netIndex) {
    if (!members.some((m) => keySet.has(m.deviceKey))) continue;
    const anchors = members
      .filter((m) => keySet.has(m.deviceKey))
      .map((m) => ({ point: anchorWorld(m.deviceKey, positions, lookups.get(m.deviceKey), m.terminal), deviceKey: m.deviceKey, terminal: m.terminal }))
      .filter((p): p is AnchorInfo => !!p.point);
    if (anchors.length === 0) continue;
    wires.set(netId, routeNetLocal(anchors, obstacles));
  }

  // bbox
  let maxX = 0, maxY = 0;
  for (const [key, p] of Object.entries(positions)) {
    maxX = Math.max(maxX, p.x + (sizes[key]?.w ?? 30));
    maxY = Math.max(maxY, p.y + (sizes[key]?.h ?? 40));
  }
  return { positions, sizes, wires, bbox: { width: maxX + 16, height: maxY + 16 }, usedFallback: true };
}

/** Skin pin lookup by terminal name for any (real/power) device key. */
function portsForDeviceStatic(
  devices: AnalogDevice[],
  powers: AnalogDevice[],
  table: SymbolTable,
  opts: AnalogLayoutOptions,
  key: string,
): SymbolPinLookup | undefined {
  return terminalPinLookup(devices, powers, table, opts).get(key);
}

type SymbolPinLookup = (terminal: string) => { dx: number; dy: number } | undefined;

/** Per-device-key pin lookup table for anchor math in the canvas
 *  (drag-time re-routing). Power symbols use hardcoded anchors. */
export function terminalPinLookup(
  devices: AnalogDevice[],
  powers: AnalogDevice[],
  table: SymbolTable,
  opts: AnalogLayoutOptions,
): Map<string, SymbolPinLookup | undefined> {
  const map = new Map<string, SymbolPinLookup | undefined>();
  for (const d of devices) {
    const template = templateForDevice(table, d);
    map.set(deviceKey(d), template
      ? (terminal: string) =>
        terminal.toUpperCase() === "B" &&
        opts.hiddenMosBulkTerminals?.has(`${deviceKey(d)}\u0000B`)
          ? undefined
          : pinForTerminal(d, terminal, template)
      : undefined);
  }
  for (const p of powers) {
    const isGnd = railKind(deviceKey(p).split(":")[0], opts) === "gnd";
    map.set(deviceKey(p), (terminal: string) =>
      terminal === "PLUS" ? { dx: 10, dy: isGnd ? -15 : 30 } : undefined);
  }
  // Hierarchy blocks: hand pins at WEST/EAST stubs.
  for (const b of opts.blocks ?? []) {
    const bp = blockPorts(b);
    map.set(`blk:${b.regionId}`, (terminal: string) => {
      const pin = bp.find((p) => p.pid === terminal);
      return pin ? { dx: pin.x, dy: pin.y } : undefined;
    });
  }
  return map;
}

/** World-space anchor of a terminal pin given device positions. */
export function anchorWorld(
  deviceKey: string,
  positions: Record<string, Point>,
  lookup: SymbolPinLookup | undefined,
  terminal: string,
): Point | undefined {
  const pos = positions[deviceKey];
  const pin = lookup?.(terminal);
  if (!pos || !pin) return undefined;
  return { x: pos.x + pin.dx, y: pos.y + pin.dy };
}

/**
 * Transform a pin (local dx/dy within the symbol box) under a device
 * orientation. Rotation is clockwise about the symbol center, mirror is
 * applied after rotation along the box axes.
 *
 * RETURN units: the SAME local frame the caller uses for `pin.dx/dy` —
 * i.e. top-left origin, y grows down. For rot 90/270 the caller should
 * also swap the node's width/height (see `orientedSize`).
 */
export interface DeviceOrientationLike {
  rot: 0 | 90 | 180 | 270;
  flip: "none" | "h" | "v";
}

export function transformPin(
  pin: { dx: number; dy: number },
  w: number,
  h: number,
  orient?: DeviceOrientationLike,
): { dx: number; dy: number } {
  if (!orient || (orient.rot === 0 && orient.flip === "none")) return { dx: pin.dx, dy: pin.dy };
  // normalize to center-relative coords (before rotation)
  const cx = w / 2;
  const cy = h / 2;
  let x = pin.dx - cx;
  let y = pin.dy - cy;
  // Rotate along the SVG rotate(θ) convention (positive θ = clockwise in
  // screen coords, y down): matrix x' = cos·x − sin·y, y' = sin·x + cos·y.
  switch (orient.rot) {
    case 90: { const nx = -y; y = x; x = nx; break; }
    case 180: { x = -x; y = -y; break; }
    case 270: { const nx = y; y = -x; x = nx; break; }
    default: break;
  }
  if (orient.flip === "h") { x = -x; }
  if (orient.flip === "v") { y = -y; }
  return { dx: x + cx, dy: y + cy };
}

/** Node size under rotation — 90/270 swap width and height. */
export function orientedSize(
  size: { w: number; h: number },
  orient?: DeviceOrientationLike,
): { w: number; h: number } {
  if (orient && (orient.rot === 90 || orient.rot === 270)) return { w: size.h, h: size.w };
  return size;
}

// ── Local drag-time router ───────────────────────────────────────

const OVERLAP_PENALTY = 60;
const WIRE_PENALTY = 200;
const BEND_PENALTY = 2;

/**
 * Extra padding applied to every device's obstacle box on all sides, so
 * wires keep a clear visual distance from the symbol art (the raw symbol
 * template size only covers the glyph; pins and lead stubs sit on/near the
 * edges). Builders should emit obstacles as
 * `{ x: p.x - PAD, y: p.y - PAD, w: os.w + 2*PAD, h: os.h + 2*PAD }`.
 */
export const WIRE_OBSTACLE_PAD = 5;

/** Build an inflated obstacle box for a device at top-left `p`. */
export function deviceObstacle(
  p: Point,
  size: { w: number; h: number },
  orient?: DeviceOrientationLike,
): Obstacle {
  const os = orientedSize(size, orient);
  return { x: p.x - WIRE_OBSTACLE_PAD, y: p.y - WIRE_OBSTACLE_PAD, w: os.w + 2 * WIRE_OBSTACLE_PAD, h: os.h + 2 * WIRE_OBSTACLE_PAD };
}

/**
 * Uniform-grid occupancy index for wire-wire spacing. Built once per
 * re-route from the current segments of OTHER nets (the net being routed
 * is excluded). Cell size = edgeEdge gap; each occupied cell is inflated
 * to its 8 neighbours so a candidate within `edgeEdge` of an existing wire
 * scores a proximity penalty.
 */
export class WireGrid {
  private cells = new Set<string>();
  /** Cell size in px (= edgeEdge gap). */
  readonly cellSize: number;

  constructor(segments: Array<{ a: Point; b: Point }>, gap: number) {
    this.cellSize = Math.max(gap, 2);
    for (const seg of segments) this.rasterize(seg.a, seg.b);
  }

  private key(cx: number, cy: number): string {
    return `${cx},${cy}`;
  }

  /** Mark a 3x3 block of cells around each point along the segment. */
  private rasterize(a: Point, b: Point) {
    const dist = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (!isFinite(dist)) return; // non-finite segment — nothing to mark
    if (dist < 0.001) {
      this.markCellBlock(a.x, a.y);
      return;
    }
    const steps = Math.max(1, Math.ceil(dist / (this.cellSize / 2)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      this.markCellBlock(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    }
  }

  private markCellBlock(x: number, y: number) {
    const cx = Math.floor(x / this.cellSize);
    const cy = Math.floor(y / this.cellSize);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        this.cells.add(this.key(cx + dx, cy + dy));
      }
    }
  }

  /** Length (px) of segment (a,b) that runs within `edgeEdge` of an
   *  existing wire. 0 when clear. */
  proximityLength(a: Point, b: Point): number {
    const dist = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (!isFinite(dist)) return 0; // non-finite segment — treat as clear
    if (dist < 0.001) return 0;
    const steps = Math.max(1, Math.ceil(dist / (this.cellSize / 2)));
    let occupied = 0;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      if (this.cells.has(this.key(Math.floor(x / this.cellSize), Math.floor(y / this.cellSize)))) occupied++;
    }
    return (occupied / (steps + 1)) * dist;
  }
}

/** Segment length inside an expanded rect (0 if no overlap). */
function segmentRectOverlap(a: Point, b: Point, r: Obstacle, margin: number): number {
  const rx0 = r.x - margin, ry0 = r.y - margin;
  const rx1 = r.x + r.w + margin, ry1 = r.y + r.h + margin;
  if (Math.abs(a.y - b.y) < 0.001) {
    // horizontal
    if (a.y <= ry0 || a.y >= ry1) return 0;
    const lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
    return Math.max(0, Math.min(hi, rx1) - Math.max(lo, rx0));
  }
  if (Math.abs(a.x - b.x) < 0.001) {
    // vertical
    if (a.x <= rx0 || a.x >= rx1) return 0;
    const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
    return Math.max(0, Math.min(hi, ry1) - Math.max(lo, ry0));
  }
  return 0;
}

function scorePath(path: Point[], obstacles: Obstacle[], edgeNode: number, wireGrid?: WireGrid): number {
  let score = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    score += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    for (const o of obstacles) score += OVERLAP_PENALTY * segmentRectOverlap(a, b, o, edgeNode);
    if (wireGrid) score += WIRE_PENALTY * wireGrid.proximityLength(a, b);
  }
  score += BEND_PENALTY * Math.max(0, path.length - 2);
  return score;
}

/** Orthogonal candidate paths between two anchors: L-shapes and
 *  Z-shapes with a few deterministic midline offsets. */
function candidatePaths(a: Point, b: Point): Point[][] {
  const cands: Point[][] = [
    [a, { x: b.x, y: a.y }, b], // H-first L
    [a, { x: a.x, y: b.y }, b], // V-first L
  ];
  const midX = (a.x + b.x) / 2;
  const spanX = Math.abs(b.x - a.x);
  for (const off of [0, spanX * 0.25, -spanX * 0.25]) {
    const mx = midX + off;
    cands.push([a, { x: mx, y: a.y }, { x: mx, y: b.y }, b]);
  }
  const midY = (a.y + b.y) / 2;
  const spanY = Math.abs(b.y - a.y);
  for (const off of [0, spanY * 0.25, -spanY * 0.25]) {
    const my = midY + off;
    cands.push([a, { x: a.x, y: my }, { x: b.x, y: my }, b]);
  }
  return cands;
}

function bestPath(a: Point, b: Point, obstacles: Obstacle[], edgeNode: number, wireGrid?: WireGrid): Point[] {
  const cands = candidatePaths(a, b);
  // Obstacle-aware detour rails: when the plain L/Z candidates all cut
  // through a nearby device, offer above/below/left/right corridors.
  // Corridor filter keeps the candidate count bounded during drag.
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
  let detours = 0;
  for (const o of obstacles) {
    if (detours >= 8) break;
    if (o.x > x1 + 24 || o.x + o.w < x0 - 24 || o.y > y1 + 24 || o.y + o.h < y0 - 24) continue;
    const m = edgeNode + 4;
    cands.push([a, { x: a.x, y: o.y - m }, { x: b.x, y: o.y - m }, b]);
    cands.push([a, { x: a.x, y: o.y + o.h + m }, { x: b.x, y: o.y + o.h + m }, b]);
    cands.push([a, { x: o.x - m, y: a.y }, { x: o.x - m, y: b.y }, b]);
    cands.push([a, { x: o.x + o.w + m, y: a.y }, { x: o.x + o.w + m, y: b.y }, b]);
    detours++;
  }
  let best = cands[0];
  let bestScore = Infinity;
  for (const c of cands) {
    const s = scorePath(c, obstacles, edgeNode, wireGrid);
    if (s < bestScore) {
      bestScore = s;
      best = c;
    }
  }
  return best;
}

function median(values: number[]): number {
  const v = [...values].sort((x, y) => x - y);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Options for local drag-time routing — wire-device and wire-wire gaps. */
export interface LocalRouteOptions {
  /** Wire-to-device gap (replaces the old hardcoded OBSTACLE_MARGIN).
   *  Default 12 (ELK default edgeNode). */
  edgeNode?: number;
  /** Wire-to-wire gap. Default 10 (ELK default edgeEdge). */
  edgeEdge?: number;
  /** Pre-built occupancy grid of other nets' segments (built by caller). */
  wireGrid?: WireGrid;
}

/**
 * Re-route ONE net locally (drag-time). Two terminals → best L/Z
 * candidate; N terminals → median hub + L/Z spokes, junction at hub.
 * Deterministic; never runs ELK.
 *
 * Returns `edges` (per-edge trace) so the caller can do surgical
 * re-route on the result — only spokes touching a moved device need
 * re-routing; the rest stay pixel-identical.
 */
export function routeNetLocal(anchors: AnchorInfo[], obstacles: Obstacle[], options?: LocalRouteOptions): WireData {
  const edgeNode = options?.edgeNode ?? 12;
  const wireGrid = options?.wireGrid;
  const pts = anchors.filter(
    (p, i, arr) => arr.findIndex((q) => Math.abs(q.point.x - p.point.x) < 0.5 && Math.abs(q.point.y - p.point.y) < 0.5) === i,
  );
  if (pts.length === 0) return { polylines: [], junctions: [], edges: [] };
  if (pts.length === 1) return { polylines: [], junctions: [], edges: [] };
  if (pts.length === 2) {
    const polylines = [bestPath(pts[0].point, pts[1].point, obstacles, edgeNode, wireGrid)];
    return {
      polylines,
      junctions: [],
      edges: [{ id: `${pts[0].deviceKey}-${pts[1].deviceKey}`, netId: -1, fromKey: pts[0].deviceKey, toKey: pts[1].deviceKey, fromTerminal: pts[0].terminal, toTerminal: pts[1].terminal, polylines }],
    };
  }
  const hub = { x: median(pts.map((p) => p.point.x)), y: median(pts.map((p) => p.point.y)) };
  const edges: TracedEdge[] = pts.map((p) => ({
    id: `${p.deviceKey}-hub`,
    netId: -1,
    fromKey: p.deviceKey,
    toKey: "__hub__",
    fromTerminal: p.terminal,
    toTerminal: "",
    polylines: [bestPath(p.point, hub, obstacles, edgeNode, wireGrid)],
  }));
  return { polylines: edges.flatMap((e) => e.polylines), junctions: [hub], edges };
}
