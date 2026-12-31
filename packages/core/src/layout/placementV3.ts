/**
 * placementV3.ts — 2D group packing for supply-oriented semantic placement.
 *
 * v2 (placementV2.ts) remains frozen for comparison. v3 removes the modulo
 * band folding (`floor(level / T)`) and sequential x slots completely:
 * every semantic group (a structural column) is a 2D rectangle with local
 * row offsets and is packed into free (x, y) intervals using an occupancy
 * map. Target heights above the natural height are searched as well.
 */

import type { DeviceOrientationLike, Point } from "./engine";
import type { LayoutShape } from "./electrical";
import {
  computePlacementCost,
  type ColumnSegment,
  type PlacementGeometry,
  type PlacementModel,
} from "./placementV2";
import { naturalCompare } from "./compare";

export interface GroupPlacement {
  columnId: string;
  members: string[];
  /** Slot index (x = slot * pitch). */
  slot: number;
  /** Top row of the group in the target height. */
  y: number;
  /** Local row offset per member (level - minLevel). */
  localRows: Map<string, number>;
  span: number;
  tail: boolean;
}

export interface RefinementDiagnosticsV3 {
  beforeCost: number;
  afterCost: number;
  beforeWireLength: number;
  afterWireLength: number;
  beforeCrossings: number;
  afterCrossings: number;
  acceptedMoves: number;
  triedMoves: number;
  swapMoves: number;
}

export interface PlacementGeometryV3 extends PlacementGeometry {
  /** Occupied group placements before tail centering. */
  groups: GroupPlacement[];
  /** Target height that was searched (may be above naturalRows). */
  targetRows: number;
  /** Deterministic local refinement outcome (pre/post cost, moves). */
  refinement?: RefinementDiagnosticsV3;
}

interface ColumnGroup {
  id: string;
  columnId: string;
  members: string[];
  localRows: Map<string, number>;
  minLevel: number;
  span: number;
  tail: boolean;
  order: number;
  degree: number;
}

function groupKey(columnId: string, members: string[]): string {
  return `${columnId}|${members[0] ?? ""}`;
}

/** Build 2D groups from semantic columns. A group is never split. */
function buildGroups(model: PlacementModel): ColumnGroup[] {
  const groups: ColumnGroup[] = [];
  // Degree for "most connected group first" order.
  const columnDegree = new Map<string, number>();
  for (const f of model.flows) {
    columnDegree.set(f.a, (columnDegree.get(f.a) ?? 0) + Math.max(1, f.weight));
    columnDegree.set(f.b, (columnDegree.get(f.b) ?? 0) + Math.max(1, f.weight));
  }
  for (const col of model.columns) {
    // A protected series path can union a differential-pair tail into the
    // same column as unrelated non-tail devices (e.g. an LDO pass device or
    // feedback resistor). Tails are centered between their pair columns, not
    // packed as ordinary groups, so keep only the non-tail members in the
    // packed group; the tail device is emitted by buildGeometry below.
    const members = col.members
      .filter(k => !model.tailKeys.has(k))
      .sort((a, b) =>
        (model.levelOf.get(a)! - model.levelOf.get(b)!)
        || naturalCompare(a, b));
    if (!members.length) continue;
    const levels = members.map(k => model.levelOf.get(k) ?? 0);
    const minLevel = Math.min(...levels);
    const maxLevel = Math.max(...levels);
    const localRows = new Map<string, number>();
    for (const k of members) localRows.set(k, (model.levelOf.get(k) ?? 0) - minLevel);
    groups.push({
      id: groupKey(col.id, members),
      columnId: col.id,
      members,
      localRows,
      minLevel,
      span: maxLevel - minLevel + 1,
      tail: false,
      order: col.order,
      degree: columnDegree.get(col.id) ?? 0,
    });
  }
  return groups;
}

function intervalsFree(
  occupied: Map<number, Array<{ y0: number; y1: number }>>,
  slot: number,
  y: number,
  span: number,
): boolean {
  const list = occupied.get(slot);
  if (!list) return true;
  const y1 = y + span;
  for (const iv of list) {
    if (y < iv.y1 && y1 > iv.y0) return false;
  }
  return true;
}

function occupy(
  occupied: Map<number, Array<{ y0: number; y1: number }>>,
  slot: number,
  y: number,
  span: number,
): void {
  const list = occupied.get(slot) ?? [];
  list.push({ y0: y, y1: y + span });
  list.sort((a, b) => a.y0 - b.y0);
  occupied.set(slot, list);
}

interface TailLink {
  pairCols: [string, string];
  pairColsSet: Set<string>;
  pairKeys: [string, string];
  tailKey: string;
  tailSpan: number;
  pairLevel: number;
  tailLevel: number;
}

/** Differential-pair tails whose pair columns have both been placed must
 *  reserve horizontal space on their row near the midpoint so unrelated
 *  groups are not packed there (the tail itself stays structurally centered). */
