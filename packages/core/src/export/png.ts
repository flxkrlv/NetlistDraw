/**
 * export/png.ts — rasterize the SVG scene with sharp (Node only).
 *
 * `sharp` is an optional peer dependency: the browser bundle never imports
 * this module (it is exported from `netlistdraw/node`).
 */

import type { RenderResult } from "../render/svg";

export interface PngOptions {
  /** Output pixel scale relative to the SVG units (default 2). */
  scale?: number;
  /** Explicit output width in pixels; overrides `scale`. */
  width?: number;
  /** Background colour for transparent areas (`#ffffff`). */
  background?: string;
}

export interface PngResult {
  buffer: Buffer;
  width: number;
  height: number;
}

export async function svgToPng(svg: string, options: PngOptions = {}): Promise<PngResult> {
  const sharp = await loadSharp();
  const scale = options.scale && options.scale > 0 ? options.scale : 2;
  const density = Math.max(1, Math.round(72 * scale));
  let image = sharp(Buffer.from(svg, "utf8"), { density });
  if (options.width && options.width > 0) {
    image = image.resize({ width: Math.round(options.width) });
  }
  if (options.background) {
    image = image.flatten({ background: options.background });
  }
  const buffer = await image.png().toBuffer();
  const meta = await sharp(buffer).metadata();
  return { buffer, width: meta.width ?? 0, height: meta.height ?? 0 };
}

/** Rasterize a rendered scene; keeps the SVG's own colours/background. */
export async function renderResultToPng(rendered: RenderResult, options: PngOptions = {}): Promise<PngResult> {
  return svgToPng(rendered.svg, options);
}

async function loadSharp(): Promise<SharpFactory> {
  try {
    const module = (await import("sharp")) as unknown as { default: SharpFactory };
    return module.default;
  } catch (error) {
    throw new Error(
      "PNG export needs the optional dependency 'sharp'. Install it with `npm install sharp` " +
        `(original error: ${error instanceof Error ? error.message : String(error)}).`,
    );
  }
}

type SharpFactory = (
  input: Buffer | string,
  options?: Record<string, unknown>,
) => {
  resize: (options: Record<string, unknown>) => ReturnType<SharpFactory>;
  flatten: (options: Record<string, unknown>) => ReturnType<SharpFactory>;
  png: () => { toBuffer: () => Promise<Buffer> };
  metadata: () => Promise<{ width?: number; height?: number }>;
};
