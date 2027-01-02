import type { Point, WireData } from "../../layout/engine";
import { RnlError, ref } from "./syntax";

export type Pin = { raw: Point; at: Point; name: string; dx?: number; dy?: number };
export type Segment = [Point, Point];

export function point({ x, y }: Point) {
  return `(${x}, ${y})`;
}

interface Vertex extends Point {
  neighbors: Set<Vertex>;
  pins: Pin[];
  anchor?: string;
}

function between(p: Point, a: Point, b: Point) {
  return p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x)
    && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y);
}

/** Split a single net at pins, overlapping segment ends and same-net intersections.
 * Different nets never share a vertex. Trace each undirected edge exactly once. */
export function routeNet(
  net: string, pins: Pin[], wire: WireData | undefined, output: string[], segments: Segment[],
) {
  const vertices = new Map<string, Vertex>();
  const vertex = ({ x, y }: Point): Vertex => {
    const key = `${x},${y}`;
    let v = vertices.get(key);
    if (!v) {
      v = { x, y, neighbors: new Set(), pins: [] };
      vertices.set(key, v);
    }
    return v;
  };
  for (const pin of pins) vertex(pin.raw).pins.push(pin);
  const edges: Segment[] = [];
  for (const path of wire?.polylines ?? []) {
    for (let i = 1; i < path.length; i++) {
      const a = vertex(path[i - 1]), b = vertex(path[i]);
      if (a === b) continue;
      if (a.x !== b.x && a.y !== b.y) throw new RnlError(`Non-orthogonal route on ${net}.`);
      edges.push([a, b]);
    }
  }
  for (const [a, b] of edges) {
    if (a.x !== b.x) continue;
    for (const [c, d] of edges) {
      if (c.y !== d.y) continue;
      const p = { x: a.x, y: c.y };
      if (between(p, a, b) && between(p, c, d)) vertex(p);
    }
  }
  const all = [...vertices.values()];
  for (const [a, b] of edges) {
    const chain = all.filter(v => between(v, a, b)).sort((u, v) => u.x - v.x || u.y - v.y);
    for (let i = 1; i < chain.length; i++) {
      chain[i - 1].neighbors.add(chain[i]);
      chain[i].neighbors.add(chain[i - 1]);
    }
  }

  const emit = (refs: string[]) => output.push(`&${ref(net)} @WIRE(mode="straight") {${refs.join(" ")}};`);
  for (const v of all) {
    const degree = v.neighbors.size;
    if (v.pins.length) {
      v.anchor = v.pins[0].name;
      if (!degree && v.pins.length === 1) throw new RnlError(`Unrouted pin on ${net}: ${v.anchor}.`);
      for (const pin of v.pins.slice(1)) emit([v.anchor, pin.name]);
    } else if (degree > 2) {
      v.anchor = "%j" + output.length;
      output.push(`${v.anchor} = ${point(grid(v))};`, `$JUNCTION @ATTACH ${v.anchor} => @PLACE${point(grid(v))};`);
    } else if (degree === 1) {
      throw new RnlError(`Route on ${net} ends away from a pin at ${point(v)}.`);
    }
  }

  for (const start of all) {
    if (!start.anchor) continue;
    for (let next of start.neighbors) {
      const refs = [start.anchor];
      let previous = start;
      let at = start.pins[0]?.at ?? grid(start);
      for (;;) {
        previous.neighbors.delete(next);
        next.neighbors.delete(previous);
        const target = next.pins[0]?.at ?? grid(next);
        const after: Vertex | undefined = next.neighbors.values().next().value;
        if (next.anchor || !after || (previous.x !== after.x && previous.y !== after.y)) {
          if (at.x !== target.x && at.y !== target.y) {
            throw new RnlError(`Cannot align ${net} with a standard symbol pin at ${point(target)}.`);
          }
          if (at.x !== target.x || at.y !== target.y) segments.push([at, target]);
          at = target;
          refs.push(next.anchor ?? point(at));
        }
        if (next.anchor) break;
        if (!after) throw new RnlError(`Incomplete route on ${net}.`);
        previous = next;
        next = after;
      }
      emit(refs);
    }
  }
  if (all.some(v => v.neighbors.size)) throw new RnlError(`Unanchored loop on ${net}.`);
}

/** Scene coordinates are pixels (down); RNL uses grid units (up). */
export function grid(p: Point): Point {
  return { x: p.x / 10, y: -p.y / 10 };
}