function tailLinks(model: PlacementModel): TailLink[] {
  const columnOfKey = new Map<string, string>();
  for (const col of model.columns) for (const k of col.members) columnOfKey.set(k, col.id);
  const out: TailLink[] = [];
  for (const m of model.structures) {
    if (m.kind !== "differential-pair") continue;
    const [a, b, tail] = m.devices;
    if (!a || !b || !tail) continue;
    const ca = columnOfKey.get(a), cb = columnOfKey.get(b), ct = columnOfKey.get(tail);
    if (!ca || !cb || !ct || ca === cb) continue;
    const tailCol = model.columns.find(col => col.id === ct);
    if (!tailCol) continue;
    const tailMembers = tailCol.members.filter(k => model.tailKeys.has(k));
    const levels = tailMembers.map(k => model.levelOf.get(k) ?? 0);
    const span = levels.length
      ? Math.max(...levels) - Math.min(...levels) + 1 : 1;
    const pairLevel = model.levelOf.get(a) ?? 0;
    out.push({
      pairCols: [ca, cb],
      pairColsSet: new Set([ca, cb]),
      pairKeys: [a, b],
      tailKey: tail,
      tailSpan: span,
      pairLevel,
      tailLevel: model.levelOf.get(tail) ?? pairLevel + 1,
    });
  }
  return out;
}

function reserveTails(
  occupied: Map<number, Array<{ y0: number; y1: number }>>,
  links: TailLink[],
  placedByColumn: Map<string, GroupPlacement>,
  T: number,
  pitch: number,
  reserved: Set<string>,
): void {
  for (const link of links) {
    const pa = placedByColumn.get(link.pairCols[0]);
    const pb = placedByColumn.get(link.pairCols[1]);
    if (!pa || !pb) continue;
    const key = `${link.tailKey}|${link.pairCols[0]}|${link.pairCols[1]}`;
    if (reserved.has(key)) continue;
    reserved.add(key);
    const ra = pa.y + (pa.localRows.get(link.pairKeys[0]) ?? 0);
    const rb = pb.y + (pb.localRows.get(link.pairKeys[1]) ?? 0);
    let startRow = link.tailLevel >= link.pairLevel
      ? Math.max(ra, rb) + 1
      : Math.min(ra, rb) - 1;
    startRow = Math.max(0, Math.min(T - link.tailSpan, startRow));
    const mid = (pa.slot * pitch + pb.slot * pitch) / 2;
    // Assembly body + routing-side boxes reach at most ~80 px from a center;
    // reserve every integer slot whose cell could overlap that interval.
    const reach = 160;
    // (mid - reach) can be slightly negative; clamping to 0 makes truncation
    // equivalent to rounding down without any band/modulo folding.
    const s0 = Math.max(0, Math.trunc((mid - reach) / pitch));
    const s1 = Math.max(s0, Math.trunc((mid + reach) / pitch));
    for (let slot = s0; slot <= s1; slot++) occupy(occupied, slot, startRow, link.tailSpan);
  }
}

/** True when a centered tail footprint would overlap a placed group, another
 *  tail, or fall outside the target height. */
function tailConflicts(model: PlacementModel, groups: GroupPlacement[], T: number): boolean {
  const links = tailLinks(model);
  const byCol = new Map(groups.map(g => [g.columnId, g]));
  const resolvedTails: Array<{ x: number; start: number; span: number }> = [];
  for (const link of links) {
    const pa = byCol.get(link.pairCols[0]);
    const pb = byCol.get(link.pairCols[1]);
    if (!pa || !pb) continue;
    const ra = pa.y + (pa.localRows.get(link.pairKeys[0]) ?? 0);
    const rb = pb.y + (pb.localRows.get(link.pairKeys[1]) ?? 0);
    const startRow = link.tailLevel >= link.pairLevel
      ? Math.max(ra, rb) + (link.tailLevel - link.pairLevel)
      : Math.min(ra, rb) - (link.pairLevel - link.tailLevel);
    if (startRow < 0 || startRow + link.tailSpan > T) return true;
    const mid = (pa.slot * model.pitch + pb.slot * model.pitch) / 2;
    const reach = 160;
    const s0 = Math.max(0, Math.trunc((mid - reach) / model.pitch));
    const s1 = Math.max(s0, Math.trunc((mid + reach) / model.pitch));
    for (const g of groups) {
      if (g.slot < s0 || g.slot > s1) continue;
      if (g.y < startRow + link.tailSpan && startRow < g.y + g.span) return true;
    }
    // Two pairs whose columns interleave can put their tail midpoints half a
    // pitch apart on the same row; their assembly boxes would overlap.
    for (const t of resolvedTails) {
      if (Math.abs(t.x - mid) < model.pitch - 1e-6
        && t.start < startRow + link.tailSpan && startRow < t.start + t.span) return true;
    }
    resolvedTails.push({ x: mid, start: startRow, span: link.tailSpan });
  }
  return false;
}

/** A pair column can only be placed at a row where its centered tail still
 *  fits inside the target height (tail group is placed after packing). */
function tailFitsForGroup(
  links: TailLink[],
  group: ColumnGroup,
  y: number,
  T: number,
): boolean {
  for (const link of links) {
    const pairKey = link.pairCols[0] === group.columnId ? link.pairKeys[0]
      : link.pairCols[1] === group.columnId ? link.pairKeys[1] : undefined;
    if (pairKey === undefined) continue;
    const local = group.localRows.get(pairKey);
    if (local === undefined) continue;
    const pairRow = y + local;
    if (link.tailLevel >= link.pairLevel) {
      const start = pairRow + (link.tailLevel - link.pairLevel);
      if (start + link.tailSpan > T) return false;
    } else {
      const start = pairRow - (link.pairLevel - link.tailLevel);
      if (start < 0 || start + link.tailSpan > T) return false;
    }
  }
  return true;
}

/** Semantic structures must survive packing/refinement unchanged:
 *  matched rows, stack order, centered tails and contiguous mirror rows. */
