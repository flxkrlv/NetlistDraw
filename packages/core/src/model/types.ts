/**
 * model/types.ts — the electrical circuit model.
 *
 * Ported from the analog section of `shared/src/types.ts` in mmo-chip-a.
 * Only netlist-level types live here: devices, their geometry parameters,
 * terminals and the SPICE configuration. The model carries no coordinates and
 * no UI state — placement belongs to the layout stage.
 */

/** Axis-aligned rectangle (device bounding box). */
export interface AnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ── Device kind ─────────────────────────────────────────────────

export type DeviceKind =
  | "mos"
  | "bjt_npn"
  | "bjt_pnp"
  | "jfet_n"
  | "jfet_p"
  | "resistor"
  | "capacitor"
  | "diode"
  | "zener"
  | "schottky"
  | "inductor"
  /** Independent sources, as written in a testbench netlist (V…/I…). */
  | "voltage_source"
  | "current_source"
  | "unknown";

// ── Device geometry parameters ──────────────────────────────────

export interface DeviceGeometryMOS {
  /** Physical gate length (poly width crossing diffusion) [μm] */
  L_um: number;
  /** Physical gate width (diffusion edge along poly) [μm] */
  W_um: number;
  /** Number of parallel gate fingers */
  fingers: number;
  /** Multiplier - number of cell repeats */
  multiplier: number;
  /** Effective total width = W × fingers × multiplier [μm] */
  totalW_um: number;
  /** Transistor type */
  mosType: "pmos" | "nmos" | "unknown";
}

export interface DeviceGeometryBJT {
  /** Emitter area [μm2] */
  AE_um2: number;
  /** Emitter perimeter [μm] */
  PE_um: number;
  /** Multiplier */
  multiplier: number;
  /** Total AE = AE × multiplier [μm2] */
  totalAE_um2: number;
  /** Number of emitter stripes */
  emitterFingers: number;
  /** Transistor type */
  bjtType: "npn" | "pnp" | "unknown";
}

export interface DeviceGeometryJFET {
  /** Channel width [μm] */
  W_um: number;
  /** Channel length [μm] */
  L_um: number;
  /** Fingers */
  fingers: number;
  /** Multiplier */
  multiplier: number;
  /** JFET type */
  jfetType: "njf" | "pjf" | "unknown";
}

/** Resistor material type - determines default sheetR. */
export type ResistorType = "poly" | "hsr" | "pb" | "npl" | "film";

export interface DeviceGeometryResistor {
  /** Physical body length [μm] */
  L_um: number;
  /** Physical body width [μm] */
  W_um: number;
  /** Number of squares = L / W */
  squares: number;
  /** User-supplied sheet resistance [Ω/□] */
  sheetR_ohms?: number;
  /** Resistance = squares × sheetR [Ω] */
  resistance_ohms?: number;
  /** Fingers (parallel segments) */
  fingers: number;
  /** Multiplier */
  multiplier: number;
  /** Body shape */
  shape?: "straight" | "meander" | "serpentine" | "unknown";
  /** Resistor material type. Defaults to "poly" (polysilicon). */
  resistorType?: ResistorType;
}

export interface DeviceGeometryCapacitor {
  /** Plate overlap area [μm2] */
  area_um2: number;
  /** Perimeter of bottom plate [μm] */
  perimeter_um: number;
  /** User-supplied capacitance density [fF/μm2] */
  capDensity_fF?: number;
  /** Capacitance = area × capDensity [fF] */
  capacitance_fF?: number;
  /** Multiplier */
  multiplier: number;
  /** Capacitor type */
  capType?: "mim" | "pip" | "mos" | "metal_metal" | "unknown";
}

export interface DeviceGeometryDiode {
  /** Junction area [μm2] */
  area_um2: number;
  /** Junction perimeter [μm] */
  perimeter_um: number;
  /** Multiplier */
  multiplier: number;
  /** Diode type */
  diodeType?: "pn" | "schottky" | "zener" | "unknown";
}

export type DeviceGeometry =
  | DeviceGeometryMOS
  | DeviceGeometryBJT
  | DeviceGeometryJFET
  | DeviceGeometryResistor
  | DeviceGeometryCapacitor
  | DeviceGeometryDiode;

// ── Terminal connection ─────────────────────────────────────────

export interface DeviceTerminal {
  /** Terminal name (e.g. "D", "G", "S", "B" for MOS) */
  name: string;
  /** Net id this terminal connects to */
  netId: number;
}

// ── Analog device ───────────────────────────────────────────────

export interface AnalogDevice {
  id: string;
  /** Type of device */
  kind: DeviceKind;
  /** Extracted geometry parameters */
  geometry: DeviceGeometry;
  /** Cell-type this device belongs to (empty string = top level) */
  cellTypeId: string;
  /** Instance name for SPICE netlist (e.g. M1, Q12, R34) */
  instanceName?: string;
  /** SPICE model name */
  modelName?: string;
  /** Terminal connections */
  terminals: DeviceTerminal[];
  /** Outline polygon in cell-local coordinates */
  outline?: { x: number; y: number }[];
  /** Bounding box */
  bbox?: AnnotationRect;
  /** User comment */
  comment?: string;
}

// ── SPICE configuration ─────────────────────────────────────────

export interface SpiceConfig {
  /** Technology name for .MODEL cards */
  technology?: string;
  /** Sheet resistance per layer [Ω/□] */
  sheetR_ohms?: Record<string, number>;
  /** Specific capacitance per unit area for capacitors [fF/μm2]. */
  capDensity_fF_um2?: number;
  /** SPICE model definitions (modelName → .MODEL card) */
  models?: Record<string, string>;
  /** Default VDD net name */
  vdd?: string;
  /** Default GND net name */
  gnd?: string;
  /** Scale factor - μm per pixel */
  umPerPx?: number;
  /** Resistor value format.
   *  - "ohms":  r=2500       (resolved resistance)
   *  - "sqRs":  r=10*250     (squares × sheetR, as expression)
   *  Default: "ohms". */
  resistorFormat?: "ohms" | "sqRs";
  /** Device geometry matching tolerance in percent. 0 = disabled. */
  matchTolerancePercent?: number;
}

export type SpiceDialect = "cdl" | "spectre" | "hspice";

/** Matches the portable document grid used by the Analog Canvas converter. */
export const DEFAULT_VDD = "VDD";
export const DEFAULT_GND = "GND";
