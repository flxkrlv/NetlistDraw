# Analog Canvas Gallery benchmark

This local benchmark compares the Gallery's authored drawings with the
unchanged, automatic NetlistDraw layout. RNL is intentionally not part of this
baseline. The source Projects are visual references only; automatic layout
uses only the locked **Abstract Spectre** export from each Project.

## Local P0 comparison

Open [`report/p0/index.html`](report/p0/index.html) for the three-panel
**Gallery Original | NetlistDraw Baseline | NetlistDraw P0** comparison.
The [original report](report/index.html), its figures, and the frozen dataset
remain intact. Pages stages the P0 report at `/benchmark/` and keeps the
unchanged original report under `/benchmark/baseline/`.

To reproduce the comparison, build `packages/core` both in this checkout and
in a separate checkout at `c38419a` (the publication commit; engine source at
`b305bab` is identical). Set `ND_BASELINE_CORE` to the baseline checkout's
`packages/core/dist/index.js`. Run:

```sh
npm run build:core
npm run gallery:p0
```

In addition to the renderer below, P0 measurements use Chromium and
`playwright-core`. Install it in a scratch directory if needed and set
`PLAYWRIGHT_CORE` to its `index.mjs` and `CHROME_PATH` to the browser binary.
The script checks that the rebuilt baseline reproduces every archived formal
SVG byte-for-byte before using it. It reports per-circuit electrical checks,
timing, visible wire geometry, label overlaps, and explicit MOS body routes.
These geometry metrics are computed on the actual formal SVGs. They differ
from the legacy report's scene metrics, and changes in graphical presentation
can change them independently of routing quality.

MOS bodies use the native `textbook-3terminal` variant and remain members of
their electrical Nets. Only a uniquely classified standard supply body is
hidden by default; body-bias and ambiguous-domain connections keep dashed
leads. The export API can force all bulk leads visible. Schema 58 still has a
legacy Spectre export rule that ranks canonical `VDD`/`VSS` pins
ahead of signal pins. The Project retains its authored terminal order; a
source with an interleaved canonical supply may need schema 92 for its
Spectre export to retain that order too.

## Reproducible run

Requirements: Node.js 24, the repository's installed dependencies, and the
official Analog Canvas 0.17.170 headless bundle (52,861,785 bytes,
SHA-256 `09eaf55eff93f9099bc14a14ac2cbe2bdacd92ef60420bc881668593153beb2c`).
The bundle is cached outside the repository at:

`%LOCALAPPDATA%\Temp\opencode\ac-bench-tools\ac-headless\analog-canvas-headless.mjs`

The scripts verify its hash. To use another cache location, set
`AC_HEADLESS_BUNDLE` to the bundle's path. The NetlistDraw engine is built
from the checkout of the version being measured with `npm run build:core`.
For the original baseline recipe below, use the baseline checkout.

```sh
node benchmarks/gallery/prepare.mjs
npm run build:core
node benchmarks/gallery/run.mjs
```

`prepare.mjs` downloads only the explicitly selected Gallery entries. It
requires the current publication to be verified, netlistable, unwithdrawn,
open-circuit CC0-1.0, and not AI-generated, then freezes the Project, the
identical Abstract Spectre netlist used by NetlistDraw, rights/revision
metadata, and source SVG. Existing files are not silently replaced; use
`--refresh` only when intentionally refreshing the local snapshot.

`run.mjs` performs no placement edits or per-circuit hints. One set of
NetlistDraw options is used for every circuit. Both authored and generated
Projects are rendered with the same pinned Analog Canvas renderer, white
background, embedded fonts, and rasterization scale. Outputs are local:

- `report/index.html` — English report with side-by-side comparisons.
- `report/circuits/<id>/` — full-resolution SVG/PNG per method and combined
  PNG panel.
- `report/results.json` — objective measurements and electrical-preservation
  checks, including failures.

The selected set and reported checks are deliberately conservative. A circuit
is included only if the pinned NetlistDraw build can export it without
dropping devices or changing its electrical graph/parameters. This excludes
some otherwise interesting Gallery entries (for example unsupported
behavioral sources, inductors whose values the current exporter does not
preserve, and names the current parser/exporter cannot round-trip).

## Comparison limits

The original drawing may carry hierarchy, symbol variants, annotations,
ports, explicit junctions, and author-specific styling that the automatic
layout does not infer from a netlist. These are retained in the authored
reference image; no coordinates, topology hints, or style facts from that
drawing are supplied to NetlistDraw.

The two panels share a renderer, typography assets, white background, output
pixel scale, and fit-to-panel sizing; their drawing extents are not forcibly
made identical because that would crop or distort one method. Each PNG/SVG
can be opened at full resolution. Runtime is generation-only (download,
Analog Canvas import/export, rendering, and HTML assembly are excluded).
Electrical validation checks device identity/family, connectivity, formal
ports, and numeric parameters with a documented floating-point tolerance; it
does not validate simulation behavior or model-card semantics.
