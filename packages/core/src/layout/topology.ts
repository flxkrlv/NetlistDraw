import type { AnalogDevice } from "../model/types";
import { mosType } from "../symbols/templates";

/** A match is evidence for placement, never a replacement electrical device.
 * Mirror: reference, outputs. Pair: inputs, optional tail. Stack: top, bottom.
 * Active load: inputs followed by the two loads in corresponding order. */
export interface AnalogStructure {
  kind: "diode-connected" | "current-mirror" | "differential-pair" | "active-load"
    | "cascode" | "cascode-mirror" | "gain-stage" | "inverter" | "cross-coupled" | "shared-bias";
  devices: string[];
  net: number;
}

export interface RailNames { vdd?: string; gnd?: string }

/** Classify supplies without coalescing any two net IDs (including VSS and 0). */
export function railKind(name: string, opts: RailNames = {}) {
  if (name === opts.vdd) return "vcc";
  if (name === opts.gnd) return "gnd";
  // Share the base naming families with supply analysis so named domain rails
  // (AVDD/DVDD/AGND/DGND/VSSA/VSSD...) are recognized as rails instead of
  // floating common-source nodes. Suffixed names like VCC_1/GND_1 stay
  // hint-driven: OP guidance turns them into supply symbols when confirmed.
  if (/^(?:vdd|vcc|avdd|dvdd|pvdd|vddio|vpos|vplus)$/i.test(name)) return "vcc";
  if (/^(?:0|gnd|ground|agnd|dgnd|gnda|gndd|gndio|iognd|vss|vssa|vssd|avss|dvss|vee|avee|dvee|vneg|vminus|neg|vnn)$/i.test(name)) return "gnd";
  return undefined;
}

export function indexBy<T, K>(list: T[], key: (t: T) => K) {
  const map = new Map<K, T[]>();
  for (const t of list) {
    const k = key(t);
    const group = map.get(k);
    if (group) group.push(t);
    else map.set(k, [t]);
  }
  return map;
}

export function transistor(d: AnalogDevice) {
  const family = mosType(d) ?? d.kind;
  const bipolar = family === "bjt_npn" || family === "bjt_pnp";
  if (!bipolar && d.kind !== "mos") return;
  const high = family === "pmos" || family === "bjt_pnp";
  const pin = (name: string) => d.terminals.find(t => t.name === name)?.netId ?? -1;
  const source = pin(bipolar ? "E" : "S");
  const drain = pin(bipolar ? "C" : "D");
  const gate = pin(bipolar ? "B" : "G");
  if (Math.min(source, drain, gate) < 0) return;
  return {
    key: d.instanceName ?? d.id, family, source, drain, gate, high,
    top: high ? source : drain, bottom: high ? drain : source,
    diode: gate === drain && drain !== source,
  };
}

export function recognizeAnalogStructures(
  devices: AnalogDevice[], names: Map<number, string>, opts: RailNames = {},
): AnalogStructure[] {
  const ts = devices.flatMap(d => transistor(d) ?? []).sort((a, b) => a.key.localeCompare(b.key, "en"));
  const rail = (id: number) => railKind(names.get(id) ?? "", opts);
  const matches: AnalogStructure[] = [];
  const add = (kind: AnalogStructure["kind"], net: number, ...members: typeof ts) =>
    matches.push({ kind, net, devices: members.map(t => t.key) });
  const drains = indexBy(ts, t => t.drain);
  const sources = indexBy(ts, t => `${t.family}:${t.source}`);
  for (const t of ts) if (t.diode) add("diode-connected", t.gate, t);

  for (const group of indexBy(ts, t => `${t.family}:${t.gate}:${t.source}`).values()) {
    if (group.length < 2 || rail(group[0].gate)) continue;
    const ref = group.find(t => t.diode);
    const outputs = group.filter(t => !t.diode && t.drain !== t.source);
    if (ref && outputs.length) add("current-mirror", ref.gate, ref, ...outputs);
    else if (outputs.length > 1) add("shared-bias", group[0].gate, ...outputs);
  }

  for (const pair of sources.values()) {
    if (pair.length !== 2) continue;
    const [a, b] = pair;
    if (a.drain === b.drain || a.gate === b.gate || a.diode || b.diode) continue;
    if (a.gate === b.drain && b.gate === a.drain) {
      add("cross-coupled", a.source, a, b);
      continue;
    }
    if (rail(a.source) || a.gate === b.drain || b.gate === a.drain) continue;
    const tail = (drains.get(a.source) ?? []).filter(t => t.high === a.high);
    const sink = devices.some(d => (d.kind === "current_source" || d.kind === "resistor")
      && d.terminals.some(p => p.netId === a.source));
    // A floating common node alone is weak evidence (e.g. two reset switches).
    if (!tail.length && !sink && !/tail|^i(ss|bias)$/i.test(names.get(a.source) ?? "")) continue;
    const opposite = (id: number) => drains.get(id)?.find(t => t.high !== a.high);
    const l = opposite(a.drain), r = opposite(b.drain);
    const mirror = l && r && l.gate === r.gate && l.source === r.source;
    const swap = mirror && r.diode && !l.diode;
    add("differential-pair", a.source, ...(swap ? [b, a] : [a, b]), ...(tail.length === 1 ? tail : []));
    if (mirror) add("active-load", l.gate, ...(swap ? [b, a, r, l] : [a, b, l, r]));
  }

  const tops = indexBy(ts, t => t.top);
  // Common-source / common-emitter stage with a rail-connected load.
  // Keep the stack in top-to-bottom order even for high-side devices.
  for (const load of devices) {
    if (load.kind !== "resistor" || load.terminals.length !== 2) continue;
    const [a, b] = load.terminals.map(t => t.netId);
    const output = rail(a) ? b : a;
    const supply = rail(a) ?? rail(b);
    const branch = drains.get(output);
    if (!supply || rail(output) || branch?.length !== 1) continue;
    const t = branch[0];
    if (t.diode || rail(t.gate) || t.high !== (supply === "gnd")) continue;
    const key = load.instanceName ?? load.id;
    matches.push({ kind: "gain-stage", net: output, devices: t.high ? [t.key, key] : [key, t.key] });
  }
  const stacked = new Map<string, typeof ts[number]>();
  for (const upper of ts) {
    if (rail(upper.bottom)) continue;
    const below = tops.get(upper.bottom) ?? [];
    if (below.length !== 1) continue;
    const lower = below[0];
    if (upper === lower || upper.top === lower.bottom) continue;
    if (upper.high && !lower.high) {
      add(upper.gate === lower.gate ? "inverter" : "gain-stage", upper.bottom, upper, lower);
    } else if (upper.family === lower.family && upper.gate !== lower.gate
        && (sources.get(`${upper.family}:${upper.bottom}`)?.length ?? 0) === 1) {
      add("cascode", upper.bottom, upper, lower);
      if (upper.high) stacked.set(upper.key, lower);
      else stacked.set(lower.key, upper);
    }
  }
  // The upper pair of a cascoded NMOS mirror does not share a source.
  // Follow each lower branch before testing its common control net.
  for (const mirror of matches.filter(m => m.kind === "current-mirror")) {
    const ref = stacked.get(mirror.devices[0]);
    if (!ref) continue;
    const outputs = mirror.devices.slice(1).map(k => stacked.get(k))
      .filter((t): t is typeof ref => !!t && t.gate === ref.gate);
    if (outputs.length) add("cascode-mirror", ref.gate, ref, ...outputs);
  }
  return matches;
}
