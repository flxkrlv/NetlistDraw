# NetlistDraw

**Automatic Schematic Generation from SPICE Netlists**

[Live demo](https://flxkrlv.github.io/NetlistDraw/) ·
[GitHub repository](https://github.com/flxkrlv/NetlistDraw) ·
[Related project: mmo-chip-a](https://github.com/flxkrlv/mmo-chip-a)

NetlistDraw parses SPICE, CDL, and Spectre netlists, lays out analog circuits
with ELK, and exports interactive schematics to SVG, PNG, Analog Canvas, and
RNL. Its browser app is a static single-page application; netlists are
processed locally in the browser.

## Try it online

Open the [NetlistDraw live demo](https://flxkrlv.github.io/NetlistDraw/). Choose
a built-in example or paste a netlist, adjust layout and spacing from the gear
menu, then generate and export the schematic. Presets generate automatically.

The demo is published with GitHub Pages from `.github/workflows/deploy-pages.yml`.
After creating the repository, enable **Settings → Pages → Build and deployment
→ GitHub Actions**. Each push to `main` deploys the static app.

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

- `packages/core` — parser, circuit model, ELK layout, SVG and Analog Canvas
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
- **Related:** [mmo-chip-a](https://github.com/flxkrlv/mmo-chip-a)

## License and attribution

NetlistDraw is MIT licensed; see [`LICENSE`](LICENSE), [`NOTICE.md`](NOTICE.md),
and [`THIRD_PARTY.md`](THIRD_PARTY.md). Some example netlists are separately
attributed upstream fixtures; their terms are documented alongside them.
