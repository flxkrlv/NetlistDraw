/**
 * semanticV3.ts â€” supply-oriented scene assembly, routing and search (v3).
 *
 * Activated when `layoutShape` is set and `placementVersion` is not "v2".
 * v2 (semanticV2.ts) stays frozen for A/B comparison. v3 uses the 2D group
 * packer in placementV3.ts (no modulo/band folding), searches heights above
 * naturalRows, applies the Soft guard per candidate before dominance, and
 * distinguishes Strict failure causes.
 */

import type { AnalogDevice } from "../model/types";
import { checkGroups, independentGroups, separateColumns, type ComponentReport } from "./components";
import { measureTracks } from "./tracks";
import { pinForTerminal, templateForDevice, type SymbolTable } from "../symbols/templates";
import {
  blockPorts,
  blockSize,
  deviceKey,
  ioNetList,
  transformPin,
  type AnalogLayoutOptions,
  type DeviceOrientationLike,
  type InteractiveLayoutResult,
  type Point,
} from "./engine";
import { indexBy, recognizeAnalogStructures, transistor } from "./topology";
import { TreeRouter, type Access, type Tree } from "./treeRouter";
import {
  operatingPointStatus,
  resolveElectricalHints,
  validateVerticalPlacement,
  type LayoutDiagnostics,
  type PlacementCandidateDiagnostic,
  type PlacementSearchDiagnostic,
  type PlacementCostBreakdown,
  type LayoutShape,
  type RowLimitMode,
  type SupplyRailRole,
  type SupplyRailDiagnostic,
  type SupplyDomainDiagnostic,
} from "./electrical";
import { analyzeSupplyDomains, type SupplyAnalysis } from "./supply";
import {
  buildPlacementModel,
  computePlacementCost,
  dominanceFilter,
  measureWireGeometry,
  opRelationSummary,
  relationSatisfied,
  type PlacementGeometry,
  type PlacementModel,
} from "./placementV2";
import {
  candidateTargetRowsV3,
  normalizedGeometrySignatureV3,
  solvePlacementGeometryV3,
  type PlacementGeometryV3,
} from "./placementV3";
import { naturalCompare } from "./compare";

const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
type Box = [number, number, number, number];
const snap = (n: number) => 10 * Math.round(n / 10);

export interface SoftGuardMetrics {
  rows: number;
  wireLength: number;
  width: number;
  structuralPenalty: number;
  crossings: number;
}

export interface SoftGuardDecision {
  decision: "baseline" | "accept" | "reject";
  reason?: string;
}

/** Soft row-limit guard applied per candidate BEFORE dominance/selection.
 *  A candidate that reduces rows is rejected only when it grows wire length
 *  >15% or width >25% without a measurable structural or crossing improvement.
 *  The baseline (no row reduction) is always kept; the next suitable candidate
 *  remains available instead of falling back to the baseline globally. */
export function softGuardDecisionV3(
  baseline: SoftGuardMetrics,
  candidate: SoftGuardMetrics,
): SoftGuardDecision {
  if (candidate.rows >= baseline.rows) {
    return { decision: candidate.rows === baseline.rows ? "baseline" : "accept" };
  }
  const lengthGrowth = baseline.wireLength > 0
    ? (candidate.wireLength - baseline.wireLength) / baseline.wireLength : 0;
  const widthGrowth = baseline.width > 0
    ? (candidate.width - baseline.width) / baseline.width : 0;
  const structureImproved = candidate.structuralPenalty < baseline.structuralPenalty - 1e-9;
  const crossingImproved = candidate.crossings < baseline.crossings;
  if ((lengthGrowth > 0.15 || widthGrowth > 0.25) && !structureImproved && !crossingImproved) {
    return {
      decision: "reject",
      reason: `soft guard: ${baseline.rows - candidate.rows}-row reduction grew length ${(lengthGrowth * 100).toFixed(1)}% / width ${(widthGrowth * 100).toFixed(1)}% without structural or crossing improvement`,
    };
  }
  return { decision: "accept" };
}

interface SceneBuild {
  contacts?: number;
  result: InteractiveLayoutResult;
  geometry: PlacementGeometry;
  width: number;
  height: number;
  wireLength: number;
  crossings: number;
  bends: number;
  railModeEffective: Record<string, string>;
  railReasons: Record<string, string>;
  railCounts: Record<string, number>;
  measureMs: number;
}

export function validateLayoutShape(shape: unknown): asserts shape is LayoutShape | undefined {
  if (shape === undefined) return;
  if (shape !== "analog" && shape !== "compact" && shape !== "wide") {
    throw new RangeError('layoutShape must be "analog", "compact" or "wide"');
  }
}