function structureGeometryOk(model: PlacementModel, geometry: PlacementGeometry): boolean {
  for (const m of model.structures) {
    const keys = m.devices;
    if (!keys.length) continue;
    if (keys.some(k => !geometry.centers.has(k))) return false;
    const c = (k: string): Point => geometry.centers.get(k)!;
    switch (m.kind) {
      case "diode-connected":
        break;
      case "differential-pair": {
        const a = c(keys[0]), b = c(keys[1]);
        if (Math.abs(a.y - b.y) > 1) return false;
        const tailKey = keys[2];
        if (tailKey) {
          const tail = c(tailKey);
          if (Math.abs(tail.x - (a.x + b.x) / 2) > 1) return false;
        }
        break;
      }
      case "active-load": {
        const a = c(keys[0]), b = c(keys[1]), d = c(keys[2]), e = c(keys[3]);
        if (Math.abs(a.y - b.y) > 1 || Math.abs(d.y - e.y) > 1 || Math.abs(a.y - d.y) <= 1) return false;
        break;
      }
      case "current-mirror":
      case "cascode-mirror":
      case "cross-coupled":
      case "shared-bias": {
        const y0 = c(keys[0]).y;
        if (keys.some(k => Math.abs(c(k).y - y0) > 1)) return false;
        // Derived tail mirrors (e.g. tail referenced by a bias stem) are only
        // required to share a row: their centered tail already imposes the
        // differential-pair placement. Ordinary branch mirrors must stay
        // adjacent within one pitch.
        if ((m.kind === "current-mirror" || m.kind === "cascode-mirror")
          && !keys.some(k => model.tailKeys.has(k))) {
          const xs = keys.map(k => c(k).x).sort((a, b) => a - b);
          for (let i = 1; i < xs.length; i++) {
            if (xs[i] - xs[i - 1] > model.pitch + 1) return false;
          }
        }
        break;
      }
      case "cascode":
      case "inverter":
      case "gain-stage": {
        for (let i = 1; i < keys.length; i++) {
          if (!(c(keys[i - 1]).y < c(keys[i]).y - 1)) return false;
        }
        break;
      }
      default:
        break;
    }
  }
  return true;
}

