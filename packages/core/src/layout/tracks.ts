import type { WireData } from "./engine";

/** Union of orthogonal copper by net and track. Endpoint contacts aren't crossings. */
export function measureTracks(wires: Map<number, WireData>) {
  type Track = { net: number; horizontal: boolean; axis: number; lo: number; hi: number };
  const tracks = new Map<string, Track[]>();
  for (const [net, wire] of wires) for (const line of wire.polylines) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], horizontal = a.y === b.y;
      const axis = horizontal ? a.y : a.x;
      const u = horizontal ? a.x : a.y, v = horizontal ? b.x : b.y;
      if (u === v) continue;
      const key = `${net}:${horizontal}:${axis}`;
      const list = tracks.get(key) ?? [];
      list.push({ net, horizontal, axis, lo: Math.min(u, v), hi: Math.max(u, v) });
      tracks.set(key, list);
    }
  }
  const h: Track[] = [], v: Track[] = [];
  for (const list of tracks.values()) {
    let last: Track | undefined;
    for (const t of list.sort((a, b) => a.lo - b.lo)) {
      if (last && last.hi >= t.lo) last.hi = Math.max(last.hi, t.hi);
      else (t.horizontal ? h : v).push(last = t);
    }
  }
  let crossings = 0, bends = 0, contacts = 0;
  const dot = (net: number, x: number, y: number) =>
    wires.get(net)?.junctions.some(p => Math.abs(p.x - x) < .51 && Math.abs(p.y - y) < .51);
  for (const a of h) for (const b of v) {
    if (b.axis < a.lo || b.axis > a.hi || a.axis < b.lo || a.axis > b.hi) continue;
    const endA = b.axis === a.lo || b.axis === a.hi, endB = a.axis === b.lo || a.axis === b.hi;
    if (a.net === b.net) {
      if (endA && endB) bends++;
    } else if (endA || endB || dot(a.net, b.axis, a.axis) || dot(b.net, b.axis, a.axis)) contacts++;
    else crossings++;
  }
  for (const list of [h, v]) {
    list.sort((a, b) => a.axis - b.axis || a.lo - b.lo);
    list.forEach((t, i) => {
      for (let j = i + 1; j < list.length && list[j].axis === t.axis && list[j].lo <= t.hi; j++)
        if (list[j].net !== t.net) contacts++;
    });
  }
  return { crossings, bends, contacts, wireLength: [...h, ...v].reduce((n, t) => n + t.hi - t.lo, 0) };
}
