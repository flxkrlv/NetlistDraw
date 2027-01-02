# @netlistdraw/cli

**Headless command-line interface for [NetlistDraw](https://github.com/flxkrlv/NetlistDraw).**

Generates schematics from SPICE/CDL/Spectre netlists in CI, scripts or the
backend, without a browser.

## Install

```sh
npm install -g @netlistdraw/cli
# or run it once
npx @netlistdraw/cli --help
```

PNG output needs the optional `sharp` dependency, which is installed with the
CLI.

## Usage

```sh
netlistdraw examples/opamp-2stage.sp --engine auto --rails continuous -o opamp.svg
netlistdraw examples/cascode-mirror.sp --engine semantic --rails distributed -o mirror.png
netlistdraw circuit.cdl --from cdl --out project.icproj.json
netlistdraw circuit.sp --format analog-canvas -bulk -o circuit.icproj.json
```

| Option | Meaning |
|---|---|
| `-o, --out <path>` | Output file (default derived from the input name) |
| `--format <fmt>` | Output format: `svg`, `png`, `analog-canvas`, `rnl`, `json` |
| `--rnl-content <mode>` | Native `layout` (default), `semantics` or `both` |
| `--rnl-backend <name>` | `native` (default) or `analog-canvas` |
| `--dialect <name>` | Match the source dialect for native output, or request companion conversion to `spice` or `spectre` |
| `--from <fmt>` | Input dialect: `auto`, `spice`, `cdl`, `spectre` |
| `--engine <mode>` | `auto`, `semantic` or `elk` |
| `--rails <mode>` | `auto`, `continuous` or `distributed` |
| `--subckt <name>` | Top subcircuit to draw |
| `--flatten` | Inline subcircuits instead of drawing hierarchy blocks |
| `--vdd`, `--gnd` | Supply net names |
| `-bulk, --show-mos-bulk` | Show MOS bulk leads in Analog Canvas or native RNL layout |
| `--json` | Print a machine-readable result on stdout |
| `--strict` | Exit non-zero when warnings were emitted |

Run `netlistdraw --help` for the complete option list, including ELK
spacing/strategy controls and RNL companion paths.

## RNL output

```sh
netlistdraw circuit.sp -o drawing.rnl
netlistdraw circuit.scs --format rnl --rnl-content semantics -o intent.scs
netlistdraw circuit.sp --format rnl --rnl-content both -o review.sp
netlistdraw circuit.sp --format rnl --rnl-backend analog-canvas -o converted.rnl
```

Native RNL 0.4 preserves the input dialect and inserts comment records.
Use an unannotated single circuit, with a title line for SPICE. Geometry
is explicit in `layout` and `both`. In `semantics` and `both` the detector's
claims are emitted as found, including missing roles. Review with `rnl check`.
For semantics alone, use `rnl solve intent.scs -o solved` before rendering.

Use the optional Node companion for project-based export, hierarchy or
dialect conversion. Any of `--analog-canvas-home`, `--rnl-mcp` or
`--rnl-headless` selects that backend. Environment variables alone do not
change the default. Companion paths conflict with explicit `native`, and
`--rnl-content` is only available with native export.

## License

MIT. See `LICENSE`, `NOTICE.md` and `THIRD_PARTY.md`.
