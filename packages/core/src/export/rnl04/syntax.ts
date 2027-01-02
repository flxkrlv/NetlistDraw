export class RnlError extends Error {
  constructor(message: string, readonly line?: number) {
    super(line ? `Line ${line}: ${message}` : message);
  }
}

/** RNL names with punctuation are quoted, including bus-like names. */
export function ref(name: string): string {
  if (/[\x00-\x1f"\\]/.test(name)) throw new RnlError(`Unsupported netlist name: ${name}`);
  return /^[A-Za-z_]\w*$/.test(name) ? name : `"${name}"`;
}
