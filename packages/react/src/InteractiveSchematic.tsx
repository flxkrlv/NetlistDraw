/**
 * InteractiveAnalogSchematic.tsx — draggable analog schematic canvas.
 *
 * Renders the same skin symbols as the static netlist2svg view (bodies
 * shared through <defs>/<use>, per-device labels rendered alongside),
 * laid out by `runInteractiveLayout`. During a drag the touched nets
 * are re-routed locally. On release the semantic router reconciles the
 * trees with the new obstacles. Positions and locks persist through
 * `useInteractiveSchematic` (survive F5 and navigation).
 *
 * Pan/zoom mirrors LogicSchematicCanvas (ctrl+wheel zoom, background
 * drag pan, ResizeObserver auto-fit).
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  memo,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  parseSymbolSkin,
  templateForDevice,
  threeTerminalMosTemplate,
  hasMosBulkTerminal,
  isStandardMosBulkConnection,
  mosBulkTerminalKey,
  nodeLabels,
  placeSceneLabels,
  artTransform,
  railKind,
  recognizeAnalogStructures,
  type SchematicScene,
  type LayoutOptions,
  INTERACTIVE_SCHEMATIC_CSS,
  runInteractiveLayout,
  buildNetIndex,
  powerDevices,
  ioNetList,
  terminalPinLookup,
  deviceKey,
  routeNetLocal,
  routeEditedTrees,
  transformPin,
  orientedSize,
  deviceObstacle,
  WireGrid,
  blockDevices,
  blockSize,
  blockPortStubs,
  computeJunctions,
  renderSchematicSvg,
  exportAnalogCanvas,
  buildVoltageOverlay,
  type ElectricalLayoutHints,
  type VerticalPlacementOptions,
  type LayoutShape,
  type LayoutDiagnostics,
  type SymbolTemplate,
  type AnalogDevice,
  type AnchorInfo,
  type InteractiveLayoutResult,
  type DeviceOrientationLike,
  type HierarchyBlock,
  type CellScene,
  type Point,
  type WireData,
  type LayoutStrategy,
  type LayoutDirection,
  type CompactionLevel,
  operatingRegionColor,
  operatingRegionCode,
  operatingRegionTone,
  placeOperatingRegionBadges,
  type DeviceOperatingPoint,
  type RegionBadgeBox,
  type OperatingRegionTone,
} from "netlistdraw";
import { SemanticOverlay, semanticFrames } from "./semanticOverlay";
import { VoltageOverlay } from "./voltageOverlay";
import {
  OperatingRegionCard,
  OperatingRegionLegend,
  DEFAULT_OPERATING_REGION_STRINGS,
  mergeOperatingRegionStrings,
  matchRegionPoints,
  clampRegionCardPosition,
  regionCodeInfo,
  regionCodeForPoint,
  type OperatingRegionStrings,
} from "./operatingRegions";
import {
  useInteractiveSchematic as defaultInteractiveSchematicStore,
  effectivePositions,
  type InteractiveSchematicStoreApi,
} from "./store";
import { INTERACTIVE_CANVAS_CSS } from "./styles";
import { commitLayoutResult, commitSceneLayout } from "./layoutGuard";
import { useStore } from "zustand";

// ── Props ────────────────────────────────────────────────────────

interface Props {
  engine?: LayoutOptions["engine"];
  rails?: LayoutOptions["rails"];
  scene: SchematicScene;
  /** Use the supplied scene layout as the automatic placement and routing. */
  useSceneLayout?: boolean;
  /** For interactive layout, arrange unlocked devices when opening a scope
   * instead of restoring their stored positions. Uses the same path as Arrange. */
  arrangeOnLoad?: boolean;
  /** Draw labelled frames around the recognized analog structures. */
  showSemanticOverlay?: boolean;
  /** Show DC node voltages from precomputed electrical hints (independent of OP placement). */
  showNodeVoltages?: boolean;
  /** Precomputed DC operating-point hints supplied by the host. */
  electricalHints?: ElectricalLayoutHints;
  /** Show numeric operating-region badges on MOS/BJT symbols (default off). */
  showOperatingRegions?: boolean;
  /** Tint MOS/BJT symbols by operating region (default off). */
  colorByOperatingRegion?: boolean;
  /** Fresh operating-region points for the current scope (host-supplied). */
  operatingRegionPoints?: readonly DeviceOperatingPoint[];
  /** Exact scope string stored on the points (freshness guard). */
  operatingRegionScope?: string;
  /** Localized card/legend strings; omitted keys use English defaults. */
  operatingRegionStrings?: Partial<OperatingRegionStrings>;
  /** Host notice shown in the legend (stale point, missing data, etc.). */
  operatingRegionNotice?: string | null;
  /** Explicit opt-in to include region overlays in SVG/PNG export. */
  includeOperatingRegionsInExport?: boolean;
  /** Precomputed hints for the independent DC voltage overlay. Falls back to
   *  `electricalHints` when omitted; lets the overlay work while OP-guided
   *  placement is disabled. */
  overlayHints?: ElectricalLayoutHints;
  /** Optional placement-stage vertical row budget (independent of hints). */
  verticalPlacement?: VerticalPlacementOptions;
  /** Supply-oriented placement shape (v2). Omitted keeps legacy placement. */
  layoutShape?: LayoutShape;
  placementVersion?: LayoutOptions["placementVersion"];
  separateIndependentGroups?: boolean;
  experimentalV4?: boolean;
  /** Receives the real placement/electrical diagnostics after each layout. */
  onDiagnostics?: (diagnostics: LayoutDiagnostics | null) => void;
  /** Optional host-provided notice (e.g. Strict failure / non-persisted preview). */
  layoutNotice?: string | null;
  /** Optional external legend for inspecting overlapping matches at small scales. */
  semanticLegendHost?: HTMLElement | null;
  compactToolbar?: boolean;
  /** Optional host-controlled selection (scene keys), e.g. for source cross-probing. */
  selectionState?: [string[], React.Dispatch<React.SetStateAction<string[]>>];
  previewKeys?: readonly string[];
  onNodeHover?: (key: string | null) => void;
  /** Replace the built-in export controls, retaining access to the live drawing. */
  renderExportTools?: (actions: { png: () => void; svg: () => void; ready: boolean }) => React.ReactNode;
  focusDevice?: { name: string };
  /** Called when the user clicks or finds one device, without dragging it. */
  onDeviceSelect?: (device: AnalogDevice) => void;
  /**
   * Optional host interception for the explicit toolbar Arrange action.
   * Return true when the host runs the layout itself (e.g. to apply pending
   * settings atomically and clear unlocked positions after an accepted result).
   */
  onArrangeRequest?: () => boolean;
  drawings: WeakMap<SchematicScene, SchematicScene>;
  devices: AnalogDevice[];
  namedNets: Map<number, string>;
  /** Canvas palette. Symbol artwork is recolored to match the selected background. */
  theme?: "light" | "dark";
  /** Independent type sizes for device references and parameter values. */
  labelFontSize?: number;
  valueFontSize?: number;
  ioNetIds?: Set<number>;
  /** Scope slot key for position persistence (see scopeKey()). */
  scopeKey: string;
  vdd?: string;
  gnd?: string;
  /** ELK placement strategy — same selector as the static view. */
  layoutStrategy?: LayoutStrategy;
  /** Layout flow direction — same selector as the static view. */
  layoutDirection?: LayoutDirection;
  /** Post-compaction level 0-4 — same selector as the static view. */
  compactionLevel?: CompactionLevel;
  /** Fine-tuning (Netlist Settings) — undefined keeps layouts stable. */
  nodeNode?: number;
  betweenLayers?: number;
  edgeEdge?: number;
  edgeNode?: number;
  favorStraightEdges?: boolean;
  /** Drag re-route mode: "surgical" (default) re-routes only edges touching
   *  the moved device; "full" re-routes the whole net. Shift overrides to
   *  full for one gesture. */
  dragMode?: "surgical" | "full";
  /** Hierarchy blocks (floorplan regions as subcircuit rectangles). */
  blocks?: HierarchyBlock[];
  /** Child Cells the hierarchy blocks stand for, for the export. */
  cells?: CellScene[];
  /** Resolve child Cells lazily, at export time. Overrides `cells`.
   *  Use this when building cells is expensive (for example when each cell
   *  needs its own layout) and should not run on every render. */
  buildCells?: () => CellScene[] | Promise<CellScene[]>;
  /** Double-click on a hierarchy block — drill into that region's schematic. */
  onOpenBlock?: (regionId: string) => void;
  /** Boundary pins for the currently-open region (shown as labeled pins at edges). */
  regionPins?: Array<{ netId: number; name: string; direction?: "input" | "output" }>;
  /** Hand the built analog-canvas project to the RNL tab. */
  onRnlExport?: (project: unknown, projectName: string) => void | Promise<void>;
  /** Show the B lead on standard supply-tied MOS devices in canvas/export. */
  showMosBulk?: boolean;
  onShowMosBulkChange?: (show: boolean) => void;
  /** Optional host persistence store. Defaults to the package's store. */
  store?: InteractiveSchematicStoreApi;
  /** Capacitance density used for capacitor value labels. */
  capDensity?: number;
  /** Sheet resistance per layer used for resistor value labels. */
  sheetR?: Record<string, number>;
  /** Extra class applied to the host element (host theming hooks). */
  className?: string;
}

