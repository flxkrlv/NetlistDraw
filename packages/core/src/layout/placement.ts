import type { AnalogDevice } from "../model/types";
import type { AnalogLayoutOptions, DeviceOrientationLike, Point } from "./engine";
import { indexBy, transistor, type AnalogStructure } from "./topology";
import {
  deviceElectricalHint,
  deviceHintApplies,
  hintedRailKind,
  influenceConfidenceThreshold,
  nodeRelativePotential,
  principalTerminalNames,
  type DeviceElectricalHint,
  type ElectricalInfluence,
  type ResolvedElectricalHints,
  type RowLimitMode,
} from "./electrical";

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

export interface PlacementStats {
  /** Distinct device row levels in the final placement. */
  actualRows: number;
  requestedRows?: number;
  rowLimitMode?: RowLimitMode;
  rowLimitSatisfied: boolean;
  rowLimitApplied: boolean;
  rowViolations: number;
  /** Devices whose graphical orientation was chosen from OP hints. */
  opOrientations: number;
  /** Conduction-stack ordering relations confirmed by OP hints. */
  opOrderingRelations: number;
  semanticGroups: number;
  semanticGroupsPreserved: number;
}

export interface PlacementResult {
  centers: Map<string, Point>;
  orientations: Record<string, DeviceOrientationLike>;
  pitch: number;
  height: number;
  stats: PlacementStats;
}

