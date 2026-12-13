/**
 * junctions.ts — junction dots for multi-branch nets.
 *
 * Why segment-based: ELK emits one polyline per binary edge, and two edges of
 * the same net may meet at a point that is the *interior* of a segment of
 * another edge (a "bend at the same point"). A vertex-adjacency count would
 * miss it. We split overlapping axis-aligned segments at every interior
 * vertex, then a graph degree >= 3 is a real electrical branch. Coordinates
 * snap to a 0.5 px grid so floating-point drift does not fragment shared
 * points.
 */

export interface PlacedEdge {
  id: string;
  /** One polyline per section ELK produced. */
  polylines: Array<Array<{ x: number; y: number }>>;
  /** Net carried by this edge. */
  netId: number;
}

/** Junction dot — drawn where wires of the same net branch. */
export interface Junction {
  x: number;
  y: number;
  netId: number;
}

export function computeJunctions(edges: PlacedEdge[]): Junction[] {
  const byNet = new Map<number, PlacedEdge[]>();
  for (const e of edges) {
    let list = byNet.get(e.netId);
    if (!list) {
      list = [];
      byNet.set(e.netId, list);
    }
    list.push(e);
  }

  const snap = (p: { x: number; y: number }) => ({
    x: Math.round(p.x * 2) / 2,
    y: Math.round(p.y * 2) / 2,
  });
  const keyOf = (p: { x: number; y: number }) => `${p.x},${p.y}`;

  const out: Junction[] = [];

  for (const [netId, netEdges] of byNet) {
    // ── Collect snapped vertices + segments ──────────────
    const vertices = new Map<string, { x: number; y: number }>();
    const rawSegments: Array<{ a: string; b: string }> = [];
    for (const e of netEdges) {
      for (const line of e.polylines) {
        for (let i = 0; i < line.length; i++) {
          const v = snap(line[i]);
          vertices.set(keyOf(v), v);
          if (i > 0) {
            const a = keyOf(snap(line[i - 1]));
            const b = keyOf(snap(line[i]));
            if (a !== b) rawSegments.push({ a, b });
          }
        }
      }
    }

    // Independent routes of the SAME net can cross with no vertex on
    // either polyline. Such a four-way connection needs a dot too.
    const horizontal = rawSegments.filter(s => vertices.get(s.a)!.y === vertices.get(s.b)!.y);
    for (const v of rawSegments) {
      const a = vertices.get(v.a)!, b = vertices.get(v.b)!;
      if (a.x !== b.x) continue;
      for (const h of horizontal) {
        const c = vertices.get(h.a)!, d = vertices.get(h.b)!;
        const p = { x: a.x, y: c.y };
        if (pointInteriorToSegment(p, a, b) && pointInteriorToSegment(p, c, d)) vertices.set(keyOf(p), p);
      }
    }

    // ── Split overlapping segments at interior vertices ──
    const adjacency = new Map<string, Set<string>>();
    const addEdge = (a: string, b: string) => {
      if (a === b) return;
      let aSet = adjacency.get(a);
      if (!aSet) {
        aSet = new Set();
        adjacency.set(a, aSet);
      }
      aSet.add(b);
      let bSet = adjacency.get(b);
      if (!bSet) {
        bSet = new Set();
        adjacency.set(b, bSet);
      }
      bSet.add(a);
    };

    for (const seg of rawSegments) {
      const a = vertices.get(seg.a)!;
      const b = vertices.get(seg.b)!;
      const interior: Array<{ key: string; v: { x: number; y: number } }> = [];
      for (const [vKey, v] of vertices) {
        if (vKey === seg.a || vKey === seg.b) continue;
        if (!pointInteriorToSegment(v, a, b)) continue;
        interior.push({ key: vKey, v });
      }
      interior.sort((p, q) => {
        const dp = (p.v.x - a.x) ** 2 + (p.v.y - a.y) ** 2;
        const dq = (q.v.x - a.x) ** 2 + (q.v.y - a.y) ** 2;
        return dp - dq;
      });
      const chain = [seg.a, ...interior.map((x) => x.key), seg.b];
      for (let i = 0; i < chain.length - 1; i++) {
        addEdge(chain[i], chain[i + 1]);
      }
    }

    // ── Emit junctions ───────────────────────────────────
    for (const [vKey, nset] of adjacency) {
      if (nset.size < 3) continue;
      const v = vertices.get(vKey);
      if (!v) continue;
      out.push({ x: v.x, y: v.y, netId });
    }
  }

  return out;
}

/** True iff `p` lies strictly between `a` and `b` on an axis-aligned segment. */
function pointInteriorToSegment(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number },
): boolean {
  const eps = 0.001;
  if (Math.abs(a.y - b.y) < eps && Math.abs(p.y - a.y) < eps) {
    const xMin = Math.min(a.x, b.x);
    const xMax = Math.max(a.x, b.x);
    return p.x > xMin + eps && p.x < xMax - eps;
  }
  if (Math.abs(a.x - b.x) < eps && Math.abs(p.x - a.x) < eps) {
    const yMin = Math.min(a.y, b.y);
    const yMax = Math.max(a.y, b.y);
    return p.y > yMin + eps && p.y < yMax - eps;
  }
  return false;
}
