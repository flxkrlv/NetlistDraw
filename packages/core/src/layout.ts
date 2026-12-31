/**
 * layout.ts — run schematic layout on a circuit model.
 *
 * A thin, deterministic wrapper around `layout/engine.ts`: it parses the
 * symbol skin once, derives the power/io pseudo-nodes the canvas needs and
 * returns everything the scene builder and the exporters use.
 */

import type { AnalogDevice } from "./model/types";
import type { CircuitModel } from "./circuit";
import { isStandardMosBulkConnection, mosBulkTerminalKey } from "./model/presentation";
import {
  runInteractiveLayout,
  powerDevices,
  ioNetList,
  blockDevices,
  type AnalogLayoutOptions,
  type InteractiveLayoutResult,
} from "./layout/engine";
import { parseSymbolSkin, type SymbolTable } from "./symbols/templates";
import type { CompactionLevel, LayoutDirection, LayoutStrategy } from "./symbols/skin";
import type {
  ElectricalLayoutHints,
  LayoutShape,
  VerticalPlacementOptions,
} from "./layout/electrical";

export interface LayoutOptions {
  separateIndependentGroups?: boolean;
  experimentalV4?: boolean;
  engine?: AnalogLayoutOptions["engine"];
  rails?: AnalogLayoutOptions["rails"];
  vdd?: string;
  gnd?: string;
  strategy?: LayoutStrategy;
  direction?: LayoutDirection;
  compaction?: CompactionLevel;
  nodeNode?: number;
  betweenLayers?: number;
  edgeEdge?: number;
  edgeNode?: number;
  favorStraightEdges?: boolean;
  /** Omit visible B pins/routes only for uniquely resolved standard supply ties. */
  hideStandardMosBulk?: boolean;
  /** Node keys kept at their stored position (used by the interactive canvas). */
  excludeKeys?: Set<string>;
  /** Reuse a parsed symbol table (the GUI parses it once). */
  tableOverride?: SymbolTable;
  /** Precomputed DC operating-point hints (optional, serializable). */
  electricalHints?: ElectricalLayoutHints;
  /** Placement-stage vertical row budget (optional, independent of hints). */
  verticalPlacement?: VerticalPlacementOptions;
  /** Supply-oriented placement shape. Omitted keeps the legacy path. */
  layoutShape?: LayoutShape;
  /** Semantic implementation: omitted/"v3" is production, "v2" frozen. */
  placementVersion?: "v2" | "v3";
  /** Locked device top-left positions (v2 only; see AnalogLayoutOptions). */
  lockedPositions?: Record<string, { x: number; y: number }>;
}

export interface LayoutResult extends InteractiveLayoutResult {
  table: SymbolTable;
  /** Supply symbols the layout emitted (VDD/GND pseudo-devices). */
  powers: AnalogDevice[];
  /** I/O pseudo-nodes emitted for the circuit's ports. */
  ioNets: Array<{ netId: number; name: string }>;
  /** Synthetic devices that stand for hierarchy blocks. */
  blockDevices: AnalogDevice[];
  /** Options that were actually used (defaults resolved). */
  options: {
    engine: NonNullable<LayoutOptions["engine"]>;
    rails: NonNullable<LayoutOptions["rails"]>;
    vdd: string;
    gnd: string;
    strategy: LayoutStrategy;
    direction: LayoutDirection;
    compaction: CompactionLevel;
    nodeNode: number;
    betweenLayers: number;
    edgeEdge: number;
    edgeNode: number;
    favorStraightEdges: boolean;
  };
}

export async function layoutCircuit(circuit: CircuitModel, options: LayoutOptions = {}): Promise<LayoutResult> {
  const table = options.tableOverride ?? parseSymbolSkin();
  const vdd = options.vdd ?? circuit.power.vdd;
  const gnd = options.gnd ?? circuit.power.gnd;
  const ioNetIds = new Set(circuit.ports.map((port) => port.netId));

  const resolved = {
    engine: options.engine ?? "auto",
    rails: options.rails ?? "auto",
    vdd,
    gnd,
    strategy: options.strategy ?? "BRANDES_KOEPF",
    direction: options.direction ?? "DOWN",
    compaction: options.compaction ?? 2,
    nodeNode: options.nodeNode ?? 35,
    betweenLayers: options.betweenLayers ?? 5,
    edgeEdge: options.edgeEdge ?? 10,
    edgeNode: options.edgeNode ?? 12,
    favorStraightEdges: options.favorStraightEdges ?? true,
  };

  const elkOptions: AnalogLayoutOptions = {
    engine: resolved.engine,
    rails: resolved.rails,
    vdd,
    gnd,
    ioNetIds,
    showIo: ioNetIds.size > 0,
    strategy: resolved.strategy,
    direction: resolved.direction,
    compaction: resolved.compaction,
    nodeNode: resolved.nodeNode,
    betweenLayers: resolved.betweenLayers,
    edgeEdge: resolved.edgeEdge,
    edgeNode: resolved.edgeNode,
    favorStraightEdges: resolved.favorStraightEdges,
    hiddenMosBulkTerminals: options.hideStandardMosBulk
      ? new Set(circuit.devices.filter((device) =>
        isStandardMosBulkConnection(circuit, device),
      ).map(mosBulkTerminalKey))
      : undefined,
    blocks: circuit.blocks,
    excludeKeys: options.excludeKeys,
    electricalHints: options.electricalHints,
    verticalPlacement: options.verticalPlacement,
    layoutShape: options.layoutShape,
    placementVersion: options.placementVersion,
    separateIndependentGroups: options.separateIndependentGroups,
    experimentalV4: options.experimentalV4,
    lockedPositions: options.lockedPositions,
  };

  const result = await runInteractiveLayout(circuit.devices, circuit.namedNets, table, elkOptions);
  const powers = result.powers ?? powerDevices(circuit.devices, circuit.namedNets, elkOptions);
  const ioNets = ioNetList(circuit.devices, circuit.namedNets, elkOptions);
  const blocks = blockDevices(circuit.blocks);

  return {
    ...result,
    table,
    powers,
    ioNets,
    blockDevices: blocks,
    options: resolved,
  };
}
