/** Application legend, independent of any simulator's region numbers. */
export const regionCodes = {
  cutoff: 0, linear: 1, forwardActive: 1, saturation: 2,
  weakInversion: 3, reverseActive: 3, breakdown: 4, unknown: "?",
} as const;
export type OperatingRegion = keyof typeof regionCodes;
export interface DeviceOperatingPoint {
  scope: string;
  path: string;
  deviceKey: string;
  model: string;
  polarity: "nmos" | "pmos" | "npn" | "pnp";
  contacts: Record<string, { netId: number; voltage?: number }>;
  /** External terminal differences (V), raw backend parameters (SI). */
  differences: Record<string, number>;
  parameters: Record<string, number>;
  simulatorRegion?: number;
  region: OperatingRegion;
  channel?: "linear" | "saturation" | "boundary";
  saturationMargin?: number;
  boundary?: boolean;
  source: "simulator" | "model-derived" | "estimated" | "unknown";
  confidence: "high" | "medium" | "low" | "none";
  reason: string;
  missing: string[];
  warnings: string[];
}

/** Multiple instances collapsed into one symbol cannot share an OP badge. */
export function instancePoint(points: readonly DeviceOperatingPoint[], scope: string,
  deviceKey: string, path?: string): DeviceOperatingPoint | undefined {
  const found = points.filter(p => p.scope === scope && p.deviceKey === deviceKey &&
    (path === undefined || path.toLowerCase() === p.path.toLowerCase()));
  return found.length === 1 ? found[0] : undefined;
}
