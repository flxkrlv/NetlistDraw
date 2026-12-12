/**
 * diagnostics.ts — one diagnostic shape for the parser, the layout stage, the
 * exporters, the CLI and the GUI.
 *
 * A diagnostic is never thrown away silently: every skipped line, dropped
 * feature or approximated value becomes an entry that the caller can print,
 * serialize (`--json`) or show in the editor status panel.
 */

export type DiagnosticSeverity = "error" | "warning" | "info";

export interface Diagnostic {
  severity: DiagnosticSeverity;
  /** Stable machine-readable code, e.g. `parse/unknown-device`. */
  code: string;
  message: string;
  /** 1-based source line, when the diagnostic points at netlist text. */
  line?: number;
  /** Device/net/module the diagnostic is about. */
  subject?: string;
}

export class DiagnosticBag {
  readonly items: Diagnostic[] = [];

  constructor(initial: Diagnostic[] = []) {
    this.items.push(...initial);
  }

  add(severity: DiagnosticSeverity, code: string, message: string, extra: Omit<Diagnostic, "severity" | "code" | "message"> = {}): Diagnostic {
    const diagnostic: Diagnostic = { severity, code, message, ...extra };
    this.items.push(diagnostic);
    return diagnostic;
  }

  error(code: string, message: string, extra?: Omit<Diagnostic, "severity" | "code" | "message">): Diagnostic {
    return this.add("error", code, message, extra);
  }

  warn(code: string, message: string, extra?: Omit<Diagnostic, "severity" | "code" | "message">): Diagnostic {
    return this.add("warning", code, message, extra);
  }

  info(code: string, message: string, extra?: Omit<Diagnostic, "severity" | "code" | "message">): Diagnostic {
    return this.add("info", code, message, extra);
  }

  get errors(): Diagnostic[] {
    return this.items.filter((d) => d.severity === "error");
  }

  get warnings(): Diagnostic[] {
    return this.items.filter((d) => d.severity === "warning");
  }

  get hasErrors(): boolean {
    return this.items.some((d) => d.severity === "error");
  }

  merge(other: readonly Diagnostic[]): void {
    this.items.push(...other);
  }
}
