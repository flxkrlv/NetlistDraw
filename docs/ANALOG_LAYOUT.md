# Reading and evaluating analog schematics

The default layout tries to make the current paths and the control signals
easy to trace. Look at AMSchem DISO easy 01 below. On the right, follow the
two inputs to M3/M2, the shared source connection down to Iss, and the
diode-connected load M1 across to Ma. Vout leaves the opposite branch.

**Left:** original `205fd62`. **Right:** Automatic. Each drawing is scaled to
fit; neither was manually rearranged.

![DISO easy 01 before and after automatic layout](images/diso-comparison.png)

## Choosing a layout

The browser demo exposes the four maintained analog configurations in
**Canvas settings → Layout → Analog placement version**:

| Setting | Core layout options (with `engine: "auto"` or `"semantic"`) |
| --- | --- |
| v1 (default) | Omit `layoutShape` to use legacy semantic placement. |
| v2 | `layoutShape: "analog"`, `placementVersion: "v2"` |
| v3 | `layoutShape: "analog"`, `placementVersion: "v3"` |
| v4 (experimental) | v3 with `experimentalV4: true` and `separateIndependentGroups: true` |

v4 compares an additional routed placement candidate and separates groups
that share confirmed supply rails but have no signal connection. This is a v3
configuration, not a new `placementVersion` API value. The selector is
disabled for ELK and non-top-to-bottom flow; the footer reports the actual
mode if a circuit needs a fallback.

| Canvas settings | CLI / `layout` API value | Behavior |
|---|---|---|
| Layout engine → Automatic | `--engine auto` | Try analog placement for top-to-bottom MOS/BJT drawings. Choose independently for each child cell. |
| Analog | `--engine semantic` | Also try branch placement for passive-only circuits. |
| ELK | `--engine elk` | Use the general layered engine directly. |
| Analog rails → Automatic | `--rails auto` | Keep a common trunk on small circuits. At 12 or more devices, group taps locally if a supply spans multiple rows or more than five column pitches. |
| Continuous | `--rails continuous` | One marker and one connected tree per used supply. |
| Distributed | `--rails distributed` | Group nearby taps by row, retaining short shared buses. Also requests analog placement for passive-only circuits in automatic mode. |

Use `layout: { engine: "auto", rails: "continuous" }` with `generateSchematic`
or pass the two fields directly to `layoutCircuit`. Inspect `layout.engine`
for the actual engine and `layout.structures` for its matches. `cells: true`
includes child scenes. A hierarchy container, non-`DOWN` direction, unsupported
symbol geometry, or unsuccessful analog route goes to ELK. ELK can lower
compaction or change strategy before using a grid as a last resort. Its
power wiring is continuous. The ELK strategy, compaction, edge clearances
and straight-edge controls are ELK settings. Device and layer spacing also
influence analog pitch. The web app has its own persisted spacing preferences.

Supply names `VDD`/`VCC` and `0`/`GND`/`VSS`/`VEE` are recognized without
regard to case. Additional exact names can be provided with `--vdd` and
`--gnd` or the corresponding generation options. Classification does **not**
combine net IDs. Two ground-like names can represent different potentials.
Repeated symbols carry their actual net name; every drawn component of a
distributed supply has a marker. Ordinary nets, including shared gates,
bias, feedback and compensation, remain explicit in every mode.

## Optional electrical hints and vertical placement

`layoutCircuit`, `generateSchematic` and `InteractiveAnalogSchematic` accept
optional precomputed operating-point data; NetlistDraw never solves a circuit
or reads simulator files. The public fields are:

```ts
interface ElectricalLayoutHints {
  nodes: Record<string, { voltage: number; confidence?: number; warnings?: string[] }>;
  influence?: "low" | "balanced" | "high"; // default "balanced"
  referenceVoltage?: number;
  supplyVoltage?: number;
  aliases?: Record<string, string | string[]>;
}

interface VerticalPlacementOptions {
  maxRows?: number;               // validated positive integer
  mode?: "soft" | "strict";       // default "soft"
}
```

