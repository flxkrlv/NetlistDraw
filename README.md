# NetlistDraw

**Automatic Schematic Generation from SPICE Netlists**

[Live demo](https://flxkrlv.github.io/NetlistDraw/) ·
[Gallery benchmark](https://flxkrlv.github.io/NetlistDraw/benchmark/) ·
[Editable Analog Canvas export](#continue-editing-in-analog-canvas) ·
[Related project: mmo-chip-a](https://github.com/flxkrlv/mmo-chip-a)

NetlistDraw turns SPICE, CDL, and Spectre netlists into readable schematics.
It recognizes analog structures from device and terminal connectivity, uses
them to guide placement and wiring, and falls back to ELK when the semantic
layout doesn't apply. Export to SVG, PNG, Analog Canvas, or RNL. The browser
app processes netlists locally.
For a detailed explanation of the algorithms, design decisions and
limitations, see the [technical article on Habr (in Russian)](https://habr.com/ru/articles/1126046/).

![Side by side in Analog Canvas: native netlist import and NetlistDraw auto-layout for AMSchem Bandgap 14, DISO easy 01, LDO medium 02, and a bipolar OTA](docs/images/analog-canvas-layout-examples.gif)

Both views are captured in the published Analog Canvas editor. The left shows
the native **SPICE / SCS** import with routing guides; the right opens the
editable, placed-and-wired Project that NetlistDraw generated from the same
file. The [AMSchem demo copies](examples/amschem/README.md#analog-canvas-comparison)
add generic device models and placeholder values so both tools can open them.

## Try it online

Open the [NetlistDraw live demo](https://flxkrlv.github.io/NetlistDraw/). Choose
a built-in example or paste a netlist, adjust layout and spacing from the gear
menu, then generate and export the schematic. Presets generate automatically.

Under **Canvas settings → Layout → Analog placement version**, choose **v1**
(legacy, default), **v2** (supply-oriented), **v3** (supply domains), or **v4**
(experimental independent groups and routed placement comparison). The
setting is saved in the browser. It applies to top-to-bottom layouts with the
Automatic or Analog engine. The footer shows the actual layout used, including
fallbacks. Opening a built-in example lays out unlocked devices and routes
wires with the current settings, just like **Arrange**. Locked positions and
manual orientations are retained.

The demo is published with GitHub Pages from `.github/workflows/deploy-pages.yml`.
Each push to `main` deploys the static app.

## Analog layout

**Automatic** tries the semantic engine first. It aligns current paths, turns
differential inputs outward and faces mirror devices toward their shared
control net. When it cannot lay out a circuit, Auto uses ELK's layered layout
and orthogonal routing. The two-section RC ladder is an example of this path.
If every ELK configuration fails, a basic grid layout is the last fallback.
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

| Package | Current version | Contents |
|---|---|---|
| [`netlistdraw`](https://www.npmjs.com/package/netlistdraw) | `0.2.4` | parser, semantic/ELK layout, scene, SVG/PNG/Analog Canvas/RNL export (headless) |
| [`@netlistdraw/react`](https://www.npmjs.com/package/@netlistdraw/react) | `0.2.6` | interactive React canvas: pan/zoom, drag, rotate, flip, lock, find, exports |
| [`@netlistdraw/cli`](https://www.npmjs.com/package/@netlistdraw/cli) | `0.2.2` | the `netlistdraw` command for scripts and CI |

Current GitHub release: [NetlistDraw v0.2.3](https://github.com/flxkrlv/NetlistDraw/releases/tag/v0.2.3).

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

### Native RNL 0.4

The CLI and `generateSchematic` can add a drawing to the comments of a
single SPICE/CDL or Spectre circuit. The netlist supplies the connections.
The default exporter runs in process and needs no editor or RNL installation.

```sh
netlistdraw examples/diff-pair.sp -o pair.rnl
netlistdraw examples/diff-pair.sp --format rnl --rnl-content semantics -o pair-intent.sp
netlistdraw examples/diff-pair.sp --format rnl --rnl-content both -o pair-checked.sp
```

Choose `layout` (default) for a drawing, `semantics` for the detector's
matches without placement or wires, or `both` to review those matches on
the drawing. With the optional [RNL CLI](https://github.com/rich-netlist/rnl),
try `rnl render pair.rnl --png -o drawings`, `rnl solve pair-intent.sp -o solved`
or `rnl check pair-checked.sp`. The `semantics` and `both` modes preserve the
detector's matches, so an incomplete match such as a differential pair
without a `tail` can cause `rnl check` or `rnl solve` to report an error and exit nonzero.

Native export expects an unannotated deck in the input dialect. Keep a
title line in SPICE. Existing RNL, hierarchy, includes, protected sections,
mixed dialects and uncertain device mappings produce diagnostics. The
previous Node companion remains available with `--rnl-backend analog-canvas`
or an explicit companion path. See the [CLI options](packages/cli/README.md)
and [API](packages/core/README.md#native-rnl).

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

Placement can optionally use precomputed DC node voltages through
`layout: { electricalHints: { nodes: { VDD: { voltage: 20 }, OUT: { voltage: 10 } }, influence: "balanced" } }`;
`verticalPlacement: { maxRows: 4, mode: "soft" }` adds an independent row
budget. Both are off by default: without them the baseline drawing is
unchanged. NetlistDraw never runs a simulator itself. See the
[layout guide](docs/ANALOG_LAYOUT.md#optional-electrical-hints-and-vertical-placement)
for the hint fields, vertical potential ordering and diagnostic behavior.

### Supply-oriented placement v3 (experimental; frozen v2 comparison)

Set `layoutShape: "analog" | "compact" | "wide"` on `layoutCircuit`,
`runInteractiveLayout` or `InteractiveAnalogSchematic` to use the
supply-oriented placement path with OP relations applied before geometry.
With `layoutShape` set, the production path is **v3**: group-based 2D packing
with occupied interval maps, keepouts/rails/locks, multiple candidate orders,
deterministic refinement and 3–5 routed finalists plus a control (no modulo or
band folding). Pass `placementVersion: "v2"` explicitly to reproduce the
frozen v2 solver for A/B comparison. Omitting `layoutShape` keeps the legacy
path unchanged and selectable as the control. Options are plain serializable
data, validated (`validateLayoutShape`, `validateVerticalPlacement`) and never
mutated; `verticalPlacement` is omitted when no row limit is wanted. Soft
limits report documented exceeds; Strict limits either fit or return a valid
drawing with `strictFailure: true` and a classified reason — never a false
success. Unsupported inputs fall back to legacy/ELK/grid with diagnostics
(`placementVersion: "v1"`, `layoutShape: "legacy"`, reason). Diagnostics
expose `search` (natural/baseline/selected rows, candidate/cost breakdown,
request flags, rails by domain, OP relation counts, timings), `measuredRows`
on the final scene and per-net rail reasons.
See the
[layout guide](docs/ANALOG_LAYOUT.md#supply-oriented-placement-v3-experimental-frozen-v2-comparison)
for the full option priority, fallback, validation and diagnostics reference.
The MMO-CHIP-A v3 report documents the static gallery and Gate E/F benchmark
status (P0 met, P1 timing FAIL; v3 remains experimental and the public default
is unchanged).

Releases are published from tags (`v*`) by `.github/workflows/release.yml`.

## Continue editing in Analog Canvas

NetlistDraw exports placed symbols, wires and Cells as an editable
[Analog Canvas](https://analog-canvas.tokenzhang.com/editor) project.
Try these examples:

| Circuit | Auto layout | Files |
|---|---|---|
| AMSchem Bandgap 14 | Semantic | [Demo Spectre](examples/amschem/canvas-demo/AMSchem-Bandgap-14-demo.scs) · [Analog Canvas](examples/amschem/canvas-demo/AMSchem-Bandgap-14.icproj.json) |
| AMSchem DISO easy 01 | Semantic | [Demo Spectre](examples/amschem/canvas-demo/AMSchem-DISO-easy-01-demo.scs) · [Analog Canvas](examples/amschem/canvas-demo/AMSchem-DISO-easy-01.icproj.json) |
| AMSchem LDO medium 02 | Semantic | [Demo Spectre](examples/amschem/canvas-demo/AMSchem-LDO-medium-02-demo.scs) · [Analog Canvas](examples/amschem/canvas-demo/AMSchem-LDO-medium-02.icproj.json) |
| Bipolar OTA | Semantic | [SPICE](examples/bipolar-ota.sp) · [Analog Canvas](examples/bipolar-ota.icproj.json) |

1. In NetlistDraw, choose **Export → Analog Canvas project** and click **Download**.
2. In Analog Canvas, choose **File → Import → Project File…** and select the
   `.icproj.json`. Edit it there and use **File → Export → Project File…** to
   save a local copy.

The CLI can generate the same project:

```sh
npx @netlistdraw/cli examples/diff-pair.sp --name "Differential pair" -o diff-pair.icproj.json
```

Three-terminal MOS lines (SPICE shorthand that lists only D, G, S) are read
as four-terminal devices whose body is tied to the matching supply rail when
that rail is unambiguous (`vdd`/`vcc`/`avdd`/`dvdd`/`vin` for PMOS,
`vss`/`gnd`/`vee`/`0`/`avss`/`dgnd` for NMOS). If the netlist names competing
supplies in the same domain, no body connection is invented and the device
stays three-terminal.
The interactive canvas and Analog Canvas export use a three-terminal MOS
presentation for standard, unambiguous supply-tied bulk pins. The canvas
settings and shared React component expose “Show matching MOS bulk pins” to
switch back to four-terminal artwork. Bulk membership remains in the
electrical nets. Standard, unambiguous VSS/GND or VDD assignments are hidden
by default, while body-bias nets, ambiguous supplies, and non-standard
connections retain visible bulk leads.
Use `showMosBulk: true` with the export API to force every bulk lead visible.
The CLI accepts `-bulk` (or `--show-mos-bulk`) for the same override.
The examples use generic devices; SKY130 and other PDK-specific device
mappings have not been validated. Use the original netlist for
simulation: model cards and library dependencies are not carried over, and
Analog Canvas can reorder formal supply pins and their matching call arguments
when it writes SPICE.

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
