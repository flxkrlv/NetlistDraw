/**
 * values.ts — SPICE numeric values.
 *
 * SPICE numbers are not plain floats: `10k`, `4.7u`, `2.2pF`, `1meg`, `{1.9*Rp}`
 * and `.param` references all appear in real netlists. This module turns those
 * tokens into numbers in the field's base unit, and evaluates the small
 * arithmetic expressions used in values.
 *
 * Base units used by the model:
 *   resistance  → Ω        capacitance → fF       length → µm
 *   inductance  → H        plain numbers unchanged
 */

const SI: Record<string, number> = {
  t: 1e12,
  g: 1e9,
  meg: 1e6,
  k: 1e3,
  m: 1e-3,
  u: 1e-6,
  n: 1e-9,
  p: 1e-12,
  f: 1e-15,
  a: 1e-18,
};

export type ValueUnit = "none" | "ohm" | "farad" | "henry" | "meter";

/** Multiplier that converts a value in SI base units into the model's unit. */
function unitScale(unit: ValueUnit): number {
  switch (unit) {
    case "farad":
      return 1e15; // F → fF
    case "meter":
      return 1e6; // m → µm
    default:
      return 1;
  }
}

/**
 * Parse a single SPICE numeric token. Returns `undefined` when the token is
 * not numeric (a model name, a parameter block, `{…}` that cannot be
 * evaluated without parameters, …).
 */
export function parseSpiceNumber(token: string | undefined, params?: Record<string, number>): number | undefined {
  if (token == null) return undefined;
  let text = token.trim();
  if (!text) return undefined;

  // Braced / quoted expression: {1.9*Rp}, '2*L', {w/2}
  const braced = text.match(/^[{']([\s\S]*)['}]$/);
  if (braced) {
    const evaluated = evaluateExpression(braced[1], params ?? {});
    return evaluated.ok ? evaluated.value : undefined;
  }

  // Plain number with an optional SI suffix and optional unit tail.
  const m = text.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-zA-Zµμ]*)$/);
  if (!m) return undefined;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return undefined;
  const suffix = m[2].toLowerCase().replace(/[µμ]/g, "u");
  if (!suffix) return base;

  // Longest match first: "meg" before "m", "mil" before "m".
  if (suffix.startsWith("meg")) return base * SI.meg;
  if (suffix.startsWith("mil")) return base * 25.4e-6;
  const one = suffix[0];
  const mul = SI[one];
  return mul === undefined ? base : base * mul;
}

/** Parse a numeric token in the given unit, converted to the model's base unit. */
export function parseQuantity(token: string | undefined, unit: ValueUnit, params?: Record<string, number>): number | undefined {
  const value = parseSpiceNumber(token, params);
  if (value === undefined) return undefined;
  return value * unitScale(unit);
}

/** A display string for a netlist value (kept verbatim from the source text). */
export function formatQuantity(value: number | undefined, unit: ValueUnit): string | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  if (unit === "farad") {
    if (value >= 1e9) return `${trimNumber(value / 1e9)}µF`;
    if (value >= 1e6) return `${trimNumber(value / 1e6)}nF`;
    if (value >= 1e3) return `${trimNumber(value / 1e3)}pF`;
    return `${trimNumber(value)}fF`;
  }
  if (unit === "ohm") {
    if (value >= 1e6) return `${trimNumber(value / 1e6)}MΩ`;
    if (value >= 1e3) return `${trimNumber(value / 1e3)}kΩ`;
    return `${trimNumber(value)}Ω`;
  }
  if (unit === "meter") {
    if (value >= 1e3) return `${trimNumber(value / 1e3)}mm`;
    if (value >= 1) return `${trimNumber(value)}µm`;
    return `${trimNumber(value * 1e3)}nm`;
  }
  return trimNumber(value);
}

function trimNumber(value: number): string {
  const rounded = Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(3);
  return rounded.includes(".") ? rounded.replace(/\.?0+$/, "") : rounded;
}

// ── Expression evaluator ────────────────────────────────────────
//
// A small recursive-descent parser for the arithmetic SPICE allows in
// controlled values: + - * / ** parentheses, numbers and `.param` names.
// It deliberately has no function calls and no `eval`, so a netlist cannot
// execute code.

export interface ExpressionResult {
  ok: boolean;
  value: number;
  error?: string;
}

export function evaluateExpression(expr: string, params: Record<string, number> = {}): ExpressionResult {
  const tokens = tokenize(expr);
  if (!tokens) return { ok: false, value: 0, error: "unsupported characters" };
  let pos = 0;

  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  const parsePrimary = (): number => {
    const token = next();
    if (token === undefined) throw new Error("unexpected end");
    if (token === "(") {
      const v = parseSum();
      if (next() !== ")") throw new Error("missing )");
      return v;
    }
    if (token === "-") return -parsePrimary();
    if (token === "+") return parsePrimary();
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) return Number(token);
    const named = params[token] ?? params[token.toLowerCase()] ?? params[token.toUpperCase()];
    if (named === undefined) throw new Error(`unknown parameter ${token}`);
    return named;
  };

  const parsePower = (): number => {
    const base = parsePrimary();
    if (peek() === "**" || peek() === "^") {
      next();
      return base ** parsePower();
    }
    return base;
  };

  const parseProduct = (): number => {
    let value = parsePower();
    while (peek() === "*" || peek() === "/") {
      const op = next();
      const rhs = parsePower();
      value = op === "*" ? value * rhs : value / rhs;
    }
    return value;
  };

  const parseSum = (): number => {
    let value = parseProduct();
    while (peek() === "+" || peek() === "-") {
      const op = next();
      const rhs = parseProduct();
      value = op === "+" ? value + rhs : value - rhs;
    }
    return value;
  };

  try {
    const value = parseSum();
    if (pos !== tokens.length) throw new Error("trailing tokens");
    if (!Number.isFinite(value)) throw new Error("not finite");
    return { ok: true, value };
  } catch (error) {
    return { ok: false, value: 0, error: error instanceof Error ? error.message : String(error) };
  }
}

function tokenize(expr: string): string[] | null {
  const tokens: string[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if ("+-*/()^".includes(ch)) {
      if (ch === "*" && expr[i + 1] === "*") {
        tokens.push("**");
        i += 2;
        continue;
      }
      tokens.push(ch);
      i += 1;
      continue;
    }
    const number = expr.slice(i).match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
    if (number) {
      tokens.push(number[0]);
      i += number[0].length;
      continue;
    }
    const name = expr.slice(i).match(/^[A-Za-z_][A-Za-z0-9_.$]*/);
    if (name) {
      tokens.push(name[0]);
      i += name[0].length;
      continue;
    }
    return null;
  }
  return tokens;
}
