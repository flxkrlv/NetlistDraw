# Provenance

NetlistDraw is a standalone extraction of the schematic generation subsystem of
[mmo-chip-a](https://github.com/flxkrlv/mmo-chip-a) (branch `analog-re-wip`,
commit `73dcc62`), which is a fork of
[mmo-chip](https://github.com/giulioz/mmo-chip).

The upstream project is MIT licensed. Its copyright notices are reproduced in
`LICENSE`. No changes were made to the upstream repository while creating this
one; files were copied and their import paths adapted.

## Ported files (upstream → NetlistDraw)

| Upstream | NetlistDraw | Changes |
|---|---|---|
| `shared/src/types.ts` (analog section) | `packages/core/src/model/types.ts` | only the analog device types, no die/project types |
| `frontend/src/lib/schematic/netlist2svgSkin.ts` | `packages/core/src/symbols/skin.ts` | none |
| `frontend/src/lib/schematic/netlist2svgFormat.ts` | `packages/core/src/symbols/format.ts` | import paths only |
| `frontend/src/lib/schematic/interactiveSymbols.ts` | `packages/core/src/symbols/templates.ts` | import paths only |
| `frontend/src/lib/schematic/interactiveAnalogLayout.ts` | `packages/core/src/layout/engine.ts` | import paths; `computeJunctions` moved to `layout/junctions.ts` |
| `frontend/src/lib/schematic/netlist.tsx` (`computeJunctions`) | `packages/core/src/layout/junctions.ts` | extracted pure function, no changes |
| `frontend/src/lib/schematic/layoutExchange.ts` | `packages/core/src/format/layoutExchange.ts` | import paths only |
| `frontend/src/lib/schematic/analogCanvasProject.ts` | `packages/core/src/format/analogCanvasProject.ts` | import paths only |
| `frontend/src/lib/export/resistorDefaults.ts` | `packages/core/src/defaults/resistor.ts` | none |
| `frontend/src/lib/export/capacitorDefaults.ts` | `packages/core/src/defaults/capacitor.ts` | none |
| `frontend/src/lib/schematic/netlistTextToDevices.ts` | `packages/core/src/parse/netlist.ts` | parser fixes, see below |
| `frontend/src/state/interactiveSchematic.ts` | `packages/react/src/store.ts` | store reshaped into the shared canvas package; import paths only |
| `frontend/src/components/netlist/InteractiveAnalogSchematic.tsx` | `packages/react/src/InteractiveSchematic.tsx` | scene building extracted to core, preferences replaced by props, store injected as a prop, SVG export delegates to core; `apps/web` keeps a thin adapter that supplies app preferences |
| `backend/src/analogCanvas.ts` + `backend/src/api/rnl.ts` (process part) | `packages/core/src/export/rnl.ts` | reduced to a stateless one-shot export |

## Deliberately not ported

Die viewer, cell reverse engineering, CV/ML, annotation and project management,
LVS, ngspice simulation, Express/MCP backend, the digital logic schematic engine,
the vendored `netlist2svg` static renderer, and the floorplan-region UI. They are
outside the scope of schematic generation from a netlist.

## Third-party components

See `THIRD_PARTY.md`. In particular:

- **ELK / elkjs** — EPL-2.0, used unmodified as an npm dependency.
- **netlist2svg** — MIT, not bundled in NetlistDraw.
- **analog-canvas** — AGPL-3.0-only. NetlistDraw never links or copies its code.
  The optional Node companion invokes a checkout as a separate local process
  over a temporary project file. Native RNL 0.4 export is implemented
  independently in NetlistDraw and does not call that process. The generated
  `.icproj.json` names only the editor's built-in library symbols
  (interoperability data), not its artwork.