Pass them as `electricalHints` and `verticalPlacement` in the layout options.
Without active hints the drawing is byte-for-byte the baseline; `influence:
"low"` applies only high-confidence orientation hints and keeps baseline rows.
With active `balanced` or `high` hints, the legacy semantic path additionally:

- orders rows by descending principal-terminal DC potential (normalized by
  `referenceVoltage`/`supplyVoltage`, or the observed voltage span), so
  supply-referenced devices move toward the top and ground/low-bias devices
  toward the bottom;
- moves structural equality units (mirrors, pairs, active loads, shared bias)
  together, preserves stack order and X columns, and keeps differential tails
  adjacent to their pair; `low` influence never does this;
- recognizes supply-like suffix names such as `VCC_1`/`GND_1` only when their
  hint passes the confidence threshold and sits within 1e-3 of a normalized
  rail; power symbol kinds are then resolved from those potentials and exposed
  in `layout.powerKinds` (legacy rail names and fallback behavior are
  unchanged without active hints or at `low` influence);
- runs the independent row budget after the vertical remap. `soft` is
  best-effort, while `strict` records `strictFailure` and still returns a
  valid drawing.

Unknown, ambiguous or invalid hints are ignored and never treated as 0 V.
Diagnostics on `layout.diagnostics` report `operatingPoint` status, mapped
nets, ignored hints, influence, row-budget results and semantic-group counts.
The optional voltage overlay is independent of placement and excluded from
exports unless explicitly requested (`renderSchematicSvg` with
`showNodeVoltages` and `electricalHints`, or the React canvas prop).

## Supply-oriented placement v3 (experimental, frozen v2 comparison)

A second placement path is available when `layoutShape` is explicitly set.
The default public behavior is unchanged: omitting `layoutShape` runs the
legacy path above, which remains selectable as the A/B control. With
`layoutShape` set, the production path is **v3**: group-based 2D packing with
occupied interval maps, keepouts/rails/locks, multiple candidate orders,
deterministic refinement and 3–5 diverse routed finalists plus a control, with
no modulo or band folding. Pass `placementVersion: "v2"` explicitly to
reproduce the frozen v2 solver for comparison. NetlistDraw core,
`@netlistdraw/react` (`InteractiveAnalogSchematic` prop `layoutShape`) and
MMO-CHIP-A share this implementation; no placement logic is duplicated in the
host. v3 remains experimental (Gate E verdict: P0 met, P1 fixed Large Analog
timing FAIL); the public default is not switched.

```ts
type LayoutShape = "analog" | "compact" | "wide";
type RowLimitMode = "soft" | "strict";

interface VerticalPlacementOptions {
  maxRows?: number;            // validated positive integer; omitted = no limit
  mode?: "soft" | "strict";    // default "soft"
}

// layoutCircuit(circuit, options) / runInteractiveLayout(..., options)
const options = {
  engine: "semantic",        // or "auto"; "elk" ignores layoutShape
  layoutShape: "analog" as const, // "analog" | "compact" | "wide" -> v3 production
  placementVersion: "v3" as const, // optional: "v3" default; "v2" freezes the v2 solver
  rails: "auto" as const,         // "auto" | "continuous" | "distributed"
  electricalHints: { nodes: { VDD: { voltage: 5 } }, influence: "balanced" as const },
  verticalPlacement: { maxRows: 4, mode: "strict" as const }, // omit for no limit
  // keep devices at fixed top-left coordinates (same origin as positions)
  lockedPositions: { M1: { x: 100, y: 80 } } as Record<string, { x: number; y: number }>,
};
```

Priority and combinations:

- `engine: "elk"` always uses ELK; `layoutShape` has no effect (options are
  still validated).
- `engine: "auto" | "semantic"` with `layoutShape` omitted uses the legacy
  path unchanged (including legacy `verticalPlacement` behavior).
