/**
 * layoutGuard.ts — strict-failure and stale-request guards shared by the
 * interactive canvas and host adapters.
 *
 * A Strict row-limit failure is a valid diagnostic result, but it must never
 * be applied to the scene or persisted store state. The guard is evaluated
 * before the first store mutation (`pruneScope`, `seedPositions`,
 * `applyPositions`, `clearUnlockedPositions`) and before the displayed scene
 * is replaced.
 */

import type { LayoutDiagnostics, Point } from "netlistdraw";
import type { DevicePos, ScopeLayout } from "./store";

export type StrictFailureKind =
  | "proven-conflict"
  | "search-exhausted"
  | "missing-locked-coords"
  | "unsupported-backend"
  | "unknown";

export interface LayoutGuardDecision {
  /** `apply` = accepted, `keep-last-valid`/`preview` = rejected failure. */
  status: "apply" | "keep-last-valid" | "preview" | "stale";
  /** True only for accepted results that may be persisted. */
  accepted: boolean;
  /** True only for a Strict failure. */
  strictFailure: boolean;
  persist: boolean;
  diagnostics: LayoutDiagnostics | null;
  failureKind?: StrictFailureKind;
  reason?: string;
  /** Short user-visible notice for rejected/preview results. */
  notice?: string;
}

/** True when a layout result reports an unsatisfied Strict row limit. */
export function isStrictFailureDiagnostics(
  diagnostics: LayoutDiagnostics | null | undefined,
): boolean {
  if (!diagnostics) return false;
  if (diagnostics.strictFailure === true) return true;
  // Defensive: some legacy/fallback paths only fill the row fields.
  return diagnostics.rowLimitMode === "strict" && diagnostics.rowLimitSatisfied === false;
}

export function strictFailureMessage(diagnostics: LayoutDiagnostics | null | undefined): string {
  const search = diagnostics?.search;
  const reason = search?.strictFailureReason
    ?? diagnostics?.warnings?.find((w) => /strict/i.test(w));
  const kind: StrictFailureKind = search?.strictFailureKind ?? "unknown";
  const rows = diagnostics?.requestedRows !== undefined
    ? `max rows ${diagnostics.requestedRows}, actual ${diagnostics.actualRows}`
    : "row limit not satisfied";
  return `${reason ?? `Strict row limit failed (${rows})`} [${kind}]`;
}

/**
 * Decide whether a layout result may be applied. Purely functional: the caller
 * must not touch the store/scene unless `accepted` is true.
 */
export function decideLayoutApplication(args: {
  diagnostics: LayoutDiagnostics | null | undefined;
  /** Request sequence still matches the latest request and component mounted. */
  fresh: boolean;
  /** Displayed/previous valid scene belongs to the same project/block/input. */
  sameContext: boolean;
  /** A valid accepted scene exists (for the same context when sameContext). */
  hasLastValidScene: boolean;
}): LayoutGuardDecision {
  const diagnostics = args.diagnostics ?? null;
  if (!args.fresh) {
    return {
      status: "stale",
      accepted: false,
      strictFailure: false,
      persist: false,
      diagnostics: null,
    };
  }
  if (!isStrictFailureDiagnostics(diagnostics)) {
    return {
      status: "apply",
      accepted: true,
      strictFailure: false,
      persist: true,
      diagnostics,
    };
  }
  const kind: StrictFailureKind = diagnostics?.search?.strictFailureKind ?? "unknown";
  const message = strictFailureMessage(diagnostics);
  const keep = args.sameContext && args.hasLastValidScene;
  return {
    status: keep ? "keep-last-valid" : "preview",
    accepted: false,
    strictFailure: true,
    persist: false,
    diagnostics,
    failureKind: kind,
    reason: diagnostics?.search?.strictFailureReason
      ?? diagnostics?.warnings?.find((w) => /strict/i.test(w))
      ?? message,
    notice: keep
      ? `Strict layout rejected: ${message}. Keeping the last valid scene (not modified).`
      : `Strict layout failed: ${message}. Showing a preview only — not saved.`,
  };
}

/** Minimal store surface needed by the shared guards (matches the Zustand store). */
export interface LayoutGuardStoreState {
  layouts: Record<string, ScopeLayout>;
  pruneScope?: (scopeKey: string, validKeys: readonly string[]) => void;
  applyPositions?: (scopeKey: string, positions: Record<string, DevicePos>) => void;
  seedPositions?: (scopeKey: string, positions: Record<string, DevicePos>) => void;
  clearUnlockedPositions?: (scopeKey: string) => void;
}

export interface LayoutGuardStore {
  getState: () => LayoutGuardStoreState;
}

const finitePoint = (p: Point | undefined): p is Point =>
  !!p && Number.isFinite(p.x) && Number.isFinite(p.y);

