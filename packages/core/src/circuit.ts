/**
 * circuit.ts — electrical model built from a parsed netlist.
 *
 * This is the stage between text and layout: it assigns stable net ids,
 * creates `AnalogDevice` records with their geometry parameters, resolves the
 * top module's ports and turns each subcircuit instance into a hierarchy block
 * with a child circuit module.
 *
 * Nothing here knows about coordinates, SVG or React.
 */

import type { Diagnostic } from "./diagnostics";
import { DiagnosticBag } from "./diagnostics";
import type { NetlistDocument, NetlistFormat, ParsedInstance } from "./parse/netlist";
import { parseNetlist } from "./parse/netlist";
import { parseQuantity } from "./parse/values";
import { standardMosBulkNets } from "./model/presentation";
import type {
  AnalogDevice,
  DeviceGeometry,
  DeviceGeometryBJT,
  DeviceGeometryCapacitor,
  DeviceGeometryDiode,
  DeviceGeometryJFET,
  DeviceGeometryMOS,
  DeviceGeometryResistor,
  DeviceTerminal,
} from "./model/types";
import type { HierarchyBlock } from "./layout/engine";

export interface CircuitTerminalRef {
  device: string;
  terminal: string;
}

export interface CircuitNet {
  id: number;
  name?: string;
  terminals: CircuitTerminalRef[];
}

export interface CircuitPort {
  name: string;
  netId: number;
  direction?: "input" | "output";
}

export type PortsMode = "auto" | "none" | "all" | string[];

export interface CircuitOptions {
  /** Module to build; defaults to the document top. */
  module?: string;
  /** Power rail names (`VDD`) and ground names (`GND`, `0`). */
  vdd?: string;
  gnd?: string;
  /** Port selection for modules without a declared port list. */
  ports?: PortsMode;
  /** Flatten every subcircuit into one drawing instead of blocks. */
  flatten?: boolean;
  /** Extra parameters visible to `{…}` expressions. */
  params?: Record<string, number>;
}

export interface CircuitModel {
  moduleName: string;
  format: NetlistFormat;
  devices: AnalogDevice[];
  namedNets: Map<number, string>;
  nets: CircuitNet[];
  ports: CircuitPort[];
  /** Direct hierarchy blocks (subcircuit instances of the top module). */
  blocks: HierarchyBlock[];
  /** Block id (`regionId`) → subcircuit module name. */
  blockModules: Map<string, string>;
  diagnostics: Diagnostic[];
  params: Record<string, number>;
  power: { vdd: string; gnd: string };
  /** True when subcircuits were inlined rather than kept as blocks. */
  flattened: boolean;
  /** The parsed document, kept so callers can build child cells. */
  document: NetlistDocument;
}

const POWER_NAMES = ["vdd", "vcc", "vss", "gnd", "vee", "0"];

export function isPowerNet(name: string, vdd: string, gnd: string): boolean {
  return name === vdd || name === gnd || POWER_NAMES.includes(name.toLowerCase());
}

// ── Net allocation ──────────────────────────────────────────────

class NetAllocator {
  readonly namedNets = new Map<number, string>();
  readonly terminalRefs = new Map<number, CircuitTerminalRef[]>();
  private readonly byName = new Map<string, number>();
  private next = 1;

  id(name: string): number {
    const existing = this.byName.get(name);
    if (existing !== undefined) return existing;
    const id = this.next++;
    this.byName.set(name, id);
    this.namedNets.set(id, name);
    return id;
  }

  connect(netId: number, device: string, terminal: string): void {
    const list = this.terminalRefs.get(netId) ?? [];
    list.push({ device, terminal });
    this.terminalRefs.set(netId, list);
  }

  nets(): CircuitNet[] {
    const out: CircuitNet[] = [];
    for (const [id, name] of this.namedNets) {
      out.push({ id, name, terminals: this.terminalRefs.get(id) ?? [] });
    }
    out.sort((a, b) => a.id - b.id);
    return out;
  }

  declaredNets(): Array<{ id: number; name: string }> {
    const out: Array<{ id: number; name: string }> = [];
    for (const [id, name] of this.namedNets) out.push({ id, name });
    return out;
  }
}

// ── Device construction ─────────────────────────────────────────

