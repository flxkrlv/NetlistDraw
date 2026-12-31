import type { DeviceOrientationLike, Point, WireData } from "./layout/engine";
import type { SceneNode, SceneValues } from "./scene";
import { nodeLabels, reserveAnnotations } from "./render/labels";

/** Application legend, independent of any simulator's region numbers. */
export const regionCodes = {
  cutoff: 0, linear: 1, forwardActive: 1, saturation: 2,
  weakInversion: 3, reverseActive: 3, breakdown: 4, unknown: "?",
} as const;
export type OperatingRegion = keyof typeof regionCodes;
export interface DeviceOperatingPoint {
  scope: string;
  path: string;
  deviceKey: string;
  model: string;
  polarity: "nmos" | "pmos" | "npn" | "pnp";
  contacts: Record<string, { netId: number; voltage?: number }>;
  /** External terminal differences (V), raw backend parameters (SI). */
  differences: Record<string, number>;
  parameters: Record<string, number>;
  simulatorRegion?: number;
  region: OperatingRegion;
  channel?: "linear" | "saturation" | "boundary";
  saturationMargin?: number;
  boundary?: boolean;
  source: "simulator" | "model-derived" | "estimated" | "unknown";
  confidence: "high" | "medium" | "low" | "none";
  reason: string;
  missing: string[];
  warnings: string[];
}

/** Multiple instances collapsed into one symbol cannot share an OP badge. */
export function instancePoint(points: readonly DeviceOperatingPoint[], scope: string,
  deviceKey: string, path?: string): DeviceOperatingPoint | undefined {
  const found = points.filter(p => p.scope === scope && p.deviceKey === deviceKey &&
    (path === undefined || path.toLowerCase() === p.path.toLowerCase()));
  return found.length === 1 ? found[0] : undefined;
}

export type OperatingRegionFamily = "mos" | "bjt";
export type OperatingRegionTheme = "light" | "dark";
export type OperatingRegionTone =
  "cutoff" | "gain" | "linear" | "weak" | "reverse" | "breakdown" | "unknown";

export function operatingRegionFamily(polarity: DeviceOperatingPoint["polarity"]): OperatingRegionFamily {
  return polarity === "nmos" || polarity === "pmos" ? "mos" : "bjt";
}

/** Application semantic code; never a raw ngspice/Spectre region number. */
export function operatingRegionCode(point: Pick<DeviceOperatingPoint, "region" | "boundary">): string {
  if (point.boundary && point.region === "unknown") return "?";
  const code = regionCodes[point.region as OperatingRegion];
  return code === undefined ? "?" : String(code);
}

/**
 * Visual tone. Red is reserved for a confirmed cutoff; an estimated,
 * low-confidence or boundary cutoff stays neutral.
 */
export function operatingRegionTone(point: Pick<DeviceOperatingPoint,
  "region" | "polarity" | "source" | "confidence" | "boundary">): OperatingRegionTone {
  if (point.region === "breakdown") return "breakdown";
  if (point.region === "cutoff") {
    if (point.boundary || point.source === "unknown" ||
      point.confidence === "none" || point.confidence === "low") return "unknown";
    return "cutoff";
  }
  const family = operatingRegionFamily(point.polarity);
  if (point.region === "unknown") return "unknown";
  if (family === "mos") {
    if (point.region === "saturation") return "gain";
    if (point.region === "linear") return "linear";
    if (point.region === "weakInversion") return "weak";
  } else {
    if (point.region === "forwardActive") return "gain";
    if (point.region === "saturation") return "linear";
    if (point.region === "reverseActive") return "reverse";
  }
  return "unknown";
}

const TONE_COLORS: Record<OperatingRegionTheme, Record<OperatingRegionTone, string>> = {
  dark: {
    cutoff: "#f87171",
    gain: "#2dd4bf",
    linear: "#fbbf24",
    weak: "#60a5fa",
    reverse: "#c084fc",
    breakdown: "#fb923c",
    unknown: "#94a3b8",
  },
  light: {
    cutoff: "#b91c1c",
    gain: "#0f766e",
    linear: "#b45309",
    weak: "#1d4ed8",
    reverse: "#7e22ce",
    breakdown: "#c2410c",
    unknown: "#64748b",
  },
};

export function operatingRegionColor(point: Pick<DeviceOperatingPoint,
  "region" | "polarity" | "source" | "confidence" | "boundary">,
  theme: OperatingRegionTheme): string {
  return TONE_COLORS[theme][operatingRegionTone(point)];
}

