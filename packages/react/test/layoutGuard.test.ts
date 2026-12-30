import { beforeEach, describe, expect, it } from "vitest";
import type { LayoutDiagnostics } from "netlistdraw";
import {
  decideLayoutApplication,
  commitLayoutResult,
  commitSceneLayout,
  isStrictFailureDiagnostics,
} from "../src/layoutGuard";
import { useInteractiveSchematic } from "../src/store";

const S = "die:mod:full";

function strictDiagnostics(kind = "proven-conflict"): LayoutDiagnostics {
  return {
    strategy: "Semantic v3 (analog)",
    operatingPoint: "off",
    backend: "semantic",
    mappedNets: 0,
    totalNets: 0,
    usableHints: 0,
    ignoredHints: 0,
    ignored: [],
    requestedRows: 1,
    actualRows: 3,
    rowLimitMode: "strict",
    rowLimitSatisfied: false,
    rowLimitApplied: false,
    rowViolations: 2,
    opOrientations: 0,
    opOrderingRelations: 0,
    semanticGroups: 1,
    semanticGroupsPreserved: 1,
    placementMs: 0,
    routingMs: 0,
    warnings: ["Strict row limit 1 could not be satisfied (actual 3)."],
    confidenceWarnings: [],
    strictFailure: true,
    search: {
      strictFailureKind: kind as never,
      strictFailureReason: kind === "proven-conflict"
        ? "proven-conflict: 2 locked device(s) occupy 2 rows"
        : "search-exhausted: no candidate",
    } as never,
  };
}

function okDiagnostics(): LayoutDiagnostics {
  const d = strictDiagnostics();
  const { strictFailure: _strict, ...rest } = d;
  return {
    ...rest,
    requestedRows: 1,
    actualRows: 1,
    rowLimitSatisfied: true,
  };
}

const snapshot = () => JSON.stringify({
  layouts: useInteractiveSchematic.getState().layouts,
  history: useInteractiveSchematic.getState().history,
  draft: useInteractiveSchematic.getState().draft,
});

beforeEach(() => {
  useInteractiveSchematic.setState({ layouts: {}, history: {}, draft: null });
});

describe("decideLayoutApplication", () => {
  it("accepts normal results and marks them persistable", () => {
    const d = decideLayoutApplication({
      diagnostics: okDiagnostics(),
      fresh: true,
      sameContext: true,
      hasLastValidScene: true,
    });
    expect(d.status).toBe("apply");
    expect(d.accepted).toBe(true);
    expect(d.persist).toBe(true);
    expect(d.strictFailure).toBe(false);
  });

  it("keeps the last valid scene on a Strict failure in the same context", () => {
    const d = decideLayoutApplication({
      diagnostics: strictDiagnostics(),
      fresh: true,
      sameContext: true,
      hasLastValidScene: true,
    });
    expect(d.status).toBe("keep-last-valid");
    expect(d.accepted).toBe(false);
    expect(d.persist).toBe(false);
    expect(d.strictFailure).toBe(true);
    expect(d.failureKind).toBe("proven-conflict");
    expect(d.notice).toMatch(/Keeping the last valid scene/);
  });

  it("returns a marked non-persisted preview for a new context", () => {
    const d = decideLayoutApplication({
      diagnostics: strictDiagnostics("search-exhausted"),
      fresh: true,
      sameContext: false,
      hasLastValidScene: true,
    });
    expect(d.status).toBe("preview");
    expect(d.accepted).toBe(false);
    expect(d.persist).toBe(false);
    expect(d.failureKind).toBe("search-exhausted");
    expect(d.notice).toMatch(/preview only/i);
  });

  it("drops stale requests even when the result is a Strict failure", () => {
    const d = decideLayoutApplication({
      diagnostics: strictDiagnostics(),
      fresh: false,
      sameContext: true,
      hasLastValidScene: true,
    });
    expect(d.status).toBe("stale");
    expect(d.accepted).toBe(false);
    expect(d.diagnostics).toBeNull();
  });

  it("detects strict row failure from row fields defensively", () => {
    const d = strictDiagnostics();
    delete d.strictFailure;
    expect(isStrictFailureDiagnostics(d)).toBe(true);
    expect(isStrictFailureDiagnostics(okDiagnostics())).toBe(false);
  });
});

