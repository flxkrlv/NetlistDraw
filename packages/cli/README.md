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
| `--from <fmt>` | Input dialect: `auto`, `spice`, `cdl`, `spectre` |
| `--engine <mode>` | `auto`, `semantic` or `elk` |
| `--rails <mode>` | `auto`, `continuous` or `distributed` |
| `--subckt <name>` | Top subcircuit to draw |
| `--flatten` | Inline subcircuits instead of drawing hierarchy blocks |
| `--vdd`, `--gnd` | Supply net names |
| `-bulk, --show-mos-bulk` | Force every MOS bulk lead visible in Analog Canvas export |
| `--json` | Print a machine-readable result on stdout |
| `--strict` | Exit non-zero when warnings were emitted |

Run `netlistdraw --help` for the complete option list, including ELK
spacing/strategy controls and RNL companion paths.

## License

MIT. See `LICENSE`, `NOTICE.md` and `THIRD_PARTY.md`.