interface DeviceBuildContext {
  params: Record<string, number>;
  bag: DiagnosticBag;
  moduleName: string;
}

function isPmosModel(model: string): boolean {
  const m = model.toLowerCase();
  return /pmos|pch|pfet|^p\W/.test(m) || m.startsWith("p") && !m.startsWith("pnp");
}

function isPnpModel(model: string): boolean {
  return /pnp|^p\W/.test(model.toLowerCase());
}

function isPjfModel(model: string): boolean {
  return /pjf|pfet|^p\W/.test(model.toLowerCase());
}

function prefixInstanceName(name: string, prefix: string): string {
  return prefix ? `${prefix}${name}` : name;
}

/** Build one `AnalogDevice` from a parsed instance. Returns null when the
 *  element is not a drawable device (subcircuit instances, unsupported). */
export function deviceFromInstance(
  instance: ParsedInstance,
  prefix: string,
  ctx: DeviceBuildContext,
): AnalogDevice | null {
  const name = prefixInstanceName(instance.name, prefix);
  const model = instance.model ?? "";
  const params = { ...ctx.params };
  const num = (key: string, unit: "none" | "ohm" | "farad" | "henry" | "meter" = "none") =>
    parseQuantity(instance.params[key], unit, params);

  const terminals = instance.nodes.map<DeviceTerminal>((node) => ({ name: node, netId: -1 }));
  const base = (kind: AnalogDevice["kind"], geometry: DeviceGeometry): AnalogDevice => ({
    id: name,
    kind,
    geometry,
    cellTypeId: "",
    instanceName: name,
    modelName: model || undefined,
    terminals: renameTerminals(instance, terminals),
  });

  const needNodes = (count: number): boolean => {
    if (instance.nodes.length >= count) return true;
    ctx.bag.error(
      "parse/device-nodes",
      `Device "${instance.name}" (${instance.prefix}) needs ${count} nodes but has ${instance.nodes.length}.`,
      { line: instance.line, subject: instance.name },
    );
    return false;
  };

  switch (instance.prefix) {
    case "M": {
      if (!needNodes(3)) return null;
      const w = num("w", "meter") ?? num("width", "meter");
      const l = num("l", "meter") ?? num("length", "meter");
      const fingers = num("nf") ?? num("fingers") ?? 1;
      const multiplier = num("m") ?? num("mult") ?? 1;
      const mosType = isPmosModel(model) ? "pmos" : "nmos";
      const geometry: DeviceGeometryMOS = {
        L_um: l ?? 1,
        W_um: w ?? 1,
        fingers: Math.max(1, Math.round(fingers)),
        multiplier: Math.max(1, Math.round(multiplier)),
        totalW_um: (w ?? 1) * Math.max(1, Math.round(fingers)) * Math.max(1, Math.round(multiplier)),
        mosType,
      };
      return base("mos", geometry);
    }
    case "Q": {
      if (!needNodes(3)) return null;
      const ae = num("ae") ?? num("area") ?? 1;
      const pe = num("pe") ?? num("perim") ?? 1;
      const multiplier = num("m") ?? 1;
      const pnp = isPnpModel(model);
      const geometry: DeviceGeometryBJT = {
        AE_um2: ae,
        PE_um: pe,
        multiplier: Math.max(1, Math.round(multiplier)),
        totalAE_um2: ae * Math.max(1, Math.round(multiplier)),
        emitterFingers: 1,
        bjtType: pnp ? "pnp" : "npn",
      };
      return base(pnp ? "bjt_pnp" : "bjt_npn", geometry);
    }
    case "J": {
      if (!needNodes(3)) return null;
      const w = num("w", "meter") ?? 1;
      const l = num("l", "meter") ?? 1;
      const geometry: DeviceGeometryJFET = {
        W_um: w,
        L_um: l,
        fingers: Math.max(1, Math.round(num("nf") ?? 1)),
        multiplier: Math.max(1, Math.round(num("m") ?? 1)),
        jfetType: isPjfModel(model) ? "pjf" : "njf",
      };
      return base(geometry.jfetType === "pjf" ? "jfet_p" : "jfet_n", geometry);
    }
    case "R": {
      if (!needNodes(2)) return null;
      const value = num("r", "ohm") ?? num("resistance", "ohm") ?? parseQuantity(instance.positional[0] ?? instance.model, "ohm", params);
      const geometry: DeviceGeometryResistor = {
        L_um: 1,
        W_um: 1,
        squares: 0,
        fingers: 1,
        multiplier: Math.max(1, Math.round(num("m") ?? 1)),
        resistance_ohms: value,
        resistorType: "poly",
      };
      return base("resistor", geometry);
    }
    case "C": {
      if (!needNodes(2)) return null;
      const value = num("c", "farad") ?? num("capacitance", "farad") ?? parseQuantity(instance.positional[0] ?? instance.model, "farad", params);
      const geometry: DeviceGeometryCapacitor = {
        area_um2: value == null ? num("area") ?? 0 : 0,
        perimeter_um: 1,
        multiplier: Math.max(1, Math.round(num("m") ?? 1)),
        capacitance_fF: value,
        capType: "mim",
      };
      return base("capacitor", geometry);
    }
    case "L": {
      if (!needNodes(2)) return null;
      const value = num("l", "henry") ?? parseQuantity(instance.positional[0] ?? instance.model, "henry", params);
      const geometry = {
        L_um: 1,
        W_um: 1,
        squares: 1,
        fingers: 1,
        multiplier: Math.max(1, Math.round(num("m") ?? 1)),
        inductance_h: value,
      } as unknown as DeviceGeometryResistor;
      return base("inductor", geometry);
    }
    case "D": {
      if (!needNodes(2)) return null;
      const geometry: DeviceGeometryDiode = {
        area_um2: num("area") ?? 1,
        perimeter_um: 1,
        multiplier: Math.max(1, Math.round(num("m") ?? 1)),
        diodeType: /schottky/i.test(model) ? "schottky" : /zener/i.test(model) ? "zener" : "pn",
      };
      const kind = geometry.diodeType === "schottky" ? "schottky" : geometry.diodeType === "zener" ? "zener" : "diode";
      return base(kind, geometry);
    }
    case "V":
    case "I": {
      if (!needNodes(2)) return null;
      const spec = model.replace(/^[vi]source\b\s*/i, "").trim();
      const geometry = { sourceValue: spec } as unknown as DeviceGeometry;
      return base(instance.prefix === "V" ? "voltage_source" : "current_source", geometry);
    }
    default:
      return null;
  }
}

