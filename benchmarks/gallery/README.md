# Analog Canvas Gallery baseline

This local benchmark compares the Gallery's authored drawings with the
unchanged, automatic NetlistDraw layout. RNL is intentionally not part of this
baseline. The source Projects are visual references only; automatic layout
uses only the locked **Abstract Spectre** export from each Project.

## Reproducible run

Requirements: Node.js 24, the repository's installed dependencies, and the
official Analog Canvas 0.17.170 headless bundle (52,861,785 bytes,
SHA-256 `09eaf55eff93f9099bc14a14ac2cbe2bdacd92ef60420bc881668593153beb2c`).
The bundle is cached outside the repository at:

`%LOCALAPPDATA%\Temp\opencode\ac-bench-tools\ac-headless\analog-canvas-headless.mjs`

The scripts verify its hash. To use another cache location, set
`AC_HEADLESS_BUNDLE` to the bundle's path. The NetlistDraw engine is built
from this checkout with `npm run build:core`.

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
