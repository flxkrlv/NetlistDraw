#!/usr/bin/env node
/**
 * netlistdraw — headless CLI.
 *
 *   netlistdraw input.sp -o schematic.svg
 *   cat input.sp | netlistdraw - -o schematic.png --scale 3
 *   netlistdraw input.cdl --format analog-canvas -o project.icproj.json
 *   netlistdraw input.sp --format rnl -o schematic.rnl
 *
 * The CLI is a thin shell over the `netlistdraw` package: it parses arguments,
 * reads the netlist, calls the same pipeline as the GUI and writes the result.
 * No server, browser or DOM is involved.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import process from "node:process";
import manifest from "../package.json";

import {
  generateSchematic,
  renderSchematicSvg,
  type GenerateOptions,
  type GenerateResult,
  type LayoutDirection,
  type LayoutStrategy,
  type CompactionLevel,
  type NetlistFormat,
  type PortsMode,
  type RnlContent,
} from "netlistdraw";
import {
  generateSchematicNode,
  type RnlBackend,
  RnlUnavailableError,
  type NodeGenerateOptions,
  type NodeGenerateResult,
} from "netlistdraw/node";

type OutputFormat = "svg" | "png" | "analog-canvas" | "rnl" | "json";

interface CliOptions {
  input?: string;
  out?: string;
  format?: OutputFormat;
  from: NetlistFormat | "auto";
  moduleName?: string;
  vdd?: string;
  gnd?: string;
  ports: PortsMode;
  flatten: boolean;
  params: Record<string, string>;
  strategy?: LayoutStrategy;
  engine?: "auto" | "semantic" | "elk";
  rails?: "auto" | "continuous" | "distributed";
  direction?: LayoutDirection;
  compaction?: CompactionLevel;
  nodeNode?: number;
  betweenLayers?: number;
  edgeEdge?: number;
  edgeNode?: number;
  favorStraightEdges?: boolean;
  theme?: "light" | "dark";
  padding?: number;
  scale?: number;
  width?: number;
  background?: string;
  grid?: number;
  routes?: boolean;
  showMosBulk: boolean;
  name?: string;
  dialect?: "spice" | "spectre";
  rnlBackend?: RnlBackend;
  rnlContent?: RnlContent;
  analogCanvasHome?: string;
  rnlMcp?: string;
  rnlHeadless?: string;
  timeout?: number;
  json: boolean;
  quiet: boolean;
  verbose: boolean;
  strict: boolean;
  config?: string;
  help: boolean;
  version: boolean;
}

const USAGE = `NetlistDraw ${version()} — automatic schematic generation from SPICE netlists

Usage:
  netlistdraw <input> [options]
  cat circuit.sp | netlistdraw - [options]

Input:
  <input>                    netlist file, or - for stdin
  --from <auto|spice|cdl|spectre>  input dialect (default: auto-detect)
  --module-name <name>       module name for flat netlists (default: top)
  --subckt <name>            top subcircuit to draw
  --flatten                  inline every subcircuit instead of blocks
  --ports <auto|none|all|a,b,c>  I/O port selection (default: auto)
  --vdd <net>                supply net (default: VDD)
  --gnd <net>                ground net (default: GND; SPICE "0" is always ground)
  --param <k=v>              module parameter (repeatable)

Output:
  -o, --out <path>           output file (default: derived from input)
  --format <svg|png|analog-canvas|rnl|json>  output format (default: by extension)
  --theme <light|dark>       SVG theme (default: light)
  --padding <px>             SVG margin (default: 12)
  --scale <n>                PNG scale (default: 2)
  --width <px>               PNG width (overrides --scale)
  --background <color>       PNG background
  --grid <n>                 Analog Canvas grid (default: 10)
  --no-routes                Analog Canvas topology only
  -bulk, --show-mos-bulk     force MOS bulk leads visible
  --name <text>              project/document name
  --rnl-content <layout|semantics|both>  native RNL content (default: layout)
  --rnl-backend <native|analog-canvas>    RNL exporter (default: native)
  --dialect <spice|spectre>  native: match input; companion: output dialect (default spice)

Layout:
  --engine <auto|semantic|elk>    Placement engine (default auto)
  --rails <auto|continuous|distributed>  Power wiring in semantic layout
  --strategy <BRANDES_KOEPF|INTERACTIVE|SIMPLE>
  --direction <DOWN|RIGHT|LEFT|UP>
  --compaction <0-4>
  --node-node <n> --between-layers <n> --edge-edge <n> --edge-node <n>
  --favor-straight-edges / --no-favor-straight-edges

RNL companion (AGPL, separate process; an explicit path selects this backend):
  --analog-canvas-home <dir>  analog-canvas checkout
  --rnl-mcp <file>            analog-canvas-mcp entry
  --rnl-headless <file>       analog-canvas-headless.mjs
  --timeout <ms>              RNL timeout (default: 120000)

Diagnostics:
  --json                     print a machine-readable result on stdout
  --quiet                    only errors
  --verbose                  per-stage diagnostics
  --strict                   exit 4 when warnings were emitted
  --config <file>            JSON file with the options above
  -h, --help                 show this help
  -v, --version              show the version

Exit codes: 0 ok, 1 parse/generate error, 2 usage, 3 export error,
            4 warnings with --strict, 5 RNL companion unavailable.`;

function version(): string {
  return manifest.version;
}

class UsageError extends Error {}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    from: "auto",
    ports: "auto",
    params: {},
    flatten: false,
    json: false,
    quiet: false,
    verbose: false,
    strict: false,
    help: false,
    version: false,
    routes: true,
    showMosBulk: false,
  };

  const value = (index: number, flag: string): string => {
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    return next;
  };
  const number = (index: number, flag: string): number => {
    const raw = value(index, flag);
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) throw new UsageError(`${flag} needs a number, got "${raw}"`);
    return parsed;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "-h":
      case "--help":
        options.help = true;
        break;
      case "-v":
      case "--version":
        options.version = true;
        break;
      case "-o":
      case "--out":
        options.out = value(i, arg);
        i++;
        break;
      case "--format":
        options.format = parseFormat(value(i, arg));
        i++;
        break;
      case "--from":
        options.from = parseFrom(value(i, arg));
        i++;
        break;
      case "--module-name":
        options.moduleName = value(i, arg);
        i++;
        break;
      case "--subckt":
        options.moduleName = value(i, arg);
        i++;
        break;
      case "--vdd":
        options.vdd = value(i, arg);
        i++;
        break;
      case "--gnd":
        options.gnd = value(i, arg);
        i++;
        break;
      case "--ports": {
        const raw = value(i, arg);
        options.ports = parsePorts(raw);
        i++;
        break;
      }
      case "--flatten":
        options.flatten = true;
        break;
      case "--param": {
        const raw = value(i, arg);
        const eq = raw.indexOf("=");
        if (eq <= 0) throw new UsageError(`--param needs k=v, got "${raw}"`);
        options.params[raw.slice(0, eq)] = raw.slice(eq + 1);
        i++;
        break;
      }
      case "--engine": {
        const engine = value(i++, arg);
        if (engine !== "auto" && engine !== "semantic" && engine !== "elk") throw new UsageError(`Invalid engine: ${engine}`);
        options.engine = engine;
        break;
      }
      case "--rails": {
        const rails = value(i++, arg);
        if (rails !== "auto" && rails !== "continuous" && rails !== "distributed") throw new UsageError(`Invalid rails: ${rails}`);
        options.rails = rails;
        break;
      }
      case "--strategy":
        options.strategy = value(i, arg) as LayoutStrategy;
        i++;
        break;
      case "--direction":
        options.direction = value(i, arg).toUpperCase() as LayoutDirection;
        i++;
        break;
      case "--compaction":
        options.compaction = number(i, arg) as CompactionLevel;
        i++;
        break;
      case "--node-node":
        options.nodeNode = number(i, arg);
        i++;
        break;
      case "--between-layers":
        options.betweenLayers = number(i, arg);
        i++;
        break;
      case "--edge-edge":
        options.edgeEdge = number(i, arg);
        i++;
        break;
      case "--edge-node":
        options.edgeNode = number(i, arg);
        i++;
        break;
      case "--favor-straight-edges":
        options.favorStraightEdges = true;
        break;
      case "--no-favor-straight-edges":
        options.favorStraightEdges = false;
        break;
      case "--theme":
        options.theme = value(i, arg) as "light" | "dark";
        i++;
        break;
      case "--padding":
        options.padding = number(i, arg);
        i++;
        break;
      case "--scale":
        options.scale = number(i, arg);
        i++;
        break;
      case "--width":
        options.width = number(i, arg);
        i++;
        break;
      case "--background":
        options.background = value(i, arg);
        i++;
        break;
      case "--grid":
        options.grid = number(i, arg);
        i++;
        break;
      case "--no-routes":
        options.routes = false;
        break;
      case "-bulk":
      case "--bulk":
      case "--show-mos-bulk":
        options.showMosBulk = true;
        break;
      case "--name":
        options.name = value(i, arg);
        i++;
        break;
      case "--rnl-backend":
        options.rnlBackend = value(i++, arg) as RnlBackend;
        break;
      case "--rnl-content":
        options.rnlContent = value(i++, arg) as RnlContent;
        break;
      case "--dialect":
        options.dialect = value(i, arg) as "spice" | "spectre";
        i++;
        break;
      case "--analog-canvas-home":
        options.analogCanvasHome = value(i, arg);
        i++;
        break;
      case "--rnl-mcp":
        options.rnlMcp = value(i, arg);
        i++;
        break;
      case "--rnl-headless":
        options.rnlHeadless = value(i, arg);
        i++;
        break;
      case "--timeout":
        options.timeout = number(i, arg);
        i++;
        break;
      case "--json":
        options.json = true;
        break;
      case "--quiet":
        options.quiet = true;
        break;
      case "--verbose":
        options.verbose = true;
        break;
      case "--strict":
        options.strict = true;
        break;
      case "--config":
        options.config = value(i, arg);
        i++;
        break;
      default:
        if (arg.startsWith("-") && arg !== "-") throw new UsageError(`unknown option: ${arg}`);
        if (options.input !== undefined) throw new UsageError(`unexpected argument: ${arg}`);
        options.input = arg;
    }
  }
  return options;
}

/** Overlay a JSON config file under the command-line flags. */
function applyConfig(options: CliOptions): CliOptions {
  if (!options.config) return options;
  const path = resolve(options.config);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch (error) {
    throw new UsageError(`cannot read config ${path}: ${error instanceof Error ? error.message : error}`);
  }
  const merged: CliOptions = { ...options };
  const defaults: CliOptions = {
    from: "auto",
    ports: "auto",
    params: {},
    flatten: false,
    json: false,
    quiet: false,
    verbose: false,
    strict: false,
    help: false,
    version: false,
    routes: true,
    showMosBulk: false,
  };
  for (const [key, value] of Object.entries(raw)) {
    if (!(key in defaults)) continue;
    // Command-line flags win; a key equal to its default came from a flag that
    // explicitly set the default, so this heuristic is good enough for a
    // config file whose purpose is to avoid repeating common options.
    if (options[key as keyof CliOptions] === defaults[key as keyof CliOptions]) {
      (merged as unknown as Record<string, unknown>)[key] = value;
    }
  }
  merged.config = options.config;
  return merged;
}

