/**
 * export/analogCanvas.ts — scene → Analog Canvas project (schema 58).
 *
 * The neutral document is produced by `format/layoutExchange.ts` and then
 * converted by `format/analogCanvasProject.ts`; both are ported unchanged, so
 * the file matches the one the mmo-chip-a canvas downloads.
 */

import type { SchematicDrawing, SchematicScene, CellScene } from "../scene";
import { blockPorts } from "../layout/engine";
import {
  buildLayoutExchange,
  type LayoutExchangeCell,
  type LayoutExchangeDocument,
  type LayoutExchangeNode,
} from "../format/layoutExchange";
import {
  convertLayoutToProject,
  type ConvertResult,
  type ConvertOptions,
} from "../format/analogCanvasProject";
import { standardMosBulkNets } from "../model/presentation";

export type { CellScene };

export interface AnalogCanvasOptions extends ConvertOptions {
  values?: { capDensity?: number; sheetR?: Record<string, number> };
  /** Child cells to embed as subcircuit documents. */
  cells?: CellScene[];
  /** Draw every MOS bulk connection even when it follows its standard rail. */
  showMosBulk?: boolean;
}

export interface AnalogCanvasResult extends ConvertResult {
  /** The neutral `mmo.schematic-layout` document (debug/serialization). */
  document: LayoutExchangeDocument;
}

export function sceneToLayoutDocument(
  scene: SchematicDrawing | SchematicScene,
  options: AnalogCanvasOptions = {},
): LayoutExchangeDocument {
  const cells: LayoutExchangeCell[] = (options.cells ?? []).map((cell) => ({
    id: cell.id,
    name: cell.name,
    netlistName: cell.netlistName,
    document: sceneToLayoutDocument(cell.scene, { ...options, cells: [] }),
  }));
  const circuit = "circuit" in scene ? scene.circuit : undefined;
  const blocks = new Map(circuit?.blocks.map((block) => [`blk:${block.regionId}`, block]));
  const declared = circuit?.document.modules.find((module) => module.name === circuit.moduleName)?.ports;
  const formals = circuit && declared?.length ? circuit.ports : undefined;
  const formalNets = new Set(formals?.map(({ netId }) => netId));
  const positions = { ...scene.positions };
  const nodes: LayoutExchangeNode[] = scene.nodes.map((node) => {
    const block = blocks.get(node.key);
    if (node.kind === "block" && block?.supplyNets?.length) {
      // Bring back the supply pins hidden by schematic layout. The converter
      // re-anchors their routes to the actual pins on the exported Cell.
      const supplyPins = blockPorts({ ...block, nets: block.supplyNets });
      return {
        ...node,
        terminals: [...(node.terminals ?? []), ...supplyPins.map(({ terminal, netId }) => ({ name: terminal, netId }))],
        blockPorts: [...(node.blockPorts ?? []), ...supplyPins.map((pin) => ({
          terminal: pin.terminal,
          netName: scene.namedNets.get(pin.netId) ?? pin.terminal,
          dx: pin.side === "WEST" ? 0 : node.size.w,
          dy: node.size.h / 2,
          isInput: pin.side === "WEST",
        }))],
      };
    }
    const netId = node.device?.terminals[0]?.netId;
    if (node.kind === "power" && netId !== undefined && formalNets.has(netId)) {
      // A named supply passed as a formal is a Cell pin, not a global marker.
      return { ...node, kind: "io", ioDirection: "input" };
    }
    return { ...node, cellId: node.kind === "block" ? node.cellId ?? node.key.replace(/^blk:/, "") : undefined };
  });
  const anchoredPorts = new Set(nodes.filter((node) => node.kind === "io")
    .map((node) => node.device?.terminals[0]?.netId ?? Number(node.key.slice(3))));
  const template = scene.table.byKey.get("inputExt");
  if (template) {
    for (const [index, port] of (formals ?? []).entries()) {
      if (anchoredPorts.has(port.netId)) continue;
      const key = `io:${port.netId}`;
      nodes.push({
        key, kind: "io", label: port.name, ioDirection: port.direction,
        template, size: { w: template.width, h: template.height },
      });
      positions[key] = { x: -40, y: index * 30 };
    }
  }

  const document = buildLayoutExchange({
    scopeKey: scene.title,
    title: scene.title,
    table: scene.table,
    nodes,
    positions,
    orientations: scene.orientations,
    wires: scene.wires,
    namedNets: scene.namedNets,
    portOrder: formals?.map(({ netId }) => netId),
    ...(circuit
      ? {
          mosBulkDefaults: standardMosBulkNets(circuit),
          showMosBulk: options.showMosBulk,
        }
      : {}),
    cells,
    values: options.values ?? scene.values,
  });
  const losses = circuit?.diagnostics.filter(({ code, severity }) =>
    severity === "error" ||
    code === "parse/unsupported-element" || code === "parse/unknown-subckt" || code === "parse/subckt-pins") ?? [];
  if (losses.length) document.incomplete = [...(document.incomplete ?? []), ...losses.map(({ message }) => message)];
  return document;
}

export function exportAnalogCanvas(
  scene: SchematicDrawing | SchematicScene,
  options: AnalogCanvasOptions = {},
): AnalogCanvasResult {
  const document = sceneToLayoutDocument(scene, options);
  const converted = convertLayoutToProject(document, {
    ...options,
    name: options.name ?? scene.title,
  });
  return { ...converted, document };
}
