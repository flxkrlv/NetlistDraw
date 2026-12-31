/**
 * supply.ts — supply/rail/domain analysis for the v2 placement path.
 *
 * Rails are classified from explicit layout options, known net names,
 * topology and (only as confirmation/ordering evidence) DC operating-point
 * hints. Two nets are never coalesced: every decision keeps the original
 * net id, and provenance/confidence is exposed for diagnostics.
 */

import type { AnalogDevice } from "../model/types";
import {
  deviceKey,
  type AnalogLayoutOptions,
} from "./engine";
import {
  electricalDeadband,
  influenceConfidenceThreshold,
  voltageOrder,
  type ResolvedElectricalHints,
  type SupplyDomainDiagnostic,
  type SupplyProvenanceEntry,
  type SupplyRailDiagnostic,
  type SupplyRailRole,
} from "./electrical";
import { transistor } from "./topology";
import { naturalCompare } from "./compare";

export interface SupplyRailInfo extends SupplyRailDiagnostic {
  domainId: string;
  /** Rail was inferred only from topology (lower confidence). */
  inferred: boolean;
}

export interface SupplyDomainInfo extends SupplyDomainDiagnostic {
  crossDomainDevices: string[];
}

export interface SupplyAnalysis {
  rails: SupplyRailInfo[];
  domains: SupplyDomainInfo[];
  conflicts: string[];
  /** Supply rails indexed by net id (never merged across net ids). */
  byNet: Map<number, SupplyRailInfo>;
  /** Device keys assigned to a domain. */
  domainByDevice: Map<string, string>;
}

const RAIL_REFERENCE_NAME = /^(?:v?ref|vref|vbias|vb|vcm|vbg|bandgap|bg|reference|ref|bias)(?:[_:.\-].*)?$/i;
const RAIL_BOOST_NAME = /(?:boost|boot|bootstrap|charge.?pump|sw|switch|lx|phase|gate)/i;
// A numeric suffix is common (vdd1/vdd2, gnd1, vss2) and denotes distinct
// nets; the nets stay separate because decisions always key on netId. A
// non-numeric suffix requires an explicit separator to avoid absorbing
// unrelated signal names.
const SUFFIX = "(?:[0-9]+|[_:.\\-].*)?";
const POS_NAME = new RegExp(`^(?:a?d?p?vdd|vcc|vpos|vplus|vddio|vdd(?:a|d|io)?)${SUFFIX}$`, "i");
const NEG_NAME = new RegExp(`^(?:vss|vssa|vssd|avss|dvss|vee|avee|dvee|vneg|vminus|neg|vnn)${SUFFIX}$`, "i");
const GND_NAME = new RegExp(`^(?:0|v0|gnd|ground|agnd|dgnd|gnda|gndd|gndio|iognd)${SUFFIX}$`, "i");

type NameKind = "pos" | "neg" | "gnd";

function nameKind(name: string): NameKind | undefined {
  const trimmed = name.trim();
  if (!trimmed) return undefined;
  if (RAIL_REFERENCE_NAME.test(trimmed) || RAIL_BOOST_NAME.test(trimmed)) return undefined;
  if (NEG_NAME.test(trimmed)) return "neg";
  if (GND_NAME.test(trimmed)) return "gnd";
  if (POS_NAME.test(trimmed)) return "pos";
  return undefined;
}

/** Name/override evidence shared by the graph view and independent-group analysis. */
export function confirmedRailKind(name: string, vdd?: string, gnd?: string): "vdd" | "gnd" | null {
  if (vdd && name.toLowerCase() === vdd.toLowerCase()) return "vdd";
  if (gnd && name.toLowerCase() === gnd.toLowerCase()) return "gnd";
  const kind = nameKind(name);
  return kind === "pos" ? "vdd" : kind ? "gnd" : null;
}

function domainKey(name: string): string {
  const folded = name.trim().toLowerCase();
  const head = folded.split(/[_:.\-]/)[0] ?? folded;
  if (/^(?:a(?:vdd|vss|gnd)|agnd|avss|avdd)/.test(head)) return "analog";
  if (/^(?:d(?:vdd|vss|gnd)|dgnd|dvss|dvdd)/.test(head)) return "digital";
  if (/^(?:vddio|vssio|vio|iovdd|iovss)/.test(head)) return "io";
  if (/^(?:p(?:vdd|vss)|pvdd|pvss)/.test(head)) return "power";
  return "main";
}