describe("commitLayoutResult (normal path)", () => {
  function seedState() {
    const st = useInteractiveSchematic.getState();
    st.applyPositions(S, { M1: { x: 10, y: 20 }, M2: { x: 30, y: 40 } });
    st.setLocked(S, "M1", true);
    st.setOrientation(S, "M1", { rot: 90, flip: "h" });
    st.applyPositions(S, { M2: { x: 35, y: 45 } });
  }

  it("does not touch coords, locks, orientations or history on Strict failure", () => {
    seedState();
    const before = snapshot();
    const layoutsBefore = useInteractiveSchematic.getState().layouts;
    const historyBefore = useInteractiveSchematic.getState().history;
    const outcome = commitLayoutResult({
      store: useInteractiveSchematic,
      scopeKey: S,
      result: {
        diagnostics: strictDiagnostics(),
        positions: { M1: { x: 999, y: 999 }, M2: { x: 888, y: 888 } },
      },
      ignoreStored: true,
      contextKey: "ctx-A",
      lastValidContextKey: "ctx-A",
      hasLastValidScene: true,
      request: { seq: 2, contextKey: "ctx-A" },
      current: { seq: 2, contextKey: "ctx-A" },
      validKeys: ["M1", "M2"],
      renderedPositions: { M1: { x: 10, y: 20 } },
    });
    expect(outcome.decision.status).toBe("keep-last-valid");
    expect(outcome.applied).toBe(false);
    expect(outcome.seeded).toBe(false);
    expect(outcome.pruned).toBe(false);
    expect(outcome.appliedCount).toBe(0);
    expect(useInteractiveSchematic.getState().layouts).toBe(layoutsBefore);
    expect(useInteractiveSchematic.getState().history).toBe(historyBefore);
    expect(snapshot()).toBe(before);
  });

  it("drops a stale request without mutating state", () => {
    seedState();
    const before = snapshot();
    const outcome = commitLayoutResult({
      store: useInteractiveSchematic,
      scopeKey: S,
      result: { diagnostics: okDiagnostics(), positions: { M1: { x: 1, y: 1 }, M2: { x: 2, y: 2 } } },
      ignoreStored: true,
      contextKey: "ctx-A",
      lastValidContextKey: "ctx-A",
      hasLastValidScene: true,
      request: { seq: 1, contextKey: "ctx-A" },
      current: { seq: 2, contextKey: "ctx-A" },
      validKeys: ["M1", "M2"],
    });
    expect(outcome.decision.status).toBe("stale");
    expect(outcome.applied).toBe(false);
    expect(snapshot()).toBe(before);
  });

  it("applies accepted positions, preserves locks/orientations and seeds missing locked coords", () => {
    seedState();
    const st = useInteractiveSchematic.getState();
    st.setLocked(S, "M3", true); // locked but no stored coordinates yet
    const outcome = commitLayoutResult({
      store: useInteractiveSchematic,
      scopeKey: S,
      result: {
        diagnostics: okDiagnostics(),
        positions: {
          M1: { x: 900, y: 900 },
          M2: { x: 50, y: 60 },
          M3: { x: 70, y: 80 },
        },
      },
      ignoreStored: true,
      contextKey: "ctx-A",
      lastValidContextKey: "ctx-A",
      hasLastValidScene: true,
      request: { seq: 3, contextKey: "ctx-A" },
      current: { seq: 3, contextKey: "ctx-A" },
      validKeys: ["M1", "M2", "M3"],
      renderedPositions: { M1: { x: 10, y: 20 } },
    });
    expect(outcome.decision.status).toBe("apply");
    expect(outcome.applied).toBe(true);
    expect(outcome.seeded).toBe(true);
    const scope = useInteractiveSchematic.getState().layouts[S];
    // Locked devices keep their manual / seeded coordinates.
    expect(scope.positions.M1).toEqual({ x: 10, y: 20 });
    expect(scope.positions.M3).toEqual({ x: 70, y: 80 });
    expect(scope.locked.M1).toBe(true);
    expect(scope.locked.M3).toBe(true);
    expect(scope.orientation.M1).toEqual({ rot: 90, flip: "h" });
    // Unlocked device receives the fresh layout position.
    expect(scope.positions.M2).toEqual({ x: 50, y: 60 });
  });

  it("keeps stored unlocked positions when ignoreStored is false", () => {
    seedState();
    const outcome = commitLayoutResult({
      store: useInteractiveSchematic,
      scopeKey: S,
      result: { diagnostics: okDiagnostics(), positions: { M1: { x: 900, y: 900 }, M2: { x: 50, y: 60 } } },
      ignoreStored: false,
      contextKey: "ctx-A",
      lastValidContextKey: "ctx-A",
      hasLastValidScene: true,
      request: { seq: 4, contextKey: "ctx-A" },
      current: { seq: 4, contextKey: "ctx-A" },
      validKeys: ["M1", "M2"],
    });
    expect(outcome.applied).toBe(true);
    const scope = useInteractiveSchematic.getState().layouts[S];
    expect(scope.positions.M1).toEqual({ x: 10, y: 20 });
    expect(scope.positions.M2).toEqual({ x: 35, y: 45 });
  });
});

