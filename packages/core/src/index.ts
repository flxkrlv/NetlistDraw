/**
 * netlistdraw — automatic schematic generation from SPICE netlists.
 *
 * Stage-by-stage API:
 *
 *   parseNetlist(text)            → NetlistDocument (modules, diagnostics)
 *   loadCircuit(text, options)    → CircuitModel (devices, nets, ports, blocks)
 *   layoutCircuit(circuit, opts)  → LayoutResult (positions, sizes, wires)
 *   buildScene(circuit, layout)   → SchematicScene
 *   renderSchematicSvg(scene)     → SVG string
 *   exportAnalogCanvas(scene)     → Analog Canvas project (schema 58)
 *
 * One-call API:
 *
 *   await generateSchematic(text, { output: { format: "svg" } })
 *
 * Native RNL 0.4 export works in browsers and Node. PNG and the optional
 * Analog Canvas companion require `netlistdraw/node`.
 */

// Parsing
export { parseNetlist, detectFormat, normalizeLines } from "./parse/netlist";
export type {
  NetlistDocument,
  NetlistFormat,
  CircuitModule,
  ParsedInstance,
  ParseOptions,
  ParsedNetlist,
} from "./parse/netlist";
export { parseSpiceNumber, parseQuantity, evaluateExpression, formatQuantity } from "./parse/values";
export type { ValueUnit, ExpressionResult } from "./parse/values";

// Model
export {
  buildCircuitModel,
  deviceSourceLine,
  loadCircuit,
  circuitFromDevices,
  parseNetlistToDevices,
  isPowerNet,
} from "./circuit";
export type {
  CircuitModel,
  CircuitNet,
  CircuitPort,
  CircuitOptions,
  CircuitFromDevicesOptions,
  CircuitTerminalRef,
  PortsMode,
} from "./circuit";
export type {
  AnalogDevice,
  DeviceKind,
  DeviceGeometry,
  DeviceGeometryMOS,
  DeviceGeometryBJT,
  DeviceGeometryJFET,
  DeviceGeometryResistor,
  DeviceGeometryCapacitor,
  DeviceGeometryDiode,
  DeviceTerminal,
  SpiceConfig,
  ResistorType,
  AnnotationRect,
} from "./model/types";
export { DEFAULT_VDD, DEFAULT_GND } from "./model/types";
export type { Diagnostic, DiagnosticSeverity } from "./diagnostics";
export { DiagnosticBag } from "./diagnostics";

// Symbols
export {
  parseSymbolSkin,
  templateForDevice,
  threeTerminalMosTemplate,
  pinForTerminal,
  labelForSpec,
  mosType,
  INTERACTIVE_SCHEMATIC_CSS,
} from "./symbols/templates";
export type { SymbolTable, SymbolTemplate, SymbolPin, SymbolLabelSpec } from "./symbols/templates";
export {
  hasMosBulkTerminal,
  isStandardMosBulkConnection,
  mosBulkSupplyNet,
  mosBulkTerminalKey,
  standardMosBulkNets,
} from "./model/presentation";
export {
  CUSTOM_ANALOG_SKIN,
  LAYOUT_STRATEGIES,
  LAYOUT_DIRECTIONS,
  COMPACTION_LEVELS,
  POWER_COLORS,
  buildSkin,
} from "./symbols/skin";
export type { LayoutStrategy, LayoutDirection, CompactionLevel } from "./symbols/skin";
export {
  cellTypeForDevice,
  deviceAttributes,
  DEVICE_PORT_MAP,
  formatDevicesAsNetlist2Svg,
  generateNetlist2SvgViews,
  serializeNetlist2Svg,
} from "./symbols/format";
export type { SchematicValues, Netlist2SvgConfig, YosysNetlist } from "./symbols/format";

// Defaults
export { DEFAULT_SHEET_R, effectiveSheetR } from "./defaults/resistor";
export { DEFAULT_CAP_DENSITY, effectiveCapacitance } from "./defaults/capacitor";

