# Third-party components

NetlistDraw itself is MIT licensed (see `LICENSE`). It depends on the following
components; their licenses apply to those components.

| Component | Version | License | Use |
|---|---|---|---|
| [elkjs](https://github.com/kieler/elkjs) | 0.11.1 | EPL-2.0 | layered graph layout (`LAYERED` algorithm) |
| [React](https://react.dev/) | 19.1.0 | MIT | GUI only |
| [zustand](https://github.com/pmndrs/zustand) | 5.0.2 | MIT | GUI canvas state |
| [Vite](https://vite.dev/) | 6.2.6 | MIT | GUI build tooling (dev) |
| [sharp](https://sharp.pixelplumbing.com/) | 0.34.2 | Apache-2.0 | headless PNG rasterization (optional, Node only) |
| [Vitest](https://vitest.dev/) | 4.1.10 | MIT | tests (dev) |
| [tsup](https://tsup.egoist.dev/) | 8.5.0 | MIT | build tooling (dev) |

## Format compatibility notes

- **Analog Canvas** project schema 58: the exported JSON references the
  editor's built-in library symbols by name and pin geometry. It contains no
  code or artwork from analog-canvas (AGPL-3.0-only). Loading the project
  requires the stock analog-canvas editor.
- **[RNL 0.4](https://github.com/rich-netlist/rnl)**: the native writer emits
  comment records referencing `rnl-std-all` 0.4. The standard libraries
  (CC0-1.0) and specification (CC-BY-4.0) are not bundled. The optional
  analog-canvas backend invokes a separate process.
- **ELK**: `elkjs` is consumed as an unmodified npm dependency and is not
  statically linked into the MIT sources. Its EPL-2.0 notice is retained here.

The demo netlists under `examples/` are original unless their header says
otherwise; adapted fixtures name their upstream source and are distributed
under the same MIT license as the upstream test data.
