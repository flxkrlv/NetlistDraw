/**
 * generate.ts — the one-call pipeline: text → parsed circuit → layout →
 * scene → SVG / Analog Canvas / JSON.
 *
 * The same function backs the GUI's "Generate" button, the headless CLI and
 * the programmatic API, so all three produce identical drawings.
 *
 * PNG and the optional RNL companion need Node built-ins and live in `node.ts`.
 */

import { exportRnl04, sourceDialect, type NativeRnlOptions } from "./export/rnl04";
import type { Diagnostic } from "./diagnostics";
import { buildCircuitModel, type CircuitModel, type CircuitOptions } from "./circuit";
import { layoutCircuit, type LayoutResult, type LayoutOptions } from "./layout";
import { buildScene, type CellScene, type SceneValues, type SchematicScene, type SceneOptions } from "./scene";
import { renderSchematicSvg, type RenderOptions, type RenderResult } from "./render/svg";
import { exportAnalogCanvas, type AnalogCanvasOptions } from "./export/analogCanvas";
import { parseNetlist, type NetlistFormat } from "./parse/netlist";

export type OutputFormat = "svg" | "png" | "analog-canvas" | "rnl" | "json";

export interface GenerateOutput {
  /** What to produce. `undefined` produces no document, only the model. */
  format?: OutputFormat;
  /** SVG options (theme, padding, font). */
  render?: RenderOptions;
  /** Show MOS bulk leads even when B follows its standard supply. */
  showMosBulk?: boolean;
  /** PNG rasterization options (Node only). */
  png?: { scale?: number; width?: number; background?: string };
  /** Analog Canvas converter options. */
  canvas?: Omit<AnalogCanvasOptions, "cells" | "values">;
  /** Source-preserving RNL 0.4 export. */
  rnl?: NativeRnlOptions;
}

export interface GenerateOptions extends CircuitOptions {
  /** Input dialect; default detects SPICE / CDL / Spectre. */
  format?: NetlistFormat | "auto";
  /** Flat module name when the input has no `.subckt`. */
  name?: string;
  layout?: LayoutOptions;
  values?: SceneValues;
  /** Scene overrides (persisted positions from the GUI). */
  scene?: SceneOptions;
  output?: GenerateOutput;
  /** Build child-cell scenes for hierarchy blocks. Default: only for the
   *  `analog-canvas` output, where they are required. */
  cells?: boolean;
}

export interface GenerateStats {
  devices: number;
  nets: number;
  ports: number;
  blocks: number;
  cells: number;
  warnings: number;
  errors: number;
}

export interface GenerateResult {
  ok: boolean;
  title: string;
  moduleName: string;
  format: NetlistFormat;
  circuit: CircuitModel;
  layout: LayoutResult;
  scene: SchematicScene;
  cells?: CellScene[];
  svg?: string;
  rnl?: string;
  render?: RenderResult;
  project?: Record<string, unknown>;
  warnings: string[];
  diagnostics: Diagnostic[];
  stats: GenerateStats;
}

/** Build the child-cell scenes a hierarchy block stands for. */
export async function buildCellScenes(circuit: CircuitModel, options: GenerateOptions = {}): Promise<CellScene[]> {
  const cells: CellScene[] = [];
  for (const block of circuit.blocks) {
    const moduleName = circuit.blockModules.get(block.regionId);
    if (!moduleName) continue;
    const child = buildCircuitModel(circuit.document, {
      module: moduleName,
      vdd: circuit.power.vdd,
      gnd: circuit.power.gnd,
      ports: "auto",
      // The Analog Canvas cell document has no nested Cells, so inline any
      // subcircuits inside the block and report it.
      flatten: true,
      params: options.params,
    });
    if (child.devices.some((device) => (device.instanceName ?? device.id).includes("."))) {
      child.diagnostics.push({
        severity: "info",
        code: "hierarchy/flattened",
        message: `Nested subcircuits inside "${moduleName}" were flattened into the "${block.name}" cell (Analog Canvas cells hold one level).`,
        subject: block.regionId,
      });
    }
    const layout = await layoutCircuit(child, { ...(options.layout ?? {}) });
    const scene = buildScene(child, layout, {
      title: block.name,
      values: options.values,
      hideStandardMosBulk: options.layout?.hideStandardMosBulk,
    });
    cells.push({ id: block.regionId, name: block.name, netlistName: moduleName, scene });
  }
  return cells;
}