/** Proxy placement cost for a partial packing (no routing). */
function packOrder(
  model: PlacementModel,
  T: number,
  order: ColumnGroup[],
  preferredSlot?: Map<string, number>,
): GroupPlacement[] | undefined {
  const occupied = new Map<number, Array<{ y0: number; y1: number }>>();
  const placed: GroupPlacement[] = [];
  const placedByColumn = new Map<string, GroupPlacement>();
  let maxSlot = -1;
  const columnOfKey = new Map<string, string>();
  for (const col of model.columns) for (const k of col.members) columnOfKey.set(k, col.id);
  interface RowConstraint {
    key: string;
    otherKey: string;
    otherColumn: string;
    kind: "same" | "different";
    distinctSlot: boolean;
  }
  const rowConstraints = new Map<string, RowConstraint[]>();
  const addRowConstraint = (
    key: string,
    otherKey: string,
    kind: "same" | "different",
    distinctSlot: boolean,
  ) => {
    const c1 = columnOfKey.get(key), c2 = columnOfKey.get(otherKey);
    if (!c1 || !c2 || c1 === c2) return;
    const add = (from: string, k: string, ok: string, oc: string) => {
      const list = rowConstraints.get(from) ?? [];
      list.push({ key: k, otherKey: ok, otherColumn: oc, kind, distinctSlot });
      rowConstraints.set(from, list);
    };
    add(c1, key, otherKey, c2);
    add(c2, otherKey, key, c1);
  };
  for (const m of model.structures) {
    const keys = m.devices;
    if (m.kind === "differential-pair" && keys.length >= 2) {
      addRowConstraint(keys[0], keys[1], "same", true);
    } else if (m.kind === "active-load" && keys.length >= 4) {
      addRowConstraint(keys[0], keys[1], "same", true);
      addRowConstraint(keys[2], keys[3], "same", true);
      addRowConstraint(keys[0], keys[2], "different", false);
    } else if (m.kind === "current-mirror" || m.kind === "cascode-mirror"
      || m.kind === "shared-bias" || m.kind === "cross-coupled") {
      for (let i = 0; i < keys.length; i++) {
        for (let j = i + 1; j < keys.length; j++) {
          addRowConstraint(keys[i], keys[j], "same", true);
        }
      }
    }
  }
  // Flow adjacency for x proximity.
  const neighbors = new Map<string, Array<{ id: string; w: number }>>();
  for (const f of model.flows) {
    const add = (a: string, b: string) => {
      const list = neighbors.get(a) ?? [];
      list.push({ id: b, w: f.weight });
      neighbors.set(a, list);
    };
    add(f.a, f.b); add(f.b, f.a);
  }
  const links = tailLinks(model);
  const pairCols = new Set<string>();
  for (const link of links) for (const c of link.pairColsSet) pairCols.add(c);

  // Place differential-pair columns first so their tail footprint can be
  // reserved before unrelated groups choose free slots on the tail row.
  const placementOrder = [
    ...order.filter(group => pairCols.has(group.columnId)),
    ...order.filter(group => !pairCols.has(group.columnId)),
  ];
  const reservedTails = new Set<string>();
  for (const group of placementOrder) {
    if (group.tail) continue;
    if (group.span > T) return undefined;
    let best: { slot: number; y: number; score: number } | undefined;
    const maxCandidateSlot = Math.min(maxSlot + 1, placementOrder.length);
    // Expected row of each tail device once its pair columns are placed, so
    // structures joining a tail to a stem (e.g. shared-bias) stay aligned.
    const tailRow = new Map<string, number>();
    for (const link of links) {
      const pa = placedByColumn.get(link.pairCols[0]);
      const pb = placedByColumn.get(link.pairCols[1]);
      if (!pa || !pb) continue;
      const ra = pa.y + (pa.localRows.get(link.pairKeys[0]) ?? 0);
      const rb = pb.y + (pb.localRows.get(link.pairKeys[1]) ?? 0);
      const start = link.tailLevel >= link.pairLevel
        ? Math.max(ra, rb) + 1 : Math.min(ra, rb) - 1;
      const tailCol = model.columns.find(col => col.members.includes(link.tailKey));
      if (!tailCol) continue;
      const tailMembers = tailCol.members.filter(k => model.tailKeys.has(k));
      const levels = tailMembers.map(k => model.levelOf.get(k) ?? 0);
      const minLevel = Math.min(...levels);
      for (const k of tailMembers) {
        tailRow.set(k, start + ((model.levelOf.get(k) ?? minLevel) - minLevel));
      }
    }
    for (let slot = 0; slot <= maxCandidateSlot; slot++) {
      for (let y = 0; y <= T - group.span; y++) {
        if (!intervalsFree(occupied, slot, y, group.span)) continue;
        if (!tailFitsForGroup(links, group, y, T)) continue;
        // Matched structure devices keep their relative vertical alignment
        // (compared at device-row level, because one column may contain
        // devices from several logical levels); pair loads also need distinct
        // columns at the same row.
        let partnerOk = true;
        for (const c of rowConstraints.get(group.columnId) ?? []) {
          const row = y + (group.localRows.get(c.key) ?? 0);
          const p = placedByColumn.get(c.otherColumn);
          if (!p) {
            const expected = model.tailKeys.has(c.otherKey) ? tailRow.get(c.otherKey) : undefined;
            if (expected !== undefined) {
              if (c.kind === "same" && row !== expected) { partnerOk = false; break; }
              if (c.kind === "different" && row === expected) { partnerOk = false; break; }
            }
            continue;
          }
          const otherRow = p.y + (p.localRows.get(c.otherKey) ?? 0);
          if (c.kind === "same" && row !== otherRow) { partnerOk = false; break; }
          if (c.kind === "different" && row === otherRow) { partnerOk = false; break; }
          if (c.distinctSlot && p.slot === slot) { partnerOk = false; break; }
        }
        if (!partnerOk) continue;
        const trialGroup: GroupPlacement = {
          columnId: group.columnId,
          members: group.members,
          slot,
          y,
          localRows: group.localRows,
          span: group.span,
          tail: false,
        };
        if (tailConflicts(model, [...placed, trialGroup], T)) continue;
        // Prefer the natural top alignment when it fits; otherwise allow any
        // free vertical interval (2D packing rather than a new X per segment).
        const naturalY = Math.min(group.minLevel, T - group.span);
        let score = Math.abs(y - naturalY) * 0.6;
        // Reuse an existing column strongly; adding a new slot costs width.
        if (slot > maxSlot) score += 12 + slot * 0.5;
        const pref = preferredSlot?.get(group.columnId);
        if (pref !== undefined) score += Math.abs(slot - pref) * 1.2;
        // X proximity to already placed connected groups.
        let flowScore = 0;
        for (const nb of neighbors.get(group.columnId) ?? []) {
          const p = placedByColumn.get(nb.id);
          if (!p) continue;
          flowScore += nb.w * Math.abs(slot - p.slot) * 0.35;
        }
        score += flowScore;
        // Vertical alignment with connected groups is mildly preferred.
        for (const nb of neighbors.get(group.columnId) ?? []) {
          const p = placedByColumn.get(nb.id);
          if (!p) continue;
          flowScore += nb.w * Math.abs(y - p.y) * 0.02;
        }
        score += flowScore;
        // Deterministic tie-break: lower slot then lower y.
        score += slot * 1e-4 + y * 1e-5;
        if (!best || score < best.score - 1e-9) best = { slot, y, score };
      }
    }
    if (!best) return undefined;
    const gp: GroupPlacement = {
      columnId: group.columnId,
      members: group.members,
      slot: best.slot,
      y: best.y,
      localRows: new Map(group.localRows),
      span: group.span,
      tail: false,
    };
    placed.push(gp);
    placedByColumn.set(group.columnId, gp);
    occupy(occupied, best.slot, best.y, group.span);
    maxSlot = Math.max(maxSlot, best.slot);
    reserveTails(occupied, links, placedByColumn, T, model.pitch, reservedTails);
  }
  return placed;
}

