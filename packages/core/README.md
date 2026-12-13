# netlistdraw

**Automatic schematic generation from SPICE netlists.**

Parse SPICE/CDL/Spectre netlists, or bring your own extracted devices, then lay
out an analog circuit with semantic recognition (mirrors, differential pairs,
cascodes, active loads) on top of ELK, and export SVG, PNG, an Analog Canvas
project, or RNL.

This package is the headless engine. It has no DOM dependency and runs in the
browser and in Node. The interactive React canvas lives in
[`@netlistdraw/react`](https://www.npmjs.com/package/@netlistdraw/react); the
Node-only PNG/RNL helpers are exported from `netlistdraw/node`.

## Install

```sh
npm install netlistdraw
```

## Quick start

From netlist text:

```ts
import { generateSchematic } from "netlistdraw";

const result = await generateSchematic(netlistText, {
  layout: { engine: "auto", rails: "auto" },
  output: { format: "svg" },
});
console.log(result.layout.engine, result.layout.structures, result.svg);
```

From devices you already extracted (no netlist text, no re-parsing):

```ts
import { circuitFromDevices, layoutCircuit, buildScene } from "netlistdraw";

const circuit = circuitFromDevices({
  moduleName: "top",
  devices,        // AnalogDevice[]
  namedNets,      // Map<number, string>
  ports,          // CircuitPort[]
  blocks,         // HierarchyBlock[] (floorplan regions, optional)
  vdd: "VDD",
  gnd: "GND",
});

const layout = await layoutCircuit(circuit, { engine: "auto", rails: "auto" });
const scene = buildScene(circuit, layout, { title: "top" });
```

`buildScene` returns a `SchematicScene`; feed it to the React canvas, the SVG
renderer (`renderSchematicSvg`), or the exporters (`exportAnalogCanvas`,
`sceneToLayoutDocument`).

## Layout options

- `engine`: `"auto"` (semantic, default), `"semantic"`, `"elk"`
- `rails`: `"auto"`, `"continuous"`, `"distributed"`
- `vdd`, `gnd`, `ioNetIds`, `showIo`, hierarchy `blocks`/`cells`

Semantic layout keeps the classic ELK path for anything it does not recognize,
so unknown devices and complex analog ICs still lay out.

## Exports

- SVG (string)
- PNG (Node only, via `netlistdraw/node`, needs optional `sharp`)
- Analog Canvas project (`exportAnalogCanvas`)
- Neutral layout document (`sceneToLayoutDocument`)
- RNL (Node only, invokes a local analog-canvas checkout)

## License

MIT. See `LICENSE`, `NOTICE.md` and `THIRD_PARTY.md`.

Project: <https://github.com/flxkrlv/NetlistDraw> · Demo: <https://flxkrlv.github.io/NetlistDraw/>