export function semanticLayoutV3(devices: AnalogDevice[], names: Map<number, string>, table: SymbolTable,
  opts: AnalogLayoutOptions): InteractiveLayoutResult | undefined {
  validateVerticalPlacement(opts.verticalPlacement);
  validateLayoutShape(opts.layoutShape);
  const shape = opts.layoutShape;
  if (!shape) return undefined;
  const blocks = opts.blocks ?? [];
  if ((!devices.length && !blocks.length) || opts.blockPins?.length
    || (opts.direction && opts.direction !== "DOWN") || devices.some(d => d.terminals.length < 2)) return;
  if ([opts.nodeNode, opts.betweenLayers].some(gap => gap !== undefined &&
    (!Number.isFinite(gap) || gap > 5000))) return;
  // Locked devices are honored only with explicit coordinates. Keys in
  // excludeKeys without lockedPositions cannot be placed safely here, so v2
  // declines and the caller falls back instead of claiming Strict success.
  const lockedPositions = opts.lockedPositions ?? {};
  const deviceKeySet = new Set(devices.map(deviceKey));
  for (const key of opts.excludeKeys ?? []) {
    if (!deviceKeySet.has(key)) continue;
    if (!(key in lockedPositions)) return undefined;
  }
  for (const key of Object.keys(lockedPositions)) {
    if (!deviceKeySet.has(key)) return undefined;
  }

  const startedAt = clock();
  const electrical = resolveElectricalHints(opts.electricalHints, devices, names);
  const supply = analyzeSupplyDomains(devices, names, opts, electrical);
  const report = opts.separateIndependentGroups ? independentGroups([
    ...devices.map(d => ({ key: deviceKey(d), nets: d.terminals.map(t => t.netId) })),
    ...blocks.map(b => ({ key: `blk:${b.regionId}`, nets: blockPorts(b).map(p => p.netId) })),
  ], supply, names, opts) : undefined;
  const separate = report && report.groups.length > 1 ? report : undefined;
  const blockWidths = new Map(blocks.map(b => [`blk:${b.regionId}`, blockSize(b).w] as [string, number]));
  const lockedKeys = new Set(Object.keys(lockedPositions));
  const v4 = !!opts.experimentalV4;
  const structures = recognizeAnalogStructures(devices, names, opts);
  const holes = devices.map(d => {
    const key = deviceKey(d);
    const template = templateForDevice(table, d);
    return template ? { key, template } : undefined;
  });
  if (holes.some(h => !h)) return undefined;
  const model = buildPlacementModel({
    devices,
    names,
    structures,
    supply,
    electrical,
    holes: holes as Array<{ key: string; template: NonNullable<ReturnType<typeof templateForDevice>> }>,
    opts: { ...opts, shape, opRefine: true },
  });
  if (!model) return undefined;
  const analysisMs = clock() - startedAt;

  const maxRows = opts.verticalPlacement?.maxRows;
  const mode: RowLimitMode = opts.verticalPlacement?.mode ?? "soft";
  const strict = mode === "strict";

  type GeometryCandidate = {
    id: string;
    targetRows: number;
    geometry: PlacementGeometryV3;
    preCost: PlacementCostBreakdown;
    sig: string;
  };
  interface RoutedCandidate {
    candidate: GeometryCandidate;
    build: SceneBuild;
    rows: number;
    cost: PlacementCostBreakdown;
    rejectedReason?: string;
  }

  const solveCache = new Map<string, PlacementGeometryV3 | undefined>();
  const alternatives: PlacementGeometryV3[] = [];
  const solveFor = (target: number): PlacementGeometryV3 | undefined => {
    const key = String(target);
    if (solveCache.has(key)) return solveCache.get(key);
    const g = solvePlacementGeometryV3(model, target, shape,
      v4 && target === model.naturalRows ? alternatives : undefined);
    solveCache.set(key, g);
    return g;
  };

  let candidatesMs = 0;
  const routeCosts = new Map<string, SceneBuild | undefined>();
  let routingMs = 0;
  let softGuardDiag: PlacementSearchDiagnostic["softGuard"] = [];
  let extraTargets: number[] = [];
  const buildSceneCached = (candidate: GeometryCandidate): SceneBuild | undefined => {
    const sig = geometrySignature(candidate.geometry, model);
    if (routeCosts.has(sig)) return routeCosts.get(sig);
    const t0 = clock();
    const built = assembleSceneV3(model, candidate.geometry, devices, names, table, opts, supply, electrical, report, blockWidths);
    routingMs += clock() - t0;
    routeCosts.set(sig, built);
    return built;
  };

  const buildCandidates = (
    targets: number[],
    context: { limitRows?: number; mode?: RowLimitMode },
    excludeSigs?: Set<string>,
  ): GeometryCandidate[] => {
    const t0 = clock();
    const out: GeometryCandidate[] = [];
    const seen = new Set<string>(excludeSigs ?? []);
    for (const target of targets) {
      const solved = solveFor(target);
      if (!solved) continue;
      for (const original of target === model.naturalRows ? [solved, ...alternatives] : [solved]) {
        const geometry = separate ? { ...original, centers: new Map(original.centers) } : original;
        if (separate) separateColumns(separate, geometry.centers, geometry.pitch, blockWidths, lockedKeys);
        const sig = normalizedGeometrySignatureV3(geometry);
        if (seen.has(sig)) continue;
        seen.add(sig);
        const preCost = computePlacementCost(model, geometry, shape, context);
        out.push({ id: `t${target}:${out.length}`, targetRows: target, geometry, preCost, sig });
      }
    }
    candidatesMs += clock() - t0;
    return out;
  };

  const routeCandidates = (
    candidates: GeometryCandidate[],
    context: { limitRows?: number; mode?: RowLimitMode },
  ): { routed: RoutedCandidate[]; failed: Array<{ candidate: GeometryCandidate; rows: number }> } => {
    const routed: RoutedCandidate[] = [];
    const failed: Array<{ candidate: GeometryCandidate; rows: number }> = [];
    for (const candidate of candidates) {
      const built = buildSceneCached(candidate);
      if (!built) {
        failed.push({ candidate, rows: candidate.geometry.rows });
        continue;
      }
      const rows = measureRowsFromScene(devices, built.result.positions, built.result.sizes, model.height);
      const cost = computePlacementCost(model, candidate.geometry, shape, {
        ...context,
        routed: { wireLength: built.wireLength, crossings: built.crossings, bends: built.bends },
      });
      routed.push({ candidate, build: built, rows, cost });
    }
    return { routed, failed };
  };

  // Apply after feasibility/Soft guards; never drop the only Strict solution.
  const preferClean = (entries: RoutedCandidate[]) => {
    const clean = entries.filter(r => !r.build.result.components?.violations.length && !r.build.contacts);
    if (!clean.length) return entries;
    for (const entry of entries) if (!clean.includes(entry)) entry.rejectedReason = "component or wire conflict";
    return clean;
  };

  /** Select a small, diverse set of finalists before expensive routing. */
  const selectFinalists = (
    candidates: GeometryCandidate[],
    naturalTarget: number,
    maxFinalists: number,
  ): { selected: GeometryCandidate[]; skipped: Array<{ candidate: GeometryCandidate; reason: string }> } => {
    const selected: GeometryCandidate[] = [];
    const skipped: Array<{ candidate: GeometryCandidate; reason: string }> = [];
    const add = (candidate: GeometryCandidate | undefined, reason?: string) => {
      if (!candidate || selected.includes(candidate)) return;
      if (selected.length >= maxFinalists) return;
      selected.push(candidate);
      if (reason) skipped.push({ candidate, reason });
    };
    const natural = candidates.find(c => c.targetRows === naturalTarget);
    add(natural);
    if (v4) add(candidates.find(c => c.targetRows === naturalTarget && c !== natural));
    const byCost = [...candidates].sort((a, b) =>
      a.preCost.total - b.preCost.total || naturalCompare(a.id, b.id));
    add(byCost[0]);
    // Add diverse heights (smallest/largest) and a width-diverse candidate.
    const sortedHeights = [...candidates].sort((a, b) =>
      a.geometry.rows - b.geometry.rows || a.preCost.total - b.preCost.total);
    add(sortedHeights[0]);
    add(sortedHeights[sortedHeights.length - 1]);
    const widthOf = (c: GeometryCandidate) => {
      const xs = [...c.geometry.centers.values()].map(p => p.x);
      return xs.length ? Math.max(...xs) - Math.min(...xs) : 0;
    };
    const sortedWidth = [...candidates].sort((a, b) =>
      widthOf(a) - widthOf(b) || a.preCost.total - b.preCost.total);
    add(sortedWidth[0]);
    // Fill remaining finalist slots with the next best pre-route candidates
    // (still deduplicated by normalized geometry in buildCandidates).
    for (const candidate of byCost) {
      if (selected.length >= maxFinalists) break;
      add(candidate);
    }
    for (const candidate of byCost) {
      if (selected.includes(candidate)) continue;
      skipped.push({
        candidate,
        reason: `pre-route cost ${candidate.preCost.total.toFixed(2)} ranked below ${selected.length} diverse finalists; not routed`,
      });
    }
    return { selected, skipped };
  };

  // â”€â”€ Unbounded control point: exactly the no-limit shape output â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const unboundedPlan = candidateTargetRowsV3(model, shape, undefined);
  const unboundedCandidates = buildCandidates(unboundedPlan.targets, {});
  if (!unboundedCandidates.length) return undefined;
  const finalistPick = selectFinalists(unboundedCandidates, model.naturalRows, 5);
  const unboundedShortlist = finalistPick.selected;
  const unboundedSkipped = finalistPick.skipped.map(s => s.candidate)
    .filter(c => !unboundedShortlist.includes(c));
  const unboundedResult = routeCandidates(unboundedShortlist, {});
  if (!unboundedResult.routed.length) return undefined;
  const unboundedDominance = dominanceFilter(preferClean(unboundedResult.routed));
  const control = pickBest(unboundedDominance.kept, v4);
  const controlRows = control.rows;
  const naturalEntry = unboundedResult.routed.find(r => r.candidate.targetRows === model.naturalRows);
  const naturalBuild = naturalEntry ?? control;
  const controlSearchAttempted = unboundedCandidates.length > 1;
  const controlChanged = !sameScene(control.build.result, naturalBuild.build.result);

  const baseCandidateDiags = (): PlacementCandidateDiagnostic[] => [
    ...unboundedResult.routed.map(entry => candidateDiag(entry)),
    ...unboundedSkipped.map(candidate => ({
      id: candidate.id,
      targetRows: candidate.targetRows,
      actualRows: candidate.geometry.rows,
      width: 0,
      height: 0,
      accepted: false,
      reason: `not among diverse routed finalists (pre-route cost ${candidate.preCost.total.toFixed(2)})`,
      cost: candidate.preCost,
      routed: false,
      geometrySignature: candidate.sig,
    })),
  ];

  const finishNoLimit = (
    request: LayoutDiagnostics["search"] extends infer S ? S extends { request: infer R } ? R : never : never,
    candidateDiagnostics: PlacementCandidateDiagnostic[],
    selected: RoutedCandidate,
    routedFinalists: number,
    dominanceFiltered: number,
    candidateCount: number,
    strictFailureReason?: string,
    strictFailed?: boolean,
    warningsExtra: string[] = [],
  ) => finishResult({
    model, built: selected.build, shape, opts, electrical, supply, devices, names,
    selectedCandidateId: selected === control ? control.candidate.id : selected.candidate.id,
    baselineRows: controlRows, measuredRows: selected.rows,
    maxRows, mode, request, cost: selected.cost, candidateDiagnostics,
    candidateCount, routedFinalists, dominanceFiltered,
    strictFailureReason,
    timings: { analysisMs, candidatesMs, routingMs, totalMs: clock() - startedAt },
    railModeEffective: selected.build.railModeEffective,
    railReasons: selected.build.railReasons,
    warningsExtra,
    structRows: model.naturalRows,
    strictFailed,
    targetRowsSearched: [...new Set([...unboundedPlan.targets, ...extraTargets])]
      .sort((a, b) => a - b),
    distinctGeometries: unboundedCandidates.length,
    searchedAboveNatural: [...unboundedPlan.targets, ...extraTargets]
      .some(t => t > model.naturalRows),
    refinement: selected.candidate.geometry.refinement,
    softGuard: softGuardDiag?.length ? softGuardDiag : undefined,
  });

  if (maxRows === undefined) {
    const selected = control;
    const diagnostics = baseCandidateDiags();
    const request = {
      requestedRows: undefined,
      mode: undefined,
      binding: false,
      searchAttempted: controlSearchAttempted,
      geometryChanged: controlChanged,
      satisfied: true,
    };
    return finishNoLimit(
      request,
      diagnostics,
      selected,
      unboundedResult.routed.length + unboundedResult.failed.length,
      unboundedDominance.filtered,
      unboundedCandidates.length,
      undefined,
      false,
      [],
    );
  }

  // â”€â”€ Explicit limit that is already inactive on the control output â”€â”€â”€â”€â”€â”€â”€
  if (controlRows <= maxRows) {
    const controlLimitedCost = computePlacementCost(model, control.candidate.geometry, shape, {
      limitRows: maxRows,
      mode,
      routed: { wireLength: control.build.wireLength, crossings: control.build.crossings, bends: control.build.bends },
    });
    const entry: RoutedCandidate = { ...control, cost: controlLimitedCost };
    const diagnostics = [candidateDiag(entry)];
    const request = {
      requestedRows: maxRows,
      mode,
      binding: false,
      searchAttempted: false,
      geometryChanged: false,
      satisfied: true,
    };
    return finishNoLimit(
      request,
      diagnostics,
      entry,
      unboundedResult.routed.length + unboundedResult.failed.length,
      unboundedDominance.filtered,
      unboundedCandidates.length,
      undefined,
      false,
      [],
    );
  }

  // â”€â”€ Active limit: search from the control baseline â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const controlSig = geometrySignature(control.candidate.geometry, model);
  const controlCandidate: GeometryCandidate = control.candidate;
  const baselineBuild = control.build;
  const baselineRowsMeasured = controlRows;
  const baselineCost = computePlacementCost(model, controlCandidate.geometry, shape, {
    limitRows: maxRows,
    mode,
    routed: { wireLength: baselineBuild.wireLength, crossings: baselineBuild.crossings, bends: baselineBuild.bends },
  });
  const baselineEntry: RoutedCandidate = {
    candidate: controlCandidate,
    build: baselineBuild,
    rows: baselineRowsMeasured,
    cost: baselineCost,
  };

  const plan = candidateTargetRowsV3(model, shape, maxRows, controlRows);
  extraTargets = plan.targets;
  const boundedAll = buildCandidates(
    plan.targets.filter(t => t <= maxRows || t === model.naturalRows),
    { limitRows: maxRows, mode },
    new Set([controlSig]),
  );
  // Route the natural baseline (Soft) plus diverse admissible heights.
  const boundedPick = selectFinalists(
    boundedAll.filter(c => c.targetRows <= maxRows),
    model.naturalRows,
    5,
  );
  const boundedShortlist = [...boundedPick.selected];
  if (!boundedShortlist.some(c => c.targetRows === maxRows)) {
    const exact = boundedAll.find(c => c.targetRows === maxRows);
    if (exact) boundedShortlist.push(exact);
  }
  const boundedCandidates = boundedAll;
  const boundedResult = routeCandidates(boundedShortlist, { limitRows: maxRows, mode });
  const candidateCount = 1 + boundedCandidates.length;

  const candidateDiagnostics: PlacementCandidateDiagnostic[] = [];
  const tryAdd = (entry: RoutedCandidate) => candidateDiagnostics.push(candidateDiag(entry));
  for (const failed of boundedResult.failed) {
    candidateDiagnostics.push({
      id: failed.candidate.id,
      targetRows: failed.candidate.targetRows,
      actualRows: failed.rows,
      width: 0,
      height: 0,
      accepted: false,
      reason: "routing failed",
      routed: false,
    });
  }
  for (const skipped of boundedCandidates) {
    if (boundedShortlist.includes(skipped)) continue;
    candidateDiagnostics.push({
      id: skipped.id,
      targetRows: skipped.targetRows,
      actualRows: skipped.geometry.rows,
      width: 0,
      height: 0,
      accepted: false,
      reason: "not among diverse routed finalists for this limit",
      cost: skipped.preCost,
      routed: false,
      geometrySignature: skipped.sig,
    });
  }

  if (plan.infeasible) {
    const infeasibleReason = plan.infeasible;
    const strictFailure = strict;
    const request = {
      requestedRows: maxRows,
      mode,
      binding: true,
      searchAttempted: false,
      geometryChanged: false,
      satisfied: false,
    };
    const reason = strictFailure
      ? `Strict row limit ${maxRows} is impossible: ${infeasibleReason}`
      : `Soft row limit ${maxRows} kept baseline: ${infeasibleReason}`;
    baselineEntry.rejectedReason = `strict-not-possible: ${infeasibleReason}`;
    tryAdd(baselineEntry);
    for (const r of boundedResult.routed) tryAdd(r);
    return finishNoLimit(
      request,
      candidateDiagnostics,
      baselineEntry,
      1 + boundedResult.routed.length,
      0,
      candidateCount,
      strictFailure ? `proven-conflict: ${infeasibleReason}` : undefined,
      strictFailure,
      [reason],
    );
  }

  if (strict) {
    const feasible: RoutedCandidate[] = [];
    for (const entry of boundedResult.routed) {
      if (entry.rows <= maxRows) feasible.push(entry);
      else entry.rejectedReason = `rows ${entry.rows} > strict limit ${maxRows}`;
    }
    baselineEntry.rejectedReason = `rows ${baselineRowsMeasured} > strict limit ${maxRows}`;
    const allEntries = [...boundedResult.routed, baselineEntry];
    if (!feasible.length) {
      const minFound = Math.min(...allEntries.map(r => r.rows));
      const lockedCount = Object.keys(opts.lockedPositions ?? {}).length;
      const lockedRows = new Set(Object.values(opts.lockedPositions ?? {})
        .map(p => Math.round(p.y))).size;
      const kind = lockedCount > 0 && lockedRows > maxRows
        ? `proven-conflict: ${lockedCount} locked device(s) occupy ${lockedRows} rows at stored Y coordinates, exceeding Strict limit ${maxRows}`
        : `search-exhausted: No candidate satisfies Strict limit ${maxRows}; minimum found ${minFound} rows`;
      for (const entry of allEntries) {
        if (!entry.rejectedReason) entry.rejectedReason = kind;
        tryAdd(entry);
      }
      const request = {
        requestedRows: maxRows,
        mode,
        binding: true,
        searchAttempted: boundedShortlist.length > 0,
        geometryChanged: false,
        satisfied: false,
      };
      return finishNoLimit(
        request,
        candidateDiagnostics,
        baselineEntry,
        allEntries.length,
        0,
        candidateCount,
        kind,
        true,
        [`Strict row limit ${maxRows} could not be satisfied (actual ${baselineRowsMeasured}). ${kind}`],
      );
    }
    const dominance = dominanceFilter(preferClean(feasible));
    const selected = pickBest(dominance.kept, v4);
    for (const entry of allEntries) {
      if (entry === selected) continue;
      tryAdd(entry);
    }
    candidateDiagnostics.push(candidateDiag(selected));
    const request = {
      requestedRows: maxRows,
      mode,
      binding: true,
      searchAttempted: boundedShortlist.length > 0,
      geometryChanged: !sameScene(selected.build.result, baselineBuild.result),
      satisfied: selected.rows <= maxRows,
    };
    return finishNoLimit(
      request,
      candidateDiagnostics,
      selected,
      allEntries.length,
      dominance.filtered,
      candidateCount,
      undefined,
      false,
      [],
    );
  }

  // Soft search: guard each candidate BEFORE dominance and selection so a
  // rejected first choice cannot remove the next suitable candidate.
  const softEntries: RoutedCandidate[] = [baselineEntry, ...boundedResult.routed];
  const warningsExtra: string[] = [];
  const guarded: RoutedCandidate[] = [];
  const baselineMetrics: SoftGuardMetrics = {
    rows: baselineRowsMeasured,
    wireLength: baselineBuild.wireLength,
    width: baselineBuild.width,
    structuralPenalty: baselineCost.structuralPenalty,
    crossings: baselineBuild.crossings,
  };
  softGuardDiag = [];
  for (const entry of softEntries) {
    const metrics: SoftGuardMetrics = {
      rows: entry.rows,
      wireLength: entry.build.wireLength,
      width: entry.build.width,
      structuralPenalty: entry.cost.structuralPenalty,
      crossings: entry.build.crossings,
    };
    const decision = entry === baselineEntry
      ? { decision: "baseline" as const }
      : softGuardDecisionV3(baselineMetrics, metrics);
    if (decision.decision === "reject") {
      entry.rejectedReason = decision.reason;
      softGuardDiag!.push({
        id: entry.candidate.id, targetRows: entry.candidate.targetRows,
        actualRows: entry.rows, decision: "rejected", reason: decision.reason,
      });
      continue;
    }
    if (entry !== baselineEntry && decision.decision === "baseline") {
      // Not a row reduction; still admissible under Soft.
      softGuardDiag!.push({
        id: entry.candidate.id, targetRows: entry.candidate.targetRows,
        actualRows: entry.rows, decision: "accepted",
      });
    } else {
      softGuardDiag!.push({
        id: entry.candidate.id, targetRows: entry.candidate.targetRows,
        actualRows: entry.rows, decision: entry === baselineEntry ? "baseline" : "accepted",
      });
    }
    guarded.push(entry);
  }
  const softDominance = dominanceFilter(preferClean(guarded));
  let selected = pickBest(softDominance.kept, v4);
  if (selected.rows > maxRows && selected !== baselineEntry) {
    // A candidate within the limit always wins over an over-limit one.
    const within = softDominance.kept.filter(e => e.rows <= maxRows);
    if (within.length) selected = pickBest(within, v4);
  }
  if (selected.rows > maxRows) {
    warningsExtra.push(
      selected === baselineEntry
        ? `Soft row limit ${maxRows} exceeded (actual ${selected.rows}); no admissible candidate improved on baseline or guard rejected alternatives.`
        : `Soft row limit ${maxRows} exceeded (actual ${selected.rows}); best admissible candidate still exceeds the requested limit.`,
    );
  }
  for (const entry of softEntries) {
    if (entry === selected) continue;
    tryAdd(entry);
  }
  candidateDiagnostics.push(candidateDiag(selected));
  const request = {
    requestedRows: maxRows,
    mode,
    binding: true,
    searchAttempted: boundedShortlist.length > 0,
    geometryChanged: !sameScene(selected.build.result, baselineBuild.result),
    satisfied: selected.rows <= maxRows,
  };
  return finishNoLimit(
    request,
    candidateDiagnostics,
    selected,
    softEntries.length,
    softDominance.filtered,
    candidateCount,
    undefined,
    false,
    warningsExtra,
  );
}