/**
 * Rename the anonymous node list of a parsed instance into terminal names the
 * symbol library understands.
 */
function renameTerminals(instance: ParsedInstance, terminals: DeviceTerminal[]): DeviceTerminal[] {
  const names = terminalNames(instance.prefix, instance.nodes.length);
  return terminals.map((terminal, index) => ({ ...terminal, name: names[index] ?? terminal.name }));
}

function terminalNames(prefix: string, nodeCount: number): string[] {
  switch (prefix) {
    case "M":
    case "J":
      return nodeCount >= 4 ? ["D", "G", "S", "B"] : ["D", "G", "S"];
    case "Q":
      return ["C", "B", "E"];
    case "R":
    case "C":
    case "L":
      return ["PLUS", "MINUS"];
    case "D":
    case "V":
    case "I":
      return ["PLUS", "MINUS"];
    default:
      return ["PLUS", "MINUS"];
  }
}

// ── Module flattening ───────────────────────────────────────────

interface FlatModule {
  devices: AnalogDevice[];
  namedNets: Map<number, string>;
  nets: CircuitNet[];
  allocator: NetAllocator;
}

function findModule(document: NetlistDocument, name: string | undefined) {
  if (!name) return undefined;
  return document.modules.find((m) => m.name === name);
}

// Resolve calls before building devices so hierarchy and flattening agree. Keep
// the original X statement in the document for consumers that need the source.
function resolveInstance(document: NetlistDocument, instance: ParsedInstance, bag: DiagnosticBag) {
  if (instance.prefix !== "X") return { instance };
  // A truncated name can leave its suffix in the node list.
  const token = instance.text.split(/[\s(]/, 1)[0];
  if (token !== instance.name) {
    bag.warn("parse/unknown-subckt", `Cannot preserve subcircuit instance name "${token}" — dropped.`,
      { line: instance.line, subject: token });
    return;
  }
  const model = instance.model ?? "";
  const child = document.modules.find(m => !m.implicit && m.name === model)
    ?? (document.format === "spectre" ? undefined
      : document.modules.find(m => !m.implicit && m.name.toLowerCase() === model.toLowerCase()));
  if (child) return { instance, child };

  const count = instance.nodes.length;
  if (count === 4 && /^(?:(?:sky130|gf180mcu)_fd_pr__[np]fet_[a-z0-9_]+|sg13_(?:lv|hv)_[np]mos)$/i.test(model)) {
    return { instance: { ...instance, prefix: "M" } };
  }
  if ((count === 3 || count === 4) && /^sky130_fd_pr__(?:pnp|npn)_05v5_[a-z0-9_]+$/i.test(model)) {
    return { instance: { ...instance, prefix: "Q" } };
  }
  bag.warn(
    "parse/unknown-subckt",
    `Instance "${instance.name}" references undefined subcircuit "${instance.model ?? "?"}" — dropped.`,
    { line: instance.line, subject: instance.name },
  );
}

/**
 * Build the devices of one module, inlining any nested subcircuit instances.
 * `netMap` binds the module's port names to nets already allocated in the
 * target document (used when a nested module is inlined).
 */
function flattenModule(
  document: NetlistDocument,
  moduleName: string,
  netMap: Map<string, string> | null,
  prefix: string,
  allocator: NetAllocator,
  out: AnalogDevice[],
  bag: DiagnosticBag,
  depth = 0,
): void {
  const module = findModule(document, moduleName);
  if (!module) {
    bag.error("parse/missing-module", `Subcircuit "${moduleName}" is not defined in the netlist.`, { subject: moduleName });
    return;
  }
  if (depth > 32) {
    bag.error("parse/hierarchy-depth", `Subcircuit nesting under "${moduleName}" is too deep (recursive .subckt?).`, { subject: moduleName });
    return;
  }

  const params: Record<string, number> = { ...module.params };
  const ctx: DeviceBuildContext = { params, bag, moduleName };
  const netFor = (raw: string): string => {
    if (raw === "0") return raw;
    if (netMap?.has(raw)) return netMap.get(raw)!;
    return prefix ? `${prefix}${raw}` : raw;
  };

  for (const raw of module.instances) {
    const resolved = resolveInstance(document, raw, bag);
    if (!resolved) continue;
    const { instance, child } = resolved;
    if (child) {
      const childMap = new Map<string, string>();
      child.ports.forEach((port, index) => {
        const parentNet = instance.nodes[index];
        if (parentNet === undefined) return;
        childMap.set(port, netFor(parentNet));
      });
      flattenModule(document, child.name, childMap, `${prefix}${instance.name}.`, allocator, out, bag, depth + 1);
      continue;
    }

    const device = deviceFromInstance(instance, prefix, ctx);
    if (!device) {
      if (!["M", "Q", "J", "R", "C", "L", "D", "V", "I"].includes(instance.prefix)) {
        bag.warn(
          "parse/unsupported-element",
          `Element "${instance.name}" (${instance.prefix}) is not supported — dropped.`,
          { line: instance.line, subject: instance.name },
        );
      }
      continue;
    }
    applyTerminals(device, instance, allocator, netFor);
    out.push(device);
  }
}

// Keep provenance out of serialized devices, including flattened and renamed copies.
const sourceLines = new WeakMap<AnalogDevice, number>();

/** One-based declaration line of a device in a parsed circuit. */
export function deviceSourceLine(device: AnalogDevice): number | undefined {
  return sourceLines.get(device);
}

/** Map a parsed instance's ordered nodes onto named terminals with net ids. */
function applyTerminals(
  device: AnalogDevice,
  instance: ParsedInstance,
  allocator: NetAllocator,
  netFor: (raw: string) => string,
): void {
  sourceLines.set(device, instance.line);
  // Spectre may append a fourth bulk node to a BJT instance. It is not a
  // drawable/electrical terminal in this schematic model.
  const nodes = instance.prefix === "Q" ? instance.nodes.slice(0, 3) : instance.nodes;
  const names = terminalNames(instance.prefix, nodes.length);
  device.terminals = nodes.map((node, index) => ({
    name: names[index] ?? `T${index + 1}`,
    netId: allocator.id(netFor(node)),
  }));
  for (const terminal of device.terminals) {
    allocator.connect(terminal.netId, device.instanceName ?? device.id, terminal.name);
  }
}

// ── Public builder ──────────────────────────────────────────────

/**
 * SPICE allows a MOS line to list only D G S. Treat that shorthand as the
 * four-terminal device with its body on the matching conventional supply —
 * but only when the circuit has exactly one unambiguous rail for that domain.
 * The synthesized terminal keeps full electrical membership, so the existing
 * show/hide-bulk presentation applies to it unchanged.
 */
function attachInferredMosBulk(
  devices: AnalogDevice[],
  defaults: { nmos?: number; pmos?: number },
  connect: (netId: number, device: AnalogDevice) => void,
): void {
  for (const device of devices) {
    if (device.kind !== "mos") continue;
    if (device.terminals.some((terminal) => terminal.name.toUpperCase() === "B")) continue;
    const type = (device.geometry as DeviceGeometryMOS).mosType;
    if (type !== "nmos" && type !== "pmos") continue;
    const netId = defaults[type];
    if (netId === undefined) continue;
    device.terminals.push({ name: "B", netId });
    connect(netId, device);
  }
}

export function buildCircuitModel(document: NetlistDocument, options: CircuitOptions = {}): CircuitModel {
  const bag = new DiagnosticBag(document.diagnostics);
  const moduleName = options.module ?? document.topModule;
  const module = findModule(document, moduleName);
  const vdd = options.vdd ?? "VDD";
  const gnd = options.gnd ?? "GND";
  const flatten = options.flatten ?? false;

  const allocator = new NetAllocator();
  const devices: AnalogDevice[] = [];

  if (!module) {
    bag.error("circuit/module", `Module "${moduleName}" is not defined in the netlist.`);
    return emptyModel(moduleName, document, bag, vdd, gnd);
  }

  for (const [key, value] of Object.entries(options.params ?? {})) {
    if (!(key in module.params)) module.params[key] = value;
  }

  const blocks: HierarchyBlock[] = [];
  const blockModules = new Map<string, string>();

  if (flatten) {
    flattenModule(document, module.name, null, "", allocator, devices, bag);
  } else {
    const ctx: DeviceBuildContext = { params: { ...module.params }, bag, moduleName: module.name };
    for (const raw of module.instances) {
      const resolved = resolveInstance(document, raw, bag);
      if (!resolved) continue;
      const { instance, child } = resolved;
      if (child) {
        const bindings = blockNets(instance, child, allocator, bag);
        const nets = bindings.filter((net) => !isPowerNet(net.name, vdd, gnd));
        const supplyNets = bindings.filter((net) => isPowerNet(net.name, vdd, gnd));
        blocks.push({ regionId: instance.name, name: instance.name, nets, ...(supplyNets.length ? { supplyNets } : {}) });
        blockModules.set(instance.name, child.name);
        continue;
      }
      const device = deviceFromInstance(instance, "", ctx);
      if (!device) {
        if (!["M", "Q", "J", "R", "C", "L", "D", "V", "I"].includes(instance.prefix)) {
          bag.warn(
            "parse/unsupported-element",
            `Element "${instance.name}" (${instance.prefix}) is not supported — dropped.`,
            { line: instance.line, subject: instance.name },
          );
        }
        continue;
      }
      applyTerminals(device, instance, allocator, (raw) => raw);
      devices.push(device);
    }
  }

  // Ports: declared ports first; otherwise the caller's selection rule.
  const ports = selectPorts(module, allocator, options.ports ?? "auto", vdd, gnd, bag);
  for (const port of ports) {
    if (!allocator.terminalRefs.has(port.netId)) allocator.id(port.name);
  }

  const bulkNets = standardMosBulkNets({
    nets: allocator.declaredNets(),
    ports,
    power: { vdd, gnd },
  });
  attachInferredMosBulk(devices, bulkNets, (netId, device) => {
    allocator.connect(netId, device.instanceName ?? device.id, "B");
  });

  // Duplicate device names would collide as layout keys.
  uniquifyDevices(devices, bag);

  const nets = allocator.nets();
  return {
    moduleName: module.name,
    format: document.format,
    devices,
    namedNets: allocator.namedNets,
    nets,
    ports,
    blocks,
    blockModules,
    diagnostics: bag.items,
    params: { ...module.params },
    power: { vdd, gnd },
    flattened: flatten,
    document,
  };
}

function blockNets(
  instance: ParsedInstance,
  child: { name: string; ports: string[]; instances: ParsedInstance[] },
  allocator: NetAllocator,
  bag: DiagnosticBag,
): HierarchyBlock["nets"] {
  const nets: HierarchyBlock["nets"] = [];
  if (child.ports.length !== instance.nodes.length) {
    bag.info(
      "parse/subckt-pins",
      `Instance "${instance.name}" has ${instance.nodes.length} nets for subcircuit "${child.name}" with ${child.ports.length} ports.`,
      { line: instance.line, subject: instance.name },
    );
  }
  const count = Math.min(child.ports.length, instance.nodes.length);
  for (let i = 0; i < count; i++) {
    const name = instance.nodes[i];
    nets.push({
      netId: allocator.id(name),
      name,
      formalName: child.ports[i],
    });
  }
  return nets;
}

function selectPorts(
  module: { name: string; ports: string[]; instances: ParsedInstance[] },
  allocator: NetAllocator,
  mode: PortsMode,
  vdd: string,
  gnd: string,
  bag: DiagnosticBag,
): CircuitPort[] {
  if (mode === "none") return [];
  if (module.ports.length > 0 && mode === "auto") {
    return module.ports.map((name) => ({
      name,
      netId: allocator.id(name),
    }));
  }
  if (Array.isArray(mode)) {
    return mode
      .filter((name) => !isPowerNet(name, vdd, gnd))
      .map((name) => ({
        name,
        netId: allocator.id(name),
      }));
  }

  const nets = allocator.nets();
  if (mode === "all") {
    return nets
      .filter((net) => net.name && !isPowerNet(net.name, vdd, gnd))
      .map((net) => ({
        name: net.name!,
        netId: net.id,
      }));
  }

  // Auto cannot infer a Cell interface from single-terminal nets: those are
  // often incomplete source fragments, not authored top-level ports.
  if (nets.length > 0) {
    bag.info("ports/none", "No declared module ports were found; no I/O pins were inferred. Use --ports all or an explicit port list to add them.");
  }
  return [];
}

function uniquifyDevices(list: AnalogDevice[], bag: DiagnosticBag): void {
  const seen = new Map<string, number>();
  for (const device of list) {
    const key = device.instanceName ?? device.id;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count > 1) {
      const unique = `${key}#${count}`;
      bag.warn("parse/duplicate-instance", `Duplicate instance name "${key}" — renamed "${unique}".`, { subject: unique });
      device.instanceName = unique;
      device.id = unique;
    }
  }
}

