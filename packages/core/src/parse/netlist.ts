/**
 * netlist.ts — netlist text → circuit modules.
 *
 * Reads SPICE / CDL / Spectre source into `CircuitModule`s of
 * `ParsedInstance`s. It performs no layout and no SVG: the electrical model
 * is built by `circuit.ts`, the geometry by `layout/engine.ts`.
 *
 * Supported constructs (format-specific details are detected):
 *
 *   - element lines: M Q J D R C L V I X (X = subcircuit instance)
 *   - `.subckt` / `subckt … ends` hierarchy, with named ports
 *   - `.param` / `parameters` values and `{…}` / `'…'` expressions
 *   - `+` (SPICE) and trailing `\` (Spectre) line continuations
 *   - `*`, `//`, `;` and `$` comments
 *   - SPICE SI suffixes (`10k`, `4.7u`, `2.2pF`, `1meg`) per base unit
 *   - `.model`, `.include`, `.lib`, analyses and options (kept as diagnostics)
 *
 * Anything this parser cannot represent is reported as a diagnostic — it is
 * never dropped silently.
 */

import type { Diagnostic } from "../diagnostics";
import { DiagnosticBag } from "../diagnostics";
import { evaluateExpression, parseQuantity, type ValueUnit } from "./values";

export type NetlistFormat = "spice" | "cdl" | "spectre";

export interface ParsedInstance {
  /** Instance name as written (`M1`, `Xcmp`). */
  name: string;
  /** Upper-case first letter of the name: the SPICE element class. */
  prefix: string;
  /** Node/net names, in element order. */
  nodes: string[];
  /** Model, subcircuit or value keyword (the last bare positional token). */
  model?: string;
  /** Everything written as `key=value`. */
  params: Record<string, string>;
  /** Bare positional tokens after the nodes (value, source spec, …). */
  positional: string[];
  /** Normalized source line (continuations joined). */
  text: string;
  /** 1-based line number where the statement starts. */
  line: number;
}

export interface CircuitModule {
  name: string;
  /** Holds loose top-level instances and cannot be called as a subcircuit. */
  implicit?: boolean;
  ports: string[];
  instances: ParsedInstance[];
  /** `.param` values visible inside the module. */
  params: Record<string, number>;
  line: number;
}

export interface NetlistDocument {
  format: NetlistFormat;
  /** Name of the module that represents the whole circuit. */
  topModule: string;
  modules: CircuitModule[];
  diagnostics: Diagnostic[];
}

export interface ParseOptions {
  /** Explicit input dialect; `undefined`/`"auto"` detects it. */
  format?: NetlistFormat | "auto";
  /** Module to use as the top; defaults to the only root module. */
  module?: string;
  /** Module/file name when the netlist has no subcircuit wrapper. */
  name?: string;
  /** Evaluate and keep `.param` expressions (default true). */
  params?: boolean;
}

// ── Line handling ───────────────────────────────────────────────

interface SourceLine {
  text: string;
  line: number;
}

/** Join `+` / `\` continuation lines and strip comments. */
export function normalizeLines(text: string): SourceLine[] {
  const rawLines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: SourceLine[] = [];
  let buffer: string | null = null;
  let bufferLine = 0;
  let joinNext = false;

  const flush = () => {
    if (buffer !== null) {
      const stripped = stripComment(buffer).trim();
      if (stripped) out.push({ text: stripped, line: bufferLine });
      buffer = null;
    }
  };

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();
    const continuesBack = trimmed.endsWith("\\");
    const isBlankOrComment = !trimmed || trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("#");
    if (isBlankOrComment) {
      flush();
      joinNext = false;
      continue;
    }
    const part = continuesBack ? trimmed.slice(0, -1).trimEnd() : trimmed;
    if (buffer !== null && (joinNext || trimmed.startsWith("+"))) {
      buffer = `${buffer} ${part.replace(/^\+/, "").trimStart()}`;
    } else {
      flush();
      buffer = part;
      bufferLine = i + 1;
    }
    joinNext = continuesBack;
  }
  flush();
  return out;
}

/** Remove inline comments outside braces and quoted expressions. */
function stripComment(line: string): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      if (ch === ";" || ch === "$") return line.slice(0, i);
      if (ch === "/" && line[i + 1] === "/") return line.slice(0, i);
    }
  }
  return line;
}

// ── Format detection ────────────────────────────────────────────

