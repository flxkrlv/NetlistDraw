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
import { artTransform, nodeLabels } from "./labels";
import { orientedSize } from "../layout/engine";
import type { ElectricalLayoutHints } from "../layout/electrical";
import { buildVoltageOverlay, voltageOverlayColor } from "./voltageOverlay";
import {
  instancePoint,
  operatingRegionCode,
  operatingRegionColor,
  operatingRegionTone,
  placeOperatingRegionBadges,
  type DeviceOperatingPoint,
} from "../operatingRegions";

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
  /** Optional opt-in DC voltage overlay (never emitted by default). */
  showNodeVoltages?: boolean;
  electricalHints?: ElectricalLayoutHints;
  /** Optional opt-in QA operating-region overlay (never emitted by default). */
  operatingRegions?: {
    points: readonly DeviceOperatingPoint[];
    scope: string;
    showCodes?: boolean;
    color?: boolean;
  };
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
  const bounds = measureScene(scene, padding, options);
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

  if (options.operatingRegions) {
    const regionLayer = renderOperatingRegionLayer(scene, options.operatingRegions, theme, colors.background, fontFamily);
    if (regionLayer) content.push(regionLayer);
  }

  if (options.showNodeVoltages && options.electricalHints) {
    const overlay = buildVoltageOverlay(scene, options.electricalHints, { fontSize: 9 });
    if (overlay.length) {
      const color = voltageOverlayColor(theme);
      content.push(
        `<g class="nd-voltage-overlay" fill="${color}" font-family="${escapeXml(fontFamily)}" font-size="9">` +
        overlay.map(l =>
          `<text x="${fmt(l.x)}" y="${fmt(l.y)}" text-anchor="${l.anchor}" paint-order="stroke" stroke="${colors.background}" stroke-width="3" stroke-linejoin="round"><title>${escapeXml(l.fullText)}</title>${escapeXml(l.label)}</text>`,
        ).join("") +
        `</g>`,
      );
    }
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

function measureScene(scene: SchematicDrawing, padding: number, options: RenderOptions): { x: number; y: number; width: number; height: number } {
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
    const x = position.x + (node.size.w - size.w) / 2;
    const y = position.y + (node.size.h - size.h) / 2;
    include(x, y);
    include(x + size.w, y + size.h);
    for (const l of nodeLabels(node, scene.orientations[node.key], scene.values, options.labelFontSize, options.valueFontSize)) {
      const half = l.size * l.text.length * 0.34;
      include(position.x + l.x + (l.anchor === "start" ? 0 : l.anchor === "end" ? -2 * half : -half), position.y + l.y - l.size);
      include(position.x + l.x + (l.anchor === "start" ? 2 * half : l.anchor === "end" ? 0 : half), position.y + l.y + 3);
    }
  }
  for (const [, wire] of scene.wires) {
    for (const line of wire.polylines) for (const p of line) include(p.x, p.y);
    for (const junction of wire.junctions) include(junction.x, junction.y);
  }
  if (options.showNodeVoltages && options.electricalHints) {
    for (const label of buildVoltageOverlay(scene, options.electricalHints, { fontSize: 9 })) {
      const width = label.label.length * 9 * 0.62;
      const left = label.anchor === "start" ? label.x : label.anchor === "end" ? label.x - width : label.x - width / 2;
      include(left, label.y - 9);
      include(left + width, label.y + 2);
    }
  }
  const regionOptions = options.operatingRegions;
  if (regionOptions && regionOptions.showCodes !== false) {
    const badges = placeOperatingRegionBadges({
      nodes: scene.nodes,
      positions: scene.positions,
      orientations: scene.orientations,
      wires: scene.wires,
      points: regionOptions.points,
      scope: regionOptions.scope,
      values: scene.values,
      labelFontSize: options.labelFontSize ?? 10,
      valueFontSize: options.valueFontSize ?? 9,
    });
    for (const box of badges.values()) {
      include(box.left - 2, box.top - 2);
      include(box.right + 2, box.bottom + 2);
    }
  }

  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 100, height: 100 };
  return {
    x: minX - padding,
    y: minY - padding,
    width: maxX - minX + 2 * padding,
    height: maxY - minY + 2 * padding,
  };
}

