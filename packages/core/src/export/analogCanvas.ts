/**
 * export/analogCanvas.ts — scene → Analog Canvas project (schema 58).
 *
 * The neutral document is produced by `format/layoutExchange.ts` and then
 * converted by `format/analogCanvasProject.ts`; both are ported unchanged, so
 * the file matches the one the mmo-chip-a canvas downloads.
 */

import type { SchematicDrawing, SchematicScene, CellScene } from "../scene";
import {
  buildLayoutExchange,
  type LayoutExchangeCell,
  type LayoutExchangeDocument,
} from "../format/layoutExchange";
import {
  convertLayoutToProject,
  type ConvertResult,
  type ConvertOptions,
} from "../format/analogCanvasProject";

export type { CellScene };

export interface AnalogCanvasOptions extends ConvertOptions {
  values?: { capDensity?: number; sheetR?: Record<string, number> };
  /** Child cells to embed as subcircuit documents. */
  cells?: CellScene[];
}

export interface AnalogCanvasResult extends ConvertResult {
  /** The neutral `mmo.schematic-layout` document (debug/serialization). */
  document: LayoutExchangeDocument;
}

export function sceneToLayoutDocument(
  scene: SchematicDrawing,
  options: AnalogCanvasOptions = {},
): LayoutExchangeDocument {
  const cells: LayoutExchangeCell[] = (options.cells ?? []).map((cell) => ({
    id: cell.id,
    name: cell.name,
    netlistName: cell.netlistName,
    document: sceneToLayoutDocument(cell.scene, { ...options, cells: [] }),
  }));

  return buildLayoutExchange({
    scopeKey: scene.title,
    title: scene.title,
    table: scene.table,
    nodes: scene.nodes.map((node) => ({
      key: node.key,
      kind: node.kind,
      template: node.template,
      size: node.size,
      device: node.device,
      label: node.label,
      ioDirection: node.ioDirection,
      terminals: node.terminals,
      cellId: node.kind === "block" ? node.cellId ?? node.key.replace(/^blk:/, "") : undefined,
      blockPorts: node.blockPorts,
    })),
    positions: scene.positions,
    orientations: scene.orientations,
    wires: scene.wires,
    namedNets: scene.namedNets,
    cells,
    values: options.values ?? scene.values,
  });
}

export function exportAnalogCanvas(
  scene: SchematicDrawing,
  options: AnalogCanvasOptions = {},
): AnalogCanvasResult {
  const document = sceneToLayoutDocument(scene, options);
  const converted = convertLayoutToProject(document, {
    ...options,
    name: options.name ?? scene.title,
  });
  return { ...converted, document };
}