// Layout
export { recognizeAnalogStructures, railKind } from "./layout/topology";
export type { AnalogStructure } from "./layout/topology";
export { routeEditedTrees } from "./layout/edits";
export { layoutCircuit } from "./layout";
export type { LayoutOptions, LayoutResult } from "./layout";
export {
  runInteractiveLayout,
  buildInteractiveElkGraph,
  elkResultIsSane,
  gridFallback,
  buildNetIndex,
  powerDevices,
  ioNetList,
  terminalPinLookup,
  deviceKey,
  routeNetLocal,
  WireGrid,
  transformPin,
  orientedSize,
  deviceObstacle,
  anchorWorld,
  WIRE_OBSTACLE_PAD,
  blockDevices,
  blockSize,
  blockPortStubs,
  isBlockKey,
  isBlockDevice,
  regionExternalNets,
  INTERACTIVE_ELK_DEFAULTS,
} from "./layout/engine";
export type {
  AnalogLayoutOptions,
  AnchorInfo,
  BlockPortStub,
  InteractiveLayoutResult,
  HierarchyBlock,
  HierarchyCellInput,
  DeviceOrientationLike,
  Obstacle,
  Point,
  PortRole,
  WireData,
  TracedEdge,
  LocalRouteOptions,
} from "./layout/engine";
export { computeJunctions } from "./layout/junctions";
export type { PlacedEdge, Junction } from "./layout/junctions";
export {
  buildVoltageOverlay,
  voltageOverlayColor,
} from "./render/voltageOverlay";
export type {
  VoltageOverlayOptions,
  VoltageOverlayLabel,
} from "./render/voltageOverlay";
export {
  canonicalNetKey,
  validateVerticalPlacement,
  resolveElectricalHints,
  deviceElectricalHint,
  deviceHintApplies,
  influenceConfidenceThreshold,
  relativeVoltage,
  nodeRelativePotential,
  principalTerminalNames,
  voltageOrder,
  electricalDeadband,
  operatingPointStatus,
  formatVoltage,
  formatVoltageFull,
} from "./layout/electrical";
export type {
  ElectricalNodeHint,
  ElectricalLayoutHints,
  ElectricalInfluence,
  VerticalPlacementOptions,
  RowLimitMode,
  LayoutShape,
  SupplyRailRole,
  SupplyProvenanceKind,
  SupplyProvenanceEntry,
  SupplyRailDiagnostic,
  SupplyDomainDiagnostic,
  PlacementRelationDiagnostic,
  PlacementCostBreakdown,
  PlacementCandidateDiagnostic,
  PlacementRequestDiagnostic,
  PlacementSearchDiagnostic,
  ResolvedNodeHint,
  ResolvedElectricalHints,
  DeviceElectricalHint,
  IgnoredElectricalHint,
  LayoutDiagnostics,
} from "./layout/electrical";
export { analyzeSupplyDomains, confirmedRailKind } from "./layout/supply";
export * from "./operatingRegions";
export { independentGroups } from "./layout/components";
export { measureTracks } from "./layout/tracks";
export type { ComponentMember, ComponentGroup, ComponentReport } from "./layout/components";
export type { SupplyAnalysis, SupplyRailInfo, SupplyDomainInfo } from "./layout/supply";
export { semanticLayoutV2, validateLayoutShape, measureRowsFromScene } from "./layout/semanticV2";
export { semanticLayoutV3, softGuardDecisionV3 } from "./layout/semanticV3";
export type { SoftGuardMetrics, SoftGuardDecision } from "./layout/semanticV3";
export {
  solvePlacementGeometryV3,
  candidateTargetRowsV3,
  normalizedGeometrySignatureV3,
} from "./layout/placementV3";
export type { PlacementGeometryV3, RefinementDiagnosticsV3 } from "./layout/placementV3";

// Scene + rendering
export { buildScene } from "./scene";
export type { SchematicScene, SceneNode, SceneOptions, SceneValues, SceneBlockPort, CellScene } from "./scene";
export { renderSchematicSvg } from "./render/svg";
export { nodeLabels, placeSceneLabels, reserveAnnotations, artTransform } from "./render/labels";
export type { RenderOptions, RenderResult, SvgTheme } from "./render/svg";

// Export
export { exportAnalogCanvas, sceneToLayoutDocument } from "./export/analogCanvas";
export type { AnalogCanvasOptions, AnalogCanvasResult } from "./export/analogCanvas";
export { buildLayoutExchange, parseSvgPath, primitivesFromBody, orientedOrigin } from "./format/layoutExchange";
export type {
  LayoutExchangeDocument,
  LayoutExchangeCell,
  LayoutExchangeNode,
  LayoutExchangeValues,
  LayoutExchangeInput,
  ExchangeDirection,
  ExchangePrimitive,
  ExchangePin,
  ExchangeSymbol,
  ExchangeInstance,
  ExchangeTerminalRef,
  ExchangeNet,
  ExchangeRoute,
} from "./format/layoutExchange";
export {
  convertLayoutToProject,
  ANALOG_CANVAS_SCHEMA_VERSION,
  hierarchicalSymbolId,
} from "./format/analogCanvasProject";
export type { ConvertResult, ConvertOptions, ConvertStats } from "./format/analogCanvasProject";

// Shared demo registry (used by apps/web and Node benchmark tooling)
export {
  DEMO_EXAMPLES,
  STARTER_DEMO_SOURCE,
  demoDefinitionByName,
  demoDefinitionById,
  demoDisplayNames,
  isBuiltinDemo,
} from "./demoRegistry";
export type { DemoDefinition, DemoFormat, DemoOrigin } from "./demoRegistry";

// One-call pipeline
export type { NativeRnlOptions, RnlContent } from "./export/rnl04";
export { generateSchematic, buildCellScenes } from "./generate";
export type {
  GenerateOptions,
  GenerateResult,
  GenerateStats,
  GenerateOutput,
  OutputFormat,
} from "./generate";
