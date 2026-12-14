# @netlistdraw/react

**Interactive analog schematic canvas for NetlistDraw.**

A React component that renders a `SchematicScene` from the
[`netlistdraw`](https://www.npmjs.com/package/netlistdraw) engine with pan,
zoom, drag, rotate, flip, lock, marquee selection, find, local net re-routing
and SVG/PNG/Analog Canvas/RNL export.

The component owns no application state: positions, locks and orientations
live in a Zustand store. Use the built-in store, or pass your own compatible
store through the `store` prop so the canvas integrates with an existing
project/persistence layer.

## Install

```sh
npm install @netlistdraw/react netlistdraw react react-dom
```

## Usage

```tsx
import { useMemo } from "react";
import {
  InteractiveAnalogSchematic,
  useInteractiveSchematic,
} from "@netlistdraw/react";

export function Simulator({ scene, drawings, devices, namedNets }) {
  const store = useInteractiveSchematic;
  const scopeKey = useMemo(
    () => `project:${scene.title ?? "top"}`,
    [scene.title],
  );

  return (
    <div style={{ height: "100%" }}>
      <InteractiveAnalogSchematic
        scene={scene}
        drawings={drawings}
        devices={devices}
        namedNets={namedNets}
        scopeKey={scopeKey}
        store={store}
        theme="dark"
        onRnlExport={(project, name) => saveProject(project, name)}
      />
    </div>
  );
}
```

The canvas renders its own styles (scoped `nd-*` classes, exported as
`INTERACTIVE_CANVAS_CSS`) and reads standard design tokens (`--canvas-bg`,
`--card`, `--l1`, `--l2`, `--ink*`, `--accent`) with neutral fallbacks. It does
not require a CSS import or a specific build-tool setup.

## Props (summary)

| Prop | Meaning |
|---|---|
| `scene` | `SchematicScene` from `buildScene` |
| `devices`, `namedNets` | Source devices and net names (rerouting/labels) |
| `scopeKey` | Persistence slot; layouts are isolated per key |
| `store` | Host Zustand store (defaults to the bundled one) |
| `engine`, `rails` | Layout engine/rail mode for re-layout |
| `showSemanticOverlay` | Label recognized analog structures on the canvas, including current mirrors and differential pairs (off by default) |
| `blocks`, `cells`, `onOpenBlock`, `regionPins` | Hierarchy/floorplan support |
| `buildCells` | Lazily build child cell scenes only when exporting a hierarchy |
| `theme`, `labelFontSize`, `valueFontSize` | Appearance |
| `capDensity`, `sheetR` | Technology values for value labels |
| `onRnlExport` | Hand the Analog Canvas project to the host |

## License

MIT. See `LICENSE`, `NOTICE.md` and `THIRD_PARTY.md`.

Project: <https://github.com/flxkrlv/NetlistDraw> · Demo: <https://flxkrlv.github.io/NetlistDraw/>
