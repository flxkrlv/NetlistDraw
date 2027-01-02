import { transformPin, type DeviceOrientationLike, type Point } from "../../layout/engine";
import type { SchematicScene, SceneNode } from "../../scene";
import { mosType, pinForTerminal } from "../../symbols/templates";
import { grid, point, routeNet, type Pin, type Segment } from "./wires";
import { ref, RnlError } from "./syntax";

// transformPin rotates clockwise on screen and then reflects. RNL mirrors
// first and uses a counterclockwise rotation in a y-up coordinate system.
const codes = {
  none: ["R0", "R270", "R180", "R90"],
  h: ["MY", "MYR90", "MX", "MXR90"],
  v: ["MX", "MXR90", "MY", "MYR90"],
};

export function orientation(o?: DeviceOrientationLike): string {
  return o ? codes[o.flip][o.rot / 90] : "R0";
}

const symbols: Record<string, string> = {
  resistor: "RESISTOR", capacitor: "CAPACITOR", inductor: "INDUCTOR",
  voltage_source: "VOLTAGE_SOURCE", current_source: "CURRENT_SOURCE",
  diode: "DIODE", zener: "ZENER_DIODE", schottky: "SCHOTTKY_DIODE",
  bjt_npn: "NPN", bjt_pnp: "PNP",
};

interface Label {
  id: string;
  at: Point;
  orient: string;
}

/** Estimate the standard horizontal name box. Prefer the default position;
 * when a wire crosses it try below, on the gate side, then further out. */
function avoidWires({ id, at, orient }: Label, segments: Segment[]): string | undefined {
  if (orient !== "R0" && orient !== "MY") return;
  const sign = orient === "MY" ? -1 : 1;
  const width = (id.length - 1) * 0.78;
  const offsets = [[0.5, 1.05], [0.5, -1.75], [-2.7, 1.05], [-2.7, -1.75], [2.55, 1.05], [2.55, -1.75]];
  for (const [i, [offset, dy]] of offsets.entries()) {
    const dx = sign * offset;
    const x = at.x + dx, y = at.y + dy;
    const far = x + Math.sign(dx) * width;
    const blocked = segments.some(([a, b]) =>
      Math.min(a.x, b.x) < Math.max(x, far) + 0.2 && Math.max(a.x, b.x) > Math.min(x, far) - 0.2 &&
      Math.min(a.y, b.y) < y + 1 && Math.max(a.y, b.y) > y - 0.25);
    if (blocked) continue;
    if (i === 0) return;
    const align = dx > 0 ? "start" : "end";
    return `${id} @TEXT("\${name}", key="name", dx=${dx}, dy=${dy}, halign="${align}");`;
  }
}

