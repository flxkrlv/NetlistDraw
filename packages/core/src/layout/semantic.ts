import type { AnalogDevice } from "../model/types";
import { pinForTerminal, templateForDevice, type SymbolTable } from "../symbols/templates";
import { blockPorts, blockSize, deviceKey, ioNetList, powerDevices, transformPin, type AnalogLayoutOptions,
  type InteractiveLayoutResult, type Point } from "./engine";
import { indexBy, recognizeAnalogStructures, transistor } from "./topology";
import { placeBranches } from "./placement";
import { TreeRouter, type Access, type Tree } from "./treeRouter";
import {
  hintedRailKind,
  resolveElectricalHints,
  validateVerticalPlacement,
  operatingPointStatus,
  type LayoutDiagnostics,
} from "./electrical";

const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

type Box = [number, number, number, number];
const snap = (n: number) => 10 * Math.round(n / 10);

/** Place on conduction axes, not symbol bounding-box centers. Horizontal
 * reflection changes the latter but must never jog a continuous branch. */
export function semanticLayout(devices: AnalogDevice[], names: Map<number, string>, table: SymbolTable,
  opts: AnalogLayoutOptions): InteractiveLayoutResult | undefined {
  validateVerticalPlacement(opts.verticalPlacement);
  const blocks = opts.blocks ?? [];
  if ((!devices.length && !blocks.length) || opts.blockPins?.length || opts.excludeKeys?.size
    || (opts.direction && opts.direction !== "DOWN") || devices.some(d => d.terminals.length < 2)) return;
  if ([opts.nodeNode, opts.betweenLayers].some(gap => gap !== undefined &&
    (!Number.isFinite(gap) || gap > 5000))) return;
  const electrical = resolveElectricalHints(opts.electricalHints, devices, names);
  const structures = recognizeAnalogStructures(devices, names, opts);
  if (!blocks.length && opts.engine !== "semantic" && opts.rails !== "distributed" && !devices.some(transistor)
    && !opts.verticalPlacement?.maxRows && !electrical.active) return;
  const startedAt = clock();
  const placed = placeBranches(devices, names, structures, opts, electrical);
  const { centers, orientations, pitch, stats } = placed;
  const positions: Record<string, Point> = {};
  const sizes: InteractiveLayoutResult["sizes"] = {};
  const accesses = new Map<number, Access[]>();
  const boxes: Box[] = [];
  const clear = ([l, t, r, b]: Box) => boxes.every(([x, y, u, v]) => l > u || r < x || t > v || b < y);
  const add = (net: number, p: Access) => {
    const list = accesses.get(net) ?? [];
    list.push(p);
    accesses.set(net, list);
  };
  for (const d of devices) {
    const key = deviceKey(d), template = templateForDevice(table, d);
    if (!template) return;
    const { x, y } = centers.get(key)!;
    const o = orientations[key], right = o?.flip === "h";
    const { width: w, height: h } = template;
    const axis = template.pins.find(p => p.position === "top");
    if (!axis) return;
    const origin = { x: x - transformPin(axis, w, h, o).dx, y: y - h / 2 };
    positions[key] = origin;
    sizes[key] = { w, h };
    const active = !!transistor(d);
    const body: Box = [x - (active ? right ? 10 : 30 : 20), y - 20, x + (active ? right ? 30 : 10 : 20), y + 20];
    if (!clear(body)) return;
    boxes.push(body);
    // Reserve room beside the channel, beyond the local body tie.
    boxes.push(right ? [x - 80, y - 20, x - 30, y + 20] : [x + 30, y - 20, x + 80, y + 20]);
    for (const t of d.terminals) {
      if (t.netId < 0) continue;
      if (
        t.name.toUpperCase() === "B" &&
        opts.hiddenMosBulkTerminals?.has(`${key}\u0000B`)
      ) continue;
      const local = pinForTerminal(d, t.name, template);
      if (!local) return;
      const { dx, dy } = transformPin(local, w, h, o);
      const pin = { x: origin.x + dx, y: origin.y + dy };
      const end = pin.x === x
        ? { x, y: y + Math.sign(pin.y - y) * 30 }
        : { x: x + Math.sign(pin.x - x) * (local.position === "left" ? 40 : 20), y };
      if (end.x !== pin.x && end.y !== pin.y) return;
      add(t.netId, { key, terminal: t.name, pin, end });
    }
  }
  // Keep the transistor branches intact. Put the hierarchy overview on a
  // separate shelf and route its ports in the same trees as device terminals.
  const blockX = boxes.length ? Math.max(...boxes.map(b => b[2])) + 160 : 0;
  const columns = Math.ceil(Math.sqrt(blocks.length));
  const columnWidth = Math.max(0, ...blocks.map(b => blockSize(b).w)) + 160;
  let blockY = boxes.length ? Math.min(...boxes.map(b => b[1])) : 0;
  let rowHeight = 0;
  for (const [i, block] of blocks.entries()) {
    const column = i % columns;
    if (i && column === 0) {
      blockY += rowHeight + 120;
      rowHeight = 0;
    }
    const x = snap(blockX + column * columnWidth), y = snap(blockY);
    const size = blockSize(block);
    const key = `blk:${block.regionId}`;
    positions[key] = { x, y };
    sizes[key] = size;
    centers.set(key, { x: snap(x + size.w / 2), y: snap(y + size.h / 2) });
    rowHeight = Math.max(rowHeight, size.h);
    boxes.push([x, y, x + size.w, y + size.h]);
    for (const port of blockPorts(block)) {
      if (port.netId < 0) continue;
      const sign = port.side === "WEST" ? -1 : 1;
      const pin = { x: x + port.x, y: y + port.y };
      const via = { x: snap(pin.x + sign * 20), y: pin.y };
      const end = { x: via.x, y: snap(pin.y) };
      add(port.netId, { key, terminal: port.pid, pin, via, end });
    }
  }
  const ys = [...centers.values()].map(p => p.y);
  const top = Math.min(...ys), bottom = Math.max(...ys);
  const powers: AnalogDevice[] = [];
  const powerKinds: Record<string, "vcc" | "gnd"> = {};
  const trees: Tree[] = [];
  for (const supply of powerDevices(devices, names, opts, electrical)) {
    const net = supply.terminals[0].netId;
    const pins = accesses.get(net);
    if (!pins?.length) continue;
    const low = hintedRailKind(names.get(net)!, net, opts, electrical) === "gnd";
    const sign = low ? 1 : -1;
    // Split only supply nets, never a shared gate or a feedback path.
    // A row of neighboring taps remains a bus, even in distributed mode.
    const rows = indexBy(pins, p => centers.get(p.key)!.y);
    const xs = pins.map(p => centers.get(p.key)!.x);
    const dense = devices.length >= 12 && (rows.size > 1 || Math.max(...xs) - Math.min(...xs) > pitch * 5);
    const split = opts.rails === "distributed" || (opts.rails !== "continuous" && dense);
    const groups: Access[][] = [];
    for (const row of split ? rows.values() : [pins]) {
      row.sort((a, b) => centers.get(a.key)!.x - centers.get(b.key)!.x);
      let group: Access[] = [];
      for (const p of row) {
        const x = centers.get(p.key)!.x;
        if (split && group.length && (x - centers.get(group.at(-1)!.key)!.x > pitch * 1.5
          || x - centers.get(group[0].key)!.x > pitch * 3)) {
          groups.push(group);
          group = [];
        }
        group.push(p);
      }
      groups.push(group);
    }
    for (const [i, group] of groups.entries()) {
      const key = deviceKey(supply) + (i ? `:${i}` : "");
      const first = centers.get(group[0].key)!, last = centers.get(group.at(-1)!.key)!;
      const mid = snap((first.x + last.x) / 2);
      const y = (split ? first.y : low ? bottom : top) + sign * 50;
      let x = mid;
      const footprint = (): Box => [x - 20, y + (low ? 0 : -60), x + 20, y + (low ? 50 : 0)];
      // Keep a foreign terminal escape from sitting directly against the
      // rail symbol: with the symbol body boxed, a single blocked track
      // between them can enclose the rail pin (seen on bipolar supplies).
      const pinClear = (): boolean => {
        const zone: Box = low
          ? [x - 25, y - 30, x + 25, y + 60]
          : [x - 25, y - 60, x + 25, y + 30];
        for (const [otherNet, list] of accesses) {
          if (otherNet === net) continue;
          for (const p of list) {
            for (const pt of [p.pin, p.via, p.end]) {
              if (!pt) continue;
              if (pt.x >= zone[0] && pt.x <= zone[2] && pt.y >= zone[1] && pt.y <= zone[3]) return false;
            }
          }
        }
        return true;
      };
      for (let j = 1; !clear(footprint()) || !pinClear(); j++) x = mid + (j % 2 ? -1 : 1) * Math.ceil(j / 2) * 30;
      boxes.push(footprint());
      positions[key] = { x: x - 10, y: y + (low ? 25 : -40) };
      sizes[key] = { w: 20, h: 30 };
      powers.push({ ...supply, id: key, instanceName: key });
      powerKinds[key] = low ? "gnd" : "vcc";
      trees.push({ net, railY: y, pins: [{ key, terminal: "PLUS", pin: { x, y: y + sign * 10 }, end: { x, y } }, ...group] });
    }
    accesses.delete(net);
  }
  // Place boundary flags near their actual terminal. Reflect the symbol
  // and its anchor together; pin Y is always the point of attachment.
  const ios = ioNetList(devices, names, opts);
  const control = (id: number) => accesses.get(id)?.some(p => p.terminal === "G" || p.terminal === "B");
  const coversExistingAccess = (rect: Box) => {
    for (const list of accesses.values()) for (const a of list) {
      for (const pt of [a.pin, a.via, a.end]) {
        if (pt && pt.x >= rect[0] && pt.x <= rect[2] && pt.y >= rect[1] && pt.y <= rect[3]) return true;
      }
    }
    return false;
  };
  const pointInBoxes = (x: number, y: number) =>
    boxes.some(([l, t, r, b]) => x >= l && x <= r && y >= t && y <= b);
  for (const io of ios.sort((a, b) => Number(control(b.netId)) - Number(control(a.netId)))) {
    const pins = accesses.get(io.netId);
    if (!pins?.length) continue;
    const key = `io:${io.netId}`;
    const p = pins.find(a => a.terminal === "D" || a.terminal === "C") ?? pins[0];
    const center = centers.get(p.key)!;
    let placed = false;
    for (let j = 0; !placed; j++) {
      const side = Math.sign(p.end.x - center.x) || 1;
      const sign = j % 2 ? -side : side;
      const y = p.end.y + Math.sign(p.end.y - center.y) * 30
        + (j < 2 ? 0 : (j % 4 < 2 ? -1 : 1) * Math.ceil((j - 1) / 4) * 40);
      const x = center.x + sign * 70;
      const rect: Box = [x - 20, y - 30, x + 20, y + 10];
      if (!clear(rect)) continue;
      // Keep the flag and its escape cell off existing terminal escapes and
      // symbol bodies (a wide hierarchy port can otherwise trap the pin).
      if (coversExistingAccess(rect)) continue;
      if (pointInBoxes(x - sign * 30, y)) continue;
      boxes.push(rect);
      positions[key] = { x: x - 15, y: y - 10 };
      sizes[key] = { w: 30, h: 20 };
      if (sign > 0) orientations[key] = { rot: 0, flip: "h" };
      add(io.netId, { key, terminal: "Y", pin: { x: x - sign * 15, y }, end: { x: x - sign * 20, y } });
      placed = true;
    }
  }
  for (const [net, pins] of accesses) trees.push({ net, pins });
  const min = { x: Math.min(...boxes.map(b => b[0])) - 100, y: Math.min(...boxes.map(b => b[1])) - 100 };
  const max = { x: Math.max(...boxes.map(b => b[2])) + 100, y: Math.max(...boxes.map(b => b[3])) + 100 };
  if ((max.x - min.x) * (max.y - min.y) > 1e8) return;
  const placementMs = clock() - startedAt;
  const route = (step: number, railsFirst: boolean) => {
    const router = new TreeRouter(min, max, step);
    for (const box of boxes) router.box(...box);
    return router.route(trees, railsFirst);
  };
  const routeStartedAt = clock();
  const wires = route(10, false) ?? route(10, true) ?? route(5, true) ?? route(5, false);
  const routingMs = clock() - routeStartedAt;
  if (!wires) return;
  const strictFailure = stats.requestedRows !== undefined && stats.rowLimitMode === "strict" && !stats.rowLimitSatisfied;
  const warnings = [...electrical.warnings];
  if (strictFailure) warnings.push(`Strict row limit ${stats.requestedRows} could not be satisfied (actual ${stats.actualRows}).`);
  const diagnostics: LayoutDiagnostics = {
    strategy: electrical.active ? "Semantic + OP" : "Semantic",
    operatingPoint: operatingPointStatus(opts.electricalHints, electrical),
    backend: "semantic",
    mappedNets: electrical.mappedNets,
    totalNets: electrical.totalNets,
    usableHints: electrical.usableHints,
    ignoredHints: electrical.ignoredHints,
    ignored: electrical.ignored,
    influence: electrical.active ? electrical.influence : undefined,
    requestedRows: stats.requestedRows,
    actualRows: stats.actualRows,
    rowLimitMode: stats.rowLimitMode,
    rowLimitSatisfied: stats.rowLimitSatisfied,
    rowLimitApplied: stats.rowLimitApplied,
    rowViolations: stats.rowViolations,
    opOrientations: stats.opOrientations,
    opOrderingRelations: stats.opOrderingRelations,
    semanticGroups: stats.semanticGroups,
    semanticGroupsPreserved: stats.semanticGroupsPreserved,
    placementMs,
    routingMs,
    warnings,
    confidenceWarnings: electrical.confidenceWarnings,
    ...(strictFailure ? { strictFailure: true } : {}),
  };
  const offset = (p: Point) => ({ x: p.x - min.x, y: p.y - min.y });
  for (const [key, p] of Object.entries(positions)) positions[key] = offset(p);
  for (const wire of wires.values()) {
    wire.polylines = wire.polylines.map(line => line.map(offset));
    wire.junctions = wire.junctions.map(offset);
    for (const edge of wire.edges ?? []) edge.polylines = edge.polylines.map(line => line.map(offset));
  }
  return { positions, sizes, orientations, wires, powers, powerKinds, structures, engine: "semantic",
    bbox: offsetToSize(min, max), usedFallback: false, diagnostics };
}

function offsetToSize(min: Point, max: Point) {
  return { width: max.x - min.x, height: max.y - min.y };
}