- `engine: "auto" | "semantic"` with `layoutShape` set runs v3 (or frozen v2
  when `placementVersion: "v2"` is explicit). If the requested version cannot
  handle the input (hierarchy blocks, non-`DOWN` direction, <2-terminal
  devices, missing/unsupported symbol template, missing locked coordinates,
  extreme gaps, failed scene invariant) it falls back to legacy
  semantic/ELK/grid. Fallback diagnostics record `layoutShape: "legacy"`,
  `placementVersion: "v1"`, `requestedShape`, the reason, and for Strict
  `strictFailure: true` / `satisfied: false` — legacy folding is never reported
  as a successful Strict result.
- Shape semantics: `analog` (Auto) derives natural height from structure and
  chooses by quality (supply-oriented); `compact` packs denser; `wide`
  prioritizes horizontal growth/lower height without creating a second shelf
  from column count. None is an aspect-ratio setting. `rails: "auto"` in v3
  picks global continuous buses for a single confirmed domain and
  local/distributed taps for multi-domain or ambiguous cases, with per-net
  reasons and explicit priority; Vref/boosted gates are not treated as
  supplies. `continuous` emits one connected bus per net outside the device
  shell; `distributed` groups local taps. Explicit `rails: "auto"` on frozen
  v2 keeps v2's continuous behavior.
- `electricalHints.influence` is `low` (orientation-only), `balanced`
  (default) or `high`. Constraints and candidate ranking receive OP relations
  before geometry; conflicts/cycles are logged, equal/unusable hints invent no
  relations and leave geometry identical to OP Off.
- `verticalPlacement`: omitted or no positive `maxRows` means no active limit
  and returns the unbounded baseline control point unchanged. Under an active
  limit a fresh search runs: `soft` may exceed with an explicit reason/warning
  (and keeps the baseline if a fitting reduction grows length >15% or width
  >25% without structural/crossing improvement); `strict` must fit or returns
  a valid drawing with `strictFailure`, `satisfied: false` and a reason.
  `excludeKeys` keys require matching `lockedPositions`; locks are measured in
  the assembled scene (`search.lockedRowsVerified`).

Validation and immutability:

- `validateLayoutShape` rejects anything other than
  `undefined | "analog" | "compact" | "wide"` with `RangeError`.
- `validateVerticalPlacement` rejects non-object (`TypeError`), non-positive
  or non-integer `maxRows` (`RangeError`), and modes other than
  `"soft" | "strict"` (`RangeError`).
- Input options are never mutated; returned option objects are fresh.

Diagnostics and serialization:

- `layout.diagnostics` keeps legacy fields and adds `layoutShape`,
  `placementVersion`, `measuredRows` on the final scene, and `search`:
  natural/baseline/selected height, logical rows, candidate count, routed
  finalists, dominance-filtered count, selected candidate, cost breakdown,
  request flags (`binding`, `searchAttempted`, `geometryChanged`,
  `satisfied`), candidate table with reject reasons, distinct normalized
  geometries, refinement moves, supply rails/domains/conflicts with per-net
  reasons, rail mode, OP relation accept/reject/violation counts, timings and
  `strictFailureReason`. Strict failures use the explicit taxonomy
  `proven-conflict`, `search-exhausted`, `missing-locked-coords` or
  unsupported backend; the shared React/MMO guard keeps the last accepted
  scene, edits, locks and persisted state intact on a failure.
- All options and diagnostics are plain JSON values; `lockedPositions` is a
  plain record. Public types (`LayoutShape`, `VerticalPlacementOptions`,
  `RowLimitMode`, `PlacementSearchDiagnostic`, `SupplyRailDiagnostic`,
  `PlacementCostBreakdown`, etc.) and `semanticLayoutV2` /
  `validateLayoutShape` / `measureRowsFromScene` are exported from
  `netlistdraw`.

See `docs/supply-oriented-layout/` in MMO-CHIP-A for the full benchmark,
limitations and migration notes.

## How it works

1. [`topology.ts`](../packages/core/src/layout/topology.ts) indexes the
   typed terminals and polarities. A shared control and source/emitter
   with a diode-connected reference is evidence for a mirror. A common
   supply alone is not a differential pair. Recognizers also describe
   loads, stacks, cascoded mirrors, cross-coupling, shared bias, inverters
   and possible gain stages. These are structural hints, not operating-point
   analysis. `recognizeAnalogStructures(devices, namedNets, power)` is
   available separately.