function candidateDiag(entry: {
  candidate: { id: string; targetRows: number; geometry: PlacementGeometry; sig?: string; preCost?: PlacementCostBreakdown };
  build: SceneBuild;
  rows: number;
  cost: PlacementCostBreakdown;
  rejectedReason?: string;
}): PlacementCandidateDiagnostic {
  return {
    id: entry.candidate.id,
    targetRows: entry.candidate.targetRows,
    actualRows: entry.rows,
    width: entry.build.width,
    height: entry.build.height,
    accepted: !entry.rejectedReason,
    reason: entry.rejectedReason,
    cost: entry.cost,
    ...(entry.build.contacts !== undefined ? { contacts: entry.build.contacts, preCost: entry.candidate.preCost } : {}),
    routed: true,
    geometrySignature: entry.candidate.sig ?? normalizedGeometrySignatureV3(entry.candidate.geometry),
  };
}

/** v3 routed selection: among candidates within a small crossing band of
 *  the minimum-crossing candidate, prefer the shortest routed wire length.
 *  v2's cost weights strongly prefer fewer crossings even when a candidate
 *  with a few extra crossings is much shorter; this band keeps the crossing
 *  budget bounded while letting wire length decide close cases. The band is
 *  in routed crossing units (cost.crossings uses the v2 weight 2.5). */
