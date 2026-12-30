/**
 * Single source of truth for the public NetlistDraw demo examples shown in
 * apps/web (the EXAMPLES dropdown).
 *
 * Browser and Node must both derive the demo list from this file:
 *  - apps/web resolves file-backed inputs through Vite ?raw imports using
 *    the exact repo-relative source paths below;
 *  - Node tooling and tests read those same files from disk;
 *  - built-in entries carry their exact source text inline.
 *
 * Do not keep a second hand-copied demo list in App.tsx or benchmarks. The
 * static gallery completeness test fails if a page or SVG for any entry
 * registered here is missing.
 */

export type DemoFormat = "spice" | "spectre";
export type DemoOrigin = "builtin" | "repository" | "amschem";

export interface DemoDefinition {
  /** Stable slug used for file names, anchors and manifest keys. */
  id: string;
  /** Exact label shown in the demo dropdown and published gallery. */
  displayName: string;
  /** 1-based order matching the demo dropdown. */
  order: number;
  /** Format parsed by NetlistDraw. */
  format: DemoFormat;
  /**
   * Source identity: "builtin:<id>" for inline text, or a repo-relative
   * "examples/..." path for file-backed inputs.
   */
  source: string;
  /** Exact inline source text for built-in entries. */
  inlineSource?: string;
  /** Where the example comes from. */
  origin: DemoOrigin;
  /** Human-readable provenance statement. */
  provenance: string;
  /** License/attribution statement for this input. */
  license: string;
}

/** Built-in CMOS inverter shown on first load. */
export const STARTER_DEMO_SOURCE = "* CMOS inverter\n.subckt cmos_inverter in out\n.param wn=2u wp=4u lch=0.18u\nVDD vdd 0 1.8\nVIN in 0 0\nMP out in vdd vdd pch w={wp} l={lch}\nMN out in 0 0 nch w={wn} l={lch}\nCL out 0 10f\n.ends cmos_inverter\n";

const BUILTIN_PROVENANCE = "NetlistDraw built-in demo source (inline in apps/web)";
const REPOSITORY_PROVENANCE = "NetlistDraw repository example under examples/";
const AMSCHEM_PROVENANCE = "AMSchem Core40 benchmark example supplied by the user; upstream https://www.amschem.com/benchmark";
const BUILTIN_LICENSE = "MIT (NetlistDraw)";
const AMSCHEM_LICENSE = "Attributed to AMSchem; not relicensed under MIT; consult upstream benchmark maintainers (see examples/amschem/README.md)";