function buildGeometry(
  model: PlacementModel,
  groups: GroupPlacement[],
  T: number,
): PlacementGeometryV3 | undefined {
  const centers = new Map<string, Point>();
  const rowOf = new Map<string, number>();
  const xOf = new Map<string, number>();
  const segmentByColumn = new Map<string, ColumnSegment>();
  const segments: ColumnSegment[] = [];
  for (const gp of groups) {
    const seg: ColumnSegment = {
      id: `${gp.columnId}#v3`,
      columnId: gp.columnId,
      baseOrder: model.columns.find(c => c.id === gp.columnId)?.order ?? 0,
      members: [...gp.members],
      rows: new Map(),
      band: 0,
      structural: false,
      tail: false,
    };
    for (const k of gp.members) {
      const row = gp.y + (gp.localRows.get(k) ?? 0);
      if (row < 0 || row >= T) return undefined;
      centers.set(k, { x: gp.slot * model.pitch, y: row * model.height });
      rowOf.set(k, row);
      xOf.set(k, gp.slot);
      seg.rows.set(k, row);
    }
    segments.push(seg);
    segmentByColumn.set(gp.columnId, seg);
  }
  // Tails are centered between their pair columns; they still occupy their
  // own structural group and are never folded.
  const tailGroups = model.columns
    .map(c => ({ ...c, members: c.members.filter(k => model.tailKeys.has(k)) }))
    .filter(c => c.members.length > 0);
  let tailFallback = Math.max(-1, ...groups.map(g => g.slot)) + 1;
  for (const col of tailGroups) {
    const members = [...col.members].sort((a, b) =>
      (model.levelOf.get(a)! - model.levelOf.get(b)!)
      || naturalCompare(a, b));
    if (!members.length) continue;
    let centerX: number | undefined;
    let baseRow: number | undefined;
    for (const k of members) {
      const pair = model.tails.get(k);
      if (!pair) continue;
      const xa = centers.get(pair[0])?.x;
      const xb = centers.get(pair[1])?.x;
      const ra = rowOf.get(pair[0]);
      const rb = rowOf.get(pair[1]);
      if (xa !== undefined && xb !== undefined) centerX = (xa + xb) / 2;
      if (ra !== undefined && rb !== undefined) {
        // Keep the tail on the same side of the pair as its structural level.
        const pairLevel = model.levelOf.get(pair[0]) ?? 0;
        const tailLevel = model.levelOf.get(k) ?? pairLevel + 1;
        baseRow = tailLevel >= pairLevel ? Math.max(ra, rb) + 1 : Math.min(ra, rb) - 1;
      }
    }
    const levels = members.map(k => model.levelOf.get(k) ?? 0);
    const minLevel = Math.min(...levels);
    const maxLevel = Math.max(...levels);
    const span = maxLevel - minLevel + 1;
    if (span > T) return undefined;
    let startRow = baseRow;
    if (startRow === undefined) startRow = Math.min(minLevel, T - span);
    // Clamp into the target height while keeping the group intact.
    startRow = Math.max(0, Math.min(T - span, startRow));
    const preferredX = centerX !== undefined && Number.isFinite(centerX)
      ? centerX
      : (tailFallback++) * model.pitch + model.pitch / 2;
    // Choose a collision-free x near the pair midpoint (a midpoint can
    // coincide with an unrelated packed column slot in 2D layouts).
    const yForRow = (row: number) => row * model.height;
    // Use the actual symbol boxes (plus a small routing/label gap) instead of
    // a whole-grid-cell test. A tail centered between its pair columns is only
    // moved when the symbols would really overlap; otherwise keeping the exact
    // midpoint preserves the recognized differential-pair structure.
    const gap = 10;
    const boxOf = (key: string) => {
      const node = model.nodes.get(key);
      return { hw: (node?.w ?? 40) / 2 + gap, hh: (node?.h ?? 40) / 2 + gap };
    };
    const collides = (x: number, start: number) => {
      for (const k of members) {
        const row = start + ((model.levelOf.get(k) ?? minLevel) - minLevel);
        const y = yForRow(row);
        const a = boxOf(k);
        for (const [otherKey, p] of centers) {
          if (otherKey === k) continue;
          const b = boxOf(otherKey);
          if (Math.abs(p.x - x) < a.hw + b.hw && Math.abs(p.y - y) < a.hh + b.hh) {
            return true;
          }
        }
      }
      return false;
    };
    let x = preferredX;
    if (collides(x, startRow)) {
      let found = false;
      for (let step = 1; step <= 8 && !found; step++) {
        for (const sign of [-1, 1]) {
          const candidate = preferredX + sign * step * model.pitch * 0.5;
          if (candidate >= 0 && !collides(candidate, startRow)) {
            x = candidate; found = true; break;
          }
        }
      }
      if (!found) x = (tailFallback++) * model.pitch + model.pitch / 2;
    }
    const mixed = groups.some(g => g.columnId === col.id);
    const seg: ColumnSegment = {
      id: `${col.id}#v3${mixed ? "-tail" : ""}`,
      columnId: col.id,
      baseOrder: col.order,
      members: [...members],
      rows: new Map(),
      band: 0,
      structural: false,
      tail: true,
    };
    for (const k of members) {
      const row = startRow + ((model.levelOf.get(k) ?? minLevel) - minLevel);
      if (row < 0 || row >= T) return undefined;
      centers.set(k, { x, y: row * model.height });
      rowOf.set(k, row);
      xOf.set(k, x / model.pitch);
      seg.rows.set(k, row);
    }
    segments.push(seg);
    segmentByColumn.set(col.id, seg);
  }
  if (centers.size !== model.keys.length) return undefined;
  const orientations: Record<string, DeviceOrientationLike> = {};
  for (const [k, o] of Object.entries(model.orientationBase)) orientations[k] = { ...o };
  const flip = (key: string, right: boolean) => {
    const existing = orientations[key];
    if (right) orientations[key] = { rot: existing?.rot ?? 0, flip: "h" };
    else if (existing && existing.rot) orientations[key] = { rot: existing.rot, flip: "none" };
    else delete orientations[key];
  };
  for (const m of model.structures) {
    if (m.kind !== "current-mirror" && m.kind !== "cascode-mirror"
      && m.kind !== "shared-bias" && m.kind !== "cross-coupled") continue;
    const xs = m.devices.map(k => centers.get(k)?.x).filter((x): x is number => x !== undefined);
    if (xs.length < 2) continue;
    const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
    for (const k of m.devices) {
      const x = centers.get(k)?.x;
      if (x !== undefined) flip(k, x < mid);
    }
  }
  for (const m of model.structures) {
    if (m.kind !== "differential-pair") continue;
    const [a, b] = m.devices;
    const xa = centers.get(a)?.x, xb = centers.get(b)?.x;
    if (xa === undefined || xb === undefined || xa === xb) continue;
    const reverse = xa > xb;
    flip(a, reverse);
    flip(b, !reverse);
  }
  const rowsSeen = new Set([...rowOf.values()]);
  return {
    centers,
    orientations,
    pitch: model.pitch,
    height: model.height,
    rows: rowsSeen.size,
    targetRows: T,
    segments,
    rowOf,
    xOf,
    split: false,
    groups: groups.map(g => ({ ...g, localRows: new Map(g.localRows) })),
  };
}

