/**
 * voltageOverlay.ts — deterministic DC voltage annotations for a scene.
 *
 * Labels are computed from precomputed electrical hints (the host supplies the
 * simulated node voltages). Unknown or ambiguous nets are omitted entirely;
 * they are never rendered as 0 V. The overlay is independent from OP-guided
 * placement and is opt-in for exports.
 */

import type { SchematicDrawing, SceneNode } from "../scene";
import type { ElectricalLayoutHints, ResolvedNodeHint } from "../layout/electrical";
import { formatVoltage, formatVoltageFull, resolveElectricalHints } from "../layout/electrical";
import { nodeLabels } from "./labels";

export interface VoltageOverlayOptions {
  /** Font size in scene units. Default 9. */
  fontSize?: number;
  /** Include the net name before the value. Default true. */
  showNetNames?: boolean;
}

export interface VoltageOverlayLabel {
  netId: number;
  netName: string;
  voltage: number;
  /** Compact formatted voltage with automatic unit (e.g. "712.4 mV"). */
  text: string;
  /** Display text including the net name when enabled. */
  label: string;
  /** Full precision value for tooltips. */
  fullText: string;
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
  confidence: number;
  warnings: string[];
}

interface Box { left: number; top: number; right: number; bottom: number }

function intersects(a: Box, b: Box): boolean {
  return a.left < b.right + 2 && a.right > b.left - 2 &&
    a.top < b.bottom + 2 && a.bottom > b.top - 2;
}

function existingBoxes(scene: Pick<SchematicDrawing, "nodes" | "positions" | "orientations" | "values">): Box[] {
  const boxes: Box[] = [];
  for (const node of scene.nodes) {
    const p = scene.positions[node.key];
    if (!p) continue;
    boxes.push({ left: p.x, top: p.y, right: p.x + node.size.w, bottom: p.y + node.size.h });
    for (const line of nodeLabels(node as SceneNode, scene.orientations?.[node.key], scene.values)) {
      const width = line.text.length * line.size * 0.62;
      const left = line.anchor === "start" ? line.x : line.anchor === "end" ? line.x - width : line.x - width / 2;
      boxes.push({
        left: p.x + left,
        top: p.y + line.y - line.size,
        right: p.x + left + width,
        bottom: p.y + line.y + 2,
      });
    }
  }
  return boxes;
}

interface Segment { a: { x: number; y: number }; b: { x: number; y: number }; horizontal: boolean; length: number }

function netSegments(wire: { polylines: Array<Array<{ x: number; y: number }>> } | undefined): Segment[] {
  const out: Segment[] = [];
  for (const line of wire?.polylines ?? []) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      const length = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      if (length < 1) continue;
      out.push({ a, b, horizontal: Math.abs(b.y - a.y) < 0.5, length });
    }
  }
  return out.sort((x, y) => Number(y.horizontal) - Number(x.horizontal) || y.length - x.length || x.a.x - y.a.x || x.a.y - y.a.y);
}

/** Build collision-aware DC voltage labels for every exactly mapped net. */
export function buildVoltageOverlay(
  scene: Pick<SchematicDrawing, "nodes" | "positions" | "wires" | "namedNets" | "orientations" | "values">,
  hints: ElectricalLayoutHints | undefined,
  options: VoltageOverlayOptions = {},
): VoltageOverlayLabel[] {
  if (!hints) return [];
  const resolved = resolveElectricalHints(hints, [], scene.namedNets);
  if (!resolved.nodes.size) return [];
  const fontSize = options.fontSize ?? 9;
  const showNetNames = options.showNetNames ?? true;
  const occupied = existingBoxes(scene);
  const labels: VoltageOverlayLabel[] = [];

  const sorted = [...resolved.nodes.values()].sort((a, b) => a.netId - b.netId);
  for (const node of sorted) {
    const segments = netSegments(scene.wires.get(node.netId));
    if (!segments.length) continue;
    const netName = node.name || `net${node.netId}`;
    const text = formatVoltage(node.voltage);
    const label = showNetNames ? `${netName}  ${text}` : text;
    const confidence = node.confidence < 1 ? ` · confidence ${node.confidence.toFixed(2)}` : "";
    const fullText = `${netName} = ${formatVoltageFull(node.voltage)}${confidence}`;
    const width = label.length * fontSize * 0.6 + 4;
    const height = fontSize + 2;

    let best: { x: number; y: number; anchor: VoltageOverlayLabel["anchor"]; box: Box; score: number } | undefined;
    // Prefer the longest horizontal segments; try both sides of each segment.
    for (const segment of segments.slice(0, 6)) {
      for (const t of [0.5, 0.3, 0.7]) {
        const cx = segment.a.x + (segment.b.x - segment.a.x) * t;
        const cy = segment.a.y + (segment.b.y - segment.a.y) * t;
        const candidates: Array<{ x: number; y: number; anchor: VoltageOverlayLabel["anchor"]; box: Box; rank: number }> = [];
        if (segment.horizontal) {
          const aboveY = cy - 4;
          const belowY = cy + fontSize + 2;
          candidates.push(
            { x: cx, y: aboveY, anchor: "middle", box: { left: cx - width / 2, right: cx + width / 2, top: aboveY - fontSize, bottom: aboveY + 2 }, rank: 0 },
            { x: cx, y: belowY, anchor: "middle", box: { left: cx - width / 2, right: cx + width / 2, top: belowY - fontSize, bottom: belowY + 2 }, rank: 1 },
            { x: cx + 4, y: cy - 3, anchor: "start", box: { left: cx + 4, right: cx + 4 + width, top: cy - 3 - fontSize, bottom: cy }, rank: 2 },
          );
        } else {
          candidates.push(
            { x: cx + 5, y: cy, anchor: "start", box: { left: cx + 5, right: cx + 5 + width, top: cy - fontSize, bottom: cy + 2 }, rank: 0 },
            { x: cx - 5, y: cy, anchor: "end", box: { left: cx - 5 - width, right: cx - 5, top: cy - fontSize, bottom: cy + 2 }, rank: 1 },
          );
        }
        for (const c of candidates) {
          const overlap = occupied.reduce((n, box) => n + Number(intersects(c.box, box)), 0);
          const score = overlap * 100 + c.rank;
          if (!best || score < best.score) best = { x: c.x, y: c.y, anchor: c.anchor, box: c.box, score };
          if (score === 0) break;
        }
        if (best?.score === 0) break;
      }
      if (best?.score === 0) break;
    }
    if (!best) continue;
    occupied.push(best.box);
    labels.push({
      netId: node.netId,
      netName,
      voltage: node.voltage,
      text,
      label,
      fullText,
      x: best.x,
      y: best.y,
      anchor: best.anchor,
      confidence: node.confidence,
      warnings: [...node.warnings],
    });
  }
  return labels;
}

export function voltageOverlayColor(theme: "light" | "dark"): string {
  return theme === "light" ? "#0f766e" : "#5eead4";
}

export function isResolvedNodeHint(value: unknown): value is ResolvedNodeHint {
  return !!value && typeof value === "object" && "voltage" in (value as Record<string, unknown>);
}
