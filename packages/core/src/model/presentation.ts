import type { CircuitModel } from "../circuit";
import type { AnalogDevice } from "./types";

export type MosBulkSupply = "vdd" | "gnd";

/** The subset of the circuit model that identifies the standard supply rails. */
export interface MosBulkNetSource {
  nets: ReadonlyArray<{ id: number; name?: string }>;
  ports: ReadonlyArray<{ name: string; netId: number }>;
  power: { vdd: string; gnd: string };
}

const POSITIVE_NAMES = new Set(["vdd", "vcc", "avdd", "dvdd", "vin"]);
const NEGATIVE_NAMES = new Set(["vss", "gnd", "vee", "0", "avss", "dgnd"]);

function namedDomain(name: string | undefined): MosBulkSupply | undefined {
  const folded = name?.trim().toLowerCase();
  if (!folded) return undefined;
  if (POSITIVE_NAMES.has(folded)) return "vdd";
  if (NEGATIVE_NAMES.has(folded)) return "gnd";
  return undefined;
}

/**
 * Resolve only an unambiguous conventional rail. The net name is one piece of
 * evidence, checked against formal-port and configured-supply authority;
 * competing rails or contradictory evidence deliberately return undefined.
 */
export function standardMosBulkNets(
  circuit: MosBulkNetSource,
): { nmos?: number; pmos?: number } {
  const domains = new Map<number, Set<MosBulkSupply>>();
  const authorities = new Map<number, Set<MosBulkSupply>>();
  const add = (netId: number, domain: MosBulkSupply | undefined) => {
    if (!domain) return;
    const set = domains.get(netId) ?? new Set<MosBulkSupply>();
    set.add(domain);
    domains.set(netId, set);
  };

  for (const net of circuit.nets) add(net.id, namedDomain(net.name));
  const authorize = (netId: number, domain: MosBulkSupply | undefined) => {
    if (!domain) return;
    add(netId, domain);
    const set = authorities.get(netId) ?? new Set<MosBulkSupply>();
    set.add(domain);
    authorities.set(netId, set);
  };
  for (const port of circuit.ports)
    authorize(port.netId, namedDomain(port.name));

  const configuredVdd = circuit.nets.filter(
    (net) => net.name?.toLowerCase() === circuit.power.vdd.toLowerCase(),
  );
  const configuredGnd = circuit.nets.filter(
    (net) => net.name?.toLowerCase() === circuit.power.gnd.toLowerCase(),
  );
  if (configuredVdd.length === 1) authorize(configuredVdd[0]!.id, "vdd");
  if (configuredGnd.length === 1) authorize(configuredGnd[0]!.id, "gnd");

  const candidates = (domain: MosBulkSupply) =>
    [...domains]
      .filter(([, evidence]) => evidence.size === 1 && evidence.has(domain))
      .map(([id]) => id);
  const choose = (domain: MosBulkSupply) => {
    const explicit = [...authorities]
      .filter(([, evidence]) => evidence.size === 1 && evidence.has(domain))
      .map(([id]) => id);
    if (explicit.length > 1) return undefined;
    if (explicit.length === 1) return explicit[0];
    let names = candidates(domain);
    if (domain === "gnd" && names.length > 1) {
      const namedReturns = names.filter(
        (id) => circuit.nets.find((net) => net.id === id)?.name !== "0",
      );
      if (namedReturns.length > 0) names = namedReturns;
    }
    return names.length === 1 ? names[0] : undefined;
  };

  return {
    nmos: choose("gnd"),
    pmos: choose("vdd"),
  };
}

export function mosBulkSupplyNet(
  circuit: CircuitModel,
  device: AnalogDevice,
): number | undefined {
  if (device.kind !== "mos") return undefined;
  const type = (device.geometry as { mosType?: string }).mosType;
  const nets = standardMosBulkNets(circuit);
  return nets[type === "pmos" ? "pmos" : "nmos"];
}

export function hasMosBulkTerminal(device: AnalogDevice): boolean {
  return device.terminals.some((terminal) => terminal.name.toUpperCase() === "B");
}

export function isStandardMosBulkConnection(
  circuit: CircuitModel,
  device: AnalogDevice,
): boolean {
  const body = device.terminals.find((terminal) => terminal.name.toUpperCase() === "B");
  return body !== undefined && body.netId === mosBulkSupplyNet(circuit, device);
}

/** Stable layout key for the visual MOS body-terminal override. */
export function mosBulkTerminalKey(device: AnalogDevice): string {
  return `${device.instanceName ?? device.id}\u0000B`;
}