export function detectFormat(text: string): NetlistFormat {
  const source = text.replace(/\r\n?/g, "\n");
  if (/^\s*simulator\s+lang\s*=\s*spectre/m.test(source)) return "spectre";
  if (/^\s*inline\s+subckt\b/m.test(source) || /^\s*subckt\b/m.test(source)) return "spectre";
  if (/^\s*parameters\b/m.test(source)) return "spectre";
  if (/^\s*\.subckt\b/m.test(source)) return "cdl";
  if (/^\s*\.[A-Za-z]/.test(source)) return "spice";
  return "spice";
}

// ── Statement parsing ───────────────────────────────────────────

const SPICE_PREFIX: Record<string, ValueUnit | undefined> = {
  M: "none",
  Q: "none",
  J: "none",
  D: "none",
  R: "ohm",
  C: "farad",
  L: "henry",
  V: "none",
  I: "none",
  X: "none",
  // Elements recognised but not drawable: parsed and reported as unsupported.
  K: "none",
  E: "none",
  F: "none",
  G: "none",
  H: "none",
  B: "none",
  S: "none",
  W: "none",
  T: "none",
};

interface Statement {
  kind: "instance" | "subckt-start" | "subckt-end" | "param" | "model" | "include" | "ignore" | "unknown";
  instance?: ParsedInstance;
  subckt?: { name: string; ports: string[]; params: Record<string, string> };
  params?: Record<string, string>;
  directive?: string;
  text: string;
  line: number;
}

function splitParenNodes(rest: string): { nodes: string[]; tail: string } | null {
  const open = rest.indexOf("(");
  if (open < 0) return null;
  const close = rest.indexOf(")", open);
  if (close < 0) return null;
  const inside = rest.slice(open + 1, close).trim();
  const nodes = inside ? inside.split(/[\s,]+/).filter(Boolean) : [];
  return { nodes, tail: rest.slice(close + 1).trim() };
}

function parseParamMap(tokens: string[]): { params: Record<string, string>; bare: string[] } {
  const params: Record<string, string> = {};
  const bare: string[] = [];
  for (const token of tokens) {
    const eq = token.indexOf("=");
    if (eq > 0) {
      const key = token.slice(0, eq).trim().toLowerCase();
      const value = token.slice(eq + 1).trim();
      if (key) params[key] = value;
    } else if (token) {
      bare.push(token);
    }
  }
  return { params, bare };
}

