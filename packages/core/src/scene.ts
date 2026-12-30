/**
 * scene.ts — combine a circuit model and a layout into a flat drawing.
 *
 * The scene is the single source both renderers consume: the React canvas
 * (interactive, themed) and the headless SVG serializer (static, print
 * colours). Keeping the assembly here is what makes CLI and GUI output
 * identical — neither re-implements node selection.
 */

import type { AnalogDevice } from "./model/types";
import type { CircuitModel, CircuitPort } from "./circuit";
import type { LayoutResult } from "./layout";
import type { DeviceOrientationLike, Point, WireData, HierarchyBlock } from "./layout/engine";
import { blockPortStubs, blockSize, deviceKey } from "./layout/engine";
import { railKind } from "./layout/topology";
import { routeEditedTrees } from "./layout/edits";
import type { SymbolTable, SymbolTemplate } from "./symbols/templates";
import { templateForDevice } from "./symbols/templates";
import { threeTerminalMosTemplate } from "./symbols/templates";
import { hasMosBulkTerminal, isStandardMosBulkConnection } from "./model/presentation";
import { placeSceneLabels } from "./render/labels";

export interface SceneBlockPort {
  terminal: string;
  netName: string;
  dx: number;
  dy: number;
  isInput: boolean;
}

export interface SceneNode {
  key: string;
  semantic?: boolean;
  kind: "device" | "power" | "io" | "block";
  template?: SymbolTemplate;
  size: { w: number; h: number };
  device?: AnalogDevice;
  /** I/O net label. */
  label?: string;
  /** Cell-pin direction of an io node. */
  ioDirection?: "input" | "output";
  /** Power symbol kind. */
  powerKind?: "vcc" | "gnd";
  /** Hierarchy block name. */
  blockName?: string;
  /** Hierarchy block port labels. */
  blockPorts?: SceneBlockPort[];
  /** Hierarchy block → child cell id (`regionId`). */
  cellId?: string;
  /** Hierarchy block terminals (needed by the Analog Canvas exporter). */
  terminals?: Array<{ name: string; netId: number }>;
  /** Collision-aware, screen-aligned label baselines in scene-local coordinates. */
  labelPlacement?: Array<{ x: number; y: number }>;
  /** Shared SVG/Canvas/Analog Canvas text anchoring. */
  labelAlignment?: "start" | "middle" | "end";
}

export interface SceneValues {
  capDensity?: number;
  sheetR?: Record<string, number>;
}

export interface SchematicDrawing {
  title: string;
  nodes: SceneNode[];
  positions: Record<string, Point>;
  orientations: Record<string, DeviceOrientationLike>;
  wires: Map<number, WireData>;
  bbox: { width: number; height: number };
  namedNets: Map<number, string>;
  table: SymbolTable;
  values: SceneValues;
}

export interface SchematicScene extends SchematicDrawing {
  devices: AnalogDevice[];
  blocks: HierarchyBlock[];
  ports: CircuitPort[];
  /** The circuit model, for exporters that need nets and parameters. */
  circuit: CircuitModel;
  /** The layout, for exporters that need sizes/applied options. */
  layout: LayoutResult;
}

export interface SceneOptions {
  title?: string;
  /** Draw uniquely supply-tied MOS devices without the visible B lead. */
  hideStandardMosBulk?: boolean;
  values?: SceneValues;
  positions?: Record<string, Point>;
  orientations?: Record<string, DeviceOrientationLike>;
  wires?: Map<number, WireData>;
}

/** A hierarchy block's drawing, ready to become a child Cell document. */
export interface CellScene {
  /** Stable id shared with the parent block's `cellId`. */
  id: string;
  /** Display name of the block. */
  name: string;
  /** Subcircuit name printed in the project. */
  netlistName: string;
  scene: SchematicScene;
}

export function buildScene(circuit: CircuitModel, layout: LayoutResult, options: SceneOptions = {}): SchematicScene {
  const positions = { ...layout.positions, ...(options.positions ?? {}) };
  const orientations = { ...layout.orientations, ...options.orientations };
  let nodes: SceneNode[] = [];

  for (const device of circuit.devices) {
    const key = deviceKey(device);
    if (positions[key] == null) continue;
    const baseTemplate = templateForDevice(layout.table, device);
    const template = baseTemplate &&
      (!hasMosBulkTerminal(device) ||
        (options.hideStandardMosBulk && isStandardMosBulkConnection(circuit, device)))
      ? threeTerminalMosTemplate(baseTemplate)
      : baseTemplate;
    nodes.push({
      key,
      kind: "device",
      semantic: layout.engine === "semantic",
      template,
      size: layout.sizes[key] ?? (template ? { w: template.width, h: template.height } : { w: 30, h: 40 }),
      device,
    });
  }

  for (const power of layout.powers) {
    const key = deviceKey(power);
    if (positions[key] == null) continue;
    const powerKind = layout.powerKinds?.[key]
      ?? railKind(circuit.namedNets.get(power.terminals[0].netId) ?? "", layout.options) ?? "vcc";
    nodes.push({
      key,
      kind: "power",
      label: circuit.namedNets.get(power.terminals[0].netId),
      template: layout.table.byKey.get(powerKind),
      size: layout.sizes[key] ?? { w: 20, h: 30 },
      device: power,
      powerKind,
    });
  }

  const portDirections = new Map(circuit.ports.map((port) => [port.netId, port.direction ?? "input"]));
  for (const io of layout.ioNets) {
    const key = `io:${io.netId}`;
    if (positions[key] == null) continue;
    const direction = portDirections.get(io.netId) ?? "input";
    nodes.push({
      key,
      kind: "io",
      template: layout.table.byKey.get("inputExt"),
      size: layout.sizes[key] ?? { w: 30, h: 20 },
      label: io.name,
      ioDirection: direction,
    });
  }

  const blockTerms = new Map(layout.blockDevices.map((device) => [deviceKey(device), device.terminals]));
  for (const block of circuit.blocks) {
    const key = `blk:${block.regionId}`;
    if (positions[key] == null) continue;
    const size = layout.sizes[key] ?? blockSize(block);
    nodes.push({
      key,
      kind: "block",
      size,
      blockName: block.name,
      blockPorts: blockPortStubs(block, size).map((stub) => ({
        terminal: stub.terminal,
        netName: stub.netName,
        dx: stub.dx,
        dy: stub.dy,
        isInput: stub.isInput,
      })),
      cellId: block.regionId,
      terminals: blockTerms.get(key),
    });
  }

  const wires = options.wires ?? (layout.engine === "semantic" && (options.positions || options.orientations)
    ? routeEditedTrees(nodes, positions, orientations, layout.wires) : layout.wires);
  nodes = placeSceneLabels(nodes, positions, orientations, wires, options.values);
  return {
    title: options.title ?? circuit.moduleName,
    nodes,
    positions,
    orientations,
    wires,
    bbox: layout.bbox,
    namedNets: circuit.namedNets,
    table: layout.table,
    values: options.values ?? {},
    devices: circuit.devices,
    blocks: circuit.blocks,
    ports: circuit.ports,
    circuit,
    layout,
  };
}