export interface LayoutCommitOutcome {
  decision: LayoutGuardDecision;
  /** True when store positions were mutated (accepted only). */
  applied: boolean;
  seeded: boolean;
  pruned: boolean;
  /** Positions that were applied (accepted only; empty on rejection). */
  appliedCount: number;
}

/**
 * Guarded normal-path commit: evaluates the decision, then (only on accept)
 * prunes invalid keys, seeds locked devices missing stored coordinates, and
 * merges accepted positions while preserving locked devices.
 */
export function commitLayoutResult(args: {
  store: LayoutGuardStore;
  scopeKey: string;
  result: {
    positions: Record<string, Point>;
    diagnostics?: LayoutDiagnostics | null;
  };
  ignoreStored: boolean;
  contextKey: string;
  lastValidContextKey: string | null;
  hasLastValidScene: boolean;
  request: { seq: number; contextKey: string };
  current: { seq: number; contextKey: string };
  validKeys?: readonly string[];
  /** Current rendered positions used to seed locked devices lacking store coords. */
  renderedPositions?: Record<string, Point>;
}): LayoutCommitOutcome {
  const fresh = args.request.seq === args.current.seq
    && args.request.contextKey === args.current.contextKey
    && args.request.contextKey === args.contextKey;
  const decision = decideLayoutApplication({
    diagnostics: args.result.diagnostics,
    fresh,
    sameContext: args.lastValidContextKey === args.contextKey,
    hasLastValidScene: args.hasLastValidScene,
  });
  if (!decision.accepted) {
    return { decision, applied: false, seeded: false, pruned: false, appliedCount: 0 };
  }
  const st = args.store.getState();
  let pruned = false;
  if (args.validKeys && st.pruneScope) {
    st.pruneScope(args.scopeKey, args.validKeys);
    pruned = true;
  }
  const scope = st.layouts[args.scopeKey];
  const stored = scope?.positions ?? {};
  const locked = scope?.locked ?? {};
  const seed: Record<string, Point> = {};
  for (const [key, isLocked] of Object.entries(locked)) {
    if (!isLocked) continue;
    if (finitePoint(stored[key])) continue;
    const fallback = finitePoint(args.renderedPositions?.[key])
      ? args.renderedPositions![key]
      : args.result.positions[key];
    if (finitePoint(fallback)) seed[key] = { x: fallback.x, y: fallback.y };
  }
  const seeded = Object.keys(seed).length > 0;
  if (seeded && st.seedPositions) st.seedPositions(args.scopeKey, seed);

  const toApply: Record<string, Point> = {};
  for (const [key, p] of Object.entries(args.result.positions)) {
    if (!finitePoint(p)) continue;
    const sp = stored[key];
    const useStored = !args.ignoreStored && finitePoint(sp);
    if (!useStored) toApply[key] = { x: p.x, y: p.y };
  }
  if (st.applyPositions) st.applyPositions(args.scopeKey, toApply);
  return {
    decision,
    applied: true,
    seeded,
    pruned,
    appliedCount: Object.keys(toApply).length,
  };
}

export interface SceneCommitOutcome {
  decision: LayoutGuardDecision;
  cleared: boolean;
  pruned: boolean;
}

/**
 * Guarded `useSceneLayout` commit: on accept prunes invalid keys and, when
 * needed, clears unlocked manual positions; on rejection mutates nothing.
 */
export function commitSceneLayout(args: {
  store: LayoutGuardStore;
  scopeKey: string;
  result: {
    positions: Record<string, Point>;
    diagnostics?: LayoutDiagnostics | null;
  };
  ignoreStored: boolean;
  contextKey: string;
  lastValidContextKey: string | null;
  hasLastValidScene: boolean;
  request: { seq: number; contextKey: string };
  current: { seq: number; contextKey: string };
  validKeys: readonly string[];
}): SceneCommitOutcome {
  const fresh = args.request.seq === args.current.seq
    && args.request.contextKey === args.current.contextKey
    && args.request.contextKey === args.contextKey;
  const decision = decideLayoutApplication({
    diagnostics: args.result.diagnostics,
    fresh,
    sameContext: args.lastValidContextKey === args.contextKey,
    hasLastValidScene: args.hasLastValidScene,
  });
  if (!decision.accepted) {
    return { decision, cleared: false, pruned: false };
  }
  const st = args.store.getState();
  st.pruneScope?.(args.scopeKey, args.validKeys);
  let cleared = false;
  if (args.ignoreStored) {
    if (st.clearUnlockedPositions) {
      st.clearUnlockedPositions(args.scopeKey);
      cleared = true;
    } else if (st.applyPositions) {
      st.applyPositions(args.scopeKey, args.result.positions);
      cleared = true;
    }
  }
  return { decision, cleared, pruned: true };
}