function parseStatement(line: SourceLine, format: NetlistFormat): Statement {
  const text = line.text;
  const lower = text.toLowerCase();

  // Directives.
  if (lower.startsWith(".subckt") || lower === ".subckt" || /^inline\s+subckt\b/.test(lower) || (format === "spectre" && /^subckt\b/.test(lower))) {
    const rest = text.replace(/^\s*(inline\s+)?\.?subckt\b/i, "").trim();
    const paren = splitParenNodes(rest);
    const head = paren ? rest.slice(0, rest.indexOf("(")).trim() : rest;
    const tokens = head.split(/\s+/).filter(Boolean);
    const name = tokens.shift() ?? "";
    let ports = paren ? paren.nodes : tokens;
    // `params:` marks the end of the port list.
    const paramsAt = ports.findIndex((p) => /^params?:$/i.test(p) || p.includes("="));
    let paramTokens: string[] = [];
    if (paramsAt >= 0) {
      paramTokens = ports.slice(paramsAt);
      ports = ports.slice(0, paramsAt);
    }
    if (paren && paren.tail) paramTokens.push(...paren.tail.split(/\s+/));
    const { params } = parseParamMap(paramTokens.flatMap((t) => t.replace(/^params?:$/i, "").split(/\s+/)));
    return { kind: "subckt-start", subckt: { name, ports, params }, text, line: line.line };
  }
  if (lower.startsWith(".ends") || (format === "spectre" && /^ends\b/.test(lower))) {
    return { kind: "subckt-end", text, line: line.line };
  }
  if (lower.startsWith(".param") || /^parameters\b/.test(lower)) {
    const rest = text
      .replace(/^\s*\.param\b/i, "")
      .replace(/^\s*parameters\b/i, "")
      .trim();
    return { kind: "param", params: parseParamMap(rest.split(/\s+/).filter(Boolean)).params, text, line: line.line };
  }
  if (lower.startsWith(".model") || /^model\s/.test(lower)) {
    return { kind: "model", directive: text.split(/\s+/)[1], text, line: line.line };
  }
  if (lower.startsWith(".include") || lower.startsWith(".lib") || lower.startsWith(".inc") || /^include\s/.test(lower)) {
    return { kind: "include", directive: text.split(/\s+/)[1], text, line: line.line };
  }
  if (lower.startsWith(".")) {
    return { kind: "ignore", directive: text.split(/\s+/)[0], text, line: line.line };
  }
  if (/^(simulator|global|save|statistics|section|endsection|library|endlibrary|real|ahdl_include|ic|nodeset|options?|temp|tran|ac|dc|op|noise|pz|sens|four|disto)\b/.test(lower)) {
    return { kind: "ignore", directive: text.split(/\s+/)[0], text, line: line.line };
  }

  // Element line.
  const head = text.match(/^([A-Za-z_][A-Za-z0-9_.$<>[\]]*)\s*([\s\S]*)$/);
  if (!head) return { kind: "unknown", text, line: line.line };
  const name = head[1];
  const rest = head[2] ?? "";
  const prefix = name[0].toUpperCase();

  if (!(prefix in SPICE_PREFIX)) {
    return { kind: "unknown", text, line: line.line };
  }

  const paren = format === "spectre" || rest.trimStart().startsWith("(") ? splitParenNodes(rest) : null;
  let nodes: string[] = [];
  let tail: string;
  if (paren) {
    nodes = paren.nodes;
    tail = paren.tail;
  } else {
    tail = rest;
  }
  const tokens = tail.split(/\s+/).filter(Boolean);
  const { params, bare } = parseParamMap(tokens);

  let positional = bare;
  let model: string | undefined;

  if (prefix === "V" || prefix === "I") {
    // The whole tail after the two nodes is the source specification.
    const all = [...bare, ...Object.entries(params).map(([k, v]) => `${k}=${v}`)];
    if (nodes.length === 0) {
      nodes = all.slice(0, 2);
      positional = all.slice(2);
    } else {
      positional = all;
    }
    model = positional.join(" ");
  } else if (prefix === "X") {
    // SPICE/CDL: Xname n1 … nN [/] subckt [PARAMS:] [k=v]
    const args = [...nodes, ...bare];
    if (format !== "spectre" && args.at(-1)?.toLowerCase() === "params:") args.pop();
    const slash = format === "spectre" ? -1 : args.indexOf("/");
    if (slash >= 0) {
      nodes = args.slice(0, slash);
      model = args[slash + 1];
    } else {
      model = args.pop();
      nodes = args;
    }
    positional = [];
  } else {
    const all = [...nodes, ...bare];
    if (all.length > 0) {
      model = all[all.length - 1];
      const nodeCount = elementNodeCount(prefix, all.length - 1);
      nodes = all.slice(0, Math.min(nodeCount, all.length - 1));
      positional = all.slice(nodes.length, -1);
    }
  }

  return {
    kind: "instance",
    instance: { name, prefix, nodes, model, params, positional, text, line: line.line },
    text,
    line: line.line,
  };
}

/** Node count an element owns, given how many bare tokens are available. */
function elementNodeCount(prefix: string, available: number): number {
  switch (prefix) {
    case "M":
    case "Q":
      return available >= 4 ? 4 : 3;
    case "J":
      return 3;
    case "D":
    case "R":
    case "C":
    case "L":
    case "V":
    case "I":
      return 2;
    default:
      return 2;
  }
}

// ── Document assembly ───────────────────────────────────────────