/** Translate a geometry horizontally/vertically and rebuild its public maps. */
function translateGeometry(g: PlacementGeometryV3, dx: number, dy: number): PlacementGeometryV3 {
  const centers = new Map<string, Point>();
  for (const [k, p] of g.centers) centers.set(k, { x: p.x + dx, y: p.y + dy });
  return { ...g, centers, xOf: new Map([...g.xOf.entries()].map(([k, x]) => [k, x + dx / g.pitch])) };
}

function packSignature(g: PlacementGeometryV3): string {
  return normalizedGeometrySignatureV3(g);
}

/** Normalized geometry signature: ignores translation and empty margins. */
export function normalizedGeometrySignatureV3(g: PlacementGeometry): string {
  const entries = [...g.centers.entries()].sort((a, b) => naturalCompare(a[0], b[0]));
  if (!entries.length) return "{}";
  const minX = Math.min(...entries.map(([, p]) => p.x));
  const minY = Math.min(...entries.map(([, p]) => p.y));
  const orients = Object.entries(g.orientations).sort((a, b) => naturalCompare(a[0], b[0]));
  return JSON.stringify({
    c: entries.map(([k, p]) => [k, Math.round(p.x - minX), Math.round(p.y - minY)]),
    o: orients.map(([k, o]) => [k, o.rot ?? 0, o.flip ?? "none"]),
  });
}

/** Deterministic local refinement: move whole groups to free (slot, y) when
 *  it lowers the documented placement cost. Budget is iteration-based. */
