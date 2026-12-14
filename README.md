# NetlistDraw

**Automatic Schematic Generation from SPICE Netlists**

[Live demo](https://flxkrlv.github.io/NetlistDraw/) ·
[GitHub repository](https://github.com/flxkrlv/NetlistDraw) ·
[Related project: mmo-chip-a](https://github.com/flxkrlv/mmo-chip-a)

NetlistDraw parses SPICE, CDL, and Spectre netlists, lays out analog circuits
using transistor connectivity and ELK, and exports schematics to SVG, PNG, Analog Canvas, and
RNL. Its browser app is a static single-page application; netlists are
processed locally in the browser.

## Try it online

Open the [NetlistDraw live demo](https://flxkrlv.github.io/NetlistDraw/). Choose
a built-in example or paste a netlist, adjust layout and spacing from the gear
menu, then generate and export the schematic. Presets generate automatically.

The demo is published with GitHub Pages from `.github/workflows/deploy-pages.yml`.
Each push to `main` deploys the static app.

## Analog layout

**Automatic** is the default. It aligns current paths, turns differential
inputs outward and faces mirror devices toward their shared control net.
The same transistor can participate in several structures. In this example
Q5 is both the pair's tail and part of the bias mirror:

![Bipolar OTA with mirror load and mirrored tail](docs/images/bipolar-ota.png)

In **Canvas settings**, choose **Layout engine** and **Analog rails**.
Automatic rails prefer shared trunks and use repeated named supply symbols
on larger, spread-out circuits. **Continuous** requests one connected tree
per supply; **Distributed** uses local groups. Signal, bias and feedback
paths remain wired. ELK is also selectable directly and handles hierarchy
containers and flow directions other than top to bottom.

After `npm run build`, try:

```sh
node packages/cli/dist/main.js examples/opamp-2stage.sp --engine auto --rails continuous -o opamp.svg
node packages/cli/dist/main.js examples/cascode-mirror.sp --engine semantic --rails distributed -o mirror.png
```

```js
import { generateSchematic } from "netlistdraw";

const result = await generateSchematic(text, {
  layout: { engine: "auto", rails: "auto" },
  output: { format: "svg" },
});
console.log(result.layout.engine, result.layout.structures, result.svg);
```

See the [layout guide and before/after comparison](docs/ANALOG_LAYOUT.md)
for the design, measurements, limitations and gallery commands.

## Packages

The engine is published as three npm packages:

| Package | Contents |
|---|---|
| [`netlistdraw`](https://www.npmjs.com/package/netlistdraw) | parser, semantic/ELK layout, scene, SVG/PNG/Analog Canvas/RNL export (headless) |
| [`@netlistdraw/react`](https://www.npmjs.com/package/@netlistdraw/react) | interactive React canvas: pan/zoom, drag, rotate, flip, lock, find, exports |
| [`@netlistdraw/cli`](https://www.npmjs.com/package/@netlistdraw/cli) | the `netlistdraw` command for scripts and CI |

### Install from npm

Install the headless engine in a Node.js project:

```sh
npm install netlistdraw
```

Install the command-line tool globally and render a local SPICE/CDL/Spectre
netlist:

```sh
npm install --global @netlistdraw/cli
netlistdraw ./circuit.sp --engine auto --rails auto --out ./circuit.svg
```

Or run it once without a global install:

```sh
npx @netlistdraw/cli ./circuit.sp --engine auto --out ./circuit.svg
```

To embed the interactive canvas in a React application:

```sh
npm install netlistdraw @netlistdraw/react react react-dom zustand
```

The React canvas accepts a host store, so another application can reuse the
same rendering and editing code while keeping its own persistence and project
model:

```tsx
import { InteractiveAnalogSchematic } from "@netlistdraw/react";

<InteractiveAnalogSchematic
  scene={scene}
  drawings={drawings}
  devices={devices}
  namedNets={namedNets}
  scopeKey={`project:${projectId}`}
  store={myStore}
/>
```

If the devices were extracted elsewhere (for example from a die viewer), build
the model directly instead of serializing to netlist text:

```ts
import { circuitFromDevices, layoutCircuit, buildScene } from "netlistdraw";

const circuit = circuitFromDevices({ devices, namedNets, ports, blocks });
const layout = await layoutCircuit(circuit, { engine: "auto", rails: "auto" });
const scene = buildScene(circuit, layout);
```

Releases are published from tags (`v*`) by `.github/workflows/release.yml`.

## Continue editing in Analog Canvas

NetlistDraw can export a generated schematic as an **Analog Canvas project**.
Choose **Analog Canvas project** in the export selector and download the
`.icproj.json` file, then import it at
[analog-canvas.tokenzhang.com](https://analog-canvas.tokenzhang.com/). You can
continue editing the schematic there as a full project, rather than only viewing
the SVG.

Analog Canvas is also experimenting with exports to commercial EDA tools such
as Virtuoso. Those downstream EDA export paths are experimental features of
Analog Canvas; NetlistDraw exports the editable Analog Canvas project format.

Many thanks and respect to the Analog Canvas authors for building the project
format and editor that make this handoff possible:
[Analog Canvas](https://analog-canvas.tokenzhang.com/).

## Example: Bandgap 06

Here is a compact subcircuit example based on the AMSchem Bandgap 06 benchmark:

```text
subckt base_Bandgap__Bandgap_06 GND V0 VCC
    R3 (net30 net31) resistor
    Q5 (VCC net33 V0) npn
    R2 (net35 net36) resistor
    R1 (net36 GND) resistor
    R4 (V0 net31) resistor
    Q4 (net33 net38 VCC) pnp
    Q1 (net33 net31 net36) npn
    R5 (net31 GND) resistor
    Q2 (net38 net30 net35) npn
    Q3 (net38 net38 VCC) pnp
ends base_Bandgap__Bandgap_06
```

The generated schematic can be exported as an Analog Canvas project and
continued there:

![Generated Bandgap 06 schematic](docs/images/bandgap-06-schematic.png)

## Run locally

Requirements: Node.js 20.19 or newer.

```sh
npm ci
npm run dev:web
```

Build and verify:

```sh
npm run typecheck
npm test
npm run build -w @netlistdraw/web
```

The project is organized as a workspace:

- `packages/core` — parser, circuit model, analog and ELK layouts, SVG and Analog Canvas
  exports
- `packages/cli` — headless command-line interface
- `apps/web` — Vite/React single-page editor
- `examples` — demo netlists, including attributed AMSchem Core40 fixtures

See [`docs/AUDIT_AND_PLAN.md`](docs/AUDIT_AND_PLAN.md) for architecture,
supported features, and the development plan. AMSchem fixture provenance and
the license note are in [`examples/amschem/README.md`](examples/amschem/README.md).

## Links

- **Project:** [NetlistDraw on GitHub](https://github.com/flxkrlv/NetlistDraw)
- **Online app:** [flxkrlv.github.io/NetlistDraw](https://flxkrlv.github.io/NetlistDraw/)
- **Related tool:** [Analog Canvas](https://analog-canvas.tokenzhang.com/)
- **Related:** [mmo-chip-a](https://github.com/flxkrlv/mmo-chip-a)

## License and attribution

NetlistDraw is MIT licensed; see [`LICENSE`](LICENSE), [`NOTICE.md`](NOTICE.md),
and [`THIRD_PARTY.md`](THIRD_PARTY.md). Some example netlists are separately
attributed upstream fixtures; their terms are documented alongside them.