/** QA-only static overlay: numeric badges and optional color outlines, no tooltips. */
function renderOperatingRegionLayer(
  scene: SchematicDrawing,
  options: NonNullable<RenderOptions["operatingRegions"]>,
  theme: SvgTheme,
  background: string,
  fontFamily: string,
): string {
  const showCodes = options.showCodes !== false;
  const color = options.color === true;
  if (!showCodes && !color) return "";
  const badges = showCodes
    ? placeOperatingRegionBadges({
        nodes: scene.nodes,
        positions: scene.positions,
        orientations: scene.orientations,
        wires: scene.wires,
        points: options.points,
        scope: options.scope,
        values: scene.values,
      })
    : new Map();
  const parts: string[] = [];
  for (const node of scene.nodes) {
    const position = scene.positions[node.key];
    if (!position || node.kind !== "device" || !node.device) continue;
    const point = instancePoint(options.points, options.scope, node.key);
    if (!point) continue;
    const kind = node.device.kind;
    const isMosDevice = kind === "mos";
    const isBjtDevice = kind === "bjt_npn" || kind === "bjt_pnp";
    const isMosPoint = point.polarity === "nmos" || point.polarity === "pmos";
    if ((!isMosDevice && !isBjtDevice) || isMosDevice !== isMosPoint) continue;
    const tone = operatingRegionTone(point);
    const toneColor = operatingRegionColor(point, theme);
    const code = operatingRegionCode(point);
    if (color) {
      const swapped = scene.orientations[node.key]?.rot === 90 ||
        scene.orientations[node.key]?.rot === 270;
      const w = swapped ? node.size.h : node.size.w;
      const h = swapped ? node.size.w : node.size.h;
      const cx = position.x + node.size.w / 2;
      const cy = position.y + node.size.h / 2;
      parts.push(
        `<rect data-region-outline="${escapeXml(node.key)}" data-region-tone="${tone}" x="${fmt(cx - w / 2 - 2)}" y="${fmt(cy - h / 2 - 2)}" width="${fmt(w + 4)}" height="${fmt(h + 4)}" rx="4" fill="none" stroke="${toneColor}" stroke-width="1.5" stroke-opacity="0.9"${tone === "unknown" ? ` stroke-dasharray="3 2"` : ""}/>`,
      );
    }
    const box = badges.get(node.key);
    if (showCodes && box) {
      const cx = (box.left + box.right) / 2;
      // Keep the reserved 26x18 slot; the visible pill is compact.
      const left = cx - 10;
      const top = box.top + 1;
      const warn = tone === "breakdown";
      parts.push(
        `<g data-region-badge="${escapeXml(node.key)}" data-region-code="${escapeXml(code)}" data-region-tone="${tone}">` +
        `<rect x="${fmt(left)}" y="${fmt(top)}" width="20" height="16" rx="5" fill="${toneColor}" fill-opacity="0.14" stroke="${toneColor}" stroke-width="1.2"/>` +
        `<text x="${fmt(warn ? left + 8 : cx)}" y="${fmt(top + 12)}" font-size="11" font-weight="700" text-anchor="middle" fill="${toneColor}" font-family="${escapeXml(fontFamily)}" stroke="${background}" stroke-width="0.6" paint-order="stroke">${escapeXml(code)}</text>` +
        (warn ? `<path d="M${fmt(left + 12.5)} ${fmt(top + 4)} L${fmt(left + 17)} ${fmt(top + 12)} L${fmt(left + 8)} ${fmt(top + 12)} Z" fill="${toneColor}"/><text x="${fmt(left + 12.5)}" y="${fmt(top + 11)}" font-size="6.5" font-weight="700" text-anchor="middle" fill="${background}" font-family="${escapeXml(fontFamily)}">!</text>` : "") +
        `</g>`,
      );
    }
  }
  if (!parts.length) return "";
  return `<g class="nd-operating-region-overlay" aria-hidden="true">${parts.join("")}</g>`;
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
  const parts: string[] = [];

  // Art group: rotate about the symbol centre, then mirror on screen axes.
  const transforms = artTransform(node.size, orient);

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

  for (const l of nodeLabels(node, orient, scene.values, labelFontSize, valueFontSize)) {
    parts.push(
      `<text x="${fmt(l.x)}" y="${fmt(l.y)}" font-size="${l.size}" font-weight="${l.value ? 400 : 600}" text-anchor="${l.anchor}" fill="${l.value ? colors.muted : colors.ink}" font-family="${escapeXml(fontFamily)}">${escapeXml(l.text)}</text>`,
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
    .replace(/fill="#ffffff"/g, 'fill="#000000"')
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