function refineGeometry(
  model: PlacementModel,
  geometry: PlacementGeometryV3,
  shape: LayoutShape,
  budget: number,
): PlacementGeometryV3 {
  let current = geometry;
  const beforeBreakdown = computePlacementCost(model, current, shape);
  const beforeCost = beforeBreakdown.total;
  let currentBreakdown = beforeBreakdown;
  let currentCost = beforeCost;
  let used = 0;
  let acceptedMoves = 0;
  let swapMoves = 0;
  const links = tailLinks(model);
  const maxSlot = Math.max(0, ...current.groups.map(g => g.slot));
  for (let pass = 0; pass < 2 && used < budget; pass++) {
    let improved = false;
    // 1) Move one whole group to any free (slot, y) interval.
    for (let gi = 0; gi < current.groups.length && used < budget; gi++) {
      const group = current.groups[gi];
      const others = current.groups.filter((_, i) => i !== gi);
      const occupied = new Map<number, Array<{ y0: number; y1: number }>>();
      for (const g of others) occupy(occupied, g.slot, g.y, g.span);
      reserveTails(
        occupied,
        links,
        new Map(others.map(g => [g.columnId, g])),
        current.targetRows,
        model.pitch,
        new Set<string>(),
      );
      const T = current.targetRows;
      const candidates: Array<{ slot: number; y: number }> = [];
      for (let slot = 0; slot <= maxSlot + 1; slot++) {
        for (let y = 0; y <= T - group.span; y++) {
          if (intervalsFree(occupied, slot, y, group.span)) candidates.push({ slot, y });
        }
      }
      // Deterministic candidate order: current first, then by distance.
      candidates.sort((a, b) =>
        Math.abs(a.slot - group.slot) + Math.abs(a.y - group.y)
        - (Math.abs(b.slot - group.slot) + Math.abs(b.y - group.y))
        || a.slot - b.slot || a.y - b.y);
      let best: PlacementGeometryV3 | undefined;
      let bestBreakdown: ReturnType<typeof computePlacementCost> | undefined;
      let bestCost = currentCost;
      for (const cand of candidates) {
        if (used >= budget) break;
        if (cand.slot === group.slot && cand.y === group.y) continue;
        used++;
        const nextGroups = current.groups.map((g, i) => i === gi
          ? { ...g, slot: cand.slot, y: cand.y } : g);
        if (tailConflicts(model, nextGroups, T)) continue;
        const next = buildGeometry(model, nextGroups, T);
        if (!next || !structureGeometryOk(model, next)) continue;
        const cost = computePlacementCost(model, next, shape);
        if (cost.total < bestCost - 1e-9) {
          bestCost = cost.total;
          bestBreakdown = cost;
          best = next;
        }
      }
      if (best && bestBreakdown) {
        current = best;
        currentCost = bestCost;
        currentBreakdown = bestBreakdown;
        acceptedMoves++;
        improved = true;
      }
    }
    // 2) Swap the X columns of two whole groups (adjacent column swap).
    const swapPairs: Array<[number, number]> = [];
    for (let i = 0; i < current.groups.length; i++) {
      for (let j = i + 1; j < current.groups.length; j++) {
        const a = current.groups[i], b = current.groups[j];
        if (Math.abs(a.slot - b.slot) !== 1) continue;
        swapPairs.push([i, j]);
      }
    }
    swapPairs.sort((x, y) => {
      const a = current.groups[x[0]], b = current.groups[x[1]];
      const c = current.groups[y[0]], d = current.groups[y[1]];
      const da = Math.abs(a.slot - b.slot), dc = Math.abs(c.slot - d.slot);
      return da - dc || x[0] - y[0] || x[1] - y[1];
    });
    for (const [i, j] of swapPairs) {
      if (used >= budget) break;
      const a = current.groups[i], b = current.groups[j];
      const others = current.groups.filter((_, k) => k !== i && k !== j);
      const occupied = new Map<number, Array<{ y0: number; y1: number }>>();
      for (const g of others) occupy(occupied, g.slot, g.y, g.span);
      reserveTails(
        occupied,
        links,
        new Map(others.map(g => [g.columnId, g])),
        current.targetRows,
        model.pitch,
        new Set<string>(),
      );
      if (!intervalsFree(occupied, b.slot, a.y, a.span)) continue;
      if (!intervalsFree(occupied, a.slot, b.y, b.span)) continue;
      // The two swapped groups must also not collide with each other when
      // their new columns happen to coincide with the other's old column.
      if (b.slot === a.slot && a.y < b.y + b.span && b.y < a.y + a.span) continue;
      used++;
      const nextGroups = current.groups.map((g, k) => k === i
        ? { ...g, slot: b.slot } : k === j ? { ...g, slot: a.slot } : g);
      if (tailConflicts(model, nextGroups, current.targetRows)) continue;
      const next = buildGeometry(model, nextGroups, current.targetRows);
      if (!next || !structureGeometryOk(model, next)) continue;
      const cost = computePlacementCost(model, next, shape);
      if (cost.total < currentCost - 1e-9) {
        current = next;
        currentCost = cost.total;
        currentBreakdown = cost;
        acceptedMoves++;
        swapMoves++;
        improved = true;
      }
    }
    // 3) Swap two adjacent occupied columns as a whole (important when a
    // column holds several stacked groups, so a single-group swap is blocked).
    const occupiedSlots = [...new Set(current.groups.map(g => g.slot))].sort((a, b) => a - b);
    for (let si = 0; si + 1 < occupiedSlots.length && used < budget; si++) {
      const left = occupiedSlots[si], right = occupiedSlots[si + 1];
      if (right - left !== 1) continue;
      const leftGroups = current.groups.filter(g => g.slot === left);
      const rightGroups = current.groups.filter(g => g.slot === right);
      if (leftGroups.length <= 1 && rightGroups.length <= 1) continue;
      const others = current.groups.filter(g => g.slot !== left && g.slot !== right);
      const occupied = new Map<number, Array<{ y0: number; y1: number }>>();
      for (const g of others) occupy(occupied, g.slot, g.y, g.span);
      reserveTails(
        occupied,
        links,
        new Map(others.map(g => [g.columnId, g])),
        current.targetRows,
        model.pitch,
        new Set<string>(),
      );
      // Column-local groups keep their relative rows, so they cannot collide
      // with each other after the swap; they only need to stay clear of
      // other columns/tail reservations.
      const fits = [...leftGroups, ...rightGroups].every(g => {
        const target = g.slot === left ? right : left;
        return intervalsFree(occupied, target, g.y, g.span);
      });
      if (!fits) continue;
      used++;
      const nextGroups = current.groups.map(g => g.slot === left
        ? { ...g, slot: right } : g.slot === right ? { ...g, slot: left } : g);
      if (tailConflicts(model, nextGroups, current.targetRows)) continue;
      const next = buildGeometry(model, nextGroups, current.targetRows);
      if (!next || !structureGeometryOk(model, next)) continue;
      const cost = computePlacementCost(model, next, shape);
      if (cost.total < currentCost - 1e-9) {
        current = next;
        currentCost = cost.total;
        currentBreakdown = cost;
        acceptedMoves++;
        swapMoves++;
        improved = true;
      }
    }
    if (!improved) break;
  }
  return {
    ...current,
    refinement: {
      beforeCost,
      afterCost: currentCost,
      beforeWireLength: beforeBreakdown.wireLength,
      afterWireLength: currentBreakdown.wireLength,
      beforeCrossings: beforeBreakdown.crossings,
      afterCrossings: currentBreakdown.crossings,
      acceptedMoves,
      triedMoves: used,
      swapMoves,
    },
  };
}

