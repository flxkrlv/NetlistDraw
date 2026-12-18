import type { SceneNode } from "../scene";
import { nodeLabels } from "../render/labels";
import { pinForTerminal } from "../symbols/templates";
import { deviceObstacle, routeNetLocal, transformPin, type DeviceOrientationLike,
  type Point, type WireData } from "./engine";
import { TreeRouter, type Access, type Tree } from "./treeRouter";
import { computeJunctions } from "./junctions";

/** Rebuild the same electrical trees after an edit, including distinct
 * graphical roots of distributed rails. Exact off-grid pin positions get
 * a short perpendicular escape before entering the routing lattice. */
export function routeEditedTrees(nodes: SceneNode[], positions: Record<string, Point>,
  orientations: Record<string, DeviceOrientationLike>, original: Map<number, WireData>) {
  const byKey = new Map(nodes.map(n => [n.key, n]));
  const boxes = nodes.flatMap(n => {
    const o = orientations[n.key], p = positions[n.key];
    if (!p) return [];
    const { w, h } = n.size;
    const swap = o?.rot === 90 || o?.rot === 270;
    const box = deviceObstacle({ x: p.x + (swap ? (w - h) / 2 : 0), y: p.y + (swap ? (h - w) / 2 : 0) }, n.size, o);
    const labels = nodeLabels(n, o).map(l => ({
      x: p.x + l.x + (l.anchor === "start" ? 0 : l.anchor === "end" ? -l.text.length * l.size * .8 : -l.text.length * l.size * .4) - 2,
      y: p.y + l.y - l.size,
      w: l.text.length * l.size * .8 + 4, h: l.size + 3,
    }));
    return [box, ...labels].map(b => ({ ...b, key: n.key }));
  });
  const snap = (x: number) => 10 * Math.round(x / 10);
  const access = (key: string, terminal: string): Access | undefined => {
    const n = byKey.get(key), origin = positions[key], o = orientations[key];
    if (!n || !origin) return;
    const { w, h } = n.size;
    let raw: { dx: number; dy: number };
    let side: boolean;
    let gap: number;
    if (n.kind === "block") {
      // Blocks have no symbol template; each terminal has its own side stub.
      const port = n.blockPorts?.find(p => p.terminal === terminal);
      if (!port) return;
      raw = port;
      side = true;
      gap = 20;
    } else {
      const template = n.template, first = template?.pins[0];
      if (!template || !first) return;
      const pin = n.kind === "device" && n.device ? pinForTerminal(n.device, terminal, template) : first;
      if (!pin) return;
      raw = pin;
      side = pin.position === "left" || pin.position === "right";
      gap = n.kind === "io" ? 5 : n.kind === "power" ? 10 : side
        ? pin.position === "left" ? 40 - first.dx : 20 - (pin.dx - first.dx)
        : 30 - Math.abs(pin.dy - h / 2);
    }
    const { dx, dy } = transformPin(raw, w, h, o);
    const pin = { x: origin.x + dx, y: origin.y + dy };
    const horizontal = side !== (o?.rot === 90 || o?.rot === 270);
    const end = { x: snap(pin.x + (horizontal ? Math.sign(dx - w / 2) * gap : 0)),
      y: snap(pin.y + (horizontal ? 0 : Math.sign(dy - h / 2) * gap)) };
    return { key, terminal, pin, end, via: horizontal ? { x: end.x, y: pin.y } : { x: pin.x, y: end.y } };
  };
  const trees: Tree[] = [];
  const edited = new Set<string>();
  const touched = new Set<number>();
  const compare = (net: number, p: Access, old?: Point) => {
    if (p.pin.x === old?.x && p.pin.y === old.y) return;
    edited.add(p.key);
    touched.add(net);
    // Shorten the escape when dragging towards an adjacent flag or
    // symbol. The pin itself can still have a clear path to its tree.
    if (p.via && boxes.some(b => b.key !== p.key && p.end.x >= b.x && p.end.x <= b.x + b.w &&
      p.end.y >= b.y && p.end.y <= b.y + b.h)) {
      const horizontal = p.pin.y === p.via.y;
      const axis = horizontal ? "x" : "y";
      const sign = Math.sign(p.end[axis] - p.pin[axis]);
      p.end[axis] = p.via[axis] = snap(p.pin[axis] + sign * 5);
    }
  };
  for (const [net, wire] of original) {
    const roots = new Map<string, Tree>();
    for (const edge of wire.edges ?? []) {
      const { toKey, toTerminal, fromKey, fromTerminal } = edge;
      // A stale trace may reference a hidden port. Keep the original routes
      // until all endpoints are available rather than rebuild a partial tree.
      const source = access(fromKey, fromTerminal);
      if (!source) return original;
      let tree = roots.get(toKey);
      if (!tree) {
        const target = access(toKey, toTerminal);
        if (!target) return original;
        compare(net, target, edge.polylines.at(-1)?.at(-1));
        tree = { net, pins: [target], railY: byKey.get(toKey)?.kind === "power" ? target.end.y : undefined };
        roots.set(toKey, tree);
        trees.push(tree);
      }
      compare(net, source, edge.polylines[0]?.[0]);
      tree.pins.push(source);
    }
  }
  if (!edited.size) return original;
  // Rip up only incident nets and runs obstructed by a moved body, label
  // or pin escape. In particular, a change to one transistor should not
  // disturb a distant, tightly packed cluster.
  const moved = boxes.filter(b => edited.has(b.key));
  for (const { pins } of trees) for (const { key, pin, end } of pins) {
    if (edited.has(key)) moved.push({ key, x: Math.min(pin.x, end.x), y: Math.min(pin.y, end.y),
      w: Math.abs(pin.x - end.x), h: Math.abs(pin.y - end.y) });
  }
  for (const [net, wire] of original) {
    if (touched.has(net)) continue;
    if (wire.polylines.some(line => line.some((p, i) => {
      if (i === 0) return false;
      const q = line[i - 1];
      return moved.some(b => Math.max(p.x, q.x) >= b.x && Math.min(p.x, q.x) <= b.x + b.w &&
        Math.max(p.y, q.y) >= b.y && Math.min(p.y, q.y) <= b.y + b.h);
    }))) touched.add(net);
  }
  const changed = trees.filter(t => touched.has(t.net));
  const fixed = new Map([...original].filter(([net]) => !touched.has(net)));
  const min = { x: snap(Math.min(...boxes.map(b => b.x))) - 100, y: snap(Math.min(...boxes.map(b => b.y))) - 100 };
  const max = { x: snap(Math.max(...boxes.map(b => b.x + b.w))) + 100, y: snap(Math.max(...boxes.map(b => b.y + b.h))) + 100 };
  // Large drag excursions and overlapping symbols can make a grid
  // impractical. Always retain a connected local route in that case.
  if ((max.x - min.x) * (max.y - min.y) < 1e8) {
    // Narrow the five-unit halo on a second pass: a pin facing a nearby
    // port may have room for a track but not two full clearance margins.
    for (const inset of [0, 4]) {
      const local = new TreeRouter(min, max, 5);
      for (const b of boxes) local.box(b.x + inset, b.y + inset, b.x + b.w - inset, b.y + b.h - inset);
      for (const wire of fixed.values()) local.reserve(wire);
      const patch = local.route(changed);
      if (patch) return new Map([...fixed, ...patch]);
    }
    for (const step of [10, 5]) {
      const router = new TreeRouter(min, max, step);
      for (const b of boxes) router.box(b.x, b.y, b.x + b.w, b.y + b.h);
      const routed = router.route(trees);
      if (routed) return routed;
    }
  }
  const fallback = new Map<number, WireData>();
  for (const { pins, net } of changed) {
    const route = routeNetLocal(pins.map(p => ({ point: p.pin, deviceKey: p.key, terminal: p.terminal })), boxes);
    const old = fallback.get(net);
    if (!old) fallback.set(net, route);
    else {
      old.polylines.push(...route.polylines);
      old.junctions.push(...route.junctions);
      old.edges?.push(...route.edges ?? []);
    }
  }
  for (const [netId, wire] of fallback) {
    wire.junctions = computeJunctions([{ id: String(netId), netId, polylines: wire.polylines }]);
  }
  return new Map([...fixed, ...fallback]);
}
