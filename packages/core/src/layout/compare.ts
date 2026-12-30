/**
 * Shared deterministic comparators for the v2 layout pipeline.
 *
 * `String.prototype.localeCompare` with an options object is very slow when
 * called from hot sort/queue loops (it allocates/looks up a collator on every
 * call). A single cached Intl.Collator keeps results identical while making
 * placement analysis and ordering cheap.
 */
const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "variant" });

/** Natural, numeric-aware, deterministic comparison (e.g. R2 < R10). */
export function naturalCompare(a: string, b: string): number {
  return COLLATOR.compare(a, b);
}
