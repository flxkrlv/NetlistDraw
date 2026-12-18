/**
 * node.ts — Node-only API: PNG rasterization and RNL export.
 *
 * Import from `netlistdraw/node`. The browser-safe API is `netlistdraw`.
 */

import type { GenerateOptions, GenerateOutput, GenerateResult } from "./generate";
import { generateSchematic } from "./generate";
import { renderSchematicSvg } from "./render/svg";
import { exportAnalogCanvas } from "./export/analogCanvas";
import { svgToPng, type PngOptions } from "./export/png";
import { exportRnl, type RnlOptions } from "./export/rnl";

export interface NodeGenerateOptions extends GenerateOptions {
  output?: Omit<GenerateOutput, "png" | "rnl"> & {
    png?: PngOptions;
    rnl?: RnlOptions & { format?: "spice" | "spectre" };
  };
}

export interface NodeGenerateResult extends GenerateResult {
  png?: Buffer;
  pngSize?: { width: number; height: number };
  rnl?: string;
}

export async function generateSchematicNode(text: string, options: NodeGenerateOptions = {}): Promise<NodeGenerateResult> {
  const result: NodeGenerateResult = await generateSchematic(text, options);
  const format = options.output?.format;

  if (format === "png") {
    const rendered = result.render ?? renderSchematicSvg(result.scene, options.output?.render ?? {});
    const png = await svgToPng(rendered.svg, options.output?.png ?? {});
    result.png = png.buffer;
    result.pngSize = { width: png.width, height: png.height };
  }

  if (format === "rnl") {
    const project =
      result.project ??
      (exportAnalogCanvas(result.scene, {
        ...(options.output?.canvas ?? {}),
        showMosBulk: options.output?.showMosBulk ?? options.output?.canvas?.showMosBulk,
        values: options.values,
        cells: result.cells,
        name: options.output?.canvas?.name ?? result.scene.title,
      }).project as Record<string, unknown>);
    const exported = await exportRnl(project, options.output?.rnl ?? {});
    result.rnl = exported.text;
    result.project = project;
  }

  return result;
}

export { generateSchematic, buildCellScenes } from "./generate";
export { renderSchematicSvg } from "./render/svg";
export { svgToPng, renderResultToPng } from "./export/png";
export { exportRnl, resolveAnalogCanvasPaths, analogCanvasSetupHint, RnlUnavailableError } from "./export/rnl";
export type { PngOptions, PngResult } from "./export/png";
export type { RnlOptions, RnlExport } from "./export/rnl";
