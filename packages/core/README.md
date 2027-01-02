# netlistdraw

**Automatic schematic generation from SPICE netlists.**

Parse SPICE/CDL/Spectre netlists, or bring your own extracted devices, then lay
out an analog circuit with semantic recognition (mirrors, differential pairs,
cascodes, active loads) on top of ELK, and export SVG, PNG, an Analog Canvas
project, or RNL.

This package is the headless engine. It has no DOM dependency and runs in the
browser and in Node. The interactive React canvas lives in
[`@netlistdraw/react`](https://www.npmjs.com/package/@netlistdraw/react); the
PNG and the optional RNL companion are available from `netlistdraw/node`.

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
- Native RNL 0.4 in a browser or Node, from netlist text

## Native RNL

```ts
import { generateSchematic } from "netlistdraw";

const result = await generateSchematic(source, {
  output: { format: "rnl", rnl: { content: "both" } },
});
if (!result.ok) throw new Error(result.diagnostics[0].message);
const annotatedNetlist = result.rnl;
```

`output.rnl.content` takes one `RnlContent` value:

- `layout` (default) places standard symbols, ports, junctions and explicit
  wire paths. Automatic engine selection prefers semantic routing even for
  passive networks. `output.showMosBulk` shows real supply-tied body pins.
  A three-node MOS stays three-terminal.
- `semantics` writes the detector's `@AS` uses without geometry. With no
  matches only the header is added. The standard package provides definitions
  for differential pairs, mirrors, cascodes, inverters, cross-coupled pairs
  and diode-connected devices. The diode-connected definition requests routing
  without asserting a direct tie. Local definitions retain active-load,
  gain-stage and shared-bias members in detector order without assertions.
- `both` adds the same low-priority uses alongside normal-priority layout.
  A successful export does not certify the matches. Run `rnl check` to see
  missing roles or assertion violations. In semantics-only decks, automatic
  symbol selection can also warn about an absent body on a three-node MOS.

The native writer preserves the original text and requires one flat deck or
one subcircuit. It supports R/C/L/V/I/D, MOS and bipolar symbols. An X
call must already resolve to a transistor in the circuit model. External
calls, empty interfaces and nested circuits get separate diagnostics.
Explicit model cards take precedence. Without a card, the writer recognizes
npn/pnp and unambiguous MOS tokens (nch/pch, nfet/pfet, nmos/pmos) separated
by underscores, dots or hyphens, such as `nch_lvt_test`. Use the
original dialect in `output.rnl.format` or leave it unset. Unsupported
inputs return `ok: false` with diagnostics and no `rnl` text.

In Node, `generateSchematicNode` also accepts `output.rnl.backend`.
Choose `"analog-canvas"` or pass `mcpPath` or `headlessPath` to use the
external project converter. Its `exportRnl(project, options)` entry point
is unchanged. Content selection is specific to native export.

## License

MIT. See `LICENSE`, `NOTICE.md` and `THIRD_PARTY.md`.

Project: <https://github.com/flxkrlv/NetlistDraw> · Demo: <https://flxkrlv.github.io/NetlistDraw/>