const V3_CROSSING_BAND = 6;
const V3_CROSSING_WEIGHT = 2.5;
function pickBest<T extends { cost: PlacementCostBreakdown; rows: number; candidate: { id: string } }>(items: T[], v4: boolean): T {
  const minCross = Math.min(...items.map(i => i.cost.crossings));
  const band = items.filter(i => i.cost.crossings <= minCross + (v4 ? 0 : V3_CROSSING_BAND * V3_CROSSING_WEIGHT) + 1e-9);
  return [...band].sort((a, b) =>
    a.cost.wireLength - b.cost.wireLength
    || a.cost.total - b.cost.total
    || a.cost.structuralPenalty - b.cost.structuralPenalty
    || a.rows - b.rows
    || naturalCompare(a.candidate.id, b.candidate.id))[0];
}

function sameScene(a: InteractiveLayoutResult, b: InteractiveLayoutResult): boolean {
  if (JSON.stringify(a.positions) !== JSON.stringify(b.positions)) return false;
  if (JSON.stringify(a.orientations ?? {}) !== JSON.stringify(b.orientations ?? {})) return false;
  const aw = [...a.wires.entries()].map(([n, w]) => [n, w.polylines, w.junctions]);
  const bw = [...b.wires.entries()].map(([n, w]) => [n, w.polylines, w.junctions]);
  return JSON.stringify(aw) === JSON.stringify(bw);
}