export async function generateSchematic(text: string, options: GenerateOptions = {}): Promise<GenerateResult> {
  const outputFormat = options.output?.format;
  const native = outputFormat === "rnl";
  const auto = !options.format || options.format === "auto";
  const format = native && auto ? sourceDialect(text) : options.format;
  // Mask the SPICE title and ngspice commands only for parsing, keeping line breaks intact.
  let inControl = false;
  const source = native && format !== "spectre" ? text.replace(/[^\r\n]+/g, (line, offset) => {
    if (offset === 0) return "*";
    if (/^\s*\.control\b/i.test(line)) inControl = true;
    if (!inControl) return line;
    if (/^\s*\.endc\b/i.test(line)) inControl = false;
    return "*";
  }) : text;
  const document = parseNetlist(source, { format, module: options.module, name: options.name });
  let ports = options.ports;
  if (native && document.format !== "spectre" && document.modules.length === 1) {
    // Bind ports before allocation so "A" and a device's "a" share an I/O node.
    // Leave device spellings intact so the writer can reject split nets.
    const module = document.modules[0];
    const names = new Map(module.instances.flatMap(i => i.nodes).map(n => [n.toLowerCase(), n]));
    const spelling = (p: string) => names.get(p.toLowerCase()) ?? p;
    module.ports = module.ports.map(spelling);
    if (Array.isArray(ports)) ports = ports.map(spelling);
  }
  const circuit = buildCircuitModel(document, {
    inferMosBulk: native ? false : options.inferMosBulk,
    module: options.module,
    vdd: options.vdd,
    gnd: options.gnd,
    ports,
    flatten: native ? false : options.flatten,
    params: options.params,
  });

  const hideStandardMosBulk = native
    ? options.scene?.hideStandardMosBulk ?? options.layout?.hideStandardMosBulk ?? !(options.output?.showMosBulk ?? options.output?.canvas?.showMosBulk)
    : options.layout?.hideStandardMosBulk;
  // The semantic router also gives passive-only decks explicit branch points.
  const requested = options.layout?.engine;
  const engine = native && (!requested || requested === "auto") ? "semantic" : requested;
  const layout = await layoutCircuit(circuit, { ...options.layout, engine, hideStandardMosBulk });
  const scene = buildScene(circuit, layout, {
    title: options.name ?? circuit.moduleName,
    values: options.values,
    hideStandardMosBulk,
    ...(options.scene ?? {}),
  });

  const wantsCells = !native && (options.cells ?? (outputFormat === "analog-canvas"));
  const cells = wantsCells ? await buildCellScenes(circuit, options) : undefined;

  const diagnostics = collectDiagnostics(circuit, layout, cells);

  const result: GenerateResult = {
    ok: !diagnostics.some((diagnostic) => diagnostic.severity === "error"),
    title: scene.title,
    moduleName: circuit.moduleName,
    format: circuit.format,
    circuit,
    layout,
    scene,
    cells,
    warnings: diagnostics.filter((diagnostic) => diagnostic.severity === "warning").map((diagnostic) => diagnostic.message),
    diagnostics,
    stats: {
      devices: circuit.devices.length,
      nets: circuit.nets.length,
      ports: circuit.ports.length,
      blocks: circuit.blocks.length,
      cells: cells?.length ?? 0,
      warnings: diagnostics.filter((d) => d.severity === "warning").length,
      errors: diagnostics.filter((d) => d.severity === "error").length,
    },
  };

  if (outputFormat === "svg" || outputFormat === "json") {
    const rendered = renderSchematicSvg(scene, options.output?.render ?? {});
    result.render = rendered;
    result.svg = rendered.svg;
  }

  if (native) {
    const exported = exportRnl04(text, scene, options.output?.rnl);
    if (exported.error) {
      result.diagnostics.unshift(exported.error);
      result.stats.errors++;
      result.ok = false;
    } else if (result.ok) {
      result.rnl = exported.text;
    }
  }

  if (outputFormat === "analog-canvas") {
    const exported = exportAnalogCanvas(scene, {
      ...(options.output?.canvas ?? {}),
      showMosBulk: options.output?.showMosBulk ?? options.output?.canvas?.showMosBulk,
      values: options.values,
      cells,
      name: options.output?.canvas?.name ?? scene.title,
    });
    if (result.ok && exported.incomplete.length === 0) result.project = exported.project;
    for (const warning of exported.warnings) {
      result.diagnostics.push({ severity: "warning", code: "export/analog-canvas", message: warning });
    }
    for (const message of exported.incomplete) {
      result.diagnostics.push({ severity: "error", code: "export/analog-canvas-incomplete", message });
    }
    result.stats.errors += exported.incomplete.length;
    result.ok = result.ok && exported.incomplete.length === 0;
    result.warnings.push(...exported.warnings);
    result.stats.warnings = result.warnings.length;
  }

  return result;
}

function collectDiagnostics(circuit: CircuitModel, layout: LayoutResult, cells?: CellScene[]): Diagnostic[] {
  const out = [...circuit.diagnostics];
  if (layout.usedFallback) {
    out.push({
      severity: "warning",
      code: "layout/fallback",
      message: "ELK failed for every strategy and the grid fallback was used — the drawing is valid but less compact.",
    });
  } else if (layout.engine === "semantic") {
    out.push({ severity: "info", code: "layout/applied",
      message: `Semantic layout: ${layout.structures?.length ?? 0} analog relationships.` });
  } else if (layout.applied) {
    out.push({
      severity: "info",
      code: "layout/applied",
      message: `Layout ${layout.applied.strategy} / ${layout.applied.direction} / compaction ${layout.applied.compaction}.`,
    });
  }
  for (const cell of cells ?? []) {
    out.push(...cell.scene.circuit.diagnostics.filter((diagnostic) => diagnostic.severity !== "info"));
  }
  return out;
}
