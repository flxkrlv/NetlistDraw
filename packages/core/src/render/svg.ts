/**
 * render/svg.ts — DOM-free SVG serializer for a schematic scene.
 *
 * The interactive canvas draws React elements; this module draws the exact
 * same scene as a standalone SVG string. Using one scene for both is what
 * keeps `netlistdraw` CLI output identical to the GUI's "Export SVG".
 *
 * The symbol bodies come from the shared skin (baked white presentation
 * attributes). For the light document theme they are recoloured to black,
 * mirroring the canvas' own print export.
 */

import type { SchematicDrawing, SchematicScene, SceneNode } from "../scene";
import { labelForSpec, type SymbolTemplate } from "../symbols/templates";
import { orientedSize } from "../layout/engine";

export type SvgTheme = "light" | "dark";

export interface RenderOptions {
  theme?: SvgTheme;
  /** Quiet margin around the drawing, in canvas units. Default 12. */
  padding?: number;
  /** Emit a background rect (default true). */
  background?: boolean;
  /** Font stack for labels. */
  fontFamily?: string;
  /** Device reference/name label size in SVG units. */
  labelFontSize?: number;
  /** Device parameter/value label size in SVG units. */
  valueFontSize?: number;
  /** Override the title shown in `aria-label`/`<title>`. */
  title?: string;
}

export interface RenderResult {
  svg: string;
  width: number;
  height: number;
  bounds: { x: number; y: number; width: number; height: number };
}

const DEFAULT_FONT = '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

interface ThemeColors {
  background: string;
  ink: string;
  muted: string;
  wire: string;
  vcc: string;
  gnd: string;
}

const THEMES: Record<SvgTheme, ThemeColors> = {
  light: {
    background: "#ffffff",
    ink: "#000000",
    muted: "#000000",
    wire: "#000000",
    vcc: "#000000",
    gnd: "#000000",
  },
  dark: {
    background: "#0c0c08",
    ink: "#ece8de",
    muted: "#7e7a6e",
    wire: "#dfe6ef",
    vcc: "#e36854",
    gnd: "#7fb2ff",
  },
};

export function renderSchematicSvg(scene: SchematicDrawing, options: RenderOptions = {}): RenderResult {
  const theme = options.theme ?? "light";
  const colors = THEMES[theme];
  const padding = options.padding ?? 12;
  const fontFamily = options.fontFamily ?? DEFAULT_FONT;
  const bounds = measureScene(scene, padding);
  const title = options.title ?? scene.title;

  const body: string[] = [];
  body.push(`<title>${escapeXml(title)}</title>`);

  // Symbol bodies are shared through <defs>/<use>.
  const defs: string[] = [];
  const used = new Set<string>();
  for (const node of scene.nodes) {
    if (node.template && !used.has(node.template.type)) {
      used.add(node.template.type);
      defs.push(`<g id="isch-${escapeXml(node.template.type)}">${recolorBody(node.template.body, theme)}</g>`);
    }
  }
  body.push(`<defs>${defs.join("")}</defs>`);

  if (options.background ?? true) {
    body.push(
      `<rect x="${fmt(bounds.x)}" y="${fmt(bounds.y)}" width="${fmt(bounds.width)}" height="${fmt(bounds.height)}" fill="${colors.background}"/>`,
    );
  }

  const content: string[] = [];
  for (const [, wire] of scene.wires) {
    for (const line of wire.polylines) {
      if (line.length === 0) continue;
      const points = line.map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(" ");
      content.push(
        `<polyline points="${points}" fill="none" stroke="${colors.wire}" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/>`,
      );
    }
    for (const junction of wire.junctions) {
      content.push(`<circle cx="${fmt(junction.x)}" cy="${fmt(junction.y)}" r="2.4" fill="${colors.wire}"/>`);
    }
  }

  for (const node of scene.nodes) {
    content.push(
      renderNode(
        node,
        scene,
        colors,
        fontFamily,
        options.labelFontSize ?? 10,
        options.valueFontSize ?? 9,
      ),
    );
  }

  body.push(`<g>${content.join("")}</g>`);

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg"`,
    ` xmlns:xlink="http://www.w3.org/1999/xlink"`,
    ` width="${fmt(bounds.width)}" height="${fmt(bounds.height)}"`,
    ` viewBox="${fmt(bounds.x)} ${fmt(bounds.y)} ${fmt(bounds.width)} ${fmt(bounds.height)}"`,
    ` role="img" aria-label="${escapeXml(title)}">`,
    body.join(""),
    `</svg>`,
  ].join("");

  return { svg, width: bounds.width, height: bounds.height, bounds };
}

// ── Scene measurement ───────────────────────────────────────────

function measureScene(scene: SchematicDrawing, padding: number): { x: number; y: number; width: number; height: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const include = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const node of scene.nodes) {
    const position = scene.positions[node.key];
    if (!position) continue;
    const size = orientedSize(node.size, scene.orientations[node.key]);
    include(position.x, position.y);
    include(position.x + size.w, position.y + size.h);
  }
  for (const [, wire] of scene.wires) {
    for (const line of wire.polylines) for (const p of line) include(p.x, p.y);
    for (const junction of wire.junctions) include(junction.x, junction.y);
  }

  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 100, height: 100 };
  return {
    x: minX - padding,
    y: minY - padding,
    width: maxX - minX + 2 * padding,
    height: maxY - minY + 2 * padding,
  };
}

// ── Node rendering ──────────────────────────────────────────────