/** Solve a v3 geometry for a target height. No modulo folding is used. */
export function solvePlacementGeometryV3(
  model: PlacementModel,
  targetRows: number | undefined,
  shape: LayoutShape = "analog",
  alternatives?: PlacementGeometryV3[],
): PlacementGeometryV3 | undefined {
  const T = targetRows ?? model.naturalRows;
  if (!Number.isFinite(T) || T < 1 || T < model.structuralMinRows) return undefined;
  const groups = buildGroups(model);
  if (!groups.length) return undefined;
  const nonTail = groups.filter(g => !g.tail);
  const byOrder = [...nonTail].sort((a, b) => a.order - b.order || naturalCompare(a.id, b.id));
  const orders: ColumnGroup[][] = [
    byOrder,
    [...byOrder].reverse(),
    [...byOrder].sort((a, b) =>
      b.degree - a.degree || b.span - a.span || a.order - b.order || naturalCompare(a.id, b.id)),
    [...byOrder].sort((a, b) =>
      b.span - a.span || b.degree - a.degree || a.order - b.order || naturalCompare(a.id, b.id)),
  ];
  // Signal-path order: directed flows first.
  const directedOrder = [...byOrder].sort((a, b) => {
    const da = model.flows.filter(f => f.directed && f.a === a.columnId).reduce((s, f) => s + f.weight, 0);
    const db = model.flows.filter(f => f.directed && f.a === b.columnId).reduce((s, f) => s + f.weight, 0);
    return db - da || a.order - b.order || naturalCompare(a.id, b.id);
  });
  orders.push(directedOrder);

  const seen = new Set<string>();
  let best: PlacementGeometryV3 | undefined;
  let bestCost = Infinity;
  const runners: { geometry: PlacementGeometryV3; cost: number }[] = [];
  for (const order of orders) {
    const placed = packOrder(model, T, order);
    if (!placed) continue;
    const geometry = buildGeometry(model, placed, T);
    if (!geometry || !structureGeometryOk(model, geometry)) continue;
    const sig = packSignature(geometry);
    if (seen.has(sig)) continue;
    seen.add(sig);
    const cost = computePlacementCost(model, geometry, shape).total;
    if (alternatives) runners.push({ geometry, cost });
    if (!best || cost < bestCost - 1e-9
      || (Math.abs(cost - bestCost) <= 1e-9 && normalizedGeometrySignatureV3(geometry) < normalizedGeometrySignatureV3(best))) {
      best = geometry;
      bestCost = cost;
    }
  }
  if (!best) return undefined;
  // Deterministic refinement bounded by group count, never wall-clock time.
  const budget = Math.max(32, Math.min(240, best.groups.length * 18));
  const second = runners.sort((a, b) => a.cost - b.cost).find(r => r.geometry !== best);
  if (second && alternatives) alternatives.push(refineGeometry(model, second.geometry, shape, budget));
  best = refineGeometry(model, best, shape, budget);
  return best;
}

/** Candidate target heights for v3. Unlike v2 this is not capped at
 *  naturalRows: additional rows are valid search targets when useful. */
export function candidateTargetRowsV3(
  model: PlacementModel,
  shape: LayoutShape,
  maxRows: number | undefined,
  measuredControlRows?: number,
): { targets: number[]; baselineRows: number; binding: boolean; infeasible?: string; searchMax: number } {
  const baselineRows = model.naturalRows;
  // A limit is inactive only when the measured control scene already fits.
  // The model's natural row target can be lower than the assembled scene's
  // measured rows (e.g. p26 natural=3 but control=6); between those values the
  // strict/soft limit is still active and must search below the limit.
  const inactiveBaseline = measuredControlRows ?? baselineRows;
  const minRows = Math.max(1, model.structuralMinRows);
  const keyCount = Math.max(1, model.keys.length);
  const feasibleMax = Math.max(minRows, Math.min(keyCount, Math.max(baselineRows + 4, 7)));
  if (maxRows === undefined) {
    let upper: number;
    if (shape === "wide") upper = Math.max(minRows, Math.min(baselineRows, feasibleMax));
    else if (shape === "compact") upper = feasibleMax;
    else upper = Math.min(feasibleMax, Math.max(baselineRows + 2, 7));
    const set = new Set<number>();
    const lower = shape === "wide" ? minRows : Math.max(minRows, Math.min(baselineRows, minRows));
    for (let t = lower; t <= upper; t++) set.add(t);
    // Ensure the natural height is always present as the control.
    if (baselineRows >= minRows && baselineRows <= upper) set.add(baselineRows);
    return {
      targets: [...set].sort((a, b) => a - b),
      baselineRows,
      binding: false,
      searchMax: upper,
    };
  }
  if (maxRows >= inactiveBaseline && maxRows >= minRows) {
    // Inactive limit: caller returns the control scene unchanged. Still list
    // the control target so diagnostics are deterministic.
    return { targets: [baselineRows], baselineRows, binding: false, searchMax: baselineRows };
  }
  if (maxRows < model.structuralMinRows || maxRows < 1) {
    return {
      targets: [baselineRows],
      baselineRows,
      binding: true,
      infeasible: `Mandatory structural depth ${model.structuralMinRows} exceeds limit ${maxRows}.`,
      searchMax: maxRows,
    };
  }
  const set = new Set<number>();
  set.add(baselineRows); // Soft may keep the baseline; Strict filters it.
  // Strict/Soft search every admissible height down to structural minimum
  // plus one clearly smaller option. No artificial N/N-1-only cap.
  for (let t = minRows; t <= maxRows; t++) set.add(t);
  const half = Math.max(minRows, Math.ceil(maxRows / 2));
  set.add(half);
  return {
    targets: [...set].sort((a, b) => a - b),
    baselineRows,
    binding: true,
    searchMax: maxRows,
  };
}