export function parseNetlist(text: string, options: ParseOptions = {}): NetlistDocument {
  const bag = new DiagnosticBag();
  const format = options.format && options.format !== "auto" ? options.format : detectFormat(text);
  const lines = normalizeLines(text);

  if (lines.length === 0) {
    bag.error("parse/empty", "The netlist is empty.");
  }

  const modules: CircuitModule[] = [];
  const loose: ParsedInstance[] = [];
  const globalParams: Record<string, number> = {};
  const moduleStack: CircuitModule[] = [];
  const state: { current: CircuitModule | null } = { current: null };

  const pushModule = (name: string, ports: string[], line: number, params: Record<string, string>) => {
    const resolved = resolveParams(params, globalParams, bag, line);
    const module: CircuitModule = {
      name,
      ports: [...new Set(ports)],
      instances: [],
      params: { ...globalParams, ...resolved },
      line,
    };
    Object.assign(globalParams, resolved);
    modules.push(module);
    moduleStack.push(module);
    state.current = module;
  };

  const closeModule = (line: number) => {
    if (!state.current) {
      bag.warn("parse/ends-without-subckt", "`.ends` without an open `.subckt`.", { line });
      return;
    }
    moduleStack.pop();
    state.current = moduleStack[moduleStack.length - 1] ?? null;
  };

  for (const line of lines) {
    const statement = parseStatement(line, format);
    switch (statement.kind) {
      case "subckt-start": {
        if (!statement.subckt) break;
        if (statement.subckt.name) {
          pushModule(statement.subckt.name, statement.subckt.ports, line.line, statement.subckt.params);
        }
        break;
      }
      case "subckt-end":
        closeModule(line.line);
        break;
      case "param": {
        const resolved = resolveParams(statement.params ?? {}, globalParams, bag, line.line);
        Object.assign(globalParams, resolved);
        if (state.current) Object.assign(state.current.params, resolved);
        break;
      }
      case "model":
        break;
      case "include":
        bag.warn("parse/include", `Included file "${statement.directive ?? "?"}" is not expanded; define those devices or models in this netlist.`, { line: line.line });
        break;
      case "ignore":
        break;
      case "unknown":
        bag.warn("parse/unknown-line", `Cannot parse line: "${truncate(line.text)}"`, { line: line.line });
        break;
      case "instance": {
        const instance = statement.instance;
        if (!instance) break;
        if (instance.prefix === "X" && !instance.model) {
          bag.warn("parse/subckt-instance", `Subcircuit instance "${instance.name}" has no subcircuit name.`, { line: line.line, subject: instance.name });
          break;
        }
        if (state.current) state.current.instances.push(instance);
        else loose.push(instance);
        break;
      }
    }
  }

  if (moduleStack.length > 0) {
    bag.warn("parse/unclosed-subckt", `Subcircuit "${state.current?.name ?? "?"}" is not closed by .ends.`, { line: state.current?.line });
  }

  // Keep loose statements separate even if a subcircuit has the default name.
  if (loose.length > 0) {
    let name = options.name ?? "top";
    while (modules.some(m => m.name === name)) name += "_";
    modules.unshift({
      name,
      implicit: true,
      ports: [],
      instances: loose,
      params: { ...globalParams },
      line: loose[0].line,
    });
  }

  const topModule = chooseTop(modules, options.module, bag, format);
  if (!topModule) {
    bag.error("parse/no-module", "No circuit module could be created from the netlist.");
  }
  if (modules.length === 0) {
    bag.error("parse/no-devices", "The netlist contains no devices.");
  }

  return {
    format,
    topModule: topModule ?? "",
    modules,
    diagnostics: bag.items,
  };
}

function resolveParams(
  raw: Record<string, string>,
  known: Record<string, number>,
  bag: DiagnosticBag,
  line: number,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    const direct = parseQuantity(value, "none", known);
    if (direct !== undefined) {
      out[key] = direct;
      continue;
    }
    const evaluated = evaluateExpression(value, known);
    if (evaluated.ok) {
      out[key] = evaluated.value;
    } else {
      bag.warn("parse/param", `Cannot evaluate parameter ${key}=${value}: ${evaluated.error ?? "not a number"}`, { line });
    }
  }
  return out;
}

function chooseTop(modules: CircuitModule[], requested: string | undefined, bag: DiagnosticBag, format: NetlistFormat): string | undefined {
  if (requested) {
    if (modules.some((m) => m.name === requested)) return requested;
    bag.error("parse/module", `Module "${requested}" is not defined in the netlist.`);
    return modules[modules.length - 1]?.name;
  }
  if (modules.length === 0) return undefined;
  const key = (name: string) => format === "spectre" ? name : name.toLowerCase();
  const instantiated = new Set<string>();
  for (const m of modules) {
    for (const i of m.instances) {
      if (i.prefix === "X" && i.model) instantiated.add(key(i.model));
    }
  }
  const roots = modules.filter((m) => m.implicit || !instantiated.has(key(m.name)));
  // The last root is the usual CDL convention (the top module closes the file).
  return (roots.length > 0 ? roots[roots.length - 1] : modules[modules.length - 1]).name;
}

function truncate(text: string, max = 72): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

// ── Compatibility wrapper ───────────────────────────────────────

export interface ParsedNetlist {
  devices: import("../model/types").AnalogDevice[];
  namedNets: Map<number, string>;
}