function addProvenance(entry: SupplyProvenanceEntry[], value: SupplyProvenanceEntry) {
  if (!entry.some(e => e.kind === value.kind && e.detail === value.detail)) entry.push(value);
}

/**
 * Analyze supply nets, roles and local domains. Never infers a rail from
 * voltage alone and never merges distinct net ids, even with equal names or
 * potentials.
 */
export function analyzeSupplyDomains(
  devices: AnalogDevice[],
  names: Map<number, string>,
  opts: AnalogLayoutOptions,
  electrical?: ResolvedElectricalHints,
): SupplyAnalysis {
  const terminalCount = new Map<number, number>();
  const gateCount = new Map<number, number>();
  const sourceCount = new Map<number, number>();
  const drainCount = new Map<number, number>();
  const sourceFamilies = new Map<number, Map<string, number>>();
  const devicesByNet = new Map<number, string[]>();
  const used = new Set<number>();

  for (const d of devices) {
    const key = deviceKey(d);
    for (const t of d.terminals) {
      if (t.netId < 0) continue;
      used.add(t.netId);
      terminalCount.set(t.netId, (terminalCount.get(t.netId) ?? 0) + 1);
      const list = devicesByNet.get(t.netId) ?? [];
      list.push(key);
      devicesByNet.set(t.netId, list);
      const upper = t.name.toUpperCase();
      const tr = transistor(d);
      // Only the control terminal counts: MOS gate G or BJT base B. A MOS
      // bulk tie (also named B) is not a gate and must not disqualify a
      // source bus from topology-only rail inference.
      const control = tr
        ? (tr.family === "bjt_npn" || tr.family === "bjt_pnp" ? "B" : "G")
        : undefined;
      if (control && upper === control) gateCount.set(t.netId, (gateCount.get(t.netId) ?? 0) + 1);
    }
    const tr = transistor(d);
    if (tr) {
      sourceCount.set(tr.source, (sourceCount.get(tr.source) ?? 0) + 1);
      drainCount.set(tr.drain, (drainCount.get(tr.drain) ?? 0) + 1);
      const fams = sourceFamilies.get(tr.source) ?? new Map<string, number>();
      fams.set(tr.family, (fams.get(tr.family) ?? 0) + 1);
      sourceFamilies.set(tr.source, fams);
    }
  }
  // Voltage sources are topology evidence for a rail only when the source is
  // tied to a known ground/reference or between two candidate rails.
  const sourceTouched = new Set<number>();
  for (const d of devices) {
    if (d.kind !== "voltage_source") continue;
    for (const t of d.terminals) if (t.netId >= 0) sourceTouched.add(t.netId);
  }

  const netIds = [...used].sort((a, b) => a - b);
  const rails: SupplyRailInfo[] = [];
  const byNet = new Map<number, SupplyRailInfo>();
  const explicitVdd = opts.vdd;
  const explicitGnd = opts.gnd;

  for (const netId of netIds) {
    const name = names.get(netId) ?? `net${netId}`;
    const kind = nameKind(name);
    const explicit: SupplyRailRole | undefined =
      explicitVdd !== undefined && name === explicitVdd ? "top"
        : explicitGnd !== undefined && name === explicitGnd ? "bottom"
          : undefined;
    const inferredTopology = kind === undefined && !explicit && !RAIL_REFERENCE_NAME.test(name)
      && !RAIL_BOOST_NAME.test(name)
      && (sourceCount.get(netId) ?? 0) >= 3
      && (gateCount.get(netId) ?? 0) === 0
      && (drainCount.get(netId) ?? 0) === 0
      && (sourceTouched.has(netId) || (sourceCount.get(netId) ?? 0) >= 3);
    if (!kind && !explicit && !inferredTopology) continue;

    const provenance: SupplyProvenanceEntry[] = [];
    if (explicit) {
      addProvenance(provenance, {
        kind: "explicit",
        confidence: 1,
        detail: explicit === "top" ? "vdd layout option" : "gnd layout option",
      });
    }
    if (kind) {
      addProvenance(provenance, { kind: "name", confidence: 0.95, detail: kind });
    }
    if (inferredTopology) {
      addProvenance(provenance, { kind: "topology", confidence: 0.55, detail: "transistor source/emitter bus" });
    } else if ((sourceCount.get(netId) ?? 0) > 0 && (gateCount.get(netId) ?? 0) === 0) {
      const n = sourceCount.get(netId)!;
      addProvenance(provenance, {
        kind: "topology",
        confidence: Math.min(0.95, 0.45 + 0.1 * Math.min(5, n)),
        detail: `${n} source/emitter terminal${n === 1 ? "" : "s"}`,
      });
    }
    const hint = electrical?.active ? electrical.nodes.get(netId) : undefined;
    const threshold = influenceConfidenceThreshold(electrical?.influence ?? "balanced");
    if (hint && hint.confidence >= threshold) {
      addProvenance(provenance, {
        kind: "op",
        confidence: hint.confidence,
        detail: `${hint.voltage} V`,
      });
    }

    let role: SupplyRailRole;
    if (explicit) role = explicit;
    else if (kind === "pos") role = "top";
    else if (kind === "neg") role = "bottom";
    else if (kind === "gnd") role = "bottom";
    else if (inferredTopology) {
      const fams = sourceFamilies.get(netId) ?? new Map<string, number>();
      let pmos = 0, nmos = 0;
      for (const [family, count] of fams) {
        if (family === "pmos" || family === "bjt_pnp") pmos += count;
        else nmos += count;
      }
      role = pmos > nmos ? "top" : "bottom";
    } else role = "bottom";

    const info: SupplyRailInfo = {
      netId,
      name,
      role,
      provenance,
      connections: terminalCount.get(netId) ?? 0,
      domainId: domainKey(name),
      inferred: inferredTopology && !kind && !explicit,
    };
    rails.push(info);
    byNet.set(netId, info);
  }

  // Resolve domain roles with OP evidence where available. Explicit options
  // keep priority and record conflicts; named rails may use OP to distinguish
  // 0/-5 V and +/-V + reference cases.
  const conflicts: string[] = [];
  const railGroups = new Map<string, SupplyRailInfo[]>();
  for (const rail of rails) {
    const list = railGroups.get(rail.domainId) ?? [];
    list.push(rail);
    railGroups.set(rail.domainId, list);
  }
  for (const group of railGroups.values()) {
    const opValues = new Map<number, number>();
    for (const rail of group) {
      const hint = electrical?.active ? electrical.nodes.get(rail.netId) : undefined;
      const threshold = influenceConfidenceThreshold(electrical?.influence ?? "balanced");
      if (hint && hint.confidence >= threshold) opValues.set(rail.netId, hint.voltage);
    }
    let usableOp = false;
    let entries: Array<[number, number]> = [];
    let gapMax = 0;
    if (opValues.size >= 2) {
      entries = [...opValues.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
      gapMax = Math.abs(entries[0][1] - entries[entries.length - 1][1]);
      usableOp = gapMax > electricalDeadband(entries[0][1], entries[entries.length - 1][1]);
    }
    if (usableOp) {
      const max = entries[0], min = entries[entries.length - 1];
      const middle = entries.slice(1, -1);
      const explicitLocked = (r: SupplyRailInfo) =>
        r.provenance.some(p => p.kind === "explicit");
      for (const rail of group) {
        const v = opValues.get(rail.netId);
        if (v === undefined) continue;
        let next: SupplyRailRole | undefined;
        if (rail.netId === max[0]) next = "top";
        else if (rail.netId === min[0]) next = "bottom";
        else if (middle.some(([id]) => id === rail.netId)) {
          // Only a ground/reference-like middle net becomes a reference rail.
          // Intermediate positive supplies (vdd1 below vdd2) stay top rails
          // and intermediate negative supplies stay bottom rails.
          const middleKind = nameKind(rail.name);
          if (middleKind === "gnd") next = "reference";
          else if (middleKind === "pos" || rail.role === "top") next = "top";
          else if (middleKind === "neg" || rail.role === "bottom") next = "bottom";
          else next = "reference";
        }
        if (!next) continue;
        if (explicitLocked(rail) && rail.role !== next) {
          conflicts.push(
            `Explicit ${rail.role === "top" ? "vdd" : "gnd"} rail ${rail.name} conflicts with OP ordering (${v} V).`,
          );
          continue;
        }
        rail.role = next;
      }
      // A ground-named rail without its own OP vector (for example ngspice
      // folds a "GND" alias into node 0) still acts as a reference when the
      // measured rails straddle zero: +/- supplies with a separate ground.
      // The default gnd derived from circuit.power.gnd is marked explicit, so
      // it must not block this ground classification.
      if (max[1] > 0 && min[1] < 0) {
        for (const rail of group) {
          if (opValues.has(rail.netId)) continue;
          if (nameKind(rail.name) !== "gnd") continue;
          rail.role = "reference";
        }
      }
    } else {
      // No usable OP ordering (absent, incomplete or indistinguishable equal
      // potentials): name heuristics. Positive + negative + ground means
      // ground is a separate reference; negative + ground without positive
      // means GND/0 is the upper rail (0 / -5 V).
      const hasPos = group.some(r => nameKind(r.name) === "pos" || r.role === "top");
      const hasNeg = group.some(r => nameKind(r.name) === "neg");
      const hasGnd = group.some(r => nameKind(r.name) === "gnd");
      if (hasPos && hasNeg && hasGnd) {
        for (const rail of group) {
          if (nameKind(rail.name) === "gnd") {
            // Ground-like rails (including the default gnd option) become
            // the separate reference when true +/- supplies are present.
            rail.role = "reference";
            continue;
          }
          if (rail.provenance.some(p => p.kind === "explicit")) continue;
          if (rail.role === "bottom" && !NEG_NAME.test(rail.name)) {
            rail.role = "reference";
          }
        }
      } else if (!hasPos && hasNeg && hasGnd) {
        for (const rail of group) {
          if (rail.provenance.some(p => p.kind === "explicit")) continue;
          if (nameKind(rail.name) === "gnd") rail.role = "top";
          else if (nameKind(rail.name) === "neg") rail.role = "bottom";
        }
      }
    }
  }
  // Explicit top/bottom conflicts between configured rails and OP reference.
  const explicitTop = rails.find(r => explicitVdd !== undefined && r.name === explicitVdd);
  const explicitBottom = rails.find(r => explicitGnd !== undefined && r.name === explicitGnd);
  if (explicitTop && explicitBottom && explicitTop !== explicitBottom) {
    const vt = electrical?.active ? electrical.nodes.get(explicitTop.netId)?.voltage : undefined;
    const vb = electrical?.active ? electrical.nodes.get(explicitBottom.netId)?.voltage : undefined;
    if (vt !== undefined && vb !== undefined && voltageOrder(vt, vb) < 0) {
      conflicts.push(
        `Explicit vdd ${explicitTop.name} (${vt} V) is below gnd ${explicitBottom.name} (${vb} V) in OP hints.`,
      );
    }
  }
  // Duplicate rail names are kept as separate nets; report that fact instead
  // of silently coalescing them.
  const byName = new Map<string, SupplyRailInfo[]>();
  for (const rail of rails) {
    const list = byName.get(rail.name) ?? [];
    list.push(rail);
    byName.set(rail.name, list);
  }
  for (const [name, list] of byName) {
    if (list.length > 1) {
      conflicts.push(`Rail name ${name} maps to distinct nets [${list.map(r => r.netId).join(", ")}]; kept separate.`);
    }
  }

  // Domains and device membership.
  const domains: SupplyDomainInfo[] = [];
  const domainByDevice = new Map<string, string>();
  const railDomainIds = new Set(rails.map(r => r.domainId));
  const domainList: SupplyDomainInfo[] = [];
  for (const id of [...railDomainIds].sort()) {
    const group = rails.filter(r => r.domainId === id);
    const provenance: Record<string, SupplyProvenanceEntry> = {};
    for (const rail of group) {
      provenance[rail.name] = rail.provenance[rail.provenance.length - 1] ?? { kind: "name", confidence: 0.5 };
    }
    domainList.push({
      id,
      topRails: group.filter(r => r.role === "top").map(r => r.netId),
      bottomRails: group.filter(r => r.role === "bottom").map(r => r.netId),
      referenceRails: group.filter(r => r.role === "reference").map(r => r.netId),
      devices: [],
      provenance,
      crossDomainDevices: [],
    });
  }
  const domainById = new Map(domainList.map(d => [d.id, d]));
  for (const d of devices) {
    const key = deviceKey(d);
    const touched = new Set<string>();
    for (const t of d.terminals) {
      const rail = t.netId >= 0 ? byNet.get(t.netId) : undefined;
      if (rail) touched.add(rail.domainId);
    }
    if (!touched.size) continue;
    const sorted = [...touched].sort();
    const primary = sorted[0];
    domainByDevice.set(key, primary);
    const domain = domainById.get(primary)!;
    if (!domain.devices.includes(key)) domain.devices.push(key);
    if (sorted.length > 1) {
      for (const other of sorted) {
        const otherDomain = domainById.get(other);
        if (otherDomain && !otherDomain.crossDomainDevices.includes(key)) otherDomain.crossDomainDevices.push(key);
      }
      conflicts.push(`Device ${key} connects multiple supply domains [${sorted.join(", ")}]; placed in ${primary}.`);
    }
  }
  // Propagate domain membership to internal devices through non-rail signal
  // nets. Rail nets are deliberately not traversed so shared grounds or
  // supplies never merge separate analog/digital domains.
  const adjacency = new Map<string, Set<string>>();
  const nonRailNetMembers = new Map<number, string[]>();
  for (const d of devices) {
    const key = deviceKey(d);
    if (!adjacency.has(key)) adjacency.set(key, new Set());
    for (const t of d.terminals) {
      if (t.netId < 0 || byNet.has(t.netId)) continue;
      const list = nonRailNetMembers.get(t.netId) ?? [];
      if (!list.includes(key)) list.push(key);
      nonRailNetMembers.set(t.netId, list);
    }
  }
  for (const members of nonRailNetMembers.values()) {
    if (members.length < 2 || members.length > 32) continue;
    for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) {
      adjacency.get(members[i])!.add(members[j]);
      adjacency.get(members[j])!.add(members[i]);
    }
  }
  const queue = [...domainByDevice.keys()].sort((a, b) => {
    const da = domainByDevice.get(a)!, db = domainByDevice.get(b)!;
    return da.localeCompare(db) || naturalCompare(a, b);
  });
  for (let head = 0; head < queue.length; head++) {
    const key = queue[head];
    const domainId = domainByDevice.get(key)!;
    const neighbors = [...(adjacency.get(key) ?? [])]
      .sort((a, b) => naturalCompare(a, b));
    for (const next of neighbors) {
      if (domainByDevice.has(next)) continue;
      domainByDevice.set(next, domainId);
      const domain = domainById.get(domainId);
      if (domain && !domain.devices.includes(next)) domain.devices.push(next);
      queue.push(next);
    }
  }
  const defaultDomain = domainById.get("main") ?? domainList[0];
  if (defaultDomain) {
    for (const d of devices) {
      const key = deviceKey(d);
      if (domainByDevice.has(key)) continue;
      domainByDevice.set(key, defaultDomain.id);
      if (!defaultDomain.devices.includes(key)) defaultDomain.devices.push(key);
    }
  }
  for (const domain of domainList) {
    domain.devices.sort((a, b) => naturalCompare(a, b));
    domain.crossDomainDevices.sort((a, b) => naturalCompare(a, b));
    domains.push(domain);
  }

  // Device-domain provenance is kept in the rail entries; sort rails by netId
  // for deterministic diagnostics.
  rails.sort((a, b) => a.netId - b.netId);
  return { rails, domains, conflicts, byNet, domainByDevice };
}

/** True when the net is a supply rail in this analysis. */
export function supplyRailOf(analysis: SupplyAnalysis, netId: number): SupplyRailInfo | undefined {
  return analysis.byNet.get(netId);
}

/** Top/bottom/reference role for a net, if it is a rail. */
export function supplyRoleOf(analysis: SupplyAnalysis, netId: number): SupplyRailRole | undefined {
  return analysis.byNet.get(netId)?.role;
}

/** Compatibility helper for callers that need the legacy vcc/gnd bucket. */
export function supplyPolarity(role: SupplyRailRole): "vcc" | "gnd" {
  return role === "top" ? "vcc" : "gnd";
}