export function layoutStatements(scene: SchematicScene, ports: string[]): string[] {
  const portKey = (name: string) => scene.circuit.format === "spectre" ? name : name.toLowerCase();
  const untagged = new Map(ports.map(p => [portKey(p), p]));
  const output: string[] = [];
  const labels: Label[] = [];
  const pins = new Map<number, Pin[]>();
  const segments: Segment[] = [];
  const add = (net: number, pin: Pin) => {
    if (!pins.has(net)) pins.set(net, []);
    pins.get(net)!.push(pin);
  };
  if (scene.nodes.filter(n => n.kind === "device").length !== scene.devices.length) {
    throw new RnlError("Layout is missing one or more devices.");
  }

  function place(node: SceneNode, index: number) {
    const { key, template, device } = node;
    const pos = scene.positions[key], o = scene.orientations[key];
    const orient = orientation(o);
    if (!template || !pos) throw new RnlError(`No symbol or position for ${key}.`);
    const world = (pin: { dx: number; dy: number }) => {
      const p = transformPin(pin, template.width, template.height, o);
      return { x: pos.x + p.dx, y: pos.y + p.dy };
    };
    const placement = (p: Point) => `@PLACE${point(p)} => @ORIENT("${orient}");`;

    if (node.kind === "io" || node.kind === "power") {
      const net = device?.terminals[0].netId ?? Number(key.slice(3));
      const label = scene.namedNets.get(net);
      if (!label) throw new RnlError(`Missing net name for ${key}.`);
      const id = "%v" + index, name = "&" + ref(label);
      const port = untagged.has(portKey(label));
      const symbol = node.kind === "io" ? (port ? "IO_PORT" : "NET_LABEL")
        : (node.powerKind === "gnd" ? "GROUND" : "SUPPLY");
      if (symbol === "IO_PORT") untagged.delete(portKey(label));
      const raw = world(template.pins[0]), at = grid(raw);
      add(net, { name: id + "::pin", raw, at });
      output.push(`${id} = $${symbol} @ATTACH ${name} => ${placement(at)}`);
      return;
    }

    if (!device) throw new RnlError(`Unsupported block ${key}.`);
    const id = "#" + ref(key);
    const mos = device.kind === "mos";
    const bulk = mos && template.pins.some(p => p.pid === "B");
    const symbol = mos ? mosType(device)?.toUpperCase() + (bulk ? "_4TERM" : "") : symbols[device.kind];
    if (!symbol) throw new RnlError(`No standard symbol for ${key}.`);
    const bipolar = device.kind === "bjt_npn" || device.kind === "bjt_pnp";
    const names = mos ? "dgsb" : bipolar ? "cbe" : symbol.endsWith("DIODE") ? "ak" : "pn";
    const terminals = device.terminals.filter(t => !(mos && !bulk && t.name === "B"));
    const local = terminals.map(t => {
      const pin = pinForTerminal(device, t.name, template);
      if (!pin) throw new RnlError(`Missing pin ${key}:${t.name}.`);
      return pin;
    });
    // Use the conduction axis and gate/base height, not the template box centre.
    const origin = mos || bipolar ? { dx: local[0].dx, dy: local[1].dy } : {
      dx: (local[0].dx + local[1].dx) / 2, dy: (local[0].dy + local[1].dy) / 2,
    };
    const center = world(origin), at = grid(center);
    output.push(`${id} @SET-SYMBOL $${symbol} => ${placement(at)}`);
    if (mos) labels.push({ id, at, orient });

    terminals.forEach((t, i) => {
      const raw = world(local[i]);
      // Standard MOS body pin is at the origin. Gate/base lead is three
      // units long; the other standard leads end two units from the origin.
      const length = i === 3 ? 0 : (mos || bipolar) && i === 1 ? 3 : 2;
      const dx = Math.sign(raw.x - center.x), dy = Math.sign(center.y - raw.y);
      const x = at.x + length * dx, y = at.y + length * dy;
      add(t.netId, { name: id + "::" + names[i], raw, at: { x, y }, dx, dy });
    });
  }

  scene.nodes.forEach(place);
  for (const port of untagged.values()) output.push(`&${ref(port)} @REMOVE-FROM $PORT_FILL_SET;`);
  for (const [net, terminals] of pins) {
    const name = scene.namedNets.get(net);
    if (!name) throw new RnlError(`Missing name for net ${net}.`);
    const wire = scene.wires.get(net);
    // A singleton has no tree. Place a label explicitly so the drawing
    // can be rendered without solving for an automatic label stub.
    if (terminals.length === 1 && !wire?.polylines.length) {
      const { name: pin, at, dx = 0, dy = 0 } = terminals[0];
      const end = { x: at.x + dx, y: at.y + dy };
      const turn = dx ? (dx > 0 ? "R180" : "R0") : (dy > 0 ? "R270" : "R90");
      const tag = "%n" + net;
      output.push(`${tag} = $NET_LABEL @ATTACH &${ref(name)} => @PLACE${point(end)} => @ORIENT("${turn}");`,
        `&${ref(name)} @WIRE(mode="straight") {${pin} ${tag}::pin};`);
      segments.push([at, end]);
    } else {
      routeNet(name, terminals, wire, output, segments);
    }
  }
  for (const label of labels) {
    const override = avoidWires(label, segments);
    if (override) output.push(override);
  }
  return output;
}