export function placeBranches(devices: AnalogDevice[], names: Map<number, string>,
  matches: AnalogStructure[], opts: AnalogLayoutOptions,
  electrical?: ResolvedElectricalHints): PlacementResult {
  // A testbench may supply a pass device and its mirror from an input
  // voltage rather than a named rail. This hint affects only placement.
  const feeds = new Set(devices.filter(d => d.kind === "voltage_source" &&
    hintedRailKind(names.get(d.terminals[1].netId) ?? "", d.terminals[1].netId, opts, electrical) === "gnd" &&
    devices.filter(q => {
      const t = transistor(q);
      return t?.high && t.source === d.terminals[0].netId;
    }).length >= 2).map(d => d.terminals[0].netId));
  const rail = (id: number) => hintedRailKind(names.get(id) ?? "", id, opts, electrical)
    ?? (feeds.has(id) ? "vcc" : undefined);
  const orientations: Record<string, DeviceOrientationLike> = {};
  const rows = new Ranks();
  const opRelations = new Set<string>();
  const influence: ElectricalInfluence = electrical?.influence ?? "balanced";
  const confidenceThreshold = influenceConfidenceThreshold(influence);
  let opOrientations = 0;
  const parts = devices.map(d => {
    const key = d.instanceName ?? d.id;
    const t = transistor(d);
    const pe = t ? undefined : deviceElectricalHint(d, electrical);
    let top = t?.top ?? d.terminals[0].netId;
    let bottom = t?.bottom ?? d.terminals[1].netId;
    let opApplied = false;
    if (deviceHintApplies(pe, influence)) {
      // Electrical hints only choose the graphical rotation and which
      // principal terminal leads the branch. Terminal IDs, nets, models and
      // device polarity are never modified.
      top = pe.topNetId;
      bottom = pe.bottomNetId;
      orientations[key] = pe.orientation;
      opApplied = true;
      opOrientations++;
    } else if (!t && bottom !== top && (rail(bottom) === "vcc" || (rail(top) === "gnd" && !rail(bottom)))) {
      [top, bottom] = [bottom, top];
      orientations[key] = { rot: 180, flip: "none" };
    }
    return { key, t, pe, opApplied, top, bottom, kind: d.kind, device: d, y: 0 };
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
      if (electrical?.nodes.has(net) && (a.opApplied || b.opApplied)) {
        opRelations.add(`${a.key}>${b.key}`);
      }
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
  // OP global placement (Gate 6): band potentials are normalized relative
  // potentials, never direct screen Y coordinates. The presets differ:
  //   low      — no global voltage term (orientation only);
  //   balanced — mild preference: higher-potential bands move right;
  //   high     — strong preference, able to overturn weak signal-flow
  //              conflicts while semantic bands are still constructed before
  //              scoring and P1/P2 structural anchors stay dominant.
  const globalVoltageWeight = influence === "high" ? 120 : influence === "balanced" ? 1 : 0;
  // Voltage preference is P3: it may outrank weak flow heuristics (P4) at
  // high influence, but must never outrank supplies (P1) or matched input
  // pairs/symmetric structures (P2).
  const voltageStructuralWeight = globalVoltageWeight > 0 ? 10000 : 1;
  const bandPotential = new Map<Band, number>();
  if (electrical?.active && globalVoltageWeight > 0) {
    for (const group of groups) {
      const values: number[] = [];
      for (const col of group) for (const p of col) {
        const vs = [p.top, p.bottom]
          .map(id => electrical.nodes.get(id))
          .filter((n): n is NonNullable<typeof n> => !!n && n.confidence >= confidenceThreshold)
          .map(n => nodeRelativePotential(n.voltage, electrical))
          .filter((v): v is number => v !== undefined);
        if (vs.length) values.push(vs.reduce((s, v) => s + v, 0) / vs.length);
      }
      if (values.length) {
        const mean = values.reduce((s, v) => s + v, 0) / values.length;
        bandPotential.set(group, Math.max(-4, Math.min(4, mean)));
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
    for (const m of pairs) score += x.get(bandOf(m.devices[0]))! * 2 * voltageStructuralWeight;
    for (const p of supplies) score += x.get(bandOf(p.key))! * 30 * voltageStructuralWeight;
    if (globalVoltageWeight > 0 && bandPotential.size > 1) {
      for (let i = 0; i < order.length; i++) {
        const pot = bandPotential.get(order[i]);
        if (pot !== undefined) score += globalVoltageWeight * (0.5 - pot) * i;
      }
    }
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
  const requestedRows = opts.verticalPlacement?.maxRows;
  const rowLimitMode: RowLimitMode = opts.verticalPlacement?.mode ?? "soft";
  const countActualRows = () => centers.size
    ? new Set(devices.map(d => Math.round(centers.get(d.instanceName ?? d.id)!.y))).size
    : 0;

  // Build the unbounded placement first. Baseline row count must be measured
  // after skyline packing: a wide schematic can have few constraint levels yet
  // spread its branch groups over many more visual rows.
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

  // OP vertical placement (balanced/high only): reassign device rows from
  // normalized DC potentials. The structural pass above decides columns and
  // semantic grouping; this pass only changes Y coordinates, preserving
  // terminal identity, nets, polarity and horizontal structure. Low influence
  // stays orientation-only and inactive hints keep the baseline untouched.
  if (electrical?.active && influence !== "low") {
    const unitKey = (key: string) => {
      const [root, rank] = rows.find(key);
      return `${root}\u0000${Math.round(rank)}`;
    };
    const before = new Map([...centers].map(([k, p]) => [k, { ...p }]));
    const ok = remapVerticalByPotential({
      parts, centers, height, electrical, confidenceThreshold, constraints,
      tails, tailKeys, unitKey, pitch,
    });
    if (!ok) {
      centers.clear();
      for (const [k, p] of before) centers.set(k, p);
    }
  }

  const baselineRows = countActualRows();
  const reflow = requestedRows !== undefined && baselineRows > requestedRows;
  if (reflow) {
    // Placement-stage vertical budget: fold the baseline skyline layout into
    // successive horizontal chunks of `max` visual rows, preserving semantic
    // bands (mirror/pair columns stay adjacent inside each chunk). Row indices
    // come from the actual baseline centers, not raw constraint levels: skyline
    // packing can place several levels on one visual row or shift a level, so
    // raw-level folding plateaued for every budget above the level count.
    const baselineYs = [...new Set(devices.map(d => Math.round(centers.get(d.instanceName ?? d.id)!.y)))]
      .sort((a, b) => a - b);
    const baselineRowByY = new Map(baselineYs.map((y, i) => [y, i]));
    const rowIndex = new Map<string, number>();
    for (const p of parts) rowIndex.set(p.key, baselineRowByY.get(Math.round(centers.get(p.key)!.y)) ?? 0);
    for (const k of tailKeys) {
      if (!rowIndex.has(k)) {
        rowIndex.set(k, baselineRowByY.get(Math.round(centers.get(k)!.y)) ?? 0);
      }
    }
    const max = requestedRows!;
    const rowOf = (key: string): number => rowIndex.get(key) ?? 0;
    centers.clear();
    let foldCol = 0;
    const tailByPair = new Map<string, string>();
    for (const [tail, pair] of tails) {
      if (!tailKeys.has(tail)) continue;
      for (const member of pair) tailByPair.set(member, tail);
    }
    const placedTails = new Set<string>();
    for (const g of groups) {
      type Entry = { key: string; row: number };
      const chunks = new Map<number, {
        columns: Map<number, Entry[]>;
        tails: Array<{ key: string; row: number }>;
      }>();
      const chunkOf = (key: string): {
        chunk: number;
        row: number;
        c: { columns: Map<number, Entry[]>; tails: Array<{ key: string; row: number }> };
      } => {
        const level = rowOf(key);
        const chunk = Math.floor(level / max);
        const row = level % max;
        const c = chunks.get(chunk) ?? { columns: new Map<number, Entry[]>(), tails: [] };
        chunks.set(chunk, c);
        return { chunk, row, c };
      };
      for (const [colIdx, c] of g.entries()) {
        for (const p of c) {
          const { c: cc, row } = chunkOf(p.key);
          const list = cc.columns.get(colIdx) ?? [];
          list.push({ key: p.key, row });
          cc.columns.set(colIdx, list);
        }
      }
      for (const c of g) {
        for (const p of c) {
          const tail = tailByPair.get(p.key);
          if (tail && !placedTails.has(tail)) {
            // Attach the tail once, using its own folded row.
            const { c: cc, row, chunk } = chunkOf(tail);
            const pair = tails.get(tail)!;
            const pairLevels = pair.map(k => rowOf(k));
            const pairChunk = Math.floor(Math.min(...pairLevels) / max);
            if (chunk === pairChunk) continue; // placed at pair midpoint below
            cc.tails.push({ key: tail, row });
            placedTails.add(tail);
          }
        }
      }
      const chunkKeys = [...chunks.keys()].sort((a, b) => a - b);
      for (const chunk of chunkKeys) {
        const cc = chunks.get(chunk)!;
        const colKeys = [...cc.columns.keys()].sort((a, b) => a - b);
        for (const colIdx of colKeys) {
          const entries = cc.columns.get(colIdx)!;
          entries.sort((a, b) => a.row - b.row || a.key.localeCompare(b.key, "en", { numeric: true }));
          const x = foldCol * pitch;
          foldCol++;
          for (const e of entries) centers.set(e.key, { x, y: e.row * height });
        }
        for (const tail of cc.tails) {
          const x = foldCol * pitch;
          foldCol++;
          centers.set(tail.key, { x, y: tail.row * height });
          placedTails.add(tail.key);
        }
        // Tails whose pair lives in this chunk sit centred below the pair.
        for (const [tailKey, pair] of tails) {
          if (!tailKeys.has(tailKey) || placedTails.has(tailKey)) continue;
          if (!pair.every(k => centers.has(k))) continue;
          const pairCenters = pair.map(k => centers.get(k)!);
          const level = rowOf(tailKey);
          const chunkOfTail = Math.floor(level / max);
          const pairLevels = pair.map(k => rowOf(k));
          const pairChunk = Math.floor(Math.min(...pairLevels) / max);
          if (chunkOfTail !== pairChunk || chunkOfTail !== chunk) continue;
          centers.set(tailKey, {
            x: (Math.min(...pairCenters.map(p => p.x)) + Math.max(...pairCenters.map(p => p.x))) / 2,
            y: (level % max) * height,
          });
          placedTails.add(tailKey);
        }
      }
    }
    for (const k of tailKeys) {
      if (centers.has(k)) continue;
      const [a, b] = tails.get(k)!;
      const l = centers.get(a), r = centers.get(b);
      if (l && r) {
        centers.set(k, {
          x: (l.x + r.x) / 2,
          y: (rowOf(k) % max) * height,
        });
      }
    }
  }
  const flip = (key: string, right: boolean) => {
    const existing = orientations[key];
    if (right) orientations[key] = { rot: existing?.rot ?? 0, flip: "h" };
    else if (existing && existing.rot) orientations[key] = { rot: existing.rot, flip: "none" };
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
  const actualRows = centers.size
    ? new Set(devices.map(d => Math.round(centers.get(d.instanceName ?? d.id)!.y))).size
    : 0;
  const rowLimitSatisfied = requestedRows === undefined || actualRows <= requestedRows;
  const semanticGroups = matches.length;
  const semanticGroupsPreserved = countPreservedGroups(matches, centers);
  return {
    centers, orientations, pitch, height,
    stats: {
      actualRows,
      requestedRows,
      rowLimitMode: requestedRows !== undefined ? rowLimitMode : undefined,
      rowLimitSatisfied,
      rowLimitApplied: reflow,
      rowViolations: requestedRows === undefined ? 0 : Math.max(0, actualRows - requestedRows),
      opOrientations,
      opOrderingRelations: opRelations.size,
      semanticGroups,
      semanticGroupsPreserved,
    },
  };
}

const POTENTIAL_TIER_TOLERANCE = 1e-4;

interface VerticalPart {
  key: string;
  device: AnalogDevice;
}

/** Reassign the Y row of each structural equality unit from principal-terminal
 *  DC potentials. Higher potential moves toward the top (smaller row index).
 *  Structural stack edges and same-column collisions are hard constraints;
 *  semantic equality units move as one row so pairs/mirrors stay aligned. */
function remapVerticalByPotential(args: {
  parts: VerticalPart[];
  centers: Map<string, Point>;
  height: number;
  electrical: ResolvedElectricalHints;
  confidenceThreshold: number;
  constraints: Array<{ a: string; b: string }>;
  tails: Map<string, string[]>;
  tailKeys: Set<string>;
  unitKey: (key: string) => string;
  pitch: number;
}): boolean {
  const { parts, centers, height, electrical, confidenceThreshold, constraints, tails, tailKeys, unitKey, pitch } = args;
  // A structural equality unit is aligned to one row only when its parts
  // actually shared a baseline row. Skyline packing can shift unrelated bands
  // of the same Ranks unit to different baseline rows; separating by baseline
  // y keeps them from collapsing onto the same center (and same x column).
  const unitKeyOf = (key: string) => `${unitKey(key)}\u0000${Math.round(centers.get(key)?.y ?? 0)}`;
  interface Unit {
    key: string;
    count: number;
    baseY: number;
    potSum: number;
    potCount: number;
    pot?: number;
    row: number;
  }
  const units = new Map<string, Unit>();
  const devicePotential = (device: AnalogDevice): number | undefined => {
    const pair = principalTerminalNames(device);
    if (!pair) return undefined;
    let best: number | undefined;
    for (const name of pair) {
      const terminal = device.terminals.find(t => t.name.toUpperCase() === name.toUpperCase());
      if (!terminal || terminal.netId < 0) continue;
      const hint = electrical.nodes.get(terminal.netId);
      if (!hint || hint.confidence < confidenceThreshold) continue;
      const potential = nodeRelativePotential(hint.voltage, electrical);
      if (potential === undefined || !Number.isFinite(potential)) continue;
      if (best === undefined || potential > best) best = potential;
    }
    return best;
  };
  for (const p of parts) {
    const c = centers.get(p.key);
    if (!c) continue;
    const key = unitKeyOf(p.key);
    let unit = units.get(key);
    if (!unit) {
      unit = { key, count: 0, baseY: 0, potSum: 0, potCount: 0, row: 0 };
      units.set(key, unit);
    }
    unit.count++;
    unit.baseY += c.y;
    const potential = devicePotential(p.device);
    if (potential !== undefined) {
      unit.potSum += potential;
      unit.potCount++;
    }
  }
  for (const unit of units.values()) {
    unit.baseY /= unit.count;
    if (unit.potCount > 0) unit.pot = unit.potSum / unit.potCount;
  }
  const guided = [...units.values()].filter((u): u is Unit & { pot: number } => u.pot !== undefined);
  if (guided.length < 2) return true;
  let minPot = Infinity, maxPot = -Infinity;
  for (const u of guided) { minPot = Math.min(minPot, u.pot); maxPot = Math.max(maxPot, u.pot); }
  if (maxPot - minPot <= POTENTIAL_TIER_TOLERANCE) return true;

  // Unguided units (partial mapping) inherit a deterministic potential from
  // their baseline structural row relative to guided units.
  if (guided.length < units.size) {
    const byY = new Map<number, { sum: number; n: number }>();
    for (const u of guided) {
      const entry = byY.get(u.baseY) ?? { sum: 0, n: 0 };
      entry.sum += u.pot;
      entry.n++;
      byY.set(u.baseY, entry);
    }
    const points = [...byY.entries()]
      .map(([y, v]) => ({ y, pot: v.sum / v.n }))
      .sort((a, b) => a.y - b.y);
    for (const unit of units.values()) {
      if (unit.pot !== undefined) continue;
      if (unit.baseY <= points[0].y) { unit.pot = points[0].pot; continue; }
      const last = points[points.length - 1];
      if (unit.baseY >= last.y) { unit.pot = last.pot; continue; }
      const right = points.findIndex(p => p.y >= unit.baseY);
      const a = points[right - 1], b = points[right];
      const t = b.y === a.y ? 0 : (unit.baseY - a.y) / (b.y - a.y);
      unit.pot = a.pot + (b.pot - a.pot) * t;
    }
  }

  // Potential tiers: descending potential -> row 0 (top), deterministic
  // baseline-row/key tie-breaks; values within the deadband share a row.
  const ordered = [...units.values()].sort((a, b) =>
    b.pot! - a.pot! || a.baseY - b.baseY || a.key.localeCompare(b.key, "en"));
  let cluster = -1;
  let anchor = Number.NaN;
  for (const unit of ordered) {
    if (Number.isNaN(anchor) || anchor - unit.pot! > POTENTIAL_TIER_TOLERANCE) {
      cluster++;
      anchor = unit.pot!;
    }
    unit.row = cluster;
  }
  if (cluster < 1) return true;

  // Structural stacks keep their baseline top-to-bottom order. Same-physical-
  // column devices (including skyline-packed unrelated bands) must occupy
  // distinct rows; collisions bump the later row downward deterministically.
  const edges: Array<[string, string]> = [];
  const edgeKeys = new Set<string>();
  const addEdge = (a: string, b: string) => {
    if (a === b) return;
    const key = `${a}\u0000${b}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push([a, b]);
  };
  for (const { a, b } of constraints) {
    const ua = unitKeyOf(a), ub = unitKeyOf(b);
    if (ua === ub) continue;
    const unitA = units.get(ua), unitB = units.get(ub);
    if (!unitA || !unitB) continue;
    if (unitA.baseY < unitB.baseY) addEdge(ua, ub);
    else if (unitB.baseY < unitA.baseY) addEdge(ub, ua);
    else addEdge(ua, ub);
  }
  const xGroups = new Map<number, Set<string>>();
  for (const p of parts) {
    const c = centers.get(p.key);
    if (!c) continue;
    const x = Math.round(c.x * 1000) / 1000;
    let group = xGroups.get(x);
    if (!group) { group = new Set(); xGroups.set(x, group); }
    group.add(unitKeyOf(p.key));
  }
  const rowOf = new Map([...units.values()].map(u => [u.key, u.row]));
  let pass = 0;
  const maxPass = Math.max(32, units.size * units.size * 2 + 8);
  let changed = true;
  while (changed && pass++ < maxPass) {
    changed = false;
    for (const [ua, ub] of edges) {
      const ra = rowOf.get(ua)!, rb = rowOf.get(ub)!;
      if (rb <= ra) { rowOf.set(ub, ra + 1); changed = true; }
    }
    for (const group of xGroups.values()) {
      if (group.size < 2) continue;
      const list = [...group]
        .map(k => ({ k, row: rowOf.get(k)!, baseY: units.get(k)!.baseY }))
        .sort((a, b) => a.row - b.row || a.baseY - b.baseY || a.k.localeCompare(b.k, "en"));
      for (let i = 1; i < list.length; i++) {
        if (list[i].row <= list[i - 1].row) {
          const next = list[i - 1].row + 1;
          rowOf.set(list[i].k, next);
          list[i].row = next;
          changed = true;
        }
      }
    }
  }

  // Single-column differential tails stay adjacent to their pair row.
  for (const tail of tailKeys) {
    const tailUnit = unitKeyOf(tail);
    const unit = units.get(tailUnit);
    if (!unit || unit.count !== 1) continue;
    const pair = tails.get(tail);
    const pairRow = pair?.length ? rowOf.get(unitKeyOf(pair[0])) : undefined;
    if (pairRow === undefined) continue;
    const tailY = centers.get(tail)?.y;
    const pairY = pair?.length ? centers.get(pair[0])?.y : undefined;
    if (tailY === undefined || pairY === undefined) continue;
    rowOf.set(tailUnit, pairRow + (tailY > pairY ? 1 : -1));
  }

  let minRow = Infinity;
  for (const unit of units.values()) minRow = Math.min(minRow, rowOf.get(unit.key)!);
  if (!Number.isFinite(minRow)) return true;
  // Do not accept a remap that puts two centers on the same visual row closer
  // than one symbol pitch (e.g. a centered differential tail next to an
  // unrelated device). The structural baseline is collision-free, so keep it.
  const nextRows = new Map<string, number>();
  for (const p of parts) {
    const row = rowOf.get(unitKeyOf(p.key));
    if (row !== undefined) nextRows.set(p.key, row - minRow);
  }
  const rowMembers = new Map<number, Array<{ x: number }>>();
  for (const p of parts) {
    const c = centers.get(p.key);
    const row = nextRows.get(p.key);
    if (!c || row === undefined) continue;
    const list = rowMembers.get(row) ?? [];
    for (const other of list) {
      if (Math.abs(other.x - c.x) < pitch - 1) return false;
    }
    list.push({ x: c.x });
    rowMembers.set(row, list);
  }
  for (const p of parts) {
    const c = centers.get(p.key);
    const row = nextRows.get(p.key);
    if (!c || row === undefined) continue;
    c.y = row * height;
  }
  return true;
}

/** Check that recognized analog structures survived placement (alignment of
 * pairs/mirrors and relative order of stacks; folded chains may advance
 * horizontally into the next row-budget chunk). */
function countPreservedGroups(matches: AnalogStructure[], centers: Map<string, Point>): number {
  const y = (k: string) => centers.get(k)?.y;
  const x = (k: string) => centers.get(k)?.x;
  const aligned = (keys: string[]) => {
    if (!keys.length || keys.some(k => y(k) === undefined)) return false;
    return keys.every(k => Math.abs(y(k)! - y(keys[0])!) < 1);
  };
  const ordered = (a: string, b: string) => {
    const ya = y(a), yb = y(b), xa = x(a), xb = x(b);
    if (ya === undefined || yb === undefined || xa === undefined || xb === undefined) return false;
    return ya < yb - 1 || (xa < xb - 1 && ya >= yb - 1);
  };
  let count = 0;
  for (const m of matches) {
    const keys = m.devices;
    if (keys.some(k => !centers.has(k))) continue;
    let ok = true;
    switch (m.kind) {
      case "diode-connected":
        ok = true;
        break;
      case "differential-pair":
        ok = aligned(keys.slice(0, 2));
        if (ok && keys[2]) {
          const pairX = Math.min(x(keys[0])!, x(keys[1])!);
          ok = y(keys[2])! > y(keys[0])! || x(keys[2])! > pairX + 1;
        }
        break;
      case "active-load":
        ok = aligned(keys.slice(0, 2)) && aligned(keys.slice(2, 4)) && !aligned([keys[0], keys[2]]);
        break;
      case "current-mirror":
      case "cascode-mirror":
      case "cross-coupled":
      case "shared-bias":
        ok = aligned(keys);
        break;
      case "cascode":
      case "inverter":
      case "gain-stage":
        ok = keys.length === 2 ? ordered(keys[0], keys[1]) : keys.slice(1).every((k, i) => ordered(keys[i], k));
        break;
    }
    if (ok) count++;
  }
  return count;
}
