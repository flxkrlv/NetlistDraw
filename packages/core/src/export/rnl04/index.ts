/** RNL 0.4 records are inserted as comments in the original electrical deck. */
import type { Diagnostic } from "../../diagnostics";
import { detectFormat, normalizeLines, type NetlistFormat } from "../../parse/netlist";
import type { SchematicScene } from "../../scene";
import { transistor } from "../../layout/topology";
import { layoutStatements } from "./layout";
import { semanticStatements } from "./semantics";
import { RnlError } from "./syntax";

export type RnlContent = "layout" | "semantics" | "both";

export interface NativeRnlOptions {
  /** Native export preserves the source dialect. CDL uses the SPICE carrier. */
  format?: "spice" | "spectre";
  /** Defaults to layout. Semantic matches may expose violations in rnl check. */
  content?: RnlContent;
}

// Normalized statements have no leading comments or whitespace. Names can include bus indices.
const spectreInstance = /^(?!\.|(?:model|subckt|inline)(?:\s|\())[^\s()]+\s*\([^()]*\)\s+(\S+)/i;

/** A flat Spectre file can start directly with an instance, without a simulator directive. */
export function sourceDialect(text: string): NetlistFormat {
  const detected = detectFormat(text);
  if (detected === "spice") {
    for (const { text: statement } of normalizeLines(text)) {
      const master = spectreInstance.exec(statement)?.[1];
      if (!master) continue;
      if (modelHint(master) || Object.values(primitives).includes(master)) return "spectre";
      // A bipolar X leaf can have a qualified master without a simulator line.
      if (/^x/i.test(statement) && /(?:^|[_.-])(?:npn|pnp)(?:$|[_.-])/i.test(master)) return "spectre";
    }
  }
  return detected;
}

// A polarity token can identify the dialect even if the model needs a card.
function modelHint(model: string) {
  const exact = model.toLowerCase();
  if (exact === "npn" || exact === "pnp") return exact;
  const n = /(?:^|[_.-])n(?:mos|fet|ch)(?:$|[_.-])/i.test(model);
  const p = /(?:^|[_.-])p(?:mos|fet|ch)(?:$|[_.-])/i.test(model);
  if (n !== p) return n ? "nmos" : "pmos";
}

function modelType(model: string) {
  const hint = modelHint(model);
  if (hint === "npn" || hint === "pnp") return hint;
  if (/(?:^|[_.-])(?:jfet|mesfet|npn|pnp|bjt|diode)(?:$|[_.-])/i.test(model)) return;
  return hint;
}

const primitives: Record<string, string> = {
  R: "resistor", C: "capacitor", L: "inductor", V: "vsource", I: "isource", D: "diode",
};

// Spectre model masters in RNL 0.4 section 6.12. Polarity alone cannot identify a family.
const mosMasters = new Set([
  "mos0", "mos1", "mos2", "mos3", "mos9", "mos11", "mos705", "mos902", "mos903",
  "bsim1", "bsim2", "bsim3", "bsim3v3", "bsim4", "bsim6", "bsimbulk", "bsimsoi",
  "bsimcmg", "bsimimg", "bsimcmg_va", "b3soipd", "psp102", "psp103", "psp104", "pspnqs102", "pspnqs103",
  "ekv", "hisim", "hisim2", "hisimhv", "hvmos", "bta_soi", "ucsd_hvmos", "hisim_hv", "utsoi", "letisoi",
]);
const bjtMasters = new Set([
  "bjt", "bjt301", "bjt500", "bjt503", "bjt504", "bjt504t", "bjt3500", "vbic", "hicum", "hicum0", "hicum2", "mextram",
]);

function spectreType(master: string, statement: string): string {
  const type = statement.match(/\btype\s*=\s*(\w+)/i)?.[1].toLowerCase();
  if (mosMasters.has(master)) return type === "p" || type === "pmos" ? "pmos" : "nmos";
  if (bjtMasters.has(master)) return type === "pnp" ? "pnp" : "npn";
  return master;
}

function serialize(text: string, scene: SchematicScene, { content = "layout", format }: NativeRnlOptions) {
  const { circuit } = scene;
  const spectre = circuit.format === "spectre";
  if (format && format !== (spectre ? "spectre" : "spice")) {
    throw new RnlError("Native export preserves the input dialect. Use --rnl-backend analog-canvas for conversion.");
  }
  if (!["layout", "semantics", "both"].includes(content)) throw new RnlError("Unknown RNL content option.");

  // Keep physical line endings (including mixed endings) and any BOM outside inserted records.
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const lines = text.slice(bom.length).split(/(?<=\n)|(?<=\r)(?!\n)/);
  let disabled = false;
  for (const [i, line] of lines.entries()) {
    let comment = line.match(/^\s*(?:\*|\/\/)(.*)/)?.[1];
    if (comment === undefined) disabled = false;
    else {
      // A leading /* ... */ can disable records across consecutive comment lines.
      while (disabled || comment.trimStart().startsWith("/*")) {
        const close = comment.indexOf("*/", disabled ? 0 : comment.indexOf("/*") + 2);
        disabled = close < 0;
        if (disabled) break;
        comment = comment.slice(close + 2);
      }
      const plain = comment.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "_");
      if (!disabled && /(?:^|\s)@RNL(?=\s*(?:[({]|\/\*|$))/.test(plain)) {
        throw new RnlError("Existing @RNL record. Supply an unannotated netlist.", i + 1);
      }
    }
    if (/^\s*(?:\.?(?:prot(?:ect)?|unprot(?:ect)?|encrypt|endprotect)|\/\/\s*pragma\s+protect)\b/i.test(line)) {
      throw new RnlError("Protected regions cannot be annotated.", i + 1);
    }
  }
  if (!spectre && /^\s*(?:\.(?!title\b)|[MQXRDCLIVJ]\d+\S*\s+\S+\s+\S+\s+\S+)/i.test(lines[0])) {
    throw new RnlError("SPICE needs a title before the first statement. Add a title comment on line 1.", 1);
  }

  const modules = circuit.document.modules;
  const instances = modules.flatMap(m => m.instances);
  const key = (name: string) => spectre ? name : name.toLowerCase();
  const devices = new Map(scene.devices.map(d => [d.instanceName ?? d.id, d]));
  const root = modules.find(m => m.name === circuit.moduleName);
  const unresolved = (i: typeof instances[number]) => i.prefix === "X" && !devices.has(i.name);
  const call = root?.instances.find(unresolved) ?? instances.find(unresolved);
  const instanceLines = new Set(instances.map(i => i.line));
  // A loose top-level deck starts at an instance, not at a subcircuit declaration.
  const loose = modules.find(m => instanceLines.has(m.line));
  if (call) {
    const child = modules.find(m => m !== loose && key(m.name) === key(call.model ?? ""));
    if (!child) {
      throw new RnlError(`Undefined external subcircuit ${call.model} at ${call.name}. Check the subcircuit definition or PDK device mapping.`, call.line);
    }
    if (!child.instances.length) {
      throw new RnlError(`Empty black box ${child.name} at ${call.name} is unsupported by native RNL export.`, call.line);
    }
    throw new RnlError(`Hierarchy at ${call.name} (${child.name}). Native RNL export requires a flat circuit.`, call.line);
  }
  if (loose && modules.length > 1) {
    throw new RnlError("Instance outside a subcircuit.", loose.line);
  }
  const module = modules[0];
  const cards = new Map<string, { master: string; type: string }>();
  let subcktStart: number | undefined;
  let end: number | undefined;
  let inControl = false;
  for (const { text: statement, line } of normalizeLines(text)) {
    if (!spectre && line === 1) continue;
    if (!spectre && /^\.control\b/i.test(statement)) inControl = true;
    if (inControl && /^\.endc\b/i.test(statement)) inControl = false;
    if (inControl) continue;
    if (/^simulator\b/i.test(statement) && !(spectre && /^simulator\s+lang\s*=\s*spectre\b/i.test(statement))) {
      throw new RnlError("Mixed simulator language modes are unsupported.", line);
    }
    if (/^(?:inline\s+)?\.?(?:subckt|ends|model)\b/i.test(statement) && statement.startsWith(".") === spectre) {
      throw new RnlError("Directive does not match the input dialect.", line);
    }
    if (/^(?:\.?(?:ahdl_)?include|\.hdl)\b/i.test(statement)) {
      throw new RnlError("Included files are not expanded by native RNL export.", line);
    }
    // The parser also accepts bare control words, e.g. IC, as directives.
    const deviceLine = spectre ? spectreInstance.test(statement) : !statement.startsWith(".");
    if (deviceLine && !instanceLines.has(line)) {
      throw new RnlError(`Parser skipped a possible instance: ${statement.split(/\s+/)[0]}.`, line);
    }
    if (/^(?:inline\s+)?\.?subckt\b/i.test(statement)) subcktStart = line;
    if (/^\.?ends\b/i.test(statement)) {
      const name = statement.split(/\s+/)[1];
      if (name && module && key(name) !== key(module.name)) throw new RnlError("Mismatched subcircuit end.", line);
      end = line - 1;
    }
    if (/^\.end\b/i.test(statement)) {
      end ??= line - 1;
      if (instances.some(i => i.line >= line)) throw new RnlError("Device after .end.", line);
    }
    const card = statement.match(/^\.?model\s+(\S+)\s+([^\s(]+)/i);
    if (card) {
      const master = card[2].toLowerCase();
      cards.set(key(card[1]), { master, type: spectre ? spectreType(master, statement) : master });
    }
  }

  const issue = circuit.diagnostics.find(d => d.code.startsWith("parse/") && d.code !== "parse/param" && d.severity !== "info");
  if (issue) throw new RnlError(issue.message, issue.line);
  if (modules.length !== 1 || !instances.length) {
    throw new RnlError("Expected one nonempty flat circuit or a single subcircuit.", modules[1]?.line);
  }
  if (!spectre) {
    const spellings = new Map<string, string>();
    for (const net of scene.namedNets.values()) {
      const previous = spellings.get(key(net));
      if (previous && previous !== net) {
        const line = instances.find(i => i.nodes.includes(net))?.line ?? module.line;
        throw new RnlError(`SPICE nets ${previous} and ${net} differ only in case.`, line);
      }
      spellings.set(key(net), net);
    }
  }

  const declarations = new Map<string, { pins: string[]; scope: string; model: string; type: string }>();
  const seen = new Set<string>();
  for (const inst of instances) {
    const { name, line, prefix, model = "" } = inst;
    if (subcktStart !== undefined && (line < subcktStart || end === undefined || line > end)) {
      throw new RnlError(`Instance ${name} is outside subcircuit ${module.name}.`, line);
    }
    const token = inst.text.split(spectre ? /[\s(]/ : /\s/, 1)[0];
    if (token !== name) throw new RnlError(`Cannot preserve the complete instance name in ${token}.`, line);
    const device = devices.get(name);
    if (!device || seen.has(key(name))) throw new RnlError(`Missing or duplicate instance ${name}.`, line);
    seen.add(key(name));
    if (spectre && !spectreInstance.test(inst.text)) {
      throw new RnlError(`Expected Spectre instance syntax for ${name}.`, line);
    }
    if (prefix in primitives) {
      if (spectre && inst.positional[0] !== primitives[prefix] && model !== primitives[prefix]) {
        throw new RnlError(`Unsupported Spectre master for ${name}.`, line);
      }
      continue;
    }
    const t = transistor(device);
    if (!t || !/^[\w.-]+$/.test(model) || inst.positional.length) {
      throw new RnlError(`Unsupported device or model on ${name}.`, line);
    }
    const mos = device.kind === "mos";
    const type = mos ? (t.high ? "pmos" : "nmos") : (t.high ? "pnp" : "npn");
    const card = cards.get(key(model));
    // A resolved X already has a leaf device type from the circuit builder.
    const expected = card?.type ?? (prefix === "X" ? type : modelType(model));
    if (expected !== type) {
      throw new RnlError(`Cannot confirm ${type} for ${name} (model ${model}). Check its model card.`, line);
    }
    // Spectre cards using SPICE type names lack implicit terminal names in RNL.
    if (prefix === "X" || !card || (spectre && card.master === type)) {
      const scope = prefix === "X" ? `name="${spectre ? name[0] : "X"}*", ` : "";
      const pins = mos ? ["d", "g", "s", "b"] : ["c", "b", "e", "s"];
      if (prefix === "X" && !mos && inst.nodes.length === 3) pins.pop();
      // A four-terminal binding also covers instances without a substrate.
      const id = `${scope}${key(model)}:${type}`;
      if (pins.length > (declarations.get(id)?.pins.length ?? 0)) {
        declarations.set(id, { pins, scope, model, type });
      }
    }
  }

  const prefix = spectre ? "// " : "* ";
  const nl = text.match(/\r\n|\n|\r/)?.[0] ?? "\n";
  const record = (head: string, body: string[]) =>
    [head + " {", ...body.map(s => "  " + s), "}"].map(s => prefix + s + nl).join("");
  const header = record('@RNL(type="header")', [
    '@VERSION("0.4");', '@USE-PACKAGE(name="rnl-std-all", version="0.4");',
    ...Array.from(declarations.values(), ({ pins, scope, model, type }) =>
      `@DEVICE(${scope}model="${model}", terminals=${JSON.stringify(pins)}, type="${type}");`),
  ]);
  const body = [
    ...(content === "layout" ? [] : semanticStatements(scene)),
    ...(content === "semantics" ? [] : layoutStatements(scene, module.ports)),
  ];
  if (body.length) {
    const drawing = record("@RNL", body);
    if (end !== undefined) lines.splice(end, 0, drawing);
    else lines.push(/[\r\n]$/.test(text) ? drawing : nl + drawing.trimEnd());
  }
  // RNL records cannot start on line 1, even when Spectre starts with a subckt.
  if (spectre && !/^\s*simulator\b/i.test(lines[0])) lines.unshift("// Schematic" + nl, header);
  else {
    let after = 1;
    while (spectre && lines[after - 1]?.trimEnd().endsWith("\\")) after++;
    lines.splice(after, 0, header);
  }
  return bom + lines.join("");
}

export function exportRnl04(text: string, scene: SchematicScene, options: NativeRnlOptions = {}):
  { text: string; error?: never } | { error: Diagnostic; text?: never } {
  try {
    return { text: serialize(text, scene, options) };
  } catch (error) {
    if (!(error instanceof RnlError)) throw error;
    return { error: { severity: "error", code: "export/rnl", line: error.line, message: error.message } };
  }
}
