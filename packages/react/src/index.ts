/**
 * @netlistdraw/react — interactive analog schematic canvas.
 *
 * A framework-native sibling of the `netlistdraw` core package. It owns the
 * pan/zoom canvas, drag/rotate/flip editing, local re-routing, selection,
 * find, and SVG/PNG/Analog Canvas/RNL export around a `SchematicScene`.
 *
 * Position and lock state lives in a Zustand store. Use the built-in
 * `useInteractiveSchematic` store, or pass any compatible store through the
 * `store` prop to integrate with a host's own persistence.
 */

export {
  InteractiveAnalogSchematic,
} from "./InteractiveSchematic";

export {
  useInteractiveSchematic,
  effectivePositions,
  lockedMap,
  orientationMap,
  scopeKey,
} from "./store";

export {
  isStrictFailureDiagnostics,
  strictFailureMessage,
  decideLayoutApplication,
  commitLayoutResult,
  commitSceneLayout,
} from "./layoutGuard";
export type {
  StrictFailureKind,
  LayoutGuardDecision,
  LayoutGuardStore,
  LayoutGuardStoreState,
  LayoutCommitOutcome,
  SceneCommitOutcome,
} from "./layoutGuard";
export type {
  DevicePos,
  DeviceOrientation,
  ScopeLayout,
  InteractiveSchematicState,
  InteractiveSchematicActions,
  InteractiveSchematicStore,
  InteractiveSchematicStoreApi,
} from "./store";

export { INTERACTIVE_CANVAS_CSS } from "./styles";
export { VoltageOverlay } from "./voltageOverlay";
export {
  OperatingRegionCard,
  OperatingRegionLegend,
  DEFAULT_OPERATING_REGION_STRINGS,
  mergeOperatingRegionStrings,
  regionCodeForPoint,
  regionFamilyOf,
  regionCodeInfo,
  templateReplace,
  formatRegionSI,
  formatRegionVoltage,
  regionCardModel,
  matchRegionPoints,
  clampRegionCardPosition,
} from "./operatingRegions";
export type {
  OperatingRegionStrings,
  RegionCode,
  RegionCodeInfo,
  RegionInspectProps,
  RegionLegendProps,
} from "./operatingRegions";