export const DEMO_EXAMPLES: readonly DemoDefinition[] = [
  {
    id: "cmos-inverter",
    displayName: "CMOS inverter",
    order: 1,
    format: "spice",
    source: "builtin:cmos-inverter",
    inlineSource: STARTER_DEMO_SOURCE,
    origin: "builtin",
    provenance: BUILTIN_PROVENANCE,
    license: BUILTIN_LICENSE,
  },
  {
    id: "current-mirror",
    displayName: "Current mirror",
    order: 2,
    format: "spice",
    source: "builtin:current-mirror",
    inlineSource: "* NMOS current mirror\n.subckt current_mirror d1 out\nVDD vdd 0 1.8\nIREF vdd d1 10u\nM1 d1 d1 0 nch w=2u l=0.18u\nM2 out d1 0 nch w=2u l=0.18u\nRLOAD vdd out 10k\n.ends current_mirror\n",
    origin: "builtin",
    provenance: BUILTIN_PROVENANCE,
    license: BUILTIN_LICENSE,
  },
  {
    id: "differential-pair",
    displayName: "Differential pair",
    order: 3,
    format: "spice",
    source: "examples/diff-pair.sp",
    origin: "repository",
    provenance: REPOSITORY_PROVENANCE,
    license: BUILTIN_LICENSE,
  },
  {
    id: "hierarchical-inverter",
    displayName: "Hierarchical inverter",
    order: 4,
    format: "spice",
    source: "examples/hierarchical-inverter.sp",
    origin: "repository",
    provenance: REPOSITORY_PROVENANCE,
    license: BUILTIN_LICENSE,
  },
  {
    id: "bipolar-ota",
    displayName: "Bipolar OTA",
    order: 5,
    format: "spice",
    source: "examples/bipolar-ota.sp",
    origin: "repository",
    provenance: REPOSITORY_PROVENANCE,
    license: BUILTIN_LICENSE,
  },
  {
    id: "cascoded-mirror",
    displayName: "Cascoded mirror",
    order: 6,
    format: "spice",
    source: "examples/cascode-mirror.sp",
    origin: "repository",
    provenance: REPOSITORY_PROVENANCE,
    license: BUILTIN_LICENSE,
  },
  {
    id: "two-section-rc-filter",
    displayName: "Two-section RC filter",
    order: 7,
    format: "spice",
    source: "examples/rc-ladder.sp",
    origin: "repository",
    provenance: REPOSITORY_PROVENANCE,
    license: BUILTIN_LICENSE,
  },
  {
    id: "two-stage-op-amp",
    displayName: "Two-stage op amp",
    order: 8,
    format: "spice",
    source: "examples/opamp-2stage.sp",
    origin: "repository",
    provenance: REPOSITORY_PROVENANCE,
    license: BUILTIN_LICENSE,
  },
  {
    id: "common-source",
    displayName: "Common source",
    order: 9,
    format: "spice",
    source: "examples/common-source.sp",
    origin: "repository",
    provenance: REPOSITORY_PROVENANCE,
    license: BUILTIN_LICENSE,
  },
  {
    id: "bandgap",
    displayName: "Bandgap",
    order: 10,
    format: "spice",
    source: "examples/bandgap.sp",
    origin: "repository",
    provenance: REPOSITORY_PROVENANCE,
    license: BUILTIN_LICENSE,
  },
  {
    id: "ldo",
    displayName: "LDO",
    order: 11,
    format: "spice",
    source: "examples/ldo.sp",
    origin: "repository",
    provenance: REPOSITORY_PROVENANCE,
    license: BUILTIN_LICENSE,
  },
  {
    id: "lm2937-hierarchy",
    displayName: "LM2937 hierarchy",
    order: 12,
    format: "spice",
    source: "examples/lm2937-bandgap.cir",
    origin: "repository",
    provenance: REPOSITORY_PROVENANCE,
    license: BUILTIN_LICENSE,
  },
  {
    id: "amschem-bandgap-06",
    displayName: "AMSchem · Bandgap (06)",
    order: 13,
    format: "spectre",
    source: "examples/amschem/AMSchem-Bandgap-06.scs",
    origin: "amschem",
    provenance: AMSCHEM_PROVENANCE,
    license: AMSCHEM_LICENSE,
  },
  {
    id: "amschem-bandgap-14",
    displayName: "AMSchem · Bandgap (14)",
    order: 14,
    format: "spectre",
    source: "examples/amschem/AMSchem-Bandgap-14.scs",
    origin: "amschem",
    provenance: AMSCHEM_PROVENANCE,
    license: AMSCHEM_LICENSE,
  },
  {
    id: "amschem-bandgap-15",
    displayName: "AMSchem · Bandgap (15)",
    order: 15,
    format: "spectre",
    source: "examples/amschem/AMSchem-Bandgap-15.scs",
    origin: "amschem",
    provenance: AMSCHEM_PROVENANCE,
    license: AMSCHEM_LICENSE,
  },
  {
    id: "amschem-comparator-easy-03",
    displayName: "AMSchem · Comparator (easy 03)",
    order: 16,
    format: "spectre",
    source: "examples/amschem/AMSchem-Comparator-easy-03.scs",
    origin: "amschem",
    provenance: AMSCHEM_PROVENANCE,
    license: AMSCHEM_LICENSE,
  },
  {
    id: "amschem-comparator-medium-01",
    displayName: "AMSchem · Comparator (medium 01)",
    order: 17,
    format: "spectre",
    source: "examples/amschem/AMSchem-Comparator-medium-01.scs",
    origin: "amschem",
    provenance: AMSCHEM_PROVENANCE,
    license: AMSCHEM_LICENSE,
  },
  {
    id: "amschem-dido-medium-02",
    displayName: "AMSchem · Differential input (medium 02)",
    order: 18,
    format: "spectre",
    source: "examples/amschem/AMSchem-DIDO-medium-02.scs",
    origin: "amschem",
    provenance: AMSCHEM_PROVENANCE,
    license: AMSCHEM_LICENSE,
  },
  {
    id: "amschem-diso-easy-01",
    displayName: "AMSchem · Differential output (easy 01)",
    order: 19,
    format: "spectre",
    source: "examples/amschem/AMSchem-DISO-easy-01.scs",
    origin: "amschem",
    provenance: AMSCHEM_PROVENANCE,
    license: AMSCHEM_LICENSE,
  },
  {
    id: "amschem-ldo-medium-02",
    displayName: "AMSchem · LDO (medium 02)",
    order: 20,
    format: "spectre",
    source: "examples/amschem/AMSchem-LDO-medium-02.scs",
    origin: "amschem",
    provenance: AMSCHEM_PROVENANCE,
    license: AMSCHEM_LICENSE,
  },
  {
    id: "amschem-siso-01",
    displayName: "AMSchem · Single input/output (01)",
    order: 21,
    format: "spectre",
    source: "examples/amschem/AMSchem-SISO-01.scs",
    origin: "amschem",
    provenance: AMSCHEM_PROVENANCE,
    license: AMSCHEM_LICENSE,
  },
];

const BY_NAME = new Map(DEMO_EXAMPLES.map((demo) => [demo.displayName, demo]));
const BY_ID = new Map(DEMO_EXAMPLES.map((demo) => [demo.id, demo]));

export function demoDefinitionByName(displayName: string): DemoDefinition | undefined {
  return BY_NAME.get(displayName);
}

export function demoDefinitionById(id: string): DemoDefinition | undefined {
  return BY_ID.get(id);
}

/** Display names in exact demo-menu order. */
export function demoDisplayNames(): string[] {
  return DEMO_EXAMPLES.map((demo) => demo.displayName);
}

/** True when the demo source is embedded rather than loaded from examples/. */
export function isBuiltinDemo(demo: DemoDefinition): boolean {
  return demo.origin === "builtin";
}