function geometrySignature(g: PlacementGeometry, model: PlacementModel): string {
  const entries = [...g.centers.entries()].sort((a, b) => naturalCompare(a[0], b[0]));
  const orients = Object.entries(g.orientations).sort((a, b) => naturalCompare(a[0], b[0]));
  return JSON.stringify({
    c: entries.map(([k, p]) => [k, Math.round(p.x), Math.round(p.y)]),
    o: orients,
    p: model.pitch,
    h: model.height,
  });
}

/** Measure logical device rows with a documented stable tolerance. */
export function measureRowsFromScene(
  devices: AnalogDevice[],
  positions: Record<string, Point>,
  sizes: Record<string, { w: number; h: number }>,
  height: number,
): number {
  const entries = devices
    .map(d => {
      const key = deviceKey(d);
      const p = positions[key];
      if (!p) return undefined;
      const s = sizes[key] ?? { w: 30, h: 40 };
      return { key, y: p.y + s.h / 2 };
    })
    .filter((e): e is { key: string; y: number } => !!e);
  if (!entries.length) return 0;
  const eps = Math.max(15, height * 0.35);
  const sorted = [...entries].sort((a, b) => a.y - b.y || naturalCompare(a.key, b.key));
  let rows = 1;
  let last = sorted[0].y;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].y - last > eps) {
      rows++;
      last = sorted[i].y;
    }
  }
  return rows;
}