2. [`placement.ts`](../packages/core/src/layout/placement.ts) combines
   overlapping matches as relative row constraints. Higher priority
   relationships win conflicts. Columns follow conduction paths through
   both recognized and unmatched parts. The placer orders adjacent groups
   using control-flow direction and net span, centers unambiguous tails,
   and packs large drawings in rows of varying height. A mirror reflects
   around the conduction pins, not the symbol bounding boxes.
3. [`semantic.ts`](../packages/core/src/layout/semantic.ts) anchors the
   artwork, flags and named supply groups. [`treeRouter.ts`](../packages/core/src/layout/treeRouter.ts)
   grows each orthogonal tree from the nearest remaining tap using A*
   with direction, turn and crossing costs. The router reserves symbol and
   text lanes. It permits straight perpendicular crossings, not travel
   along another net or turns at a foreign junction. Same-net branches
   receive dots. Separate terminal-to-terminal traces support export.
4. The canvas previews local changes during a drag. On release, rotation,
   flip or undo, [`edits.ts`](../packages/core/src/layout/edits.ts) first
   reserves unaffected routes and repairs incident or obstructed trees.
   It can retry globally or use local routing if the edit leaves too little
   space. `buildScene` applies the same repair for semantic scene overrides.
   Manual overlap and extreme spacing can still require moving a device.

For example, the upper devices here do **not** share a source. The matcher
follows both branches up from the underlying mirror before comparing their
gate nets. The separate bulk paths are intentional.

![Cascoded NMOS mirror with explicit bulk connections](images/cascode-mirror.png)

To extend recognition, add a relationship with a documented member order,
test a positive and a near miss, and consume it in the constraint pass.
Do not replace devices, rename nets or require a disjoint partition. This
lets the tail of a differential pair remain an output of a bias mirror.
The deterministic approach runs locally in the browser without a training
corpus or inference service. Bounded ordering and route retries trade global
optimality for predictable interaction.

### Background

