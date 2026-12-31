import type { Point, InteractiveLayoutResult } from "./engine";
import type { SupplyAnalysis } from "./supply";
import { confirmedRailKind } from "./supply";

export interface ComponentMember { key: string; nets: number[] }
export interface ComponentGroup {
  members: string[];
  signals: number[];
  service: boolean;
  bbox?: { left: number; right: number; top: number; bottom: number };
}
export interface ComponentReport {
  groups: ComponentGroup[];
  excluded: number[];
  violations: string[];
  elapsedMs: number;
}

/** Connected components on the visible incidence graph. No voltage or conduction tests. */
export function independentGroups(items: ComponentMember[], supply: SupplyAnalysis,
  names?: Map<number, string>, opts?: { vdd?: string; gnd?: string }): ComponentReport {
  const start = performance.now();
  const excluded = new Set(supply.rails.filter(r => !r.inferred).map(r => r.netId));
  // Block-only ports need not appear in the primitive supply analysis.
  if (names) for (const { nets } of items) for (const id of nets) {
    if (id >= 0 && confirmedRailKind(names.get(id) ?? "", opts?.vdd, opts?.gnd)) excluded.add(id);
  }
  const parent = items.map((_, i) => i);
  const root = (i: number) => {
    while (i !== parent[i]) i = parent[i] = parent[parent[i]];
    return i;
  };
  const first = new Map<number, number>();
  const services = new Map<string, number>();
  const signals = items.map(({ nets }, i) => {
    const connected = nets.filter(n => Number.isInteger(n) && n >= 0);
    const ids = connected.filter(n => !excluded.has(n));
    for (const id of ids) {
      const prev = first.get(id);
      if (prev === undefined) first.set(id, i);
      else parent[root(i)] = root(prev);
    }
    if (!ids.length && connected.length) {
      const key = [...new Set(connected)].sort((a, b) => a - b).join(",");
      const prev = services.get(key);
      if (prev === undefined) services.set(key, i);
      else parent[i] = prev;
    }
    return ids;
  });
  const groups = new Map<number, ComponentGroup>();
  items.forEach((item, i) => {
    const id = root(i);
    const g: ComponentGroup = groups.get(id) ?? { members: [], signals: [], service: false };
    g.members.push(item.key);
    g.signals.push(...signals[i]);
    g.service = !signals[i].length && item.nets.some(n => excluded.has(n));
    groups.set(id, g);
  });
  const sorted = [...groups.values()].sort((a, b) => Number(a.service) - Number(b.service)
    || b.members.length - a.members.length);
  for (const group of sorted) group.signals = [...new Set(group.signals)];
  return { groups: sorted, excluded: [...excluded], violations: [], elapsedMs: performance.now() - start };
}

/** Apply after refinement, before scoring and routing. Preserve rows and within-group order. */
export function separateColumns(report: ComponentReport, centers: Map<string, Point>, pitch: number,
  blocks: Map<string, number>, locked: Set<string>) {
  const blockX = new Map<string, number>();
  let cursor = 0;
  let anchored = false;
  const previous: string[] = [];
  for (const g of report.groups) {
    const keys = g.members.filter(k => centers.has(k));
    const xs = [...new Set(keys.map(k => centers.get(k)!.x))].sort((a, b) => a - b);
    const anchor = keys.find(k => locked.has(k));
    if (anchor) {
      const start = centers.get(anchor)!.x - xs.indexOf(centers.get(anchor)!.x) * pitch;
      if (!anchored) {
        for (const k of previous) {
          const p = centers.get(k)!;
          centers.set(k, { ...p, x: p.x + start - cursor });
        }
        for (const [k, x] of blockX) blockX.set(k, x + start - cursor);
      }
      cursor = start;
      anchored = true;
    }
    previous.push(...keys);
    const columns = new Map(xs.map((x, i) => [x, cursor + i * pitch]));
    for (const k of keys) {
      const p = centers.get(k)!;
      if (!locked.has(k)) centers.set(k, { ...p, x: columns.get(p.x)! });
    }
    cursor += xs.length * pitch;
    for (const key of g.members) if (blocks.has(key)) {
      blockX.set(key, cursor);
      cursor += blocks.get(key)! + pitch;
    }
    cursor += pitch;
  }
  return blockX;
}

export function checkGroups(report: ComponentReport, scene: InteractiveLayoutResult): ComponentReport {
  const start = performance.now();
  const violations: string[] = [];
  let right = -Infinity;
  const groups = report.groups.map(g => {
    const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
    for (const k of g.members) {
      const p = scene.positions[k], size = scene.sizes[k];
      box.left = Math.min(box.left, p.x - 60);
      box.right = Math.max(box.right, p.x + size.w + 60);
      box.top = Math.min(box.top, p.y - 10);
      box.bottom = Math.max(box.bottom, p.y + size.h + 10);
    }
    if (box.left <= right) violations.push(`Insufficient separation at ${g.members[0]} (check locks)`);
    right = Math.max(right, box.right);
    for (const [net, wire] of scene.wires) {
      if (report.excluded.includes(net) || g.signals.includes(net)) continue;
      if (wire.polylines.some(line => line.some((p, i) => {
        const q = line[i - 1] ?? p;
        return Math.max(p.x, q.x) >= box.left && Math.min(p.x, q.x) <= box.right &&
          Math.max(p.y, q.y) >= box.top && Math.min(p.y, q.y) <= box.bottom;
      }))) violations.push(`Net ${net} enters group ${g.members[0]}`);
    }
    return { ...g, bbox: box };
  });
  return { ...report, groups, violations, elapsedMs: report.elapsedMs + performance.now() - start };
}