function parseFormat(raw: string): OutputFormat {
  if (["svg", "png", "analog-canvas", "rnl", "json"].includes(raw)) return raw as OutputFormat;
  throw new UsageError(`unknown --format "${raw}" (svg, png, analog-canvas, rnl, json)`);
}

function parseFrom(raw: string): NetlistFormat | "auto" {
  if (["auto", "spice", "cdl", "spectre"].includes(raw)) return raw as NetlistFormat | "auto";
  throw new UsageError(`unknown --from "${raw}" (auto, spice, cdl, spectre)`);
}

function parsePorts(raw: string): PortsMode {
  if (raw === "auto" || raw === "none" || raw === "all") return raw;
  return raw.split(",").map((part) => part.trim()).filter(Boolean);
}

function inferFormat(input: string, out: string | undefined): OutputFormat {
  if (out) {
    const lower = out.toLowerCase();
    if (lower.endsWith(".icproj.json")) return "analog-canvas";
    switch (extname(lower)) {
      case ".svg":
        return "svg";
      case ".png":
        return "png";
      case ".rnl":
        return "rnl";
      case ".json":
        return "json";
    }
  }
  if (input.toLowerCase().endsWith(".sp") || input.toLowerCase().endsWith(".cir")) return "svg";
  return "svg";
}