- [Hsu and Lin, MLCAD 2022](https://doi.org/10.1109/MLCAD55463.2022.9900093)
  and [Schemato](https://arxiv.org/html/2411.13899v2) provide context for
  schematic generation and learning-based approaches.
- [ALIGN](http://people.ece.umn.edu/users/sachin/conf/dac19-ALIGN.pdf)
  motivates deriving analog constraints from connectivity. Physical layout
  symmetry and schematic readability have different objectives.
- [EEschematic](https://github.com/eelab-dev/EEschematic) is a practical
  reference for netlist drawing. [ELK Layered](https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html)
  remains useful for arbitrary graphs and hierarchy.

## Reproducible comparison

Run these at the repository root after `npm ci`:

```sh
npm run gallery
node scripts/generate-gallery.mjs auto continuous
node scripts/generate-gallery.mjs auto distributed
node scripts/generate-gallery.mjs elk auto
```

Each run writes raw SVGs, PNGs, a `sheet.png` contact sheet and `metrics.json`
under `testdata/tmp/<engine>-<rails>/`. For the historical run, build the
original core in a separate checkout and use the **current** inspector:

```sh
git worktree add --detach ../nd-original 205fd62
npm --prefix ../nd-original ci
npm --prefix ../nd-original run build:core
node scripts/generate-gallery.mjs auto auto ../nd-original/packages/core/dist/index.js
```

This reads the original checkout's examples and writes `testdata/tmp/baseline/`.
Only the historical raster preview normalizes duplicate SVG attributes.
Compare by scene name, excluding the two new fixtures from paired totals.
The original saved scenes and a rebuild of `205fd62` gave the same totals.

### Original 21 inputs plus four child drawings (345 devices)

| Engine / rails | Crossings | Bends | Wire units | Aligned mirrors or pairs |
|---|---:|---:|---:|---:|
| Original `205fd62` | 683 | 1,069 | 211,530 | 0/27 |
| Automatic / auto | 302 | 1,142 | 174,757 | 27/27 |
| Automatic / continuous | 390 | 1,056 | 193,752 | 27/27 |
| Automatic / distributed | 305 | 1,118 | 163,367 | 27/27 |
| Current explicit ELK | 876 | 1,081 | 236,750 | 0/27 |

Automatic had fewer crossings in 17 drawings, tied in seven and added one
in `bandgap.sp`. The calculation includes symbol, rail and endpoint fixes;
explicit ELK today is not the historical baseline. For example, the old
LM2937 drawing omitted 40 substrate anchors that must now be routed.

| Drawing | Crossings, original → auto | Bends, original → auto | Visual review |
|---|---:|---:|---|
| AMSchem Bandgap 06 | 4 → 4 | 20 → 18 | PNP bases face each other; the resistor network still takes space. |
| AMSchem DIDO medium 02 | 79 → 6 | 66 → 51 | Paired branches are visible; the result is wide. |
| Differential pair | 5 → 0 | 20 → 14 | Matched loads over the pair, centered tail, outward gates. |
| Two-stage op amp | 10 → 1 | 26 → 20 | Trace the first-stage output through compensation to the second stage. Continuous rails give four crossings. |
| `bandgap.sp` | 1 → 2 | 16 → 19 | A compact redraw may still be preferable. |
| LM2937 X1 | 259 → 154 | 210 → 453 | 111 devices. Continuous gives 234 crossings and 362 bends. Review long bias runs at zoom. |
| LMV341 top | 101 → 94 | 206 → 219 | Many boundary flags; ELK falls back to lower compaction. |

### Full current library

With `bipolar-ota.sp` and `cascode-mirror.sp`, there are 23 inputs, four
child drawings and 359 devices. All 27 drawings were generated in each rail
mode. Automatic recorded 303 crossings, continuous 391 and distributed 307.
The automatic engine used analog placement in 25 drawings and ELK in the two
hierarchy containers. All 31 detected mirror/pair groups met the orientation
and row criterion. No manual edits were applied to the measured drawings.

[`inspect-drawing.mjs`](../scripts/inspect-drawing.mjs) merges collinear
overdraw per net, measures Manhattan length and counts corners separately
from T junctions. It checks transformed pin positions against drawn segments,
not the router's claimed endpoints. Straight foreign crossings count once;
touches at ends, dots or shared tracks count as ambiguous contacts. It
checks disconnected components, dot coverage, symbol-box intersections and
wires entering unrelated symbol boxes. Alignment requires a common row and
inward control pins for the outer mirror devices or outward controls for a
pair. This metric does not measure recognition recall or full symmetry.

The original scenes had 273 anchor-to-wire discrepancies, 40 missing
substrate anchors, 31 missing junction dots, three ambiguous contacts and
one unrelated wire entering a symbol box. Anchor discrepancies include small
ELK projection offsets; they are not a count of electrical netlist errors.
The current library had zero of those findings and zero overlapping symbol
boxes in all three modes. [`semantic.test.ts`](../packages/core/test/semantic.test.ts)
also checks terminal membership in the neutral export against the circuit
model and exercises edited scenes. These checks do not prove that the parser
models every dialect, that all labels fit, or that a designer would need no
edits. Visual review here is qualitative, not a timed user study.

### Export boundaries

SVG, PNG and `sceneToLayoutDocument` retain the drawn substrate connections.
The stock Analog Canvas NPN/PNP symbols have only C/B/E. Conversion warns
about missing S pins; do not use that project as a lossless four-terminal
BJT netlist. A hierarchy block with no resolvable signal pins (LMV341 X2)
also produces a warning. Hierarchy uses the existing implicit supply
convention; use `--flatten` to inspect actual subcircuit supply bindings.
Native RNL 0.4 preserves the original netlist and draws a single level.
It uses standard three-pin bipolar symbols and keeps any substrate node
in the source. The optional Analog Canvas backend shares the project
converter's symbol limits.
