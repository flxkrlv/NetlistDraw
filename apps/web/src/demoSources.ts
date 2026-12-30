import { DEMO_EXAMPLES, type DemoDefinition } from "netlistdraw";

/**
 * Vite-only bridge between the shared demo registry and the raw netlist files.
 * The registry (packages/core/src/demoRegistry.ts) owns the ordered list, labels
 * and exact repo-relative paths; this module only resolves those paths to text.
 */
const RAW_SOURCES = import.meta.glob("../../../examples/**/*.{sp,scs,cir}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const sourcesByPath = new Map<string, string>();
for (const [key, text] of Object.entries(RAW_SOURCES)) {
  const repoRelative = key.replace(/^(?:\.\.\/)+/, "");
  sourcesByPath.set(repoRelative, text);
}

export function demoSource(demo: DemoDefinition): string {
  if (demo.inlineSource !== undefined) return demo.inlineSource;
  const text = sourcesByPath.get(demo.source);
  if (text === undefined) {
    throw new Error(`Demo registry source not found: ${demo.source} (${demo.displayName})`);
  }
  return text;
}

/** Display name -> exact netlist text, in demo-menu order. */
export const DEMO_SOURCES: Record<string, string> = Object.fromEntries(
  DEMO_EXAMPLES.map((demo) => [demo.displayName, demoSource(demo)]),
);
