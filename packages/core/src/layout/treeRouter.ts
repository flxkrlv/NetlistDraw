import type { Point, TracedEdge, WireData } from "./engine";
import { computeJunctions } from "./junctions";

/** Pin lead from exact skin coordinates to a free routing track. */
export interface Access {
  key: string;
  terminal: string;
  pin: Point;
  via?: Point;
  end: Point;
}

export interface Tree {
  net: number;
  pins: Access[];
  railY?: number;
}

function simplify(points: Point[]) {
  const out: Point[] = [];
  for (const p of points) {
    const b = out.at(-1), a = out.at(-2);
    if (b && b.x === p.x && b.y === p.y) continue;
    if (a && b && ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y))) out.pop();
    out.push(p);
  }
  return out;
}

/** Binary heap for the direction-sensitive shortest-path search. */
class Frontier {
  private items: { id: number; score: number; cost: number }[] = [];
  push(id: number, score: number, cost: number) {
    let i = this.items.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.items[parent].score <= score) break;
      this.items[i] = this.items[parent];
      i = parent;
    }
    this.items[i] = { id, score, cost };
  }
  pop() {
    const a = this.items, first = a[0], last = a.pop();
    if (last && a.length) {
      let i = 0;
      while (2 * i + 1 < a.length) {
        let next = 2 * i + 1;
        if (next + 1 < a.length && a[next + 1].score < a[next].score) next++;
        if (last.score <= a[next].score) break;
        a[i] = a[next];
        i = next;
      }
      a[i] = last;
    }
    return first;
  }
}

const horizontal = 1, vertical = 2, blocked = 3;

/** Route short nets first. Grow a rectilinear tree, charging for turns and
 * crossings. Foreign tracks may be crossed only straight through, never at
 * a bend, pin, junction or along a shared run. */
