import type { DeviceOrientationLike } from "../layout/engine";
import type { SceneNode, SceneValues } from "../scene";
import { labelForSpec } from "../symbols/templates";

/** Unreflected lettering shared by the canvas, SVG serializer and bounds.
 * The analog placer reserves a label lane on the side opposite the gate. */
export function nodeLabels(node: SceneNode, orient?: DeviceOrientationLike, values?: SceneValues,
  refSize = 10, valueSize = 9) {
  const { template, device, key, size } = node;
  const lines: { x: number; y: number; text: string; size: number; value: boolean }[] = [];
  if (!template) return lines;
  for (const spec of template.labels) {
    const value = spec.source === "value";
    const text = node.kind === "power" ? node.label ?? key.split(":")[0]
      : device ? labelForSpec(spec, device, key, values) : node.label;
    if (!text) continue;
    for (const line of text.split("\n")) {
      lines.push({ x: spec.x, y: spec.y, text: line, size: value ? valueSize : refSize, value });
    }
  }
  if (node.kind === "power" && lines[0]) {
    lines[0].x = 10;
    lines[0].y = node.powerKind === "gnd" ? 23 : -5;
  }
  if (node.kind !== "device") return lines;
  const left = orient?.flip === "h";
  const axis = template.pins.find(p => p.position === "top")?.dx ?? size.w / 2;
  const clearance = Math.max(13, size.w - axis + 5);
  const distance = node.semantic ? 54 : Math.max(25, ...lines.map(l => l.text.length * l.size * 0.32 + clearance));
  const total = lines.reduce((s, l) => s + l.size + 1, 0);
  let y = (size.h - total) / 2;
  for (const line of lines) {
    line.x = left ? size.w - axis - distance : axis + distance;
    line.y = y + line.size;
    y += line.size + 1;
  }
  return lines;
}

/** SVG applies the rightmost operation first. Match transformPin exactly. */
export function artTransform(size: SceneNode["size"], orient?: DeviceOrientationLike) {
  if (!orient || (!orient.rot && orient.flip === "none")) return "";
  const { rot, flip } = orient;
  const x = size.w / 2, y = size.h / 2;
  return `translate(${x} ${y}) scale(${flip === "h" ? -1 : 1} ${flip === "v" ? -1 : 1}) rotate(${rot}) translate(${-x} ${-y})`;
}