function emptyModel(moduleName: string, document: NetlistDocument, bag: DiagnosticBag, vdd: string, gnd: string): CircuitModel {
  return {
    moduleName,
    format: document.format,
    devices: [],
    namedNets: new Map(),
    nets: [],
    ports: [],
    blocks: [],
    blockModules: new Map(),
    diagnostics: bag.items,
    params: {},
    power: { vdd, gnd },
    flattened: false,
    document,
  };
}

/** Parse text and build the circuit model in one step. */
export function loadCircuit(text: string, options: CircuitOptions & { format?: NetlistFormat | "auto"; name?: string } = {}): CircuitModel {
  const document = parseNetlist(text, { format: options.format, module: options.module, name: options.name });
  return buildCircuitModel(document, options);
}

/**
 * Build a circuit model from devices that were extracted elsewhere (for
 * example mmo-chip-a's annotated die). This is the device-level counterpart
 * of `loadCircuit`: no netlist text is parsed, so instance ids, net ids and
 * hierarchy blocks survive unchanged.
 */
export interface CircuitFromDevicesOptions {
  /** Display/module name; defaults to the supplied document or "top". */
  moduleName?: string;
  /** Input dialect label used by diagnostics and exports. */
  format?: NetlistFormat;
  devices: AnalogDevice[];
  namedNets?: Map<number, string> | Record<number, string>;
  /** Ports to draw as I/O pins. */
  ports?: CircuitPort[];
  /** Hierarchy blocks (floorplan regions or subcircuit instances). */
  blocks?: HierarchyBlock[];
  /** Block id → child module/subcircuit name, when one is known. */
  blockModules?: Map<string, string> | Record<string, string>;
  vdd?: string;
  gnd?: string;
  params?: Record<string, number>;
  /** Keep the original parsed document for exports that need it. */
  document?: NetlistDocument;
}