function renderNode(
  node: SceneNode,
  scene: SchematicDrawing,
  colors: ThemeColors,
  fontFamily: string,
  labelFontSize: number,
  valueFontSize: number,
): string {
  const position = scene.positions[node.key] ?? { x: 0, y: 0 };
  const orient = scene.orientations[node.key];
  const size = orientedSize(node.size, orient);
  const parts: string[] = [];

  // Art group: rotate about the symbol centre, then mirror on screen axes.
  const rot = orient?.rot ?? 0;
  const flip = orient?.flip ?? "none";
  const transforms = [
    rot !== 0 ? `rotate(${rot} ${fmt(node.size.w / 2)} ${fmt(node.size.h / 2)})` : "",
    flip === "h" ? `translate(${fmt(node.size.w / 2)} 0) scale(-1 1) translate(${fmt(-node.size.w / 2)} 0)` : "",
    flip === "v" ? `translate(0 ${fmt(node.size.h / 2)}) scale(1 -1) translate(0 ${fmt(-node.size.h / 2)})` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const art: string[] = [];
  if (node.template) {
    art.push(`<use href="#isch-${escapeXml(node.template.type)}" xlink:href="#isch-${escapeXml(node.template.type)}"/>`);
  } else if (node.kind === "block") {
    art.push(
      `<rect x="0" y="0" width="${fmt(node.size.w)}" height="${fmt(node.size.h)}" rx="3" fill="none" stroke="${colors.wire}" stroke-width="1.5" stroke-dasharray="2 1"/>`,
    );
  } else {
    art.push(
      `<rect width="${fmt(node.size.w)}" height="${fmt(node.size.h)}" fill="none" stroke="${colors.wire}" stroke-dasharray="3 2"/>`,
    );
  }

  // Power symbols keep their rail colour in the dark theme.
  const artColor = node.kind === "power" ? (node.powerKind === "gnd" ? colors.gnd : colors.vcc) : null;
  const artGroup = artColor
    ? `<g stroke="${artColor}" fill="none">${art.join("")}</g>`
    : art.join("");

  parts.push(`<g transform="${transforms ? `${transforms} ` : ""}">${artGroup}</g>`);

  if (node.kind === "block" && node.blockName) {
    parts.push(
      `<text x="${fmt(node.size.w / 2)}" y="${fmt(node.size.h / 2)}" font-size="10" font-weight="600" text-anchor="middle" fill="${colors.ink}" font-family="${escapeXml(fontFamily)}">${escapeXml(node.blockName)}</text>`,
    );
  }

  for (const port of node.blockPorts ?? []) {
    parts.push(
      `<text x="${fmt(port.isInput ? 4 : node.size.w - 4)}" y="${fmt(port.dy + 3)}" font-size="8" text-anchor="${port.isInput ? "start" : "end"}" fill="${colors.muted}" font-family="${escapeXml(fontFamily)}">${escapeXml(port.netName)}</text>`,
    );
  }

  for (const spec of node.template?.labels ?? []) {
    const text = node.device
      ? labelForSpec(spec, node.device, node.key, scene.values)
      : spec.source === "ref"
        ? (node.label ?? node.key)
        : "";
    if (!text) continue;
    const cls = spec.cls.includes("valuelabel") ? "valuelabel" : "nodelabel";
    const fill = cls === "valuelabel" ? colors.muted : colors.ink;
    const fontSize = cls === "valuelabel" ? valueFontSize : labelFontSize;
    const lines = text.split("\n");
    const tspans = lines
      .map(
        (line, index) =>
          `<tspan x="${fmt(spec.x)}" dy="${index === 0 ? 0 : 10}">${escapeXml(line)}</tspan>`,
      )
      .join("");
    parts.push(
      `<text x="${fmt(spec.x)}" y="${fmt(spec.y)}" font-size="${fontSize}" font-weight="600" text-anchor="middle" fill="${fill}" font-family="${escapeXml(fontFamily)}">${tspans}</text>`,
    );
  }

  // A block or unnamed art gets an invisible hit box in the live canvas; it is
  // not needed in a static document.

  return `<g data-device-id="${escapeXml(node.key)}" transform="translate(${fmt(position.x)}, ${fmt(position.y)})">${parts.join("")}</g>`;
}

// ── Helpers ─────────────────────────────────────────────────────

/** Recolour the white-on-dark skin art for a print-light document. */
function recolorBody(body: string, theme: SvgTheme): string {
  const clean = sanitizeBody(body);
  if (theme === "dark") return clean;
  return clean
    .replace(/fill="#ffffff"/g, 'fill="none"')
    .replace(/stroke="#ffffff"/g, 'stroke="#000000"')
    .replace(/fill:\s*#ffffff/gi, "fill:none")
    .replace(/stroke:\s*#ffffff/gi, "stroke:#000000");
}

/**
 * Strip the skin's `s:` metadata namespace. Browsers ignore it, but strict
 * XML parsers (librsvg behind sharp, image viewers) reject an undeclared
 * prefix, which would make every exported PNG fail to decode.
 */
function sanitizeBody(body: string): string {
  return body
    .replace(/<s:[^>]*\/>/g, "")
    .replace(/<s:[^>]*>[\s\S]*?<\/s:[^>]*>/g, "")
    .replace(/\ss:[A-Za-z0-9:_-]+="[^"]*"/g, "")
    .replace(/\ss:[A-Za-z0-9:_-]+='[^']*'/g, "");
}

function fmt(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