function defaultOutput(input: string, format: OutputFormat): string {
  const stem = basename(input).replace(/\.[^.]+$/, "") || "schematic";
  switch (format) {
    case "svg":
      return `${stem}.svg`;
    case "png":
      return `${stem}.png`;
    case "analog-canvas":
      return `${stem}.icproj.json`;
    case "rnl":
      return `${stem}.rnl`;
    case "json":
      return `${stem}.json`;
  }
}

function readInput(input: string): string {
  if (input === "-") return readFileSync(0, "utf8");
  return readFileSync(resolve(input), "utf8");
}

function generateOptions(options: CliOptions): NodeGenerateOptions {
  return {
    format: options.from,
    module: options.moduleName,
    name: options.name,
    vdd: options.vdd,
    gnd: options.gnd,
    ports: options.ports,
    flatten: options.flatten,
    params: Object.fromEntries(
      Object.entries(options.params).map(([key, raw]) => [key, Number(raw)]),
    ),
    layout: {
      engine: options.engine,
      rails: options.rails,
      strategy: options.strategy,
      direction: options.direction,
      compaction: options.compaction,
      nodeNode: options.nodeNode,
      betweenLayers: options.betweenLayers,
      edgeEdge: options.edgeEdge,
      edgeNode: options.edgeNode,
      favorStraightEdges: options.favorStraightEdges,
    },
    output: {
      format: options.format,
      render: { theme: options.theme, padding: options.padding },
      png: { scale: options.scale, width: options.width, background: options.background },
      canvas: {
        grid: options.grid,
        routes: options.routes,
        name: options.name,
        showMosBulk: options.showMosBulk,
      },
      rnl: {
        backend: options.rnlBackend,
        content: options.rnlContent,
        format: options.dialect,
        mcpPath: options.rnlMcp,
        headlessPath: options.rnlHeadless,
        timeoutMs: options.timeout,
      },
    },
  };
}