/** Scene assembly + routing for one geometry. Never mutates the model. */
function assembleSceneV3(
  model: PlacementModel,
  geometry: PlacementGeometry,
  devices: AnalogDevice[],
  names: Map<number, string>,
  table: SymbolTable,
  opts: AnalogLayoutOptions,
  supply: SupplyAnalysis,
  electrical: ReturnType<typeof resolveElectricalHints>,
  report: ComponentReport | undefined,
  blockWidths: Map<string, number>,
): SceneBuild | undefined {
  const { centers: baseCenters, orientations, pitch } = geometry;
  const centers = new Map(baseCenters);
  // Apply host-provided locked top-left positions (same coordinate contract
  // as result.positions) on the candidate copy of the centers.
  for (const [key, locked] of Object.entries(opts.lockedPositions ?? {})) {
    const d = devices.find(item => deviceKey(item) === key);
    if (!d) continue;
    const template = templateForDevice(table, d);
    const axis = template?.pins.find(p => p.position === "top");
    if (!template || !axis) continue;
    const o = orientations[key];
    centers.set(key, {
      x: locked.x + transformPin(axis, template.width, template.height, o).dx,
      y: locked.y + template.height / 2,
    });
  }
  const groupedBlocks = report && report.groups.length > 1
    ? separateColumns(report, centers, pitch, blockWidths, new Set(Object.keys(opts.lockedPositions ?? {}))) : undefined;
  const positions: Record<string, Point> = {};
  const sizes: Record<string, { w: number; h: number }> = {};
  const accesses = new Map<number, Access[]>();
  const boxes: Box[] = [];
  const deviceBoxes: Box[] = [];
  const clear = ([l, t, r, b]: Box) => boxes.every(([x, y, u, v]) => l > u || r < x || t > v || b < y);
  const add = (net: number, p: Access) => {
    const list = accesses.get(net) ?? [];
    list.push(p);
    accesses.set(net, list);
  };
  let deviceMinY = Infinity, deviceMaxY = -Infinity;
  let bodyMinY = Infinity, bodyMaxY = -Infinity;
  for (const d of devices) {
    const key = deviceKey(d), template = templateForDevice(table, d);
    if (!template) return undefined;
    const c = centers.get(key);
    if (!c) return undefined;
    const o = orientations[key], right = o?.flip === "h";
    const { width: w, height: h } = template;
    const axis = template.pins.find(p => p.position === "top");
    if (!axis) return undefined;
    const origin = { x: c.x - transformPin(axis, w, h, o).dx, y: c.y - h / 2 };
    positions[key] = origin;
    sizes[key] = { w, h };
    deviceMinY = Math.min(deviceMinY, origin.y);
    deviceMaxY = Math.max(deviceMaxY, origin.y + h);
    const active = !!transistor(d);
    const body: Box = [c.x - (active ? right ? 10 : 30 : 20), c.y - 20, c.x + (active ? right ? 30 : 10 : 20), c.y + 20];
    if (!clear(body)) return undefined;
    boxes.push(body);
    deviceBoxes.push(body);
    bodyMinY = Math.min(bodyMinY, body[1]);
    bodyMaxY = Math.max(bodyMaxY, body[3]);
    boxes.push(right ? [c.x - 80, c.y - 20, c.x - 30, c.y + 20] : [c.x + 30, c.y - 20, c.x + 80, c.y + 20]);
    for (const t of d.terminals) {
      if (t.netId < 0) continue;
      if (t.name.toUpperCase() === "B" && opts.hiddenMosBulkTerminals?.has(`${key}\u0000B`)) continue;
      const local = pinForTerminal(d, t.name, template);
      if (!local) return undefined;
      const { dx, dy } = transformPin(local, w, h, o);
      const pin = { x: origin.x + dx, y: origin.y + dy };
      const end = pin.x === c.x
        ? { x: c.x, y: c.y + Math.sign(pin.y - c.y) * 30 }
        : { x: c.x + Math.sign(pin.x - c.x) * (local.position === "left" ? 40 : 20), y: c.y };
      if (end.x !== pin.x && end.y !== pin.y) return undefined;
      add(t.netId, { key, terminal: t.name, pin, end });
    }
  }

  // Blocks on a separate shelf to the right (same geometry contract as the
  // legacy semantic path; blocks are never reflowed into device rows).
  const blocks = opts.blocks ?? [];
  const blockX = boxes.length ? Math.max(...boxes.map(b => b[2])) + 160 : 0;
  const columns = Math.ceil(Math.sqrt(blocks.length));
  const columnWidth = Math.max(0, ...blocks.map(b => blockSize(b).w)) + 160;
  let blockY = boxes.length ? Math.min(...boxes.map(b => b[1])) : 0;
  let rowHeight = 0;
  for (const [i, block] of blocks.entries()) {
    const column = i % columns;
    if (i && column === 0) {
      blockY += rowHeight + 120;
      rowHeight = 0;
    }
    const x = snap(groupedBlocks?.get(`blk:${block.regionId}`) ?? blockX + column * columnWidth), y = snap(blockY);
    const size = blockSize(block);
    const key = `blk:${block.regionId}`;
    positions[key] = { x, y };
    sizes[key] = size;
    centers.set(key, { x: snap(x + size.w / 2), y: snap(y + size.h / 2) });
    rowHeight = Math.max(rowHeight, size.h);
    boxes.push([x, y, x + size.w, y + size.h]);
    for (const port of blockPorts(block)) {
      if (port.netId < 0) continue;
      const sign = port.side === "WEST" ? -1 : 1;
      const pin = { x: x + port.x, y: y + port.y };
      const via = { x: snap(pin.x + sign * 20), y: pin.y };
      const end = { x: via.x, y: snap(pin.y) };
      add(port.netId, { key, terminal: port.pid, pin, via, end });
    }
  }
  if (!Number.isFinite(deviceMinY)) {
    deviceMinY = blocks.length ? Math.min(...boxes.map(b => b[1])) : 0;
    deviceMaxY = blocks.length ? Math.max(...boxes.map(b => b[3])) : 0;
  }
  if (!Number.isFinite(bodyMinY)) { bodyMinY = deviceMinY; bodyMaxY = deviceMaxY; }
  // Keep rails just outside the device body shell (and outside the blocks
  // shelf when present) so global buses satisfy the outside-shell contract
  // without needless vertical lead length.
  const railTopY = blocks.length ? Math.min(bodyMinY, deviceMinY) : bodyMinY;
  const railBottomY = blocks.length ? Math.max(bodyMaxY, deviceMaxY) : bodyMaxY;

  const powers: AnalogDevice[] = [];
  const powerKinds: Record<string, "vcc" | "gnd"> = {};
  const trees: Tree[] = [];
  const railModeEffective: Record<string, string> = {};
  const railReasons: Record<string, string> = {};
  const railCounts: Record<string, number> = {};
  const activeDomains = supply.domains.filter(d => d.devices.length > 0);
  const railAmbiguous = supply.conflicts.some(c => /rail|domain/i.test(c))
    || supply.rails.some(r => r.inferred)
    || activeDomains.length > 1;
  const autoRailMode: "continuous" | "distributed" = railAmbiguous ? "distributed" : "continuous";
  const autoRailReason = opts.rails === "auto" || opts.rails === undefined
    ? (activeDomains.length > 1
      ? `auto: ${activeDomains.length} supply domains -> local/distributed rails`
      : supply.rails.some(r => r.inferred)
        ? "auto: topology-inferred rail role is ambiguous -> distributed rails"
        : supply.conflicts.some(c => /rail|domain/i.test(c))
          ? "auto: rail conflict reported -> distributed rails"
          : `auto: single confirmed domain (${activeDomains[0]?.id ?? "main"}) -> global continuous rails`)
    : opts.rails === "distributed"
      ? "explicit distributed rails"
      : "explicit global continuous rails";
  const railDistribution = opts.rails === "auto" || opts.rails === undefined
    ? autoRailMode
    : opts.rails === "distributed" ? "distributed" : "continuous";

  // One dedicated channel per rail across all domains so distinct rail nets
  // (AVDD/DVDD, VDD/VSS/GND) never share a track or short together.
  const channelSlot = new Map<number, number>();
  const topRails = supply.rails.filter(r => r.role === "top")
    .sort((a, b) => a.domainId.localeCompare(b.domainId) || a.netId - b.netId);
  const bottomRails = supply.rails.filter(r => r.role === "bottom")
    .sort((a, b) => a.domainId.localeCompare(b.domainId) || a.netId - b.netId);
  const referenceRails = supply.rails.filter(r => r.role === "reference")
    .sort((a, b) => a.domainId.localeCompare(b.domainId) || a.netId - b.netId);
  topRails.forEach((r, i) => channelSlot.set(r.netId, i));
  bottomRails.forEach((r, i) => channelSlot.set(r.netId, i));
  referenceRails.forEach((r, i) => channelSlot.set(r.netId, bottomRails.length + i));

  // Process each recognized rail net sorted by net id.
  const railNets = [...supply.rails].sort((a, b) => a.netId - b.netId);
  for (const railInfo of railNets) {
    const net = railInfo.netId;
    const pins = accesses.get(net);
    if (!pins?.length) continue;
    const baseKey = `${names.get(net) ?? railInfo.name}:${net}`;
    const low = railInfo.role !== "top";
    const sign = low ? 1 : -1;
    const { railPosition, powerDevice } = syntheticRailDevice(railInfo.name, railInfo.role, net);
    railCounts[baseKey] = 0;

    const railReason = `${autoRailReason}; net ${railInfo.name} (${railInfo.role}, domain ${railInfo.domainId})`;
    if (railDistribution === "distributed") {
      railModeEffective[`${railInfo.name}:${net}`] = "distributed";
      railReasons[`${railInfo.name}:${net}`] = railReason;
      const rows = indexBy(pins, p => centers.get(p.key)!.y);
      const xs = pins.map(p => centers.get(p.key)!.x);
      const groups: Access[][] = [];
      for (const row of rows.values()) {
        const sorted = [...row].sort((a, b) => centers.get(a.key)!.x - centers.get(b.key)!.x);
        let group: Access[] = [];
        for (const p of sorted) {
          const x = centers.get(p.key)!.x;
          if (group.length && (x - centers.get(group[group.length - 1].key)!.x > pitch * 1.5
            || x - centers.get(group[0].key)!.x > pitch * 3)) {
            groups.push(group);
            group = [];
          }
          group.push(p);
        }
        if (group.length) groups.push(group);
      }
      void xs;
      for (const [i, group] of groups.entries()) {
        const key = baseKey + (i ? `:${i}` : "");
        const first = centers.get(group[0].key)!, last = centers.get(group[group.length - 1].key)!;
        const mid = snap((first.x + last.x) / 2);
        const y = first.y + sign * 50;
        let x = mid;
        const footprint = (): Box => [x - 20, y + (low ? 0 : -60), x + 20, y + (low ? 50 : 0)];
        for (let j = 1; !clear(footprint()); j++) x = mid + (j % 2 ? -1 : 1) * Math.ceil(j / 2) * 30;
        boxes.push(footprint());
        positions[key] = { x: x - 10, y: y + (low ? 25 : -40) };
        sizes[key] = { w: 20, h: 30 };
        powers.push({ ...powerDevice, id: key, instanceName: key });
        powerKinds[key] = railPosition === "vcc" ? "vcc" : "gnd";
        railCounts[baseKey]++;
        trees.push({
          net,
          railY: y,
          pins: [{ key, terminal: "PLUS", pin: { x, y: y + sign * 10 }, end: { x, y } }, ...group],
        });
      }
    } else {
      railModeEffective[`${railInfo.name}:${net}`] = "continuous";
      railReasons[`${railInfo.name}:${net}`] = railReason;
      const sortedPins = [...pins].sort((a, b) => centers.get(a.key)!.x - centers.get(b.key)!.x);
      const xs = sortedPins.map(p => centers.get(p.key)!.x);
      const minPinX = Math.min(...xs), maxPinX = Math.max(...xs);
      const x = pins.length === 1 || maxPinX === minPinX
        ? snap(maxPinX + 50)
        : snap((minPinX + maxPinX) / 2);
      // Reserve dedicated top/bottom channels per rail role.
      const role = railInfo.role;
      const slot = channelSlot.get(net) ?? 0;
      const y = role === "top"
        ? snap(railTopY - 20 - slot * 60)
        : snap(railBottomY + 20 + slot * 60);
      boxes.push([x - 20, y + (low ? 0 : -60), x + 20, y + (low ? 50 : 0)]);
      positions[baseKey] = { x: x - 10, y: y + (low ? 25 : -40) };
      sizes[baseKey] = { w: 20, h: 30 };
      powers.push({ ...powerDevice, id: baseKey, instanceName: baseKey });
      powerKinds[baseKey] = railPosition === "vcc" ? "vcc" : "gnd";
      railCounts[baseKey]++;
      trees.push({
        net,
        railY: y,
        railBus: true,
        pins: [{ key: baseKey, terminal: "PLUS", pin: { x, y: y + sign * 10 }, end: { x, y } }, ...sortedPins],
      });
    }
    accesses.delete(net);
  }

  // Remaining supplies from powerDevices naming not caught by supply analysis
  // (for example block-only nets) are intentionally not added: every net
  // must be in the supply analysis to become a rail.

  // IO flags.
  const ios = ioNetList(devices, names, opts).filter(io => !supply.byNet.has(io.netId));
  const control = (id: number) => accesses.get(id)?.some(p => p.terminal === "G" || p.terminal === "B");
  const coversExistingAccess = (rect: Box) => {
    for (const list of accesses.values()) for (const a of list) {
      for (const pt of [a.pin, a.via, a.end]) {
        if (pt && pt.x >= rect[0] && pt.x <= rect[2] && pt.y >= rect[1] && pt.y <= rect[3]) return true;
      }
    }
    return false;
  };
  const pointInBoxes = (x: number, y: number, list: Box[] = boxes) =>
    list.some(([l, t, r, b]) => x >= l && x <= r && y >= t && y <= b);
  for (const io of ios.sort((a, b) => Number(control(b.netId)) - Number(control(a.netId)))) {
    const pins = accesses.get(io.netId);
    if (!pins?.length) continue;
    const key = `io:${io.netId}`;
    const p = pins.find(a => a.terminal === "D" || a.terminal === "C") ?? pins[0];
    const center = centers.get(p.key)!;
    let placed = false;
    for (let j = 0; !placed; j++) {
      const side = Math.sign(p.end.x - center.x) || 1;
      const sign = j % 2 ? -side : side;
      const y = p.end.y + Math.sign(p.end.y - center.y) * 30
        + (j < 2 ? 0 : (j % 4 < 2 ? -1 : 1) * Math.ceil((j - 1) / 4) * 40);
      const x = center.x + sign * 70;
      const rect: Box = [x - 20, y - 30, x + 20, y + 10];
      if (!clear(rect)) continue;
      // The flag's escape cell (one grid step outside the flag body) and
      // existing terminal escapes must stay free, otherwise the router can
      // trap a pin on the flag boundary (e.g. a wide hierarchy block port).
      if (coversExistingAccess(rect)) continue;
      if (pointInBoxes(x - sign * 30, y)) continue;
      boxes.push(rect);
      positions[key] = { x: x - 15, y: y - 10 };
      sizes[key] = { w: 30, h: 20 };
      if (sign > 0) orientations[key] = { rot: 0, flip: "h" };
      add(io.netId, { key, terminal: "Y", pin: { x: x - sign * 15, y }, end: { x: x - sign * 20, y } });
      placed = true;
    }
  }
  for (const [net, pins] of accesses) trees.push({ net, pins });

  // Device body non-overlap validation (power/io checks use boxes.clear).
  for (let i = 0; i < deviceBoxes.length; i++) for (let j = i + 1; j < deviceBoxes.length; j++) {
    const a = deviceBoxes[i], b = deviceBoxes[j];
    if (Math.min(a[2], b[2]) > Math.max(a[0], b[0]) && Math.min(a[3], b[3]) > Math.max(a[1], b[1])) {
      return undefined;
    }
  }

  const min = { x: Math.min(...boxes.map(b => b[0])) - 100, y: Math.min(...boxes.map(b => b[1])) - 100 };
  const max = { x: Math.max(...boxes.map(b => b[2])) + 100, y: Math.max(...boxes.map(b => b[3])) + 100 };
  if ((max.x - min.x) * (max.y - min.y) > 1e8) return undefined;
  const route = (step: number, railsFirst: boolean) => {
    const router = new TreeRouter(min, max, step);
    for (const box of boxes) router.box(...box);
    return router.route(trees, railsFirst);
  };
  const wires = route(10, false) ?? route(10, true) ?? route(5, true) ?? route(5, false);
  if (!wires) return undefined;

  // Independent scene invariants: every device present, every visible
  // multi-pin net routed.
  for (const d of devices) {
    const key = deviceKey(d);
    if (!positions[key] || !sizes[key]) return undefined;
  }
  const expectedNets = new Set<number>();
  for (const d of devices) {
    const key = deviceKey(d);
    for (const t of d.terminals) {
      if (t.netId < 0) continue;
      if (t.name.toUpperCase() === "B" && opts.hiddenMosBulkTerminals?.has(`${key}\u0000B`)) continue;
      expectedNets.add(t.netId);
    }
  }
  for (const net of expectedNets) {
    const pins = countScenePins(net, devices, supply, opts);
    if (pins >= 2 && !wires.has(net)) return undefined;
  }

  const tracks = opts.experimentalV4 ? measureTracks(wires) : undefined;
  const measurements = tracks ?? measureWireGeometry(wires);
  // Host-supplied locked positions use the final result coordinate contract,
  // so when any device is locked the scene is not translated (otherwise the
  // locked device would drift by the scene padding). Unlocked layouts keep the
  // historical normalization to a zero origin.
  const hasLocked = Object.keys(opts.lockedPositions ?? {}).length > 0;
  const offset = hasLocked
    ? (p: Point) => ({ x: p.x, y: p.y })
    : (p: Point) => ({ x: p.x - min.x, y: p.y - min.y });
  for (const [key, p] of Object.entries(positions)) positions[key] = offset(p);
  for (const wire of wires.values()) {
    wire.polylines = wire.polylines.map(line => line.map(offset));
    wire.junctions = wire.junctions.map(offset);
    for (const edge of wire.edges ?? []) edge.polylines = edge.polylines.map(line => line.map(offset));
  }
  const bbox = { width: max.x - min.x, height: max.y - min.y };
  const diagnostics = undefined as LayoutDiagnostics | undefined;
  const result: InteractiveLayoutResult = {
    positions,
    sizes,
    orientations,
    wires,
    powers,
    powerKinds,
    structures: model.structures,
    engine: "semantic",
    bbox,
    usedFallback: false,
    diagnostics,
  };
  if (report) result.components = checkGroups(report, result);
  return {
    result,
    geometry,
    width: bbox.width,
    height: bbox.height,
    wireLength: measurements.wireLength,
    contacts: tracks?.contacts,
    crossings: measurements.crossings,
    bends: measurements.bends,
    railModeEffective,
    railReasons,
    railCounts,
    measureMs: 0,
  };
}