describe("commitSceneLayout (useSceneLayout path)", () => {
  function seedState() {
    const st = useInteractiveSchematic.getState();
    st.applyPositions(S, { M1: { x: 10, y: 20 }, M2: { x: 30, y: 40 } });
    st.setLocked(S, "M1", true);
    st.setLocked(S, "M3", true); // no coords yet
  }

  it("rejects Strict failure before prune/clear", () => {
    seedState();
    const before = snapshot();
    const outcome = commitSceneLayout({
      store: useInteractiveSchematic,
      scopeKey: S,
      result: {
        diagnostics: strictDiagnostics("search-exhausted"),
        positions: { M1: { x: 1, y: 1 }, M2: { x: 2, y: 2 } },
      },
      ignoreStored: true,
      contextKey: "ctx-A",
      lastValidContextKey: "ctx-A",
      hasLastValidScene: true,
      request: { seq: 5, contextKey: "ctx-A" },
      current: { seq: 5, contextKey: "ctx-A" },
      validKeys: ["M1"],
    });
    expect(outcome.decision.status).toBe("keep-last-valid");
    expect(outcome.pruned).toBe(false);
    expect(outcome.cleared).toBe(false);
    expect(snapshot()).toBe(before);
  });

  it("prunes/applies scene positions only on accept, preserving locks and orientations", () => {
    seedState();
    const outcome = commitSceneLayout({
      store: useInteractiveSchematic,
      scopeKey: S,
      result: { diagnostics: okDiagnostics(), positions: { M1: { x: 1, y: 1 }, M2: { x: 2, y: 2 } } },
      ignoreStored: true,
      contextKey: "ctx-A",
      lastValidContextKey: "ctx-A",
      hasLastValidScene: true,
      request: { seq: 6, contextKey: "ctx-A" },
      current: { seq: 6, contextKey: "ctx-A" },
      validKeys: ["M1", "M2", "M3"],
    });
    expect(outcome.decision.status).toBe("apply");
    expect(outcome.pruned).toBe(true);
    expect(outcome.cleared).toBe(true);
    const scope = useInteractiveSchematic.getState().layouts[S];
    expect(scope.positions.M2).toEqual({ x: 2, y: 2 });
    expect(scope.positions.M1).toEqual({ x: 10, y: 20 });
    expect(scope.locked.M1).toBe(true);
    // A lock without coordinates survives even when it has no position entry.
    expect(scope.locked.M3).toBe(true);
  });
});
