import { recognizeAnalogStructures, transistor } from "../../layout/topology";
import type { SchematicScene } from "../../scene";
import { ref } from "./syntax";

/** Preserve the detector's matches, including incomplete roles and mismatched devices.
 * RNL checks the claims independently of our drawing. */
export function semanticStatements(scene: SchematicScene): string[] {
  const matches = scene.layout.structures ??
    recognizeAnalogStructures(scene.devices, scene.namedNets, scene.layout.options);
  const high = new Set(scene.devices.filter(d => transistor(d)?.high).map(d => d.instanceName ?? d.id));
  const definitions = new Set<string>();
  const uses: string[] = [];
  const id = (name: string) => "#" + ref(name);
  const group = (names: string[]) => "{" + names.map(id).join(" ") + "}";
  const use = (roles: string, definition: string) =>
    uses.push(`${roles} @AS(priority="low") ${definition};`);

  // The detector lists stacks top to bottom, whereas RNL orders them by role.
  const sourceOf = new Map<string, string>();
  for (const { kind, devices: [upper, lower] } of matches) {
    if (kind !== "cascode") continue;
    if (high.has(upper)) sourceOf.set(lower, upper);
    else sourceOf.set(upper, lower);
  }

  for (const { kind, devices } of matches) {
    const [a, b, tail] = devices;
    const polarity = high.has(a) ? "P" : "N";
    switch (kind) {
      case "diode-connected":
        use(id(a), "$DIODE_CONNECTED");
        break;
      case "current-mirror":
        use(`${id(a)}(ref) ${group(devices.slice(1))}(out)`, "$CURRENT_MIRROR_" + polarity);
        break;
      case "differential-pair":
        use(`${id(a)}(left) ${id(b)}(right)` + (tail ? ` ${id(tail)}(tail)` : ""), "$DIFFERENTIAL_PAIR_" + polarity);
        break;
      case "cross-coupled":
        use(`${id(a)}(left) ${id(b)}(right)`, "$CROSS_COUPLED_PAIR");
        break;
      case "cascode": {
        const [source, cascode] = high.has(a) ? [a, b] : [b, a];
        use(`${id(source)}(source) ${id(cascode)}(cascode)`, "$CASCODE");
        break;
      }
      case "cascode-mirror": {
        const bases = devices.map(d => sourceOf.get(d)!);
        use(`${id(bases[0])}(ref) ${group(bases.slice(1))}(out) ${id(a)}(refcascode) ${group(devices.slice(1))}(outcascode)`,
          "$CASCODE_CURRENT_MIRROR_" + polarity);
        break;
      }
      case "inverter":
        use(`${id(a)}(pmos) ${id(b)}(nmos)`, "$CMOS_INVERTER");
        break;
      case "gain-stage":
      case "shared-bias":
      case "active-load": {
        // These matches have no exact standard equivalent. Keep the ordered
        // members in a local definition without asserting a stronger topology.
        const name = "%nd_" + kind.replace("-", "_");
        definitions.add(`${name} = @DEFINE(roles=[["{members}", "instance"]]) {};`);
        use(group(devices), name);
        break;
      }
    }
  }
  return [...definitions, ...uses];
}