export class TreeRouter {
  private occupied: Uint8Array;
  private width: number;
  private height: number;
  private origin: Point;
  constructor(min: Point, max: Point, private step = 10) {
    this.origin = min;
    this.width = Math.ceil((max.x - min.x) / step) + 1;
    this.height = Math.ceil((max.y - min.y) / step) + 1;
    this.occupied = new Uint8Array(this.width * this.height);
  }
  private index(p: Point) {
    return (p.y - this.origin.y) / this.step * this.width + (p.x - this.origin.x) / this.step;
  }
  private point(i: number) {
    return { x: this.origin.x + i % this.width * this.step, y: this.origin.y + Math.floor(i / this.width) * this.step };
  }
  box(x1: number, y1: number, x2: number, y2: number) {
    const step = this.step;
    for (let y = Math.ceil(y1 / step) * step; y <= y2; y += step)
      for (let x = Math.ceil(x1 / step) * step; x <= x2; x += step)
        this.occupied[this.index({ x, y })] = blocked;
  }
  /** Existing wires stay fixed during a local repair. Allow straight
   * crossings, but protect vertices, pin ends and junctions. */
  reserve(wire: WireData) {
    for (const line of wire.polylines) {
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i], h = a.y === b.y;
        const lo = h ? Math.min(a.x, b.x) : Math.min(a.y, b.y);
        const hi = h ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
        for (let v = Math.ceil(lo / this.step) * this.step; v <= hi; v += this.step) {
          const x = h ? v : a.x, y = h ? a.y : v;
          if (x % this.step || y % this.step) continue;
          const id = this.index({ x, y });
          this.occupied[id] |= v === lo || v === hi ? blocked : h ? horizontal : vertical;
        }
      }
    }
  }
  private path(start: number, goals: Set<number>, initial: number, backtrack = 0) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const id of goals) {
      const x = id % this.width, y = Math.floor(id / this.width);
      x1 = Math.min(x, x1); x2 = Math.max(x, x2);
      y1 = Math.min(y, y1); y2 = Math.max(y, y2);
    }
    const costs = new Map<number, number>();
    const prev = new Map<number, number>();
    const queue = new Frontier();
    costs.set(start * 2 + initial, 0);
    queue.push(start * 2 + initial, 0, 0);
    const moves = [-1, 1, -this.width, this.width];
    for (let entry; (entry = queue.pop());) {
      const { id, cost } = entry;
      const cell = id >> 1, axis = id & 1;
      if (goals.has(cell)) {
        const path: number[] = [];
        for (let i: number | undefined = id; i !== undefined; i = prev.get(i)) path.push(i >> 1);
        return path.reverse();
      }
      if (cost > (costs.get(id) ?? 0)) continue;
      for (const delta of moves) {
        // Never double back over the final sub-grid escape segment. Its
        // endpoint must remain on the simplified line for later branches.
        if (cell === start && delta === backtrack) continue;
        const next = cell + delta, dir = Math.abs(delta) === 1 ? 0 : 1;
        const x = next % this.width, y = Math.floor(next / this.width);
        if (x < 1 || x >= this.width - 1 || y < 1 || y >= this.height - 1) continue;
        const mask = dir ? vertical : horizontal;
        const cross = this.occupied[next];
        if (cross & mask) continue;
        if (this.occupied[cell] && dir !== axis) continue;
        const g = cost + 1 + ((dir === axis ? 0 : 50) + (cross ? 140 : 0)) / this.step;
        const key = next * 2 + dir;
        if (g >= (costs.get(key) ?? Infinity)) continue;
        costs.set(key, g);
        prev.set(key, id);
        const h = Math.max(0, x1 - x, x - x2) + Math.max(0, y1 - y, y - y2);
        queue.push(key, g + h, g);
      }
    }
    return undefined;
  }
  route(trees: Tree[], railsFirst = false) {
    const result = new Map<number, WireData>();
    const escapes = new Map<number, number>();
    for (const { net, pins } of trees) for (const p of pins) {
      const end = this.index(p.end);
      if (!Number.isInteger(end) || (escapes.has(end) && escapes.get(end) !== net)) return;
      escapes.set(end, net);
      this.box(Math.min(p.pin.x, p.end.x), Math.min(p.pin.y, p.end.y),
        Math.max(p.pin.x, p.end.x), Math.max(p.pin.y, p.end.y));
    }
    const span = (t: Tree) => {
      const xs = t.pins.map(p => p.end.x), ys = t.pins.map(p => p.end.y);
      return Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys);
    };
    const priority = (t: Tree) => span(t) - (railsFirst && t.railY != null ? 1e9 : 0);
    for (const { net, pins, railY } of [...trees].sort((a, b) => priority(a) - priority(b))) {
      if (pins.length < 2) continue;
      const wire = result.get(net) ?? { polylines: [], junctions: [], edges: [] };
      result.set(net, wire);
      const goals = new Set<number>();
      const back = new Map<number, number>();
      const remaining = [...pins];
      const first = remaining.shift()!;
      const root = this.index(first.end);
      goals.add(root);
      this.occupied[root] = 0;
      const lead = (p: Access) => p.via ? [p.pin, p.via] : [p.pin];
      const lines = [[...lead(first), first.end]];
      // Prim frontier: update distances only for the newly added branch.
      // Rescanning the complete tree per candidate is cubic on power buses.
      const distance = new Map<Access, number>();
      let added = [root];
      while (remaining.length) {
        let best = Infinity, at = 0;
        for (let i = 0; i < remaining.length; i++) {
          const access = remaining[i], p = access.end;
          let nearest = distance.get(access) ?? Infinity;
          for (const g of added) {
            const q = this.point(g);
            nearest = Math.min(nearest, Math.abs(p.x - q.x) + Math.abs(p.y - q.y));
          }
          distance.set(access, nearest);
          if (nearest < best) { best = nearest; at = i; }
        }
        const pin = remaining.splice(at, 1)[0];
        const start = this.index(pin.end);
        this.occupied[start] = 0;
        const via = pin.via ?? pin.pin;
        const upright = via.x === pin.end.x && (via.y !== pin.end.y || pin.pin.x === pin.end.x);
        const backtrack = Math.sign(via.x - pin.end.x) || Math.sign(via.y - pin.end.y) * this.width;
        // Grow a shared trunk at one constant elevation. Body connections
        // and remote taps may instead join the nearest local source lead.
        const trunk = railY !== undefined && upright && Math.abs(railY - pin.end.y) === 20
          ? new Set([...goals].filter(id => this.point(id).y === railY)) : undefined;
        const path = (trunk && this.path(start, trunk, 1, backtrack))
          ?? this.path(start, goals, Number(upright), backtrack);
        if (!path) return undefined;
        // A trunk-directed route can encounter a tap before it reaches
        // the preferred row. Stop on first contact to avoid forming a loop.
        if (trunk) path.length = path.findIndex(id => goals.has(id)) + 1;
        lines.push([...lead(pin), ...path.map(id => this.point(id))]);
        // Keep real terminal-to-terminal paths for editing and project export,
        // but draw only the newly added branch, not duplicate trunk strokes.
        const trace = [...path];
        let last = trace.at(-1)!;
        while (back.has(last)) { last = back.get(last)!; trace.push(last); }
        const edge: TracedEdge = {
          id: `${net}:${wire.edges!.length}`, netId: net,
          fromKey: pin.key, fromTerminal: pin.terminal,
          toKey: first.key, toTerminal: first.terminal,
          polylines: [simplify([...lead(pin), ...trace.map(id => this.point(id)), ...lead(first).reverse()])],
        };
        wire.edges!.push(edge);
        added = [];
        for (let i = 0; i < path.length - 1; i++) {
          const id = path[i];
          if (!this.occupied[id]) { goals.add(id); added.push(id); }
          back.set(id, path[i + 1]);
        }
      }
      for (const line of lines) {
        const simple = simplify(line);
        if (pins.length > 2 && simple.length > 1) wire.polylines.push(simple);
        for (let i = 1; i < line.length; i++) {
          const a = line[i - 1], b = line[i];
          // Off-grid edited lead segments are already reserved by box().
          if (a.x % this.step || a.y % this.step || b.x % this.step || b.y % this.step) continue;
          this.occupied[this.index(b)] |= a.x === b.x ? vertical : horizontal;
          this.occupied[this.index(a)] |= a.x === b.x ? vertical : horizontal;
        }
      }
      // Join both leads before simplifying a two-pin path. Otherwise an
      // off-grid stub doubling back onto the wire can create a false T dot.
      if (pins.length === 2) wire.polylines.push(...wire.edges!.at(-1)!.polylines);
      for (const p of pins) this.occupied[this.index(p.end)] = blocked;
    }
    for (const [netId, wire] of result) {
      wire.junctions = computeJunctions([{ id: String(netId), netId, polylines: wire.polylines }]);
    }
    return result;
  }
}