interface Report {
  ok: boolean;
  input?: string;
  inputFormat?: string;
  output?: string;
  outputFormat?: string;
  moduleName?: string;
  devices?: number;
  nets?: number;
  warnings?: string[];
  diagnostics?: unknown[];
  timingMs?: number;
  layout?: Record<string, unknown>;
  error?: { code: string; message: string };
}

function emitReport(report: Report, options: CliOptions): void {
  if (options.json || options.format === "json") {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
}

function humanSummary(result: GenerateResult, options: CliOptions): void {
  if (options.quiet) return;
  const stats = result.stats;
  process.stderr.write(
    `netlistdraw: ${stats.devices} devices, ${stats.nets} nets, ${stats.ports} ports, ` +
      `${stats.blocks} blocks, ${stats.cells} cells\n`,
  );
  if (options.verbose) {
    for (const diagnostic of result.diagnostics) {
      process.stderr.write(`  [${diagnostic.severity}] ${diagnostic.code}: ${diagnostic.message}\n`);
    }
  } else {
    for (const warning of result.warnings) process.stderr.write(`  warning: ${warning}\n`);
  }
}

async function run(options: CliOptions): Promise<number> {
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (options.version) {
    process.stdout.write(`${version()}\n`);
    return 0;
  }

  const input = options.input ?? "-";
  const text = readInput(input);
  const format = options.format ?? inferFormat(input, options.out);
  const outputPath = options.out ?? (format === "json" && !options.out ? undefined : defaultOutput(input === "-" ? "schematic" : input, format));

  if (format === "rnl" && options.analogCanvasHome) process.env.ANALOG_CANVAS_HOME = options.analogCanvasHome;

  const generate = generateOptions(options);
  generate.output = { ...generate.output, format };

  const started = Date.now();
  let result: NodeGenerateResult;
  try {
    result = await generateSchematicNode(text, generate);
  } catch (error) {
    if (error instanceof RnlUnavailableError) {
      emitReport({ ok: false, error: { code: "rnl/unavailable", message: error.message } }, options);
      process.stderr.write(`netlistdraw: ${error.message}\n`);
      return 5;
    }
    throw error;
  }

  humanSummary(result, options);

  const failed = !result.ok;
  if (failed) {
    const message = result.diagnostics.find((d) => d.severity === "error")?.message ?? "generation failed";
    if (!options.verbose || options.quiet) process.stderr.write(`netlistdraw: ${message}\n`);
    emitReport(
      {
        ok: false,
        error: { code: "generate/failed", message },
        diagnostics: result.diagnostics,
        warnings: result.warnings,
      },
      options,
    );
    return 1;
  }

  // Write the requested document.
  if (format === "json") {
    const report: Report = {
      ok: true,
      input,
      inputFormat: result.format,
      output: outputPath,
      outputFormat: format,
      moduleName: result.moduleName,
      devices: result.stats.devices,
      nets: result.stats.nets,
      warnings: result.warnings,
      diagnostics: result.diagnostics,
      timingMs: Date.now() - started,
      layout: { engine: result.layout.engine, ...result.layout.applied, structures: result.layout.structures },
    };
    if (outputPath) writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if (format === "svg") {
    const svg = result.svg ?? renderSchematicSvg(result.scene, options.theme ? { theme: options.theme } : {}).svg;
    if (outputPath) writeFileSync(outputPath, svg, "utf8");
    else process.stdout.write(svg);
  } else if (format === "png") {
    if (!result.png) throw new Error("PNG export produced no data");
    if (outputPath) writeFileSync(outputPath, result.png);
    else process.stdout.write(result.png);
  } else if (format === "analog-canvas") {
    if (!result.project) throw new Error("Analog Canvas export produced no project");
    const json = `${JSON.stringify(result.project, null, 2)}\n`;
    if (outputPath) writeFileSync(outputPath, json, "utf8");
    else process.stdout.write(json);
  } else if (format === "rnl") {
    if (typeof result.rnl !== "string") throw new Error("RNL export produced no text");
    if (outputPath) writeFileSync(outputPath, result.rnl, "utf8");
    else process.stdout.write(result.rnl);
  }

  if (outputPath && !options.quiet) process.stderr.write(`netlistdraw: wrote ${outputPath}\n`);

  if (options.json) {
    emitReport(
      {
        ok: true,
        input,
        inputFormat: result.format,
        output: outputPath,
        outputFormat: format,
        moduleName: result.moduleName,
        devices: result.stats.devices,
        nets: result.stats.nets,
        warnings: result.warnings,
        diagnostics: result.diagnostics,
        timingMs: Date.now() - started,
        layout: { engine: result.layout.engine, ...result.layout.applied, structures: result.layout.structures },
      },
      options,
    );
  }

  if (options.strict && result.warnings.length > 0) return 4;
  return 0;
}

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = applyConfig(parseArgs(process.argv.slice(2)));
    if (options.rnlBackend !== undefined && !["native", "analog-canvas"].includes(options.rnlBackend)) {
      throw new UsageError("--rnl-backend must be native or analog-canvas");
    }
    if (options.rnlContent !== undefined && !["layout", "semantics", "both"].includes(options.rnlContent)) {
      throw new UsageError("--rnl-content must be layout, semantics or both");
    }
    if (options.dialect !== undefined && !["spice", "spectre"].includes(options.dialect)) {
      throw new UsageError("--dialect must be spice or spectre");
    }
    if (options.analogCanvasHome || options.rnlMcp || options.rnlHeadless) {
      if (options.rnlBackend === "native") throw new UsageError("Companion paths conflict with --rnl-backend native");
      options.rnlBackend = "analog-canvas";
    }
    if (options.rnlBackend === "analog-canvas" && options.rnlContent) {
      throw new UsageError("--rnl-content requires the native backend");
    }
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`netlistdraw: ${error.message}\n\n${USAGE}\n`);
      process.exit(2);
    }
    throw error;
  }

  try {
    process.exitCode = await run(options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`netlistdraw: ${message}\n`);
    if (process.argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: { code: "export/failed", message } }, null, 2)}\n`);
    }
    process.exitCode = 3;
  }
}

void main();