/** Skin templates are white-on-dark; convert their baked attributes for a light canvas. */
function recolorTemplateForLight(body: string): string {
  return body
    .replace(/fill="#ffffff"/gi, 'fill="#20242b"')
    .replace(/stroke="#ffffff"/gi, 'stroke="#20242b"')
    .replace(/fill:\s*#ffffff/gi, "fill:none")
    .replace(/stroke:\s*#ffffff/gi, "stroke:#20242b");
}

// ── Constants ────────────────────────────────────────────────────

const MIN_SCALE = 0.08;
const MAX_SCALE = 8;
const WHEEL_FACTOR = 0.01;
const WIRE_STROKE = 1.3;
const WIRE_HIT_WIDTH = 10;
const HL_COLOR = "var(--canvas-sel, #7fb2ff)";
const LOCK_COLOR = "#e8b931";

interface View { tx: number; ty: number; scale: number }

/** Identity-stable empty containers — never create fresh empties inside
 *  a render/selector, that's the infinite-loop footgun (see store note). */
const EMPTY_POSITIONS: Record<string, Point> = {};
const EMPTY_LOCKED: Record<string, boolean> = {};
const EMPTY_ORIENT: Record<string, DeviceOrientationLike> = {};

interface RenderNode {
  key: string;
  semantic?: boolean;
  kind: "device" | "power" | "io" | "block";
  template?: SymbolTemplate;
  size: { w: number; h: number };
  device?: AnalogDevice;
  /** io net label */
  label?: string;
  /** Cell-pin direction of an io node (block boundary pin). */
  ioDirection?: "input" | "output";
  /** For power nodes: which rail symbol to draw/color. */
  powerKind?: "vcc" | "gnd";
  /** Hierarchy block name (kind: "block"). */
  blockName?: string;
  /** Hierarchy block port labels (net names) positioned near each stub. */
  blockPorts?: Array<{ terminal: string; netName: string; dx: number; dy: number; isInput: boolean }>;
}

// ── Component ────────────────────────────────────────────────────

export function InteractiveAnalogSchematic({
  engine, rails, scene, drawings,
  devices, namedNets, ioNetIds, scopeKey, vdd, gnd, theme = "dark",
  labelFontSize = 10, valueFontSize = 9,
  layoutStrategy = "BRANDES_KOEPF", layoutDirection = "DOWN", compactionLevel = 2,
  nodeNode, betweenLayers, edgeEdge, edgeNode, favorStraightEdges, dragMode = "surgical", blocks, cells, buildCells, onOpenBlock, regionPins, onRnlExport,
  showMosBulk: controlledShowMosBulk, onShowMosBulkChange,
  store, capDensity, sheetR, className, useSceneLayout, showSemanticOverlay, showNodeVoltages, electricalHints, overlayHints, verticalPlacement, layoutShape, onDiagnostics, layoutNotice, compactToolbar, focusDevice, onDeviceSelect, onArrangeRequest,
  showOperatingRegions, colorByOperatingRegion, operatingRegionPoints, operatingRegionScope,
  operatingRegionStrings, operatingRegionNotice, includeOperatingRegionsInExport,
  placementVersion, separateIndependentGroups, experimentalV4, arrangeOnLoad,
  selectionState, previewKeys, onNodeHover, renderExportTools, semanticLegendHost,
}: Props) {
  const activeStore = store ?? defaultInteractiveSchematicStore;
  const [localShowMosBulk, setLocalShowMosBulk] = useState(false);
  const showMosBulk = controlledShowMosBulk ?? localShowMosBulk;
  const changeShowMosBulk = (show: boolean) => {
    setLocalShowMosBulk(show);
    onShowMosBulkChange?.(show);
  };
  const hiddenMosBulkTerminals = useMemo(() => {
    if (showMosBulk) return undefined;
    return new Set(
      devices
        .filter((device) => isStandardMosBulkConnection(scene.circuit, device))
        .map(mosBulkTerminalKey),
    );
  }, [showMosBulk, devices, scene.circuit]);
  const opts = useMemo(
    () => ({
      vdd, gnd, ioNetIds, engine, rails,
      showIo: ioNetIds != null && ioNetIds.size > 0,
      strategy: layoutStrategy,
      direction: layoutDirection,
      compaction: compactionLevel,
      nodeNode, betweenLayers, edgeEdge, edgeNode, favorStraightEdges,
      blocks,
      blockPins: regionPins,
      hiddenMosBulkTerminals,
      electricalHints,
      verticalPlacement,
      layoutShape, placementVersion,
      separateIndependentGroups, experimentalV4,
    }),
    [vdd, gnd, ioNetIds, engine, rails, layoutStrategy, layoutDirection, compactionLevel,
      nodeNode, betweenLayers, edgeEdge, edgeNode, favorStraightEdges, blocks, regionPins,
      hiddenMosBulkTerminals, electricalHints, verticalPlacement, layoutShape, placementVersion, separateIndependentGroups, experimentalV4],
  );
  const table = useMemo(() => parseSymbolSkin(), []);

  // Dataset identity used to keep stale results and old-DUT scenes from
  // rendering after a project/block/input switch.
  const dataSig = useMemo(
    () => `${devices.length}|${namedNets.size}|${[...devices].map((d) => deviceKey(d)).join(",")}|${(blocks ?? []).map((b) => `${b.regionId}:${b.name}:${b.nets.map((n) => `${n.name}:${n.direction}`).join(",")}`).join(";")}`,
    [devices, namedNets, blocks],
  );
  const contextKey = `${scopeKey}|${dataSig}`;

  // ── Store slices ─────────────────────────────────────────────
  // IMPORTANT: selectors must return identity-stable references
  // (zustand v5 / useSyncExternalStore re-runs them after every commit
  // and treats a changed snapshot as a re-render trigger). Deriving
  // fresh objects (spread / emptyLayout fallback) inside the selector
  // causes an infinite "Maximum update depth exceeded" loop — so we
  // subscribe to raw state slices and derive via useMemo below.
  const layouts = useStore(activeStore, (s) => s.layouts);
  const draft = useStore(activeStore, (s) => s.draft);
  const scopeLayout = layouts[scopeKey];
  /** Effective render positions: draft overrides during a drag. */
  const storedPositions = useMemo(() => {
    const base = scopeLayout?.positions ?? EMPTY_POSITIONS;
    if (draft && draft.scopeKey === scopeKey) {
      return { ...base, ...draft.positions };
    }
    return base;
  }, [scopeLayout, draft, scopeKey]);
  /** Locked flags (stable reference; EMPTY_LOCKED when scope absent). */
  const locked = scopeLayout?.locked ?? EMPTY_LOCKED;
  /** Device orientations (stable ref; EMPTY_ORIENT when scope absent). */
  const manual = scopeLayout?.orientation ?? EMPTY_ORIENT;

  // ── Layout load ──────────────────────────────────────────────
  const [elkResult, setElkResult] = useState<InteractiveLayoutResult | null>(null);
  // Wires: ELK routes patched by local re-routes (drag / position overrides).
  const [wires, setWires] = useState<Map<number, WireData>>(new Map());
  const orientations = useMemo(() => ({ ...elkResult?.orientations, ...manual }), [elkResult, manual]);
  const [laying, setLaying] = useState(true);
  /** Notes from the last analog-canvas export, shown until dismissed. */
  const [exportNotes, setExportNotes] = useState<string[]>([]);
  const layoutSeq = useRef(0);
  /** Last accepted result per context; never replaced by a Strict rejection. */
  const validResultRef = useRef<{ contextKey: string; result: InteractiveLayoutResult } | null>(null);
  const activeContextKeyRef = useRef(contextKey);
  activeContextKeyRef.current = contextKey;
  const [guardNotice, setGuardNotice] = useState<string | null>(null);
  const [layoutPreview, setLayoutPreview] = useState(false);
  const [prevContextKey, setPrevContextKey] = useState(contextKey);
  if (prevContextKey !== contextKey) {
    // A project/block/input switch must never render the previous DUT.
    setPrevContextKey(contextKey);
    setElkResult(null);
    setWires(new Map());
    setGuardNotice(null);
    setLayoutPreview(false);
    setLaying(true);
  }

  // Shift key state — when held during a drag, overrides to full re-route.
  const shiftRef = useRef(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => { if (e.key === "Shift") shiftRef.current = true; };
    const up = (e: KeyboardEvent) => { if (e.key === "Shift") shiftRef.current = false; };
    const blur = () => { shiftRef.current = false; };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  // Powers + io + pin lookups (stable per dataset)
  const powers = useMemo(() => elkResult?.powers ?? powerDevices(devices, namedNets, opts), [devices, namedNets, opts, elkResult]);
  const ioNets = useMemo(() => ioNetList(devices, namedNets, opts), [devices, namedNets, opts]);
  const pinLookup = useMemo(
    () => terminalPinLookup(devices, powers, table, opts),
    [devices, powers, table, opts],
  );
  // io pseudo nodes need anchors too — otherwise a drag-time local
  // re-route of an io net drops the io pin's wire end.
  const ioPinLookup = useMemo(() => {
    const map = new Map(pinLookup);
    for (const io of ioNets) {
      map.set(`io:${io.netId}`, (t: string) => (t === "Y" ? { dx: 30, dy: 10 } : undefined));
    }
    return map;
  }, [pinLookup, ioNets]);
  // io pseudo-devices so netIndex knows their nets too (drag / re-layout
  // re-route must include the io pin — previously the wire disappeared).
  const ioDevs = useMemo<AnalogDevice[]>(
    () => ioNets.map((io) => ({
      id: `io:${io.netId}`,
      kind: "__io",
      instanceName: `io:${io.netId}`,
      layer: "metal1",
      bbox: { x: 0, y: 0, width: 1, height: 1 },
      geometry: {},
      terminals: [{ name: "Y", netId: io.netId }],
    }) as unknown as AnalogDevice),
    [ioNets],
  );
  // Block boundary pin pseudo-devices + lookup (like io pins).
  const bpDevs = useMemo<AnalogDevice[]>(
    () => (regionPins ?? []).map((bp) => {
      const isInput = bp.direction === "input";
      return {
        id: `bp:${bp.netId}`,
        kind: "__blockpin",
        instanceName: `bp:${bp.netId}`,
        layer: "metal1",
        bbox: { x: 0, y: 0, width: 1, height: 1 },
        geometry: {},
        terminals: [{ name: isInput ? "A" : "Y", netId: bp.netId }],
      } as unknown as AnalogDevice;
    }),
    [regionPins],
  );
  const bpPinLookup = useMemo(() => {
    const map = new Map(ioPinLookup);
    for (const bp of regionPins ?? []) {
      const isInput = bp.direction === "input";
      map.set(`bp:${bp.netId}`, (t: string) => {
        if (isInput && t === "A") return { dx: 0, dy: 10 };
        if (!isInput && t === "Y") return { dx: 30, dy: 10 };
        return undefined;
      });
    }
    return map;
  }, [ioPinLookup, regionPins]);
  const netIndex = useMemo(
    () => buildNetIndex(devices, opts, [...powers, ...blockDevices(blocks ?? []), ...ioDevs, ...bpDevs]),
    [devices, opts, powers, blocks, ioDevs, bpDevs],
  );

  /** Final render positions: stored/persisted positions win over ELK's. */
  const positions: Record<string, Point> = useMemo(() => {
    if (!elkResult) return {};
    return { ...elkResult.positions, ...storedPositions };
  }, [elkResult, storedPositions]);
  /** Live copy for layout runs (seed locked positions before ELK). */
  const positionsRef = useRef(positions);
  positionsRef.current = positions;

  // ── Render nodes (defined early — drag/marquee handlers need them) ──
  const nodes: RenderNode[] = useMemo(() => {
    if (!elkResult) return [];
    const out: RenderNode[] = [];
    for (const d of devices) {
      const key = deviceKey(d);
      // A device is rendered whenever it has an effective position — ELK
      // result OR a persisted/stored one. Locked devices are excluded from
      // the ELK graph entirely (elkjs can't pin nodes), so they only ever
      // have a stored position; filtering on elkResult would drop them.
      if (positions[key] == null) continue;
      const baseTemplate = templateForDevice(table, d);
      const template = baseTemplate &&
        (!hasMosBulkTerminal(d) || hiddenMosBulkTerminals?.has(mosBulkTerminalKey(d)))
        ? threeTerminalMosTemplate(baseTemplate)
        : baseTemplate;
      out.push({
        key,
        kind: "device",
        semantic: elkResult.engine === "semantic",
        template,
        size: elkResult.sizes[key] ?? (template ? { w: template.width, h: template.height } : { w: 30, h: 40 }),
        device: d,
      });
    }
    for (const p of powers) {
      const key = deviceKey(p);
      if (positions[key] == null) continue;
      const powerKind = elkResult.powerKinds?.[key]
        ?? railKind(namedNets.get(p.terminals[0].netId) ?? "", opts) ?? "vcc";
      out.push({
        key,
        kind: "power",
        label: namedNets.get(p.terminals[0].netId),
        template: table.byKey.get(powerKind),
        size: elkResult.sizes[key] ?? { w: 20, h: 30 },
        device: p,
        powerKind,
      });
    }
    for (const io of ioNets) {
      const key = `io:${io.netId}`;
      if (positions[key] == null) continue;
      out.push({
        key,
        kind: "io",
        template: table.byKey.get("inputExt"),
        size: elkResult.sizes[key] ?? { w: 30, h: 20 },
        label: io.name,
        ioDirection: scene.ports.find(p => p.netId === io.netId)?.direction,
      });
    }
    // Block boundary pins (subcircuit external nets).
    // Input pins use outputExt (arrow pointing into circuit), output pins
    // use inputExt (arrow pointing out of circuit).
    for (const bp of regionPins ?? []) {
      const key = `bp:${bp.netId}`;
      if (positions[key] == null) continue;
      const isInput = bp.direction === "input";
      out.push({
        key,
        kind: "io",
        template: table.byKey.get(isInput ? "outputExt" : "inputExt"),
        size: elkResult.sizes[key] ?? { w: 30, h: 20 },
        label: bp.name,
        // The art points into the block; the Cell pin keeps the net's own
        // direction (input stays input).
        ioDirection: bp.direction,
      });
    }

    // Hierarchy blocks (floorplan regions collapsed into subcircuit
    // rectangles). Rendered as block art + side port labels.
    for (const b of blocks ?? []) {
      const key = `blk:${b.regionId}`;
      if (positions[key] == null) continue;
      const size = elkResult.sizes[key] ?? blockSize(b);
      const blockPorts: NonNullable<RenderNode["blockPorts"]> = blockPortStubs(b, size).map((s) => ({
        terminal: s.terminal,
        netName: s.netName,
        dx: s.dx,
        dy: s.dy,
        isInput: s.isInput,
      }));
      out.push({ key, kind: "block", size, blockName: b.name, blockPorts });
    }
    return out;
  }, [elkResult, positions, devices, powers, ioNets, blocks, table, opts, scene, namedNets,
    hiddenMosBulkTerminals]);

  const renderTemplates = useMemo(() => {
    const byType = new Map(table.templates.map((template) => [template.type, template]));
    for (const node of nodes) if (node.template) byType.set(node.template.type, node.template);
    return [...byType.values()];
  }, [table, nodes]);
  const displayNodes = useMemo(
    () => placeSceneLabels(nodes, positions, orientations, wires, { capDensity, sheetR }),
    [nodes, positions, orientations, wires, capDensity, sheetR],
  );

  // Operating-region presentation only — state is classified by the host
  // pipeline and matched here by exact scope/device key.
  const regionEnabled = !!showOperatingRegions || !!colorByOperatingRegion;
  const regionStrings = useMemo(
    () => mergeOperatingRegionStrings(DEFAULT_OPERATING_REGION_STRINGS, operatingRegionStrings),
    [operatingRegionStrings],
  );
  const regionPointMap = useMemo(() => {
    if ((!regionEnabled && !showNodeVoltages) || !operatingRegionPoints?.length || operatingRegionScope === undefined) {
      return new Map<string, DeviceOperatingPoint>();
    }
    return matchRegionPoints(operatingRegionPoints, operatingRegionScope, displayNodes.map((n) => n.key));
  }, [regionEnabled, showNodeVoltages, operatingRegionPoints, operatingRegionScope, displayNodes]);
  const regionBadges = useMemo(() => {
    if (!showOperatingRegions || operatingRegionScope === undefined || !operatingRegionPoints?.length) {
      return new Map<string, RegionBadgeBox>();
    }
    return placeOperatingRegionBadges({
      nodes: displayNodes,
      positions,
      orientations,
      wires,
      points: operatingRegionPoints,
      scope: operatingRegionScope,
      values: { capDensity, sheetR },
      labelFontSize,
      valueFontSize,
    });
  }, [showOperatingRegions, operatingRegionScope, operatingRegionPoints, displayNodes, positions,
    orientations, wires, capDensity, sheetR, labelFontSize, valueFontSize]);
  const regionNotice = regionEnabled
    ? (operatingRegionNotice ?? (regionPointMap.size === 0 ? regionStrings.noDataNotice : null))
    : null;

  const voltageLabels = useMemo(() => {
    const hints = overlayHints ?? electricalHints;
    if (!showNodeVoltages || !hints) return [];
    return buildVoltageOverlay(
      { nodes, positions, wires, namedNets, orientations, values: { capDensity, sheetR } },
      hints,
      { fontSize: 9 },
    );
  }, [showNodeVoltages, overlayHints, electricalHints, nodes, positions, wires, namedNets, orientations, capDensity, sheetR]);

  const structures = useMemo(() => {
    if (!showSemanticOverlay || !elkResult || (useSceneLayout && elkResult !== scene.layout)) return [];
    // Semantic layout already supplies the exact matches it used for placement.
    // With ELK or grid, annotate the same scope using the same recognizer.
    return elkResult.structures ?? recognizeAnalogStructures(devices, namedNets, { vdd, gnd });
  }, [showSemanticOverlay, useSceneLayout, scene.layout, elkResult, devices, namedNets, vdd, gnd]);
  const frames = useMemo(
    () => semanticFrames(structures, nodes, positions, orientations),
    [structures, nodes, positions, orientations],
  );
  const [inspect, setInspect] = useState<number | null>(null);
  const inspected = semanticLegendHost && inspect !== null ? frames[inspect] : undefined;

  useEffect(() => {
    if (!elkResult) return;
    drawings.set(scene, {
      ...scene, positions, orientations, wires, bbox: elkResult.bbox,
      values: { capDensity, sheetR },
      nodes: displayNodes.map(n => n.kind === "block" ? scene.nodes.find(s => s.key === n.key) ?? n : n),
    });
  }, [drawings, scene, displayNodes, positions, orientations, wires, elkResult, capDensity, sheetR]);

  /** Nets touched by the given node keys. */
  const netsTouched = useCallback(
    (keys: Iterable<string>): number[] => {
      const set = new Set(keys);
      const out: number[] = [];
      // io pseudo-nodes aren't in netIndex — resolve `io:<netId>` directly.
      for (const k of set) {
        if (k.startsWith("io:")) {
          const nid = Number(k.slice(3));
          if (Number.isFinite(nid)) out.push(nid);
        }
      }
      for (const [netId, members] of netIndex) {
        if (members.some((m) => set.has(m.deviceKey))) out.push(netId);
      }
      // de-dup while keeping order
      return [...new Set(out)];
    },
    [netIndex],
  );

  /** Compute the world-space anchor of a device terminal. */
  const computeAnchor = useCallback(
    (deviceKey: string, terminal: string, pos: Record<string, Point>): Point | undefined => {
      const pin = bpPinLookup.get(deviceKey);
      const p = pos[deviceKey];
      const off = pin?.(terminal);
      if (!p || !off) return undefined;
      const size = elkResult?.sizes[deviceKey] ?? { w: 30, h: 40 };
      const t = transformPin({ dx: off.dx, dy: off.dy }, size.w, size.h, orientations[deviceKey]);
      return { x: p.x + t.dx, y: p.y + t.dy };
    },
    [bpPinLookup, elkResult, orientations],
  );

  /** Re-route specific nets against current positions.
   *  mode "surgical" (default): only re-route edges touching moved devices;
   *  the rest stay pixel-identical to the ELK pass. mode "full": old
   *  routeNetLocal hub-spoke re-route of the whole net. */
  const rerouteNets = useCallback(
    (
      base: Map<number, WireData>,
      netIds: number[],
      pos: Record<string, Point>,
      excludeKey?: string,
      mode: "surgical" | "full" = "surgical",
      movedKeys: string[] = [],
    ): Map<number, WireData> => {
      const next = new Map(base);
      const obstacles = Object.entries(pos)
        .filter(([key]) => key !== excludeKey)
        .map(([key, p]) => {
          const size = elkResult?.sizes[key] ?? { w: 30, h: 40 };
          return deviceObstacle(p, size, orientations[key]);
        });
      // Build wire-grid from OTHER nets' segments so the local router
      // keeps `edgeEdge` clearance between wires (ELK parity). The grid
      // is built INCREMENTALLY: after each net is routed, its segments
      // are added so subsequent nets avoid it. Without this, two nets
      // re-routed in the same call would share an empty grid and overlap.
      const reRouted = new Set(netIds);
      const gridSegments: Array<{ a: Point; b: Point }> = [];
      for (const [nid, wd] of base) {
        if (reRouted.has(nid)) continue;
        for (const poly of wd.polylines) {
          for (let i = 1; i < poly.length; i++) gridSegments.push({ a: poly[i - 1], b: poly[i] });
        }
      }
      const edgeGap = edgeEdge ?? 10;
      const opts = { edgeNode: edgeNode ?? 12, edgeEdge: edgeGap };
      const movedSet = new Set(movedKeys);
      for (const netId of netIds) {
        const wd = base.get(netId);
        if (!wd) continue;
        // Build a fresh grid for this net: other nets + already-routed nets.
        const wireGrid = gridSegments.length > 0 ? new WireGrid(gridSegments, edgeGap) : undefined;
        const netOpts = { ...opts, wireGrid };
        if (mode === "surgical" && wd.edges && wd.edges.length > 0) {
          // Surgical: only re-route edges touching a moved device.
          // If any edge fails to compute an anchor (missing pin lookup,
          // etc.), fall back to full re-route for this net.
          let failed = false;
          const newEdges = wd.edges.map((edge) => {
            const incident = movedSet.has(edge.fromKey) || movedSet.has(edge.toKey);
            if (!incident) return edge;
            // Use the terminal name stored on the edge (from the ELK port
            // id) — correct even when a device has multiple terminals on
            // the same net (e.g. PNP base+collector in a current mirror).
            const fromAnchor = computeAnchor(edge.fromKey, edge.fromTerminal, pos);
            // Hub/spoke stub: keep hub at its existing junction position.
            let toAnchor: Point | undefined;
            if (edge.toKey === "__hub__" || edge.fromKey === "__hub__" || edge.toKey === "__stub__" || edge.fromKey === "__stub__") {
              toAnchor = wd.junctions[0] ?? undefined;
            } else {
              toAnchor = computeAnchor(edge.toKey, edge.toTerminal, pos);
            }
            if (!fromAnchor || !toAnchor) {
              failed = true;
              return edge;
            }
            const routed = routeNetLocal(
              [{ point: fromAnchor, deviceKey: edge.fromKey, terminal: edge.fromTerminal }, { point: toAnchor, deviceKey: edge.toKey, terminal: edge.toTerminal }],
              obstacles,
              netOpts,
            );
            return { ...edge, polylines: (routed.edges ?? [])[0]?.polylines ?? edge.polylines };
          });
          if (failed) {
            // Fallback to full re-route for this net.
            const members = netIndex.get(netId);
            if (members) {
              const anchors = members
                .map((m) => {
                  const a = computeAnchor(m.deviceKey, m.terminal, pos);
                  return a ? { point: a, deviceKey: m.deviceKey, terminal: m.terminal } : undefined;
                })
                .filter((a): a is AnchorInfo => !!a);
              const newWd = routeNetLocal(anchors, obstacles, netOpts);
              next.set(netId, newWd);
              for (const poly of newWd.polylines) {
                for (let i = 1; i < poly.length; i++) gridSegments.push({ a: poly[i - 1], b: poly[i] });
              }
              continue;
            }
          }
          const placed = newEdges.map((e) => ({ id: e.id, netId, polylines: e.polylines }));
          const junctions = computeJunctions(placed);
          const newWd = { polylines: newEdges.flatMap((e) => e.polylines), junctions, edges: newEdges };
          next.set(netId, newWd);
          // Add this net's routed segments to the grid for subsequent nets.
          for (const poly of newWd.polylines) {
            for (let i = 1; i < poly.length; i++) gridSegments.push({ a: poly[i - 1], b: poly[i] });
          }
        } else {
          // Full re-route: old hub-spoke behavior (routeNetLocal).
          const members = netIndex.get(netId);
          if (!members) continue;
          const anchors = members
            .map((m) => {
              const a = computeAnchor(m.deviceKey, m.terminal, pos);
              return a ? { point: a, deviceKey: m.deviceKey, terminal: m.terminal } : undefined;
            })
            .filter((a): a is AnchorInfo => !!a);
          const newWd = routeNetLocal(anchors, obstacles, netOpts);
          next.set(netId, newWd);
          // Add this net's routed segments to the grid for subsequent nets.
          for (const poly of newWd.polylines) {
            for (let i = 1; i < poly.length; i++) gridSegments.push({ a: poly[i - 1], b: poly[i] });
          }
        }
      }
      return next;
    },
    [elkResult, netIndex, orientations, edgeEdge, edgeNode, computeAnchor],
  );

  /** Merge power-symbol positions (from ELK) into the effective positions
   *  map. Surgical re-route needs these to compute anchors for edges
   *  incident to power symbols — without them, computeAnchor fails and
   *  surgical falls back to full re-route, destroying the ELK bus. */
  const positionsWithPower = useCallback(
    (pos: Record<string, Point>): Record<string, Point> => {
      if (!elkResult) return pos;
      const merged = { ...pos };
      for (const [key, p] of Object.entries(elkResult.positions)) {
        if ((key.startsWith("GND") || key.startsWith("VDD") || key.startsWith("VSS") || key.startsWith("VCC")) && !(key in merged)) {
          merged[key] = p;
        }
      }
      return merged;
    },
    [elkResult],
  );

  // Reconcile against the original traces AFTER React installs the new pin
  // table and orientations. This also covers persisted flips, locks and undo.
  useEffect(() => {
    if (!elkResult || draft) return;
    // Display settings can remove ports before their replacement layout
    // arrives. Never replay the previous tree against a partial pin table.
    const visible = new Set(nodes.map(n => n.key));
    if (Object.keys(elkResult.positions).some(key => !visible.has(key))) return;
    const changed = Object.entries(elkResult.positions).filter(([key, p]) => {
      const actual = positions[key], a = orientations[key], b = elkResult.orientations?.[key];
      return actual.x !== p.x || actual.y !== p.y ||
        (a?.flip ?? "none") !== (b?.flip ?? "none") || (a?.rot ?? 0) !== (b?.rot ?? 0);
    }).map(([key]) => key);
    if (!changed.length) setWires(elkResult.wires);
    else if (elkResult.engine === "semantic") setWires(routeEditedTrees(nodes, positions, orientations, elkResult.wires));
    else setWires(rerouteNets(elkResult.wires, netsTouched(changed), positions, undefined, dragMode, changed));
  }, [elkResult, positions, orientations, nodes, draft, rerouteNets, netsTouched, dragMode]);

  const absorbResult = useCallback(
    (res: InteractiveLayoutResult, ignoreStored: boolean, seq: number, requestContextKey: string) => {
      const outcome = commitLayoutResult({
        store: activeStore,
        scopeKey,
        result: res,
        ignoreStored,
        contextKey: requestContextKey,
        lastValidContextKey: validResultRef.current?.contextKey ?? null,
        hasLastValidScene: validResultRef.current?.contextKey === requestContextKey,
        request: { seq, contextKey: requestContextKey },
        current: { seq: layoutSeq.current, contextKey: activeContextKeyRef.current },
        validKeys: devices.map((d) => deviceKey(d)),
        renderedPositions: positionsRef.current,
      });
      const { decision } = outcome;
      if (decision.status === "stale") return;
      if (!decision.accepted) {
        // Strict failure: never touch scene/state before reporting it.
        setLaying(false);
        setGuardNotice(decision.notice ?? null);
        onDiagnostics?.(decision.diagnostics);
        if (decision.status === "preview") {
          setLayoutPreview(true);
          setElkResult(res);
          setWires(res.wires);
        } else {
          setLayoutPreview(false);
          const valid = validResultRef.current;
          if (valid && valid.contextKey === requestContextKey) {
            setElkResult(valid.result);
            setWires(valid.result.wires);
          }
        }
        return;
      }
      validResultRef.current = { contextKey: requestContextKey, result: res };
      setLayoutPreview(false);
      setGuardNotice(null);
      setElkResult(res);
      setWires(res.wires);
      setLaying(false);
      onDiagnostics?.(res.diagnostics ?? null);
    },
    [scopeKey, activeStore, devices, onDiagnostics],
  );

  /** Guarded `useSceneLayout` application for both the normal effect and toolbar. */
  const applySceneLayout = useCallback(
    (ignoreStored: boolean) => {
      const seq = ++layoutSeq.current;
      const outcome = commitSceneLayout({
        store: activeStore,
        scopeKey,
        result: scene.layout,
        ignoreStored,
        contextKey,
        lastValidContextKey: validResultRef.current?.contextKey ?? null,
        hasLastValidScene: validResultRef.current?.contextKey === contextKey,
        request: { seq, contextKey },
        current: { seq: layoutSeq.current, contextKey: activeContextKeyRef.current },
        validKeys: Object.keys(scene.layout.positions),
      });
      const { decision } = outcome;
      if (decision.status === "stale") return;
      if (!decision.accepted) {
        setLaying(false);
        setGuardNotice(decision.notice ?? null);
        onDiagnostics?.(decision.diagnostics);
        if (decision.status === "preview") {
          setLayoutPreview(true);
          setElkResult(scene.layout);
          setWires(scene.layout.wires);
        } else {
          setLayoutPreview(false);
          const valid = validResultRef.current;
          if (valid && valid.contextKey === contextKey) {
            setElkResult(valid.result);
            setWires(valid.result.wires);
          }
        }
        return;
      }
      validResultRef.current = { contextKey, result: scene.layout };
      setLayoutPreview(false);
      setGuardNotice(null);
      setElkResult(scene.layout);
      setWires(scene.layout.wires);
      setLaying(false);
      onDiagnostics?.(scene.layout.diagnostics ?? null);
    },
    [activeStore, scopeKey, scene.layout, contextKey, onDiagnostics],
  );

  /** Keep locked terminals in the net trees. The store pins their positions. */
  const runLayout = useCallback(
    (ignoreStored: boolean) => {
      if (useSceneLayout) {
        applySceneLayout(ignoreStored);
        return;
      }
      const seq = ++layoutSeq.current;
      const requestContextKey = contextKey;
      setLaying(true);
      setGuardNotice(null);
      runInteractiveLayout(devices, namedNets, table, opts)
        .then((res) => {
          if (seq !== layoutSeq.current) return; // stale result — drop
          absorbResult(res, ignoreStored, seq, requestContextKey);
        })
        .catch((err) => {
          if (seq !== layoutSeq.current) return;
          console.error("[InteractiveAnalogSchematic] layout failed:", err);
          setLaying(false);
        });
    },
    [devices, namedNets, table, opts, scopeKey, absorbResult, applySceneLayout, useSceneLayout, contextKey],
  );

  // Initial load + dataset/settings changes. A dataset change fills in
  // missing positions (restores the persisted arrangement); a layout
  // settings change (strategy/direction/compaction) re-arranges
  // everything except locked devices.
  const hintsSig = useMemo(() => electricalHints ? JSON.stringify(electricalHints) : "", [electricalHints]);
  const rowsSig = verticalPlacement ? `${verticalPlacement.maxRows ?? ""}:${verticalPlacement.mode ?? ""}` : "";
  const shapeSig = `${layoutShape ?? ""}:${placementVersion ?? ""}${separateIndependentGroups ? ":groups" : ""}${experimentalV4 ? ":v4" : ""}`;
  const settingsSig = `${engine}|${rails}|${shapeSig}|${!!ioNetIds}|${layoutStrategy}|${layoutDirection}|${compactionLevel}|${nodeNode}|${betweenLayers}|${edgeEdge}|${edgeNode}|${favorStraightEdges}|${showMosBulk}|${hintsSig}|${rowsSig}`;
  const prevSigRef = useRef<{ data: string; settings: string; scope: string } | null>(null);
  useEffect(() => {
    if (useSceneLayout) return;
    const prev = prevSigRef.current;
    const settingsChanged = prev != null && prev.settings !== settingsSig;
    // A dataset change after mount (new devices, new hierarchy blocks, a
    // different region/fragment) must NOT inherit the old persisted layout —
    // block sizes change and a stored position can overlap its new neighbours.
    // Re-run the FULL ELK arrangement (ignoreStored) in that case.
    const dataChanged = prev != null && prev.data !== dataSig;
    const arrangeNewScope = arrangeOnLoad === true && prev?.scope !== scopeKey;
    prevSigRef.current = { data: dataSig, settings: settingsSig, scope: scopeKey };
    runLayout(settingsChanged || dataChanged || arrangeNewScope);
    return () => {
      layoutSeq.current++; // cancel in-flight layout on dataset switch
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataSig, settingsSig, scopeKey, useSceneLayout, arrangeOnLoad]);

  useEffect(() => {
    if (!useSceneLayout) return;
    applySceneLayout(false);
  }, [useSceneLayout, applySceneLayout]);

  // ── Viewport (pan/zoom — LogicSchematicCanvas pattern) ───────
  const hostRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ tx: 0, ty: 0, scale: 1 });
  const panRef = useRef<{ sx: number; sy: number; tx: number; ty: number } | null>(null);
  const canvasVisible = devices.length > 0 || !!blocks?.length;

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const update = () => {
      const svg = svgRef.current;
      const bounds = (svg ?? el).getBoundingClientRect();
      const { width: w, height: h } = bounds;
      setSize(previous => previous.w === w && previous.h === h ? previous : { w, h });
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    if (svgRef.current) ro.observe(svgRef.current);
    return () => ro.disconnect();
  }, [canvasVisible]);

  const fitToContent = useCallback(() => {
    if (size.w <= 0 || size.h <= 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const include = (x: number, y: number) => {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    };
    for (const node of nodes) {
      const position = positions[node.key];
      if (!position) continue;
      const box = orientedSize(node.size, orientations[node.key]);
      include(position.x, position.y);
      include(position.x + box.w, position.y + box.h);
    }
    for (const wire of wires.values()) {
      for (const line of wire.polylines) for (const point of line) include(point.x, point.y);
      for (const point of wire.junctions) include(point.x, point.y);
    }
    for (const frame of frames) {
      include(frame.x, frame.y);
      include(frame.x + frame.width, frame.y + frame.height);
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return;
    const width = Math.max(1, maxX - minX);
    const height = Math.max(1, maxY - minY);
    const marginX = width * 0.1;
    const marginY = height * 0.1;
    const contentWidth = width + marginX * 2;
    const contentHeight = height + marginY * 2;
    const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.min(size.w / contentWidth, size.h / contentHeight)));
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    setView({
      tx: size.w / 2 - centerX * scale,
      ty: size.h / 2 - centerY * scale,
      scale,
    });
  }, [nodes, positions, orientations, wires, frames, size.w, size.h]);

  useEffect(() => {
    if (!elkResult || size.w === 0 || size.h === 0) return;
    fitToContent();
  }, [elkResult, size.w, size.h]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !elkResult) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      const cx = e.clientX - r.left;
      const cy = e.clientY - r.top;
      setView((v) => {
        if (e.ctrlKey || e.metaKey) {
          const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, v.scale * Math.exp(-e.deltaY * WHEEL_FACTOR)));
          if (next === v.scale) return v;
          const worldX = (cx - v.tx) / v.scale;
          const worldY = (cy - v.ty) / v.scale;
          return { scale: next, tx: cx - worldX * next, ty: cy - worldY * next };
        }
        return { ...v, tx: v.tx - e.deltaX, ty: v.ty - e.deltaY };
      });
    };
    const prevent = (e: Event) => e.preventDefault();
    svg.addEventListener("wheel", onWheel, { passive: false });
    svg.addEventListener("gesturestart", prevent, { passive: false });
    svg.addEventListener("gesturechange", prevent, { passive: false });
    svg.addEventListener("gestureend", prevent, { passive: false });
    return () => {
      svg.removeEventListener("wheel", onWheel);
      svg.removeEventListener("gesturestart", prevent);
      svg.removeEventListener("gesturechange", prevent);
      svg.removeEventListener("gestureend", prevent);
    };
  }, [elkResult]);

  // ── Selection + device drag ─────────────────────────────────────
  // Multi-selection: shift+click toggles a member, drawing marquee adds
  // everyone inside, Ctrl+A selects all devices (never power/io nodes).
  const localSelection = useState<string[]>([]);
  const [selection, setSelection] = selectionState ?? localSelection;
  const [hoverNet, setHoverNet] = useState<number | null>(null);
  const [hoverDevice, setHoverDevice] = useState<string | null>(null);
  const [regionFocusKey, setRegionFocusKey] = useState<string | null>(null);
  const [regionDismissedKey, setRegionDismissedKey] = useState<string | null>(null);
  const regionContext = `${contextKey}|${operatingRegionScope ?? ""}`;
  const [prevRegionContext, setPrevRegionContext] = useState(regionContext);
  if (prevRegionContext !== regionContext) {
    setPrevRegionContext(regionContext);
    setRegionFocusKey(null);
    setRegionDismissedKey(null);
  }
  const hoverNode = useCallback((key: string | null) => {
    setHoverDevice(key);
    if (key !== null) setRegionDismissedKey(null);
    onNodeHover?.(key);
  }, [onNodeHover]);
  const onRegionFocus = useCallback((key: string) => {
    setRegionFocusKey(key);
    setRegionDismissedKey(null);
  }, []);
  const onRegionBlur = useCallback((key: string) => {
    setRegionFocusKey((current) => current === key ? null : current);
  }, []);
  /** Floating tooltip shown while hovering a wire — net name + cursor. */
  const [netTooltip, setNetTooltip] = useState<{ text: string; x: number; y: number } | null>(null);
  /** World-space marquee rect while dragging empty area with Shift. */
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  /** Effective drag mode shown in the status bar while a drag is active. */
  const [liveDragMode, setLiveDragMode] = useState<"surgical" | "full" | null>(null);
  const regionActiveKey = regionFocusKey ?? hoverDevice;
  const regionCardPoint = (regionEnabled || showNodeVoltages) && regionActiveKey && regionDismissedKey !== regionActiveKey && !liveDragMode
    ? regionPointMap.get(regionActiveKey)
    : undefined;
  const regionActiveRef = useRef<string | null>(null);
  regionActiveRef.current = regionActiveKey ?? null;

  /** All selectable render keys (devices only — power/io aren't draggable). */
  const deviceKeys = useMemo(() => devices.map((d) => deviceKey(d)), [devices]);
  const devicesByKey = useMemo(() => new Map(devices.map(d => [deviceKey(d), d])), [devices]);
  const notifyDeviceSelect = useCallback((key: string) => {
    const device = devicesByKey.get(key);
    if (device) onDeviceSelect?.(device);
  }, [devicesByKey, onDeviceSelect]);
  const selectionSet = useMemo(() => new Set(selection), [selection]);
  /** Marquee start point (world space) while Shift-dragging empty area. */
  const marqueeRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  const dragRef = useRef<{
    clickedKey: string;
    /** Devices being dragged (all non-locked members of the selection). */
    keys: string[];
    /** Their positions at pointerdown (group base for delta moves). */
    base: Record<string, Point>;
    sx: number; sy: number;
    grabDX: number; grabDY: number;
    moved: boolean;
    /** Shift held at pointerdown — full re-route + click toggles selection. */
    shiftHeld: boolean;
    netIds: number[];
    raf: number;
    pending: Point | null;
  } | null>(null);

  const onDevicePointerDown = useCallback(
    (e: ReactPointerEvent<SVGGElement>, node: RenderNode) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      hostRef.current?.focus({ preventScroll: true });
      const key = node.key;
      const lockedNow = locked[key];
      const shiftHeld = e.shiftKey;

      // Plain click on a NOT-yet-selected device → narrow to it.
      if (!selectionSet.has(key) && !shiftHeld) {
        setSelection([key]);
      }
      if (lockedNow && !shiftHeld) {
        notifyDeviceSelect(key);
        return;
      }

      // Shift+click (no drag) toggles selection — handled in endPointer.
      // Start the drag regardless of Shift so Shift+drag works.
      if (lockedNow) return;

      // Capture on the device so click/double-click still reach the block.
      // Move/up events bubble to the SVG, including outside its bounds.
      e.currentTarget.setPointerCapture(e.pointerId);
      const p = worldFromEvent(e, view, svgRef.current);
      // Group: every selected, non-locked device shares the drag delta.
      const group = selectionSet.has(key)
        ? selection.filter((k) => !locked[k] && positions[k] != null)
        : [key];
      const base: Record<string, Point> = {};
      for (const k of group) base[k] = { ...(positions[k] ?? { x: 0, y: 0 }) };
      const grabKey = group[0] ?? key;
      dragRef.current = {
        clickedKey: key,
        keys: group,
        base,
        sx: e.clientX,
        sy: e.clientY,
        grabDX: p.x - (positions[grabKey]?.x ?? 0),
        grabDY: p.y - (positions[grabKey]?.y ?? 0),
        moved: false,
        shiftHeld,
        netIds: netsTouched(group),
        raf: 0,
        pending: null,
      };
      activeStore.getState().dragBegin(scopeKey);
    },
    [locked, positions, view, selection, selectionSet, netsTouched, scopeKey, activeStore, notifyDeviceSelect],
  );

  const applyDragPosition = useCallback(
    (grabAbs: Point) => {
      const d = dragRef.current;
      if (!d || d.keys.length === 0) return;
      // `grabAbs` is the absolute world position of the grab point. Compute
      // the delta against the grab key's pointer-down base, then apply the
      // SAME delta to the whole group.
      const g0 = d.base[d.keys[0]] ?? { x: 0, y: 0 };
      const dx = grabAbs.x - g0.x;
      const dy = grabAbs.y - g0.y;
      const st = activeStore.getState();
      for (const key of d.keys) {
        const b = d.base[key];
        if (!b) continue;
        st.dragMove(key, { x: b.x + dx, y: b.y + dy });
      }
      const posNow = positionsWithPower(effectivePositions(st, scopeKey));
      // Shift overrides to full re-route for this gesture; otherwise use the
      // persisted dragMode preference.
      const mode: "surgical" | "full" = shiftRef.current ? "full" : dragMode;
      setLiveDragMode(mode);
      setWires((prev) => rerouteNets(prev, d.netIds, posNow, undefined, mode, d.keys));
    },
    [activeStore, scopeKey, rerouteNets, dragMode],
  );

  const onSvgPointerMove = useCallback(
    (e: ReactPointerEvent<SVGSVGElement>) => {
      // Pan
      const pan = panRef.current;
      if (pan) {
        setView((v) => ({ ...v, tx: pan.tx + (e.clientX - pan.sx), ty: pan.ty + (e.clientY - pan.sy) }));
        return;
      }
      // Marquee select (Shift + empty-area drag)
      if (marqueeRef.current) {
        const p = worldFromEvent(e, view, svgRef.current);
        const m = marqueeRef.current;
        setMarquee({ x0: m.x0, y0: m.y0, x1: p.x, y1: p.y });
        return;
      }
      // Device group drag (rAF-coalesced)
      const d = dragRef.current;
      if (!d) return;
      if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 3) d.moved = true;
      const p = worldFromEvent(e, view, svgRef.current);
      d.pending = { x: p.x - d.grabDX, y: p.y - d.grabDY };
      if (d.raf) return;
      d.raf = requestAnimationFrame(() => {
        const dd = dragRef.current;
        if (!dd || !dd.pending) return;
        dd.raf = 0;
        applyDragPosition(dd.pending);
        dd.pending = null;
      });
    },
    [view, applyDragPosition],
  );

  const endPointer = useCallback(
    (e: ReactPointerEvent<SVGSVGElement>) => {
      const pan = panRef.current;
      if (pan) {
        panRef.current = null;
        return;
      }
      // Marquee select finish
      if (marqueeRef.current) {
        marqueeRef.current = null;
        const m = marquee;
        setMarquee(null);
        if (m) {
          const x0 = Math.min(m.x0, m.x1), x1 = Math.max(m.x0, m.x1);
          const y0 = Math.min(m.y0, m.y1), y1 = Math.max(m.y0, m.y1);
          const hits = nodes.filter((n) => {
            if (n.kind !== "device") return false;
            const p = positions[n.key];
            if (!p) return false;
            const os = orientedSize(n.size, orientations[n.key]);
            return p.x < x1 && p.x + os.w > x0 && p.y < y1 && p.y + os.h > y0;
          }).map((n) => n.key);
          setSelection(hits);
        }
        return;
      }
      const d = dragRef.current;
      if (!d) return;
      // Flush any pending pointermove before canceling the rAF — otherwise a
      // fast click-drag-release leaves the wires unrouted at the final
      // position (device appears visually disconnected).
      if (d.raf) {
        cancelAnimationFrame(d.raf);
        d.raf = 0;
        if (d.pending) {
          applyDragPosition(d.pending);
          d.pending = null;
        }
      }
      dragRef.current = null;
      setLiveDragMode(null);
      activeStore.getState().dragEnd();
      // A plain click (no drag) on a device keeps/narrows the selection.
      if (!d.moved && e.type === "pointerup") {
        const key = d.clickedKey;
        setSelection(cur => !d.shiftHeld ? [key] :
          cur.includes(key) ? cur.filter(k => k !== key) : [...cur, key]);
        if (!d.shiftHeld) notifyDeviceSelect(key);
      }
    },
    [marquee, nodes, positions, orientations, activeStore, applyDragPosition, notifyDeviceSelect],
  );

  const onBackgroundPointerDown = useCallback(
    (e: ReactPointerEvent<SVGSVGElement>) => {
      if (e.button !== 0 && e.button !== 1) return;
      hostRef.current?.focus({ preventScroll: true });
      svgRef.current?.setPointerCapture(e.pointerId);
      if (e.shiftKey) {
        // Marquee select in world space (start point recorded).
        const p = worldFromEvent(e, view, svgRef.current);
        marqueeRef.current = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
        setMarquee({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
        return;
      }
      panRef.current = { sx: e.clientX, sy: e.clientY, tx: view.tx, ty: view.ty };
      setSelection([]);
    },
    [view.tx, view.ty],
  );

  // ── Toolbar actions (work on the whole selection) ────────────
  const onRelayout = useCallback(() => runLayout(false), [runLayout]);
  const onAutoArrange = useCallback(() => {
    if (onArrangeRequest?.()) return;
    runLayout(true);
  }, [onArrangeRequest, runLayout]);

  /** Lock all selected (or unlock all when every one of them is locked). */
  const onToggleLock = useCallback(() => {
    if (selection.length === 0) return;
    const allLocked = selection.every((k) => locked[k]);
    const st = activeStore.getState();
    // Never persist preview coordinates produced by a rejected Strict layout.
    if (useSceneLayout && !allLocked && !layoutPreview) {
      const positions = Object.fromEntries(selection.filter(k => !locked[k]).flatMap(k => {
        const position = positionsRef.current[k];
        return position ? [[k, position]] : [];
      }));
      st.seedPositions(scopeKey, positions);
    }
    for (const k of selection) st.setLocked(scopeKey, k, !allLocked);
  }, [selection, locked, scopeKey, activeStore, useSceneLayout, layoutPreview]);

  /** Rotate the selection clockwise by 90°. */
  const onRotate = useCallback(() => {
    if (selection.length === 0) return;
    const st = activeStore.getState();
    for (const key of selection) {
      const cur = orientations[key] ?? { rot: 0, flip: "none" };
      st.setOrientation(scopeKey, key, {
        rot: (((cur.rot + 90) % 360) as 0 | 90 | 180 | 270),
        flip: cur.flip,
      });
    }
  }, [selection, orientations, scopeKey, activeStore]);

  /** Flip the selection horizontally. */
  const onFlipH = useCallback(() => {
    if (selection.length === 0) return;
    const st = activeStore.getState();
    for (const key of selection) {
      const cur = orientations[key] ?? { rot: 0, flip: "none" };
      st.setOrientation(scopeKey, key, { rot: cur.rot, flip: cur.flip === "h" ? "none" : "h" });
    }
  }, [selection, orientations, scopeKey, activeStore]);

  /** Flip the selection vertically. */
  const onFlipV = useCallback(() => {
    if (selection.length === 0) return;
    const st = activeStore.getState();
    for (const key of selection) {
      const cur = orientations[key] ?? { rot: 0, flip: "none" };
      st.setOrientation(scopeKey, key, { rot: cur.rot, flip: cur.flip === "v" ? "none" : "v" });
    }
  }, [selection, orientations, scopeKey, activeStore]);

  /** Select all devices on the canvas. */
  const onSelectAll = useCallback(() => {
    setSelection(deviceKeys);
  }, [deviceKeys]);

  // ── Zoom-to-device / find ─────────────────────────────────────
  /** Device keys + display names for the find box (case-insensitive). */
  const findIndex = useMemo(() => {
    const out: Array<{ key: string; label: string }> = [];
    for (const d of devices) {
      out.push({ key: deviceKey(d), label: `${deviceKey(d)}${d.geometry && (d.geometry as { mosType?: string }).mosType ? ` · ${(d.geometry as { mosType?: string }).mosType}` : ""}` });
    }
    return out;
  }, [devices]);
  const [findQuery, setFindQuery] = useState("");
  const [findOpen, setFindOpen] = useState(false);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const [findBounds, setFindBounds] = useState<{ left: number; top: number; width: number } | null>(null);

  const openFind = useCallback(() => {
    const rect = findInputRef.current?.getBoundingClientRect();
    if (rect) {
      const width = Math.min(Math.max(rect.width, 220), window.innerWidth - 16);
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      const top = rect.bottom + 245 < window.innerHeight ? rect.bottom + 5 : Math.max(8, rect.top - 245);
      setFindBounds({ left, top, width });
    }
    setFindOpen(true);
  }, []);

  const zoomToDevice = useCallback(
    (key: string, fromSearch = false) => {
      if (!elkResult || size.w === 0 || size.h === 0) return;
      const pos = positions[key];
      const sizeDev = orientedSize(elkResult.sizes[key] ?? { w: 30, h: 40 }, orientations[key]);
      if (!pos) return;
      // Frame the device with room for its reference, values and nearby wires.
      const scale = Math.max(MIN_SCALE, Math.min(4, size.w / (sizeDev.w + 120), size.h / (sizeDev.h + 120)));
      const cx = pos.x + sizeDev.w / 2;
      const cy = pos.y + sizeDev.h / 2;
      setView({ tx: size.w / 2 - cx * scale, ty: size.h / 2 - cy * scale, scale });
      setSelection([key]);
      if (fromSearch) notifyDeviceSelect(key);
      setFindQuery("");
      setFindOpen(false);
    },
    [elkResult, positions, orientations, size.w, size.h, notifyDeviceSelect],
  );

  const findMatches = useMemo(() => {
    if (!findQuery.trim()) return [];
    const q = findQuery.trim().toLowerCase();
    return findIndex.filter((f) => f.label.toLowerCase().includes(q)).slice(0, 12);
  }, [findQuery, findIndex]);

  const lastFocus = useRef<typeof focusDevice>(undefined);
  useEffect(() => {
    if (!focusDevice) {
      lastFocus.current = undefined;
      return;
    }
    if (lastFocus.current === focusDevice || !size.w || !size.h) return;
    const device = devices.find(d => d.instanceName === focusDevice.name || d.id === focusDevice.name);
    if (!device || !positions[deviceKey(device)]) return;
    lastFocus.current = focusDevice;
    zoomToDevice(deviceKey(device));
  }, [focusDevice, devices, positions, size.w, size.h, zoomToDevice]);

  // ── Export SVG/PNG (white background, dark/black elements) ────
  const buildExportSvg = useCallback(() => {
    const withRegions = !!includeOperatingRegionsInExport &&
      regionEnabled && operatingRegionScope !== undefined && !!operatingRegionPoints?.length;
    const { svg, width, height } = renderSchematicSvg(drawings.get(scene) ?? scene, {
      labelFontSize, valueFontSize,
      ...(withRegions ? {
        operatingRegions: {
          points: operatingRegionPoints!,
          scope: operatingRegionScope!,
          showCodes: !!showOperatingRegions,
          color: !!colorByOperatingRegion,
        },
      } : {}),
    });
    return { svgStr: svg, w: width, h: height };
  }, [drawings, scene, labelFontSize, valueFontSize, includeOperatingRegionsInExport,
    regionEnabled, operatingRegionScope, operatingRegionPoints, showOperatingRegions, colorByOperatingRegion]);

  /** Download helper — revokes the object URL only after the click has
   *  been given enough time to start (delayed revoke on the a.href). */
  const downloadBlob = useCallback((blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }, []);

  /** Export the current schematic as SVG (synchronous, reliable). */
  const exportSvg = useCallback(() => {
    const scene = buildExportSvg();
    if (!scene) return;
    const blob = new Blob([scene.svgStr], { type: "image/svg+xml;charset=utf-8" });
    downloadBlob(blob, `${scopeKey.replace(/[^\w.-]+/g, "_")}.svg`);
  }, [buildExportSvg, downloadBlob, scopeKey]);

  /** Export the current schematic as PNG (2x, white background). */
  const exportPng = useCallback(() => {
    const scene = buildExportSvg();
    if (!scene) return;
    const { svgStr, w, h } = scene;
    const blob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const SCALE = 2;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(w * SCALE));
      canvas.height = Math.max(1, Math.round(h * SCALE));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      }
      // Revoke the source SVG only AFTER drawing — early revoke can
      // invalidate the image decode on some browsers.
      URL.revokeObjectURL(url);
      // Try toBlob; fall back to toDataURL if it's unavailable/null.
      canvas.toBlob((b) => {
        if (b) {
          downloadBlob(b, `${scopeKey.replace(/[^\w.-]+/g, "_")}.png`);
          return;
        }
        try {
          const dataUrl = canvas.toDataURL("image/png");
          downloadBlob(base64ToBlob(dataUrl), `${scopeKey.replace(/[^\w.-]+/g, "_")}.png`);
        } catch {
          // last resort — nothing to do
        }
      }, "image/png");
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }, [buildExportSvg, downloadBlob, scopeKey]);

  const buildProject = useCallback(async () => {
    const resolved = buildCells ? await buildCells() : cells;
    return exportAnalogCanvas(drawings.get(scene) ?? scene, {
      cells: resolved,
      showMosBulk,
    });
  }, [drawings, scene, cells, buildCells, showMosBulk]);

  /** Download the current scene as an analog-canvas project file. */
  const exportLayout = useCallback(async () => {
    const { project, warnings } = await buildProject();
    setExportNotes(warnings);
    const blob = new Blob([JSON.stringify(project, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    downloadBlob(blob, `${scopeKey.replace(/[^\w.-]+/g, "_")}.icproj.json`);
  }, [buildProject, downloadBlob, scopeKey]);

  /** Hand the same project to the RNL tab, which asks analog-canvas for the
   *  SPICE+RNL drawing through the backend. */
  const exportRnl = useCallback(async () => {
    if (!onRnlExport) return;
    const { project, warnings } = await buildProject();
    setExportNotes(warnings);
    await onRnlExport(project, scopeKey);
  }, [buildProject, onRnlExport, scopeKey]);

  const onReset = useCallback(() => {
    activeStore.getState().resetScope(scopeKey);
    runLayout(true);
  }, [activeStore, scopeKey, runLayout]);

  // ── Undo / redo ───────────────────────────────────────────────
  const onUndo = useCallback(() => {
    activeStore.getState().undo(scopeKey);
  }, [activeStore, scopeKey]);
  const onRedo = useCallback(() => {
    activeStore.getState().redo(scopeKey);
  }, [activeStore, scopeKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const target = e.target as HTMLElement | null;
        if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
        if (regionActiveRef.current) {
          e.preventDefault();
          setRegionDismissedKey(regionActiveRef.current);
          setRegionFocusKey(null);
          setHoverDevice((cur) => cur === regionActiveRef.current ? null : cur);
        }
        return;
      }
      if (e.key.toLowerCase() === "f" && !(e.ctrlKey || e.metaKey || e.altKey)) {
        const target = e.target as HTMLElement | null;
        if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
        e.preventDefault();
        fitToContent();
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) onRedo();
        else onUndo();
      } else if (e.key.toLowerCase() === "y" && e.shiftKey) {
        e.preventDefault();
        onRedo();
      } else if (e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelection(deviceKeys);
      }
    };
    // Listen on the canvas so edits elsewhere (inputs, dialogs) don't
    // trigger layout undo.
    const host = hostRef.current;
    host?.addEventListener("keydown", onKey);
    return () => host?.removeEventListener("keydown", onKey);
  }, [onUndo, onRedo, deviceKeys, fitToContent]);

  if (!canvasVisible) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", color: "var(--ink3)", fontStyle: "italic", fontSize: 12 }}>
        No analog devices found
      </div>
    );
  }

  let regionCardPosition: { left: number; top: number } | null = null;
  if (regionCardPoint && regionActiveKey) {
    const pos = positions[regionActiveKey];
    const node = displayNodes.find((n) => n.key === regionActiveKey);
    if (pos && node) {
      const svgRect = svgRef.current?.getBoundingClientRect();
      const hostRect = hostRef.current?.getBoundingClientRect();
      const offsetLeft = svgRect && hostRect ? svgRect.left - hostRect.left : 0;
      const offsetTop = svgRect && hostRect ? svgRect.top - hostRect.top : 0;
      const viewport = {
        width: svgRect?.width || size.w || 640,
        height: svgRect?.height || size.h || 480,
      };
      const anchor = {
        x: view.tx + (pos.x + node.size.w / 2) * view.scale,
        y: view.ty + (pos.y + node.size.h / 2) * view.scale,
      };
      const clamped = clampRegionCardPosition(anchor, viewport, { width: 340, height: 420 });
      regionCardPosition = { left: offsetLeft + clamped.left, top: offsetTop + clamped.top };
    }
  }

  return (
    <div
      ref={hostRef}
      tabIndex={0}
      className={`nd-schematic-host theme-${theme}${className ? ` ${className}` : ""}`}
      onContextMenu={(event) => event.preventDefault()}
      style={{ position: "relative", display: "flex", flexDirection: "column", width: "100%", height: "100%", background: "var(--canvas-bg)", overflow: "hidden", overscrollBehavior: "none", outline: "none" }}
    >
      {laying && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink3)", fontSize: 12, zIndex: 2, pointerEvents: "none" }}>
          laying out…
        </div>
      )}
      <style>{INTERACTIVE_CANVAS_CSS}</style>
      {(layoutNotice ?? guardNotice) && (
        <div
          role="status"
          data-layout-notice={layoutPreview || guardNotice || layoutNotice ? "preview-or-kept" : "info"}
          style={{ position: "absolute", top: 44, left: "50%", transform: "translateX(-50%)", zIndex: 7, maxWidth: "min(720px, 92%)", padding: "6px 12px", borderRadius: 6, background: "var(--card, #1e2430)", border: "1px solid #e8b931", color: "var(--ink, #e8edf5)", fontSize: 11, lineHeight: 1.35, textAlign: "center", pointerEvents: "none" }}
        >
          {layoutNotice ?? guardNotice}
        </div>
      )}
      {semanticLegendHost && frames.length > 0 && createPortal(
        <div className="nd-legend" onMouseLeave={() => setInspect(null)}>
          {frames.map(({ structure, style }, i) => (
            <button type="button" key={i} onMouseEnter={() => setInspect(i)}
              onFocus={() => setInspect(i)} onBlur={() => setInspect(null)}
              onClick={() => setSelection([...structure.devices])}>
              <span style={{ color: style[theme] }}>{style.label}</span>
              <code>{structure.devices.join(", ")}</code>
            </button>
          ))}
        </div>, semanticLegendHost,
      )}
      {/* Toolbar */}
      <div className={`nd-toolbar${compactToolbar ? " nd-toolbar-compact" : ""}`}>
        <div className="nd-toolbar-group">
        {!compactToolbar && <button type="button" className="nd-btn" onClick={onRelayout} title="Re-layout unplaced devices">
          Re-layout
        </button>}
        <button type="button" className="nd-btn" onClick={onAutoArrange} title="Re-layout all unlocked devices">
          Arrange
        </button>
        <button type="button" className="nd-btn" onClick={fitToContent} title="Fit drawing to canvas (F)">
          {compactToolbar ? "Fit" : "Fit view"}
        </button>
        {(!compactToolbar || selection.length > 0) && <>
        <button
          type="button"
          className={"nd-btn" + (selection.length > 0 && selection.every((k) => locked[k]) ? " on" : "")}
          onClick={onToggleLock}
          disabled={selection.length === 0}
          title={selection.length ? "Lock/unlock the selected device(s) (locked ones survive re-layout)" : "Select a device first (click, shift+click, or marquee)"}
          style={{ opacity: selection.length ? 1 : 0.4 }}
        >
          {selection.length > 0 && selection.every((k) => locked[k]) ? "Unlock" : "Lock"}
        </button>
        <button
          type="button"
          className="nd-btn"
          onClick={onRotate}
          disabled={selection.length === 0}
          aria-label="Rotate selected devices"
          title={selection.length ? `Rotate the ${selection.length} selected device(s) 90° clockwise` : "Select a device first"}
          style={{ opacity: selection.length ? 1 : 0.4 }}
        >
          ⟳
        </button>
        <button
          type="button"
          className="nd-btn"
          onClick={onFlipH}
          disabled={selection.length === 0}
          aria-label="Flip selected devices horizontally"
          title={selection.length ? "Mirror the selected device(s) horizontally" : "Select a device first"}
          style={{ opacity: selection.length ? 1 : 0.4 }}
        >
          ⇄
        </button>
        <button
          type="button"
          className="nd-btn"
          onClick={onFlipV}
          disabled={selection.length === 0}
          aria-label="Flip selected devices vertically"
          title={selection.length ? "Mirror the selected device(s) vertically" : "Select a device first"}
          style={{ opacity: selection.length ? 1 : 0.4 }}
        >
          ⇅
        </button>
        </>}
        {!compactToolbar && <>
        <button type="button" className="nd-btn" onClick={onSelectAll} title="Select all devices (Ctrl+A)">
          All
        </button>
        <button type="button" className="nd-btn" onClick={onReset} title="Reset all positions and locks, run a fresh layout">
          Reset
        </button>
        <span style={{ width: 1, height: 16, background: "var(--l2)", margin: "0 2px" }} />
        <button type="button" className="nd-btn" onClick={onUndo} title="Undo (Ctrl+Z)" aria-label="Undo">
          ↶
        </button>
        <button type="button" className="nd-btn" onClick={onRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
          ↷
        </button>
        </>}
        </div>
        <div className="nd-toolbar-group nd-toolbar-tools">
        <span style={{ width: 1, height: 16, background: "var(--l2)", margin: "0 2px" }} />
        {/* Find / zoom-to-device */}
        {!compactToolbar && <div className="nd-find-control" style={{ position: "relative" }}>
          <input
            ref={findInputRef}
            className="nd-find-input"
            value={findQuery}
            placeholder="Find device…"
            aria-label="Find device"
            onChange={(e) => { setFindQuery(e.target.value); openFind(); }}
            onFocus={openFind}
            onBlur={() => setTimeout(() => setFindOpen(false), 120)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && findMatches.length > 0) zoomToDevice(findMatches[0].key, true);
              if (e.key === "Escape") setFindOpen(false);
            }}
          />
        </div>}
        {renderExportTools ? renderExportTools({ png: exportPng, svg: exportSvg, ready: !!elkResult && !laying }) : compactToolbar ? (
          <details className="nd-export-menu">
            <summary className="nd-btn">Export</summary>
            <div className="nd-export-options">
              <label className="nd-export-option"><input type="checkbox" checked={showMosBulk} onChange={(event) => changeShowMosBulk(event.target.checked)} /> Show matching MOS bulk pins</label>
              <button type="button" className="nd-btn" onClick={exportSvg} disabled={!elkResult}>SVG</button>
              <button type="button" className="nd-btn" onClick={exportPng} disabled={!elkResult}>PNG</button>
              <button type="button" className="nd-btn" onClick={exportLayout} disabled={!elkResult}>Analog Canvas</button>
              {onRnlExport && <button type="button" className="nd-btn" onClick={exportRnl} disabled={!elkResult}>Generate RNL</button>}
            </div>
          </details>
        ) : <>
        <span style={{ width: 1, height: 16, background: "var(--l2)", margin: "0 2px" }} />
        <button type="button" className="nd-btn" onClick={exportPng} title="Export the current schematic as a PNG (white background, dark elements, 2x)" disabled={!elkResult}>
          PNG
        </button>
        <button type="button" className="nd-btn" onClick={exportSvg} title="Export the current schematic as a standalone SVG (white background, dark elements)" disabled={!elkResult}>
          SVG
        </button>
        <button type="button" className="nd-btn" onClick={exportLayout} title="Download the current layout as an analog-canvas project (.icproj.json) — opens directly in the stock editor" disabled={!elkResult}>
          Canvas
        </button>
        <label className="nd-export-option"><input type="checkbox" checked={showMosBulk} onChange={(event) => changeShowMosBulk(event.target.checked)} /> Bulk</label>
        {onRnlExport && (
          <button
            type="button"
            className="nd-btn"
            onClick={exportRnl}
            title="Write the same project as SPICE+RNL (through the local analog-canvas MCP) and open the RNL tab"
            disabled={!elkResult}
          >
            RNL
          </button>
        )}
        </>}
        </div>
        {elkResult?.usedFallback && (
          <span style={{ fontSize: 10, color: "var(--warn)", marginLeft: 4 }}>grid fallback</span>
        )}
        {elkResult?.engine === "elk" && (
          <span style={{ fontSize: 10, color: "var(--ink3)" }}>{engine === "elk" ? "ELK" : "ELK fallback"}</span>
        )}
        {elkResult?.engine === "semantic" && (
          <span style={{ fontSize: 10, color: "var(--ink3)" }} title={elkResult.structures?.map(m => `${m.kind}: ${m.devices.join(", ")}`).join("\n")}>
            Analog · {elkResult.structures?.length} {elkResult.structures?.length === 1 ? "match" : "matches"}
          </span>
        )}
        {!elkResult?.usedFallback && elkResult?.applied && (
          elkResult.applied.strategy !== layoutStrategy || elkResult.applied.compaction !== compactionLevel
            ? (
              <span
                style={{ fontSize: 10, color: "var(--warn)", marginLeft: 4 }}
                title="ELK failed with the requested settings — layout was auto-degraded until it succeeded"
              >
                degraded: {elkResult.applied.strategy} / c{elkResult.applied.compaction}
              </span>
            )
            : (
              <span style={{ fontSize: 10, color: "var(--ink3)", marginLeft: 4 }}>
                {elkResult.applied.strategy} · {elkResult.applied.direction} · c{elkResult.applied.compaction}
              </span>
            )
        )}
      </div>

      {findOpen && findMatches.length > 0 && findBounds && createPortal(
        <div
          className={`nd-find-results theme-${theme}`}
          style={{ left: findBounds.left, top: findBounds.top, width: findBounds.width }}
          role="listbox"
        >
          {findMatches.map((match) => (
            <button
              key={match.key}
              type="button"
              role="option"
              onMouseDown={(event) => {
                event.preventDefault();
                 zoomToDevice(match.key, true);
              }}
            >
              {match.label}
            </button>
          ))}
        </div>,
        document.body,
      )}

      {exportNotes.length > 0 && (
        <div
          style={{
            position: "absolute",
            top: 40,
            left: 6,
            zIndex: 2,
            maxWidth: 520,
            maxHeight: 180,
            overflowY: "auto",
            padding: "6px 8px",
            border: "1px solid var(--l2)",
            borderRadius: 4,
            background: "var(--card)",
            color: "var(--ink2)",
            fontSize: 11,
            lineHeight: 1.45,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
            <strong>analog-canvas export notes</strong>
            <button
              type="button"
              className="nd-btn"
              style={{ padding: "0 4px", fontSize: 11 }}
              onClick={() => setExportNotes([])}
              title="Dismiss"
            >
              ×
            </button>
          </div>
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            {exportNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      {regionEnabled && elkResult && (regionPointMap.size > 0 || regionNotice) && (
        <OperatingRegionLegend
          points={operatingRegionPoints ?? []}
          keys={[...regionPointMap.keys()]}
          scope={operatingRegionScope}
          showCodes={!!showOperatingRegions}
          color={!!colorByOperatingRegion}
          theme={theme}
          strings={regionStrings}
          notice={regionNotice}
        />
      )}

      <svg
        ref={svgRef}
        className={`isch theme-${theme}`}
        width="100%"
        height="100%"
        style={{ display: "block", flex: "1 1 auto", minHeight: 0, height: "auto", touchAction: "none", cursor: panRef.current ? "grabbing" : hoverDevice ? "move" : "default" }}
        onPointerDown={onBackgroundPointerDown}
        onPointerMove={onSvgPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
      >
        <style>{INTERACTIVE_SCHEMATIC_CSS}</style>
        {/* Shared symbol bodies — identical art to the static netlist2svg view */}
        <defs>
          {renderTemplates.map((t) => (
            <g key={t.type} id={`isch-${t.type}`} dangerouslySetInnerHTML={{ __html: theme === "light" ? recolorTemplateForLight(t.body) : t.body }} />
          ))}
        </defs>
        <g transform={`translate(${view.tx}, ${view.ty}) scale(${view.scale})`}>
          {frames.length > 0 && <SemanticOverlay frames={inspected ? [inspected] : frames} theme={theme}
            captions={!semanticLegendHost || view.scale >= 0.9} />}
          {/* Wires */}
          {[...wires.entries()].map(([netId, wire]) => (
            <NetWire
              key={netId}
              netId={netId}
              wire={wire}
              hovered={hoverNet === netId}
              onHover={(id, x, y) => {
                setHoverNet(id);
                if (id == null) { setNetTooltip(null); return; }
                // Convert viewport client coords → host-local (tooltip is
                // positioned inside the relatively-positioned host div).
                const r = hostRef.current?.getBoundingClientRect();
                setNetTooltip({
                  text: namedNets.get(id) ?? `net ${id}`,
                  x: (x ?? 0) - (r?.left ?? 0),
                  y: (y ?? 0) - (r?.top ?? 0),
                });
              }}
            />
          ))}
          {/* Devices */}
          {displayNodes.map((n) => {
            const point = regionPointMap.get(n.key);
            const tone = point ? operatingRegionTone(point) : undefined;
            const code = point && showOperatingRegions ? operatingRegionCode(point) : undefined;
            const info = point ? regionCodeInfo(regionStrings, point) : undefined;
            const badgeLabel = point && info
              ? `${point.deviceKey} ${showOperatingRegions ? code ?? regionCodeForPoint(point) : regionCodeForPoint(point)} ${info.name}`
              : undefined;
            return (
              <DeviceNode
                key={n.key}
                node={n}
                pos={positions[n.key] ?? { x: 0, y: 0 }}
                selected={selectionSet.has(n.key)}
                isLocked={!!locked[n.key]}
                orient={orientations[n.key]}
                hovered={hoverDevice === n.key || !!previewKeys?.includes(n.key)}
                labelFontSize={labelFontSize}
                valueFontSize={valueFontSize}
                capDensity={capDensity}
                sheetR={sheetR}
                regionTone={tone}
                regionColor={point && colorByOperatingRegion ? operatingRegionColor(point, theme) : undefined}
                regionOutline={!!colorByOperatingRegion && !!point}
                regionCode={code}
                regionEstimated={point?.source === "estimated"}
                regionBadge={showOperatingRegions && point ? regionBadges.get(n.key) : undefined}
                regionBadgeLabel={badgeLabel}
                onRegionFocus={onRegionFocus}
                onRegionBlur={onRegionBlur}
                onPointerDown={onDevicePointerDown}
                onHover={hoverNode}
                onOpenBlock={onOpenBlock}
              />
            );
          })}
          {/* Independent DC voltage overlay */}
          {voltageLabels.length > 0 && <VoltageOverlay labels={voltageLabels} theme={theme} scale={view.scale} />}
          {/* Marquee select rect (world space, inside the transform) */}
          {marquee && (
            <rect
              x={Math.min(marquee.x0, marquee.x1)}
              y={Math.min(marquee.y0, marquee.y1)}
              width={Math.abs(marquee.x1 - marquee.x0)}
              height={Math.abs(marquee.y1 - marquee.y0)}
              fill={HL_COLOR}
              fillOpacity={0.12}
              stroke={HL_COLOR}
              strokeWidth={1}
              strokeDasharray="4 3"
              pointerEvents="none"
            />
          )}
        </g>
      </svg>

      {showSemanticOverlay && !laying && frames.length === 0 && (
        <div role="status" style={{ position: "absolute", bottom: 20, left: 6, fontSize: 10, color: "var(--ink3)", pointerEvents: "none" }}>
          No analog structures recognized in this view
        </div>
      )}

      {/* Status line */}
      <div className="nd-status" style={{ position: "absolute", bottom: 6, left: 6, zIndex: 1, fontSize: 10, color: "var(--ink3)", pointerEvents: "none" }}>
        {liveDragMode
          ? (
            <span style={{ color: liveDragMode === "full" ? "var(--warn)" : "var(--ink2)" }}>
              {liveDragMode === "full" ? "Full re-route (Shift)" : "Surgical drag"} · hold Shift to toggle
            </span>
          )
          : hoverNet != null && namedNets.get(hoverNet)
            ? `net: ${namedNets.get(hoverNet)}`
            : blocks && blocks.length > 0
              ? "Double-click a block to open it"
              : `Drag to move · ${dragMode === "surgical" ? "surgical" : "full"} re-route · Shift to toggle · Ctrl+wheel to zoom`}
      </div>

      {/* Wire net-name tooltip (floats with the cursor) */}
      {netTooltip && (
        <div
          style={{
            position: "absolute",
            left: netTooltip.x + 12,
            top: netTooltip.y + 12,
            zIndex: 3,
            pointerEvents: "none",
            background: "var(--card)",
            border: "1px solid var(--l2)",
            borderRadius: 4,
            padding: "2px 8px",
            fontSize: 10,
            color: "var(--ink)",
            whiteSpace: "nowrap",
            boxShadow: "0 3px 10px rgba(0,0,0,0.4)",
          }}
        >
          {netTooltip.text}
        </div>
      )}

      {/* Operating-region card (hover/focus; never intercepts pointer events) */}
      {regionCardPoint && regionCardPosition && (
        <div
          style={{
            position: "absolute",
            left: regionCardPosition.left,
            top: regionCardPosition.top,
            zIndex: 6,
            pointerEvents: "none",
          }}
        >
          <OperatingRegionCard
            point={regionCardPoint}
            strings={regionStrings}
            namedNets={namedNets}
            theme={theme}
            slot={regionActiveKey ?? 0}
          />
        </div>
      )}
    </div>
  );
}

// ── Memoized children ────────────────────────────────────────────

/** data:image/png;base64,... → Blob (fallback when canvas.toBlob fails). */
function base64ToBlob(dataUrl: string): Blob {
  const [meta, b64] = dataUrl.split(",");
  const mime = /data:([^;]+)/.exec(meta)?.[1] ?? "image/png";
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function worldFromEvent(
  e: { clientX: number; clientY: number },
  view: View,
  svg: SVGSVGElement | null,
): Point {
  const rect = svg?.getBoundingClientRect();
  const left = rect?.left ?? 0;
  const top = rect?.top ?? 0;
  return {
    x: (e.clientX - left - view.tx) / view.scale,
    y: (e.clientY - top - view.ty) / view.scale,
  };
}

const NetWire = memo(function NetWire({
  netId,
  wire,
  hovered,
  onHover,
}: {
  netId: number;
  wire: WireData;
  hovered: boolean;
  onHover: (netId: number | null, clientX?: number, clientY?: number) => void;
}) {
  return (
    <g
      onMouseEnter={(e) => onHover(netId, e.clientX, e.clientY)}
      onMouseMove={(e) => onHover(netId, e.clientX, e.clientY)}
      onMouseLeave={() => onHover(null)}
    >
      {wire.polylines.map((line, li) => {
        const pts = line.map((p) => `${p.x},${p.y}`).join(" ");
        return (
          <g key={li}>
            <polyline points={pts} fill="none" stroke="transparent" strokeWidth={WIRE_HIT_WIDTH} pointerEvents="stroke" />
            <polyline
              points={pts}
              fill="none"
              stroke={hovered ? HL_COLOR : "var(--ink2)"}
              strokeWidth={hovered ? WIRE_STROKE + 1 : WIRE_STROKE}
              strokeLinejoin="round"
              strokeLinecap="round"
              pointerEvents="none"
            />
          </g>
        );
      })}
      {wire.junctions.map((j, ji) => (
        <circle key={ji} cx={j.x} cy={j.y} r={2.4} fill={hovered ? HL_COLOR : "var(--ink2)"} pointerEvents="none" />
      ))}
    </g>
  );
});

const DeviceNode = memo(function DeviceNode({
  node,
  pos,
  selected,
  hovered,
  isLocked,
  orient,
  onPointerDown,
  onHover,
  onOpenBlock,
  labelFontSize,
  valueFontSize,
  capDensity,
  sheetR,
  regionTone,
  regionColor,
  regionOutline,
  regionCode,
  regionBadge,
  regionEstimated,
  regionBadgeLabel,
  onRegionFocus,
  onRegionBlur,
}: {
  node: RenderNode;
  pos: Point;
  selected: boolean;
  isLocked: boolean;
  /** Manual user orientation (rot/flip) — applied around the symbol box. */
  orient?: DeviceOrientationLike;
  /** Kept in props so hover changes re-render memoized nodes (cursor). */
  hovered: boolean;
  onPointerDown: (e: ReactPointerEvent<SVGGElement>, node: RenderNode) => void;
  onHover: (key: string | null) => void;
  /** Double-click a hierarchy block — drill into its region schematic. */
  onOpenBlock?: (regionId: string) => void;
  labelFontSize: number;
  valueFontSize: number;
  capDensity?: number;
  sheetR?: Record<string, number>;
  regionTone?: OperatingRegionTone;
  regionColor?: string;
  regionOutline?: boolean;
  regionCode?: string;
  regionBadge?: RegionBadgeBox;
  regionEstimated?: boolean;
  regionBadgeLabel?: string;
  onRegionFocus?: (key: string) => void;
  onRegionBlur?: (key: string) => void;
}) {
  const { key, template, size, kind, device, label, powerKind, blockName, blockPorts } = node;
  // The labels follow the user's technology values: the specific
  // capacitance for capacitors, the sheet resistance for resistors.
  const os = orientedSize(size, orient);
  const left = (size.w - os.w) / 2, top = (size.h - os.h) / 2;
  const cls = [
    "isch",
    kind === "power" ? (powerKind === "gnd" ? "isch-gnd" : "isch-vcc") : "",
  ].filter(Boolean).join(" ");
  // Art transform: rotate about center → mirror (screen axes), matching
  // transformPin. Labels, outlines and the hitbox live in the OUTER group
  // (plain translate) so device text stays horizontal and un-mirrored.
  return (
    <g
      data-device-id={key}
      data-highlight={selected ? "selected" : hovered ? "hover" : undefined}
      className={cls}
      transform={`translate(${pos.x}, ${pos.y})`}
      onPointerDown={(e) => onPointerDown(e, node)}
      onDoubleClick={kind === "block" && onOpenBlock
        ? () => onOpenBlock(key.slice("blk:".length))
        : undefined}
      onContextMenu={kind === "block" && onOpenBlock
        ? (e) => {
            e.preventDefault();
            onOpenBlock(key.slice("blk:".length));
          }
        : undefined}
      onMouseEnter={() => onHover(key)}
      onMouseLeave={() => onHover(null)}
      style={{ cursor: kind === "block" ? "pointer" : isLocked ? "default" : "move" }}
    >
      {/* Operating-region color outline (decorative, never intercepts pointers) */}
      {regionOutline && regionColor && (
        <rect
          data-region-outline={key}
          data-region-tone={regionTone}
          x={left - 5}
          y={top - 5}
          width={os.w + 10}
          height={os.h + 10}
          rx={5}
          fill="none"
          stroke={regionColor}
          strokeWidth={1.5}
          strokeOpacity={0.9}
          strokeDasharray={regionTone === "unknown" ? "3 2" : undefined}
          pointerEvents="none"
        />
      )}
      {/* Selection / lock indicators — thin outlines, use ORIENTED size so
          the highlight matches the rotated footprint. */}
      {selected && (
        <rect
          x={left - 3}
          y={top - 3}
          width={os.w + 6}
          height={os.h + 6}
          rx={4}
          fill="none"
          stroke={HL_COLOR}
          strokeWidth={1}
          pointerEvents="none"
        />
      )}
      {isLocked && !selected && (
        <rect
          x={left - 3}
          y={top - 3}
          width={os.w + 6}
          height={os.h + 6}
          rx={4}
          fill="none"
          stroke={LOCK_COLOR}
          strokeWidth={1}
          strokeDasharray="4 3"
          pointerEvents="none"
        />
      )}
      {/* Art (rotated/mirrored) — only the symbol, never the labels. */}
      <g transform={artTransform(size, orient) || undefined}>
        {template ? <use href={`#isch-${template.type}`} /> : (
          kind === "block" ? (
            <rect x={0} y={0} width={size.w} height={size.h} fill="var(--l1)" stroke="var(--ink2)" strokeWidth={1.5} strokeDasharray="2 1" rx={3} />
          ) : (
            <rect width={size.w} height={size.h} fill="none" stroke="var(--ink2)" strokeDasharray="3 2" />
          )
        )}
      </g>
      {/* Hierarchy block name */}
      {kind === "block" && blockName && (
        <text x={size.w / 2} y={size.h / 2} fontSize={10} fill="var(--ink)" textAnchor="middle" fontWeight={600} pointerEvents="none">
          {blockName}
        </text>
      )}
      {/* Hierarchy block port labels — net names next to their wire stubs
          (inputs left, outputs right), inside the block body. */}
      {kind === "block" && blockPorts?.map((p) => (
        <text
          key={p.terminal}
          x={p.isInput ? 4 : size.w - 4}
          y={p.dy + 3}
          fontSize={8}
          fill="var(--ink3)"
          textAnchor={p.isInput ? "start" : "end"}
          pointerEvents="none"
        >
          {p.netName}
        </text>
      ))}
      {/* Per-instance labels (cannot live inside <use> — shared DOM).
          Kept horizontal/un-mirrored by living OUTSIDE the art transform. */}
      {nodeLabels(node, orient, { capDensity, sheetR }, labelFontSize, valueFontSize).map((line, i) => {
        return (
          <text
            key={i}
            x={line.x}
            y={line.y}
            className={line.value ? "valuelabel" : "nodelabel"}
            style={{ fontSize: `${line.size}px`, fontWeight: line.value ? 400 : 600, textAnchor: line.anchor }}
            pointerEvents="none"
          >
            {line.text}
          </text>
        );
      })}
      {isLocked && (
        <text x={os.w + 2} y={-2} fontSize={8} fill={LOCK_COLOR} pointerEvents="none">
          L
        </text>
      )}
      {/* Hit overlay: whole ORIENTED bbox receives pointer events */}
      <rect x={left} y={top} width={os.w} height={os.h} fill="transparent" pointerEvents="all" />
      {/* Operating-region badge: focusable/hoverable pill, reserved placement */}
      {regionCode && regionBadge && (
        <g
          className="nd-region-badge"
          data-region-badge={key}
          data-region-code={regionCode}
          data-region-tone={regionTone}
          transform={`translate(${regionBadge.left - pos.x}, ${regionBadge.top - pos.y})`}
          tabIndex={0}
          role="img"
          aria-label={regionBadgeLabel}
          onFocus={() => onRegionFocus?.(key)}
          onBlur={() => onRegionBlur?.(key)}
        >
          <rect
            x={regionEstimated ? 1 : 3}
            y={1}
            width={regionEstimated ? 24 : 20}
            height={16}
            rx={5}
            fill={regionColor ?? "var(--card, #1e2430)"}
            fillOpacity={0.16}
            stroke={regionColor ?? "var(--ink2)"}
            strokeWidth={1.2}
            pointerEvents="all"
          />
          <text
            x={regionTone === "breakdown" ? 11 : 13}
            y={13}
            fontSize={11}
            fontWeight={700}
            textAnchor="middle"
            fill={regionColor ?? "var(--ink)"}
            stroke="var(--canvas-bg, #14161b)"
            strokeWidth={0.6}
            style={{ paintOrder: "stroke" }}
            pointerEvents="none"
          >
            {regionEstimated ? `≈${regionCode}` : regionCode}
          </text>
          {regionTone === "breakdown" && (
            <>
              <path d="M15.5 4.5 L20 12.5 L11 12.5 Z" fill={regionColor ?? "var(--warn)"} pointerEvents="none" />
              <text
                x={15.5}
                y={11.7}
                fontSize={6.5}
                fontWeight={700}
                textAnchor="middle"
                fill="var(--canvas-bg, #14161b)"
                pointerEvents="none"
              >
                !
              </text>
            </>
          )}
        </g>
      )}
    </g>
  );
});