function syntheticRailDevice(
  name: string,
  role: SupplyRailRole,
  netId: number,
): { railPosition: "vcc" | "gnd"; powerDevice: AnalogDevice } {
  const railPosition = role === "top" ? "vcc" : "gnd";
  const powerDevice = {
    id: `${name}:${netId}`,
    kind: "power",
    instanceName: `${name}:${netId}`,
    layer: "metal1",
    bbox: { x: 0, y: 0, width: 1, height: 1 },
    terminals: [{ name: "PLUS", netId }],
  } as unknown as AnalogDevice;
  return { railPosition, powerDevice };
}

function railChannelSlot(supply: SupplyAnalysis, rail: SupplyAnalysis["rails"][number]): number {
  const group = supply.rails.filter(r => r.domainId === rail.domainId && r.role === rail.role)
    .sort((a, b) => a.netId - b.netId);
  const idx = group.findIndex(r => r.netId === rail.netId);
  let base = 0;
  if (rail.role === "reference") {
    // Reference rails get their own channel below non-reference bottom rails.
    base = supply.rails.filter(r => r.domainId === rail.domainId && r.role === "bottom").length;
    return base + Math.max(0, idx);
  }
  return Math.max(0, idx);
}

function countScenePins(
  net: number,
  devices: AnalogDevice[],
  supply: SupplyAnalysis,
  opts: AnalogLayoutOptions,
): number {
  let count = 0;
  for (const d of devices) {
    const key = deviceKey(d);
    for (const t of d.terminals) {
      if (t.netId !== net) continue;
      if (t.name.toUpperCase() === "B" && opts.hiddenMosBulkTerminals?.has(`${key}\u0000B`)) continue;
      count++;
    }
  }
  if (supply.byNet.has(net) && count > 0) count++; // power symbol
  return count;
}

