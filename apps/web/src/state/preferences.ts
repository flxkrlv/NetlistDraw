/**
 * preferences.ts — the two symbol-value preferences the canvas reads.
 *
 * Upstream these live in a large app-wide store; NetlistDraw only needs the
 * capacitor density and the resistor sheet resistances. The layout parameter
 * panel edits them, and the canvas re-renders labels immediately.
 */

import { create } from "zustand";
import { DEFAULT_CAP_DENSITY, DEFAULT_SHEET_R } from "netlistdraw";

export interface PreferencesState {
  /** Capacitor symbol density (see `effectiveCapacitance`). */
  capDensity: number;
  /** Per-type sheet resistance for resistor labels. */
  sheetR: Record<string, number>;
  setCapDensity: (density: number) => void;
  setSheetR: (sheetR: Record<string, number>) => void;
  reset: () => void;
}

export const usePreferences = create<PreferencesState>((set) => ({
  capDensity: DEFAULT_CAP_DENSITY,
  sheetR: { ...DEFAULT_SHEET_R } as unknown as Record<string, number>,
  setCapDensity: (capDensity) => set({ capDensity }),
  setSheetR: (sheetR) => set({ sheetR }),
  reset: () =>
    set({ capDensity: DEFAULT_CAP_DENSITY, sheetR: { ...DEFAULT_SHEET_R } as unknown as Record<string, number> }),
}));
