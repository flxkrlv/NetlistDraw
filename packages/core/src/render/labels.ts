import type { DeviceOrientationLike, Point, WireData } from "../layout/engine";
import type { SceneNode, SceneValues } from "../scene";
import { labelForSpec } from "../symbols/templates";

/** Unreflected lettering shared by the canvas, SVG serializer and bounds. */
export function nodeLabels(node: SceneNode, orient?: DeviceOrientationLike, values?: SceneValues,
  refSize = 10, valueSize = 9) {
  const { template, device, key, size } = node;
  const lines: { x: number; y: number; text: string; size: number; value: boolean;
    anchor: "start" | "middle" | "end" }[] = [];
  if (!template) return lines;
  for (const spec of template.labels) {
    const value = spec.source === "value";
    const text = node.kind === "power" ? node.label ?? key.split(":")[0]
      : device ? labelForSpec(spec, device, key, values) : node.label;
    if (!text) continue;
    for (const line of text.split("\n")) {
       lines.push({ x: spec.x, y: spec.y, text: line, size: value ? valueSize : refSize, value, anchor: "middle" });
    }
  }
  if (node.kind === "power" && lines[0]) {
    lines[0].x = 10;
    lines[0].y = node.powerKind === "gnd" ? 23 : -5;
  }
  if (node.kind !== "device") return lines;
  if (node.labelPlacement) {
    for (const [i, line] of lines.entries()) {
      const placement = node.labelPlacement[i];
      if (placement) {
        line.x = placement.x;
        line.y = placement.y;
        line.anchor = node.labelAlignment ?? "middle";
      }
    }
    return lines;
  }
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

type Box = { left: number; top: number; right: number; bottom: number };

/** Scene coordinates. Pass symbol, pin and wire bounds (including stubs) as obstacles.
 * Reserve badges after all permanent text, even with overlays off. Missing = hover only. */
export function reserveAnnotations(items: readonly { key: string; body: Box; width: number; height: number }[],
  obstacles: readonly Box[], labelsAlreadyPlaced = false) {
  const taken = [...obstacles, ...items.map(i => i.body)];
  const labels = new Map<string, Box>(), badges = new Map<string, Box>();
  const sorted = [...items].sort((a, b) => b.width - a.width);
  for (const target of labelsAlreadyPlaced ? [badges] : [labels, badges]) for (const item of sorted) {
    const w = target === labels ? item.width : 26, h = target === labels ? item.height : 18;
    const { body, key } = item;
    const mid = (body.top + body.bottom - h) / 2;
    const slides = labelsAlreadyPlaced
      ? [0, -8, 8, -16, 16, -24, 24, -32, 32, -40, 40, -48, 48]
      : [0, -h - 5, h + 5, -2 * h - 10, 2 * h + 10];
    search: for (const shift of slides) {
      const offsets = labelsAlreadyPlaced ? [6, 14, 22, 30] : [6];
      for (const gap of offsets) for (const left of [body.right + gap, body.left - w - gap]) {
        const top = mid + shift;
        const b = { left, top, right: left + w, bottom: top + h };
        if (taken.some(o => o.left <= b.right + 3 && o.right >= left - 3 &&
          o.top <= b.bottom + 3 && o.bottom >= top - 3)) continue;
        taken.push(b);
        target.set(key, b);
        break search;
      }
    }
  }
  return { labels, badges };
}

/**
 * Mirror Analog Canvas' instance-label placer: MOS/BJT references default to
 * the symbol's right side (the MOS bulk side), with a four-unit ink gap.
 * Mirroring/rotation transform that side; collision handling first slides the
 * text along the same side before considering another nearby side.
 */
export function placeSceneLabels(
  nodes: SceneNode[],
  positions: Record<string, Point>,
  orientations: Record<string, DeviceOrientationLike>,
  wires: Map<number, WireData>,
  values?: SceneValues,
): SceneNode[] {
  const occupied: Array<Box & { key: string }> = [];
  const placedLabels: Array<Box & { key: string }> = [];
  const wireSegments: Array<[Point, Point]> = [];
  for (const wire of wires.values()) {
    for (const line of wire.polylines) {
      for (let i = 1; i < line.length; i++) wireSegments.push([line[i - 1], line[i]]);
    }
  }
  const orientedBox = (node: SceneNode, position: Point, orient?: DeviceOrientationLike): Box => {
    const swap = orient?.rot === 90 || orient?.rot === 270;
    const w = swap ? node.size.h : node.size.w;
    const h = swap ? node.size.w : node.size.h;
    const cx = position.x + node.size.w / 2, cy = position.y + node.size.h / 2;
    return { left: cx - w / 2, right: cx + w / 2, top: cy - h / 2, bottom: cy + h / 2 };
  };
  // The Analog Canvas stock symbol bounds are a little larger than several
  // NetlistDraw viewBoxes; keep a small ink halo for cross-renderer clearance.
  const inkBox = (node: SceneNode, position: Point, orient?: DeviceOrientationLike): Box => {
    const box = orientedBox(node, position, orient);
    return { left: box.left - 2, right: box.right + 2, top: box.top - 2, bottom: box.bottom + 2 };
  };
  for (const node of nodes) {
    const p = positions[node.key];
    if (p) occupied.push({ ...inkBox(node, p, orientations[node.key]), key: node.key });
  }
  const intersects = (a: Box, b: Box) =>
    a.left < b.right + 2 && a.right > b.left - 2 &&
    a.top < b.bottom + 2 && a.bottom > b.top - 2;
  const hitsWire = (box: Box, [a, b]: [Point, Point]) => {
    if (a.y === b.y) return a.y >= box.top && a.y <= box.bottom &&
      Math.max(a.x, b.x) >= box.left && Math.min(a.x, b.x) <= box.right;
    if (a.x === b.x) return a.x >= box.left && a.x <= box.right &&
      Math.max(a.y, b.y) >= box.top && Math.min(a.y, b.y) <= box.bottom;
    return false;
  };
  const output = [...nodes];
  const labelNodes = nodes.filter(n => n.kind === "device").sort((a, b) => {
    const al = nodeLabels(a, orientations[a.key], values).reduce((m, l) => Math.max(m, l.text.length), 0);
    const bl = nodeLabels(b, orientations[b.key], values).reduce((m, l) => Math.max(m, l.text.length), 0);
    return bl - al;
  });
  for (const node of labelNodes) {
    const p = positions[node.key];
    if (!p) continue;
    const orient = orientations[node.key];
    const body = inkBox(node, p, orient);
    const lines = nodeLabels(node, orient, values);
    if (!lines.length) continue;
    const gap = 4;
    const isMosOrBjt = /transistor_(?:nmos|pmos|npn|pnp)/i.test(node.template?.type ?? "");
    const isSideLabelFamily = /(?:resistor|capacitor|inductor|voltage_source|current_source)/i.test(node.template?.type ?? "");
    const defaultLocalSide = isMosOrBjt || isSideLabelFamily ? "right" : "bottom";
    const localSides = isMosOrBjt
      ? [defaultLocalSide]
      : [defaultLocalSide, ...(["right", "left", "bottom", "top"] as const)
      .filter(side => side !== defaultLocalSide)];
    const transformSide = (side: string): "right" | "left" | "bottom" | "top" => {
      const vector = side === "right" ? { x: 1, y: 0 } : side === "left" ? { x: -1, y: 0 }
        : side === "bottom" ? { x: 0, y: 1 } : { x: 0, y: -1 };
      const radians = (orient?.rot ?? 0) * Math.PI / 180;
      let x = vector.x * Math.cos(radians) - vector.y * Math.sin(radians);
      let y = vector.x * Math.sin(radians) + vector.y * Math.cos(radians);
      if (orient?.flip === "h") x = -x;
      if (orient?.flip === "v") y = -y;
      if (x > 0.5) return "right";
      if (x < -0.5) return "left";
      return y > 0 ? "bottom" : "top";
    };
    const lineStep = Math.max(12, ...lines.map(line => line.size + 2));
    const candidates: Array<{ side: "right" | "left" | "bottom" | "top";
      x: number; y: number; anchor: "start" | "middle" | "end"; boxes: Box[]; rank: number }> = [];
    for (const [sideRank, localSide] of localSides.entries()) {
      const side = transformSide(localSide);
      for (const slide of [0, -10, 10, -20, 20]) {
        let x: number, y: number, anchor: "start" | "middle" | "end";
        if (side === "right" || side === "left") {
          x = side === "right" ? body.right + gap : body.left - gap;
          anchor = side === "right" ? "start" : "end";
          y = (body.top + body.bottom) / 2 + lines[0].size * 0.35 + slide;
        } else {
          x = (body.left + body.right) / 2 + slide;
          anchor = "middle";
          y = side === "bottom"
            ? body.bottom + gap + lines[0].size * 0.7
            : body.top - gap - lines[0].size * 0.3;
        }
        const boxes = lines.map((line, i) => {
          const baseline = y + (side === "top" ? -i * lineStep : i * lineStep);
          // Be conservative versus the proportional text used by Analog
          // Canvas; an undersized box lets a side label graze a neighbour.
          const width = line.text.length * line.size * 0.8;
          const left = anchor === "start" ? x : anchor === "end" ? x - width : x - width / 2;
          return { left, right: left + width, top: baseline - line.size * 0.8, bottom: baseline + line.size * 0.25 };
        });
        candidates.push({ side, x, y, anchor, boxes, rank: sideRank * 100 + Math.abs(slide) + (slide < 0 ? 1 : 0) });
      }
    }
    const scored = candidates.map(candidate => {
      const bodyOverlap = candidate.boxes.reduce((count, box) => count + Number(intersects(box, body)), 0);
      const componentHits = occupied.reduce((n, other) =>
        n + (other.key === node.key ? 0 : candidate.boxes.reduce((hits, box) => hits + Number(intersects(box, other)), 0)), 0);
      const wireHits = candidate.boxes.reduce((n, box) =>
        n + wireSegments.reduce((hits, segment) => hits + Number(hitsWire(box, segment)), 0), 0);
      const labelHits = placedLabels.reduce((n, other) =>
        n + candidate.boxes.reduce((hits, box) => hits + Number(other.key !== node.key && intersects(box, other)), 0), 0);
      return { ...candidate, score: bodyOverlap * 1e6 + componentHits * 1e5 +
        wireHits * 1e5 + labelHits * 1e5 + candidate.rank };
    });
    const chosen = scored.reduce((best, candidate) => candidate.score < best.score ? candidate : best);
    const placement = lines.map((line, i) => ({
      x: chosen.x - p.x,
      y: chosen.y + (chosen.side === "top" ? -i * lineStep : i * lineStep) - p.y,
    }));
    const index = output.findIndex(n => n.key === node.key);
    output[index] = { ...node, labelPlacement: placement, labelAlignment: chosen.anchor };
    placedLabels.push({
      left: Math.min(...chosen.boxes.map(box => box.left)),
      right: Math.max(...chosen.boxes.map(box => box.right)),
      top: Math.min(...chosen.boxes.map(box => box.top)),
      bottom: Math.max(...chosen.boxes.map(box => box.bottom)),
      key: node.key,
    });
  }
  return output;
}

/** SVG applies the rightmost operation first. Match transformPin exactly. */
export function artTransform(size: SceneNode["size"], orient?: DeviceOrientationLike) {
  if (!orient || (!orient.rot && orient.flip === "none")) return "";
  const { rot, flip } = orient;
  const x = size.w / 2, y = size.h / 2;
  return `translate(${x} ${y}) scale(${flip === "h" ? -1 : 1} ${flip === "v" ? -1 : 1}) rotate(${rot}) translate(${-x} ${-y})`;
}