export function circuitFromDevices(options: CircuitFromDevicesOptions): CircuitModel {
  const moduleName = options.moduleName ?? options.document?.topModule ?? "top";
  const vdd = options.vdd ?? "VDD";
  const gnd = options.gnd ?? "GND";
  const format = options.format ?? options.document?.format ?? "spice";

  // Deep-copy the device records: layout and exports may add instance names
  // (duplicate resolution) without mutating the caller's extraction result.
  const devices = options.devices.map((device) => ({
    ...device,
    terminals: (device.kind.startsWith("bjt_") ? device.terminals.slice(0, 3) : device.terminals)
      .map((terminal) => ({ ...terminal })),
  }));

  const namedNets = new Map<number, string>();
  if (options.namedNets instanceof Map) {
    for (const [id, name] of options.namedNets) namedNets.set(id, name);
  } else if (options.namedNets) {
    for (const [id, name] of Object.entries(options.namedNets)) {
      const netId = Number(id);
      if (Number.isFinite(netId)) namedNets.set(netId, name);
    }
  }

  const bag = new DiagnosticBag();
  uniquifyDevices(devices, bag);

  for (const device of devices) {
    for (const terminal of device.terminals) {
      if (terminal.netId >= 0 && !namedNets.has(terminal.netId)) {
        namedNets.set(terminal.netId, `net${terminal.netId}`);
      }
    }
  }

  const ports = (options.ports ?? []).map((port) => ({ ...port }));
  for (const port of ports) namedNets.set(port.netId, port.name);

  const blocks = (options.blocks ?? []).map((block) => ({
    ...block,
    nets: block.nets.map((net) => ({ ...net })),
  }));

  const blockModules = new Map<string, string>();
  if (options.blockModules instanceof Map) {
    for (const [id, module] of options.blockModules) blockModules.set(id, module);
  } else if (options.blockModules) {
    for (const [id, module] of Object.entries(options.blockModules)) blockModules.set(id, module);
  }

  const netMap = new Map<number, CircuitNet>();
  for (const [id, name] of namedNets) netMap.set(id, { id, name, terminals: [] });
  for (const port of ports) {
    if (!netMap.has(port.netId)) netMap.set(port.netId, { id: port.netId, name: port.name, terminals: [] });
  }
  for (const device of devices) {
    const deviceName = device.instanceName ?? device.id;
    for (const terminal of device.terminals) {
      if (terminal.netId < 0) continue;
      let net = netMap.get(terminal.netId);
      if (!net) {
        net = { id: terminal.netId, name: namedNets.get(terminal.netId) ?? `net${terminal.netId}`, terminals: [] };
        netMap.set(terminal.netId, net);
      }
      net.terminals.push({ device: deviceName, terminal: terminal.name });
    }
  }

  const bulkNets = standardMosBulkNets({
    nets: [...netMap.values()],
    ports,
    power: { vdd, gnd },
  });
  attachInferredMosBulk(devices, bulkNets, (netId, device) => {
    const net = netMap.get(netId);
    if (net) net.terminals.push({ device: device.instanceName ?? device.id, terminal: "B" });
  });

  const document: NetlistDocument = options.document ?? {
    format,
    topModule: moduleName,
    modules: [{
      name: moduleName,
      ports: ports.map((port) => port.name),
      instances: [],
      params: { ...(options.params ?? {}) },
      line: 1,
    }],
    diagnostics: [],
  };

  return {
    moduleName,
    format,
    devices,
    namedNets,
    nets: [...netMap.values()].sort((a, b) => a.id - b.id),
    ports,
    blocks,
    blockModules,
    diagnostics: bag.items,
    params: { ...(options.params ?? {}) },
    power: { vdd, gnd },
    flattened: blocks.length === 0,
    document,
  };
}

/** Compatibility wrapper for the original mmo-chip-a entry point. */
export function parseNetlistToDevices(
  text: string,
  options: CircuitOptions & { format?: NetlistFormat | "auto"; name?: string } = {},
): { devices: AnalogDevice[]; namedNets: Map<number, string> } {
  const circuit = loadCircuit(text, options);
  return { devices: circuit.devices, namedNets: circuit.namedNets };
}