export function operatingRegionPalette(theme: OperatingRegionTheme): Record<OperatingRegionTone, string> {
  return TONE_COLORS[theme];
}

export interface RegionBadgeBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function orientedBox(size: { w: number; h: number }, position: Point,
  orient?: DeviceOrientationLike): Box {
  const swap = orient?.rot === 90 || orient?.rot === 270;
  const w = swap ? size.h : size.w;
  const h = swap ? size.w : size.h;
  const cx = position.x + size.w / 2;
  const cy = position.y + size.h / 2;
  return { left: cx - w / 2, right: cx + w / 2, top: cy - h / 2, bottom: cy + h / 2 };
}

function pointMatchesDevice(point: DeviceOperatingPoint, node: SceneNode): boolean {
  if (node.kind !== "device" || !node.device) return false;
  const kind = node.device.kind;
  const isMosDevice = kind === "mos";
  const isBjtDevice = kind === "bjt_npn" || kind === "bjt_pnp";
  if (!isMosDevice && !isBjtDevice) return false;
  const isMosPoint = point.polarity === "nmos" || point.polarity === "pmos";
  if (isMosDevice !== isMosPoint) return false;
  if (node.template && !/transistor_(?:nmos|pmos|npn|pnp)/i.test(node.template.type)) return false;
  return true;
}

export interface OperatingRegionBadgeInput {
  nodes: readonly SceneNode[];
  positions: Record<string, Point>;
  orientations: Record<string, DeviceOrientationLike>;
  wires: Map<number, WireData>;
  points: readonly DeviceOperatingPoint[];
  scope: string;
  values?: SceneValues;
  labelFontSize?: number;
  valueFontSize?: number;
}

/**
 * Reserve collision-aware positions for numeric region badges. Call after all
 * permanent text is placed; badges without a free slot stay hover/focus only.
 * The returned boxes are in scene coordinates (26 x 18 reservation).
 */
export function placeOperatingRegionBadges(input: OperatingRegionBadgeInput): Map<string, RegionBadgeBox> {
  const { nodes, positions, orientations, wires, points, scope, values,
    labelFontSize = 10, valueFontSize = 9 } = input;
  const obstacles: Box[] = [];
  for (const node of nodes) {
    const position = positions[node.key];
    if (!position) continue;
    const box = orientedBox(node.size, position, orientations[node.key]);
    obstacles.push({ left: box.left - 2, right: box.right + 2, top: box.top - 2, bottom: box.bottom + 2 });
    for (const line of nodeLabels(node, orientations[node.key], values, labelFontSize, valueFontSize)) {
      const width = line.text.length * line.size * 0.8;
      const x = position.x + line.x;
      const y = position.y + line.y;
      const left = line.anchor === "start" ? x : line.anchor === "end" ? x - width : x - width / 2;
      obstacles.push({ left, right: left + width, top: y - line.size, bottom: y + 3 });
    }
  }
  for (const [, wire] of wires) {
    for (const line of wire.polylines) {
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i];
        obstacles.push({
          left: Math.min(a.x, b.x) - 2, right: Math.max(a.x, b.x) + 2,
          top: Math.min(a.y, b.y) - 2, bottom: Math.max(a.y, b.y) + 2,
        });
      }
    }
  }
  const items: Array<{ key: string; body: Box; width: number; height: number }> = [];
  for (const node of nodes) {
    const position = positions[node.key];
    if (!position) continue;
    const point = instancePoint(points, scope, node.key);
    if (!point || !pointMatchesDevice(point, node)) continue;
    const body = orientedBox(node.size, position, orientations[node.key]);
    items.push({
      key: node.key,
      body: { left: body.left - 2, right: body.right + 2, top: body.top - 2, bottom: body.bottom + 2 },
      width: 26,
      height: 18,
    });
  }
  if (!items.length) return new Map();
  const { badges } = reserveAnnotations(items, obstacles, true);
  return badges;
}

/** Device boxes for the opt-in tinted outline; deterministic and render-agnostic. */
export function operatingRegionDeviceBoxes(input: Pick<OperatingRegionBadgeInput,
  "nodes" | "positions" | "orientations" | "points" | "scope">): Map<string, RegionBadgeBox> {
  const { nodes, positions, orientations, points, scope } = input;
  const out = new Map<string, RegionBadgeBox>();
  for (const node of nodes) {
    const position = positions[node.key];
    if (!position) continue;
    const point = instancePoint(points, scope, node.key);
    if (!point || !pointMatchesDevice(point, node)) continue;
    out.set(node.key, orientedBox(node.size, position, orientations[node.key]));
  }
  return out;
}