function finishResult(args: {
  model: PlacementModel;
  built: SceneBuild;
  shape: LayoutShape;
  opts: AnalogLayoutOptions;
  electrical: ReturnType<typeof resolveElectricalHints>;
  supply: SupplyAnalysis;
  devices: AnalogDevice[];
  names: Map<number, string>;
  selectedCandidateId?: string;
  baselineRows: number;
  measuredRows: number;
  maxRows?: number;
  mode: RowLimitMode;
  request: LayoutDiagnostics["search"] extends infer S ? S extends { request: infer R } ? R : never : never;
  cost: PlacementCostBreakdown;
  candidateDiagnostics: PlacementCandidateDiagnostic[];
  candidateCount: number;
  routedFinalists: number;
  dominanceFiltered: number;
  strictFailureReason?: string;
  timings: { analysisMs: number; candidatesMs: number; routingMs: number; totalMs: number };
  railModeEffective: Record<string, string>;
  railReasons?: Record<string, string>;
  warningsExtra: string[];
  structRows: number;
  strictFailed?: boolean;
  targetRowsSearched?: number[];
  distinctGeometries?: number;
  searchedAboveNatural?: boolean;
  refinement?: PlacementGeometryV3["refinement"];
  softGuard?: PlacementSearchDiagnostic["softGuard"];
}): InteractiveLayoutResult {
  const {
    model, built, shape, opts, electrical, supply, devices, names,
    selectedCandidateId, baselineRows, measuredRows, maxRows, mode,
    request, cost, candidateDiagnostics, candidateCount, routedFinalists,
    dominanceFiltered, strictFailureReason, timings, railModeEffective,
    railReasons, warningsExtra, structRows,
    targetRowsSearched, distinctGeometries, searchedAboveNatural, refinement, softGuard,
  } = args;
  const geometry = built.geometry;
  const lockedKeys = Object.keys(opts.lockedPositions ?? {});
  const opSummary = opRelationSummary(model, geometry);
  const strictFailure = !!opts.verticalPlacement?.mode && opts.verticalPlacement.mode === "strict"
    && maxRows !== undefined && (strictFailureReason !== undefined || measuredRows > maxRows)
    && !!args.strictFailed;
  const warnings = [...electrical.warnings, ...supply.conflicts, ...warningsExtra];
  if (built.result.components) warnings.push(...built.result.components.violations);
  if (built.contacts) warnings.push(`Routed wire contacts: ${built.contacts}`);
  const diagnostics: LayoutDiagnostics = {
    ...(built.result.components ? { components: built.result.components } : {}),
    strategy: electrical.active ? `Semantic v3 (${shape}) + OP` : `Semantic v3 (${shape})`,
    operatingPoint: operatingPointStatus(opts.electricalHints, electrical),
    backend: "semantic",
    mappedNets: electrical.mappedNets,
    totalNets: electrical.totalNets,
    usableHints: electrical.usableHints,
    ignoredHints: electrical.ignoredHints,
    ignored: electrical.ignored,
    influence: electrical.active ? electrical.influence : undefined,
    requestedRows: maxRows,
    actualRows: measuredRows,
    rowLimitMode: maxRows !== undefined ? mode : undefined,
    rowLimitSatisfied: request.satisfied,
    rowLimitApplied: request.geometryChanged,
    rowViolations: maxRows !== undefined ? Math.max(0, measuredRows - maxRows) : 0,
    opOrientations: model.opOrientations,
    opOrderingRelations: model.opOrderingRelations,
    semanticGroups: model.structures.length,
    semanticGroupsPreserved: countStructuresPreserved(model, geometry),
    placementMs: timings.analysisMs + timings.candidatesMs,
    routingMs: timings.routingMs,
    warnings,
    confidenceWarnings: electrical.confidenceWarnings,
    ...(strictFailure ? { strictFailure: true } : {}),
    layoutShape: shape,
    placementVersion: "v3",
    search: {
      shape,
      requestedShape: shape,
      backendRequested: opts.engine ?? "auto",
      backendSelected: "semantic",
      naturalHeight: structRows,
      baselineRows,
      selectedHeight: measuredRows,
      logicalRows: model.structuralMinRows,
      candidateCount,
      routedFinalists,
      selectedCandidate: selectedCandidateId,
      dominanceFiltered,
      cost,
      request,
      candidates: candidateDiagnostics,
      supplyRails: supply.rails.map<SupplyRailDiagnostic>(r => ({
        netId: r.netId,
        name: r.name,
        role: r.role,
        provenance: r.provenance,
        connections: r.connections,
      })),
      supplyDomains: supply.domains.map<SupplyDomainDiagnostic>(d => ({
        id: d.id,
        topRails: d.topRails,
        bottomRails: d.bottomRails,
        referenceRails: d.referenceRails,
        devices: d.devices,
        provenance: d.provenance,
      })),
      supplyConflicts: supply.conflicts,
      railMode: opts.rails ?? "auto",
      railModeEffective,
      ...(railReasons ? { railReasons } : {}),
      ...(targetRowsSearched ? { targetRowsSearched } : {}),
      ...(distinctGeometries !== undefined ? { distinctGeometries } : {}),
      ...(searchedAboveNatural !== undefined ? { searchedAboveNatural } : {}),
      ...(refinement ? { refinement } : {}),
      ...(softGuard ? { softGuard } : {}),
      opRelations: {
        accepted: opSummary.accepted,
        rejected: opSummary.rejected,
        violations: opSummary.violations,
        details: opSummary.details,
      },
      ...(lockedKeys.length ? {
        lockedRowsVerified: lockedKeys.every(k => !!built.result.positions[k]),
      } : {}),
      ...(strictFailureReason ? { strictFailureReason } : {}),
      ...(strictFailure && strictFailureReason ? {
        strictFailureKind: (strictFailureReason.startsWith("proven-conflict")
          ? "proven-conflict"
          : strictFailureReason.startsWith("missing-locked-coords")
            ? "missing-locked-coords"
            : strictFailureReason.startsWith("unsupported-backend")
              ? "unsupported-backend" : "search-exhausted") as NonNullable<PlacementSearchDiagnostic["strictFailureKind"]>,
      } : {}),
      timings,
    },
  };
  const result = built.result;
  result.diagnostics = diagnostics;
  // Preserve structures recognition keyed by final scene.
  result.structures = model.structures;
  void names; void devices;
  return result;
}

function countStructuresPreserved(model: PlacementModel, geometry: PlacementGeometry): number {
  let count = 0;
  for (const m of model.structures) {
    const keys = m.devices;
    if (keys.some(k => !geometry.centers.has(k))) continue;
    let ok = true;
    switch (m.kind) {
      case "diode-connected":
        ok = true;
        break;
      case "differential-pair": {
        const a = geometry.centers.get(keys[0])!, b = geometry.centers.get(keys[1])!;
        ok = Math.abs(a.y - b.y) < 1;
        if (ok && keys[2]) {
          const tail = geometry.centers.get(keys[2]);
          const mid = (a.x + b.x) / 2;
          ok = !!tail && Math.abs(tail.x - mid) < 1;
        }
        break;
      }
      case "active-load": {
        const a = geometry.centers.get(keys[0])!, b = geometry.centers.get(keys[1])!;
        const c = geometry.centers.get(keys[2])!, d = geometry.centers.get(keys[3])!;
        ok = Math.abs(a.y - b.y) < 1 && Math.abs(c.y - d.y) < 1 && Math.abs(a.y - c.y) > 1;
        break;
      }
      case "current-mirror": case "cascode-mirror": case "cross-coupled": case "shared-bias": {
        const ys = keys.map(k => geometry.centers.get(k)!.y);
        ok = ys.every(y => Math.abs(y - ys[0]) < 1);
        break;
      }
      case "cascode": case "inverter": case "gain-stage": {
        for (let i = 1; i < keys.length; i++) {
          const u = geometry.centers.get(keys[i - 1])!, l = geometry.centers.get(keys[i])!;
          if (!(u.y < l.y - 1)) { ok = false; break; }
        }
        break;
      }
    }
    if (ok) count++;
  }
  return count;
}


