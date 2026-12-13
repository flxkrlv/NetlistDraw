import type { AnalogDevice } from "../model/types";
import type { AnalogLayoutOptions, DeviceOrientationLike, Point } from "./engine";
import { indexBy, railKind, transistor, type AnalogStructure } from "./topology";

/** A potential union-find. An equation y(b) - y(a) = delta is accepted
 * unless a higher-priority path already relates the two devices. */
class Ranks {
  private parent = new Map<string, string>();
  private offset = new Map<string, number>();
  find(k: string): [string, number] {
    const p = this.parent.get(k);
    if (!p) return [k, 0];
    const [root, y] = this.find(p);
    const dy = y + this.offset.get(k)!;
    this.parent.set(k, root);
    this.offset.set(k, dy);
    return [root, dy];
  }
  link(a: string, b: string, delta: number) {
    const [ra, ya] = this.find(a), [rb, yb] = this.find(b);
    if (ra !== rb) {
      this.parent.set(rb, ra);
      this.offset.set(rb, ya + delta - yb);
    }
  }
}

export function placeBranches(devices: AnalogDevice[], names: Map<number, string>,
  matches: AnalogStructure[], opts: AnalogLayoutOptions) {
  // A testbench may supply a pass device and its mirror from an input
  // voltage rather than a named rail. This hint affects only placement.
  const feeds = new Set(devices.filter(d => d.kind === "voltage_source" &&
    railKind(names.get(d.terminals[1].netId) ?? "", opts) === "gnd" &&
    devices.filter(q => {
      const t = transistor(q);
      return t?.high && t.source === d.terminals[0].netId;
    }).length >= 2).map(d => d.terminals[0].netId));
  const rail = (id: number) => railKind(names.get(id) ?? "", opts) ?? (feeds.has(id) ? "vcc" : undefined);
  const orientations: Record<string, DeviceOrientationLike> = {};
  const rows = new Ranks();
  const parts = devices.map(d => {
    const key = d.instanceName ?? d.id;
    const t = transistor(d);
    let top = t?.top ?? d.terminals[0].netId;
    let bottom = t?.bottom ?? d.terminals[1].netId;
    if (!t && bottom !== top && (rail(bottom) === "vcc" || (rail(top) === "gnd" && !rail(bottom)))) {
      [top, bottom] = [bottom, top];
      orientations[key] = { rot: 180, flip: "none" };
    }
    return { key, t, top, bottom, kind: d.kind, y: 0 };
  }).sort((a, b) => a.key.localeCompare(b.key, "en", { numeric: true }));
  type Part = typeof parts[number];
  const part = new Map(parts.map(p => [p.key, p]));
  const gates = indexBy(parts.filter(p => p.t), p => p.t!.gate);
  const tops = indexBy(parts, p => p.top);
  const bottoms = indexBy(parts, p => p.bottom);
  const pairs = matches.filter(m => m.kind === "differential-pair");
  const inputs = new Set(pairs.flatMap(m => m.devices.slice(0, 2)));
  const tails = new Map<string, string[]>();
  const sharedTails = new Set<string>();
  const constraints: { a: string; b: string; weight: number }[] = [];
  function stack(a: string, b: string, weight: number) {
    if (a !== b) constraints.push({ a, b, weight });
  }
  for (const { kind, devices: keys, net } of matches) {
    const [a, b, c, d] = keys;
    switch (kind) {
      case "differential-pair": {
        rows.link(a, b, 0);
        const high = part.get(a)!.t!.high;
        const side = (high ? bottoms : tops).get(net) ?? [];
        const tail = c ?? (side.length === 1 ? side[0].key : undefined);
        if (tail) {
          rows.link(a, tail, high ? -1 : 1);
          // A stacked pair can itself feed another differential pair.
          // Keep shared devices in their own band rather than trying to
          // center one floating tail relative to another floating tail.
          if (inputs.has(tail) || tails.has(tail)) sharedTails.add(tail);
          tails.set(tail, [a, b]);
        }
        break;
      }
      case "active-load":
        rows.link(c, d, 0);
        if (part.get(a)!.t!.high) { stack(a, c, 10); stack(b, d, 10); }
        else { stack(c, a, 10); stack(d, b, 10); }
        break;
      case "cascode": case "inverter": case "gain-stage":
        stack(a, b, 9);
        break;
      case "cross-coupled": case "current-mirror": case "cascode-mirror": case "shared-bias":
        for (const key of keys.slice(1)) rows.link(a, key, 0);
        break;
    }
  }
  // The conduction graph includes unclassified devices. Keep many-to-many
  // buses out of the equations: they do not imply a vertical stack.
  for (const [net, above] of bottoms) {
    const below = tops.get(net) ?? [];
    if (rail(net) || above.length * below.length > 8) continue;
    for (const a of above) for (const b of below) {
      if (tails.has(a.key) || tails.has(b.key)) continue;
      stack(a.key, b.key, a.t && b.t ? 7 : a.kind === "capacitor" || b.kind === "capacitor" ? 2 : 5);
    }
  }
  constraints.sort((a, b) => b.weight - a.weight);
  for (const { a, b } of constraints) rows.link(a, b, 1);
  for (const p of parts) {
    if (p.kind !== "voltage_source" || rail(p.top)) continue;
    const input = gates.get(p.top)?.[0];
    if (input) rows.link(input.key, p.key, 0);
  }
  for (const group of indexBy(parts, p => rows.find(p.key)[0]).values()) {
    const rank = (p: Part) => rows.find(p.key)[1];
    const min = Math.min(...group.map(rank)), max = Math.max(...group.map(rank));
    const offset = group.some(p => rail(p.top) === "vcc" || p.t?.high)
      ? -min : group.some(p => rail(p.bottom) === "gnd") ? 1 - max : -min;
    for (const p of group) p.y = rank(p) + offset;
  }

  // Merge current paths into columns only when their occupied rows are
  // disjoint. This prevents a load shared by two branches swallowing a pair.
  const column = new Map(parts.map(p => [p.key, [p]]));
  for (const { a, b } of constraints) {
    const left = column.get(a)!, right = column.get(b)!;
    if (left === right || part.get(a)!.y + 1 !== part.get(b)!.y) continue;
    if (left.some(l => right.some(r => l.y === r.y))) continue;
    left.push(...right);
    for (const p of right) column.set(p.key, left);
  }
  const columns = [...new Set(column.values())];
  const bands = new Map(columns.map(c => [c, [c]]));
  const bandOf = (k: string) => bands.get(column.get(k)!)!;
  const tailKeys = new Set([...tails.keys()].filter(k => !sharedTails.has(k) && column.get(k)!.length === 1));
  const supplies = parts.filter(p => p.kind === "voltage_source" && rail(p.top) && rail(p.bottom));
  for (const m of [...pairs, ...matches.filter(m => ["current-mirror", "cross-coupled", "shared-bias"].includes(m.kind))]) {
    const keys = (m.kind === "differential-pair" ? m.devices.slice(0, 2) : m.devices).filter(k => !tailKeys.has(k));
    if (!keys.length) continue;
    const group = bandOf(keys[0]);
    for (const k of keys.slice(1)) {
      const other = bandOf(k);
      if (other === group) continue;
      group.push(...other);
      for (const c of other) bands.set(c, group);
    }
  }
  // Attach stimulus sources to the outside of the corresponding input.
  for (const p of parts) {
    if (p.kind !== "voltage_source" || rail(p.top)) continue;
    const input = gates.get(p.top)?.[0];
    if (!input || input.t?.diode || tailKeys.has(input.key) || tailKeys.has(p.key)
      || bandOf(p.key) === bandOf(input.key)) continue;
    const group = bandOf(input.key);
    const src = bandOf(p.key);
    if (pairs.some(m => m.devices[1] === input.key)) group.push(...src);
    else group.unshift(...src);
    for (const c of src) bands.set(c, group);
  }
  const groups = [...new Set(bands.values())].filter(g => !tailKeys.has(g[0][0].key));
  type Band = typeof groups[number];
  const flows: { a: Band; b: Band; weight: number; directed: boolean }[] = [];
  for (const p of parts) {
    if (tailKeys.has(p.key)) continue;
    for (const id of [p.top, p.bottom]) {
      if (rail(id)) continue;
      for (const q of [...tops.get(id) ?? [], ...bottoms.get(id) ?? [], ...gates.get(id) ?? []]) {
        if (tailKeys.has(q.key) || bandOf(p.key) === bandOf(q.key)) continue;
        const directed = q.t?.gate === id && !q.t.diode;
        flows.push({ a: bandOf(p.key), b: bandOf(q.key), weight: directed ? 4 : 1, directed });
      }
    }
  }
  // Bounded insertion sweeps minimize inter-branch span and backward control
  // flow. Prefer input pairs on the left and isolated supply sources first.
  const cost = (order: Band[]) => {
    const x = new Map(order.map((g, i) => [g, i]));
    let score = 0;
    for (const { a, b, weight, directed } of flows) {
      const dx = x.get(b)! - x.get(a)!;
      score += weight * (Math.abs(dx) + (directed && dx < 0 ? 2 : 0));
    }
    for (const m of pairs) score += x.get(bandOf(m.devices[0]))! * 2;
    for (const p of supplies) score += x.get(bandOf(p.key))! * 30;
    return score;
  };
  for (let pass = 0; pass < 2; pass++) for (const g of [...groups]) {
    let best = groups.indexOf(g), score = cost(groups);
    groups.splice(best, 1);
    const radius = groups.length > 40 ? 5 : groups.length;
    const end = Math.min(groups.length, best + radius);
    for (let i = Math.max(0, best - radius); i <= end; i++) {
      const s = cost([...groups.slice(0, i), g, ...groups.slice(i)]);
      if (s < score) { best = i; score = s; }
    }
    groups.splice(best, 0, g);
  }
  const pitch = Math.max(180, Math.ceil((145 + (opts.nodeNode ?? 35)) / 20) * 20);
  const height = Math.max(120, Math.ceil((110 + (opts.betweenLayers ?? 5)) / 10) * 10);
  const centers = new Map<string, Point>();
  let col = 0;
  // On large schematics, pack nearby branch groups in a skyline. Local
  // constraints travel intact with each group; short stacks fill the gaps
  // left by longer ones instead of inheriting the global longest path.
  const limit = columns.length > 14
    ? Math.max(...groups.map(g => g.length), Math.ceil(Math.sqrt(parts.length * height / pitch) * 1.25)) : 0;
  const skyline = Array<number>(limit).fill(0);
  const placed = new Map<Band, number>();
  for (const g of groups) {
    let row = 0;
    if (limit) {
      const levels = g.flat().map(p => p.y);
      for (const [k, pair] of tails) if (bandOf(pair[0]) === g) levels.push(part.get(k)!.y);
      const low = Math.min(...levels), high = Math.max(...levels);
      let best = Infinity;
      const links = flows.filter(f => (f.a === g && placed.has(f.b)) || (f.b === g && placed.has(f.a)));
      for (let x = 0; x <= limit - g.length; x++) {
        const y = Math.max(...skyline.slice(x, x + g.length));
        const span = links.reduce((s, f) => s + Math.abs(x - placed.get(f.a === g ? f.b : f.a)!), 0);
        const score = y + span / Math.max(1, links.length);
        if (score < best) { col = x; row = y - low; best = score; }
      }
      placed.set(g, col);
      skyline.fill(row + high + 1, col, col + g.length);
    }
    for (const c of g) {
      for (const p of c) centers.set(p.key, { x: col * pitch, y: (row + p.y) * height });
      col++;
    }
  }
  for (const k of tailKeys) {
    const [a, b] = tails.get(k)!;
    const l = centers.get(a)!, r = centers.get(b)!;
    centers.set(k, { x: (l.x + r.x) / 2, y: l.y + (part.get(k)!.y - part.get(a)!.y) * height });
  }
  const flip = (key: string, right: boolean) => {
    if (right) orientations[key] = { rot: 0, flip: "h" };
    else delete orientations[key];
  };
  for (const { devices: keys, kind } of matches) {
    if (kind !== "current-mirror" && kind !== "cascode-mirror" && kind !== "shared-bias" && kind !== "cross-coupled") continue;
    const xs = keys.map(k => centers.get(k)!.x);
    const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
    for (const k of keys) flip(k, centers.get(k)!.x < mid);
  }
  for (const { devices: [a, b] } of pairs) {
    const reverse = centers.get(a)!.x > centers.get(b)!.x;
    flip(a, reverse);
    flip(b, !reverse);
  }
  return { centers, orientations, pitch, height };
}
