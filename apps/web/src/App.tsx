import { useMemo, useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  DEMO_EXAMPLES,
  STARTER_DEMO_SOURCE,
  exportAnalogCanvas,
  generateSchematic,
  renderSchematicSvg,
  type GenerateResult,
  type LayoutDiagnostics,
  type LayoutDirection,
  type LayoutOptions,
  type LayoutStrategy,
  type SchematicScene,
  type CompactionLevel,
} from "netlistdraw";
import { InteractiveAnalogSchematic } from "./components/InteractiveSchematic";
import { NetlistEditor, sourceIndex } from "./components/NetlistEditor";
import { DEMO_SOURCES } from "./demoSources";

type ExportFormat = "svg" | "svg-light" | "png" | "analog-canvas";
type Theme = "light" | "dark";

const analogPlacements = {
  v1: {},
  v2: { layoutShape: "analog", placementVersion: "v2" },
  v3: { layoutShape: "analog", placementVersion: "v3" },
  v4: { layoutShape: "analog", placementVersion: "v3", separateIndependentGroups: true, experimentalV4: true },
} satisfies Record<string, LayoutOptions>;
type AnalogPlacement = keyof typeof analogPlacements;

export function App() {
  const [source, setSource] = useState(STARTER_DEMO_SOURCE);
  const [example, setExample] = useState("CMOS inverter");
  const [generatedSource, setGeneratedSource] = useState("");
  const [exampleRequest, setExampleRequest] = useState(0);
  const [structures, setStructures] = useState(false);
  const [legendHost, setLegendHost] = useState<HTMLDivElement | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [width, setWidth] = usePersistentState("editor-width", 390);
  const [selection, setSelection] = useState<string[]>([]);
  const [preview, setPreview] = useState<string[]>();
  const [hover, setHover] = useState<string | null>(null);
  const request = useRef(0);
  const [strategy, setStrategy] = usePersistentState<LayoutStrategy>("strategy", "BRANDES_KOEPF");
  const [engine, setEngine] = usePersistentState<"auto" | "semantic" | "elk">("engine", "auto");
  const [analogPlacement, setAnalogPlacement] = usePersistentState<AnalogPlacement>("analog-placement", "v1");
  const [rails, setRails] = usePersistentState<"auto" | "continuous" | "distributed">("rails", "auto");
  // Keep the most recent drawing of each visited child when returning to
  // the top level. Regeneration produces new scene identities.
  const drawings = useRef(new WeakMap<SchematicScene, SchematicScene>()).current;
  const [direction, setDirection] = usePersistentState<LayoutDirection>("direction", "DOWN");
  const [compaction, setCompaction] = usePersistentState<CompactionLevel>("compaction", 2);
  const [nodeNode, setNodeNode] = usePersistentState<number | undefined>("node-node", 50);
  const [betweenLayers, setBetweenLayers] = usePersistentState<number | undefined>("between-layers", 50);
  const [edgeEdge, setEdgeEdge] = usePersistentState<number | undefined>("edge-edge", 50);
  const [edgeNode, setEdgeNode] = usePersistentState<number | undefined>("edge-node", 50);
  const [favorStraightEdges, setFavorStraightEdges] = usePersistentState("favor-straight", true);
  const [dragMode, setDragMode] = usePersistentState<"surgical" | "full">("drag-mode", "surgical");
  const [showIoPins, setShowIoPins] = usePersistentState("show-io", true);
  const [showHierarchy, setShowHierarchy] = usePersistentState("show-hierarchy", true);
  const [showMosBulk, setShowMosBulk] = usePersistentState("show-mos-bulk", false);
  const [showOperatingRegions, setShowOperatingRegions] = usePersistentState("show-operating-regions", false);
  const [colorByOperatingRegion, setColorByOperatingRegion] = usePersistentState("color-by-operating-region", false);
  const [includeRegionsInExport, setIncludeRegionsInExport] = usePersistentState("include-regions-in-export", false);
  const [labelFontSize, setLabelFontSize] = usePersistentState("label-font-size", 10);
  const [valueFontSize, setValueFontSize] = usePersistentState("value-font-size", 9);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeCellId, setActiveCellId] = useState<string | null>(null);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [layoutDiagnostics, setLayoutDiagnostics] = useState<LayoutDiagnostics | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [exportError, setExportError] = useState("");
  const [format, setFormat] = useState<ExportFormat>("svg");
  const [exportHost, setExportHost] = useState<HTMLDivElement | null>(null);
  const [theme, setTheme] = usePersistentState<Theme>("theme", "light");
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#f5f4f1" : "#20201e");
  }, [theme]);

  const [scopeKey, setScopeKey] = useState("");
  const activeCell = activeCellId ? result?.cells?.find((cell) => cell.id === activeCellId) : undefined;
  const canvasCircuit = activeCell?.scene.circuit ?? result?.circuit;
  const drawingExample = useMemo(() => Object.values(DEMO_SOURCES).includes(generatedSource), [generatedSource]);
  const dirty = source !== generatedSource;
  const index = useMemo(() => sourceIndex(source, dirty ? undefined : canvasCircuit), [source, dirty, canvasCircuit]);
  const warnings = result?.diagnostics.filter(d => d.severity === "warning") ?? [];
  const actualPlacement = layoutDiagnostics?.backend === "semantic"
    ? (layoutDiagnostics.components ? "Analog v4 (experimental)" : `Analog ${layoutDiagnostics.placementVersion ?? "v1"}`)
    : layoutDiagnostics?.backend === "elk" ? "ELK" : layoutDiagnostics?.backend === "grid" ? "Grid fallback" : null;
  useEffect(() => {
    setSelection([]);
    setHover(null);
    setPreview(undefined);
  }, [index]);
  useEffect(() => {
    if (!request.current) void generate();
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setSelection([]);
        setPreview(undefined);
        setHover(null);
      }
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);
  const exportCells = activeCell ? [] : result?.cells?.map(cell => ({
    ...cell, scene: drawings.get(cell.scene) ?? cell.scene,
  }));
  const canvasIoNetIds = useMemo(
    () => showIoPins && canvasCircuit ? new Set(canvasCircuit.ports.map((port) => port.netId)) : undefined,
    [showIoPins, canvasCircuit],
  );

  useEffect(() => {
    if (!settingsOpen) return;
    const previousOverflow = document.body.style.overflow;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSettingsOpen(false);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [settingsOpen]);

  async function generate(sourceText = source, showHierarchyOverride = showHierarchy, openingExample = false) {
    const id = ++request.current;
    setBusy(true);
    setError("");
    setExportError("");
    try {
      const generated = await generateSchematic(sourceText, {
        flatten: !showHierarchyOverride,
        layout: {
          engine, rails,
          ...analogPlacements[analogPlacement],
          strategy,
          direction,
          compaction,
          nodeNode,
          betweenLayers,
          edgeEdge,
          edgeNode,
          favorStraightEdges,
        },
        output: {
          format: "svg",
          showMosBulk,
          render: { theme, labelFontSize, valueFontSize },
        },
        cells: true,
      });
      if (id !== request.current) return;
      setGeneratedSource(sourceText);
      setResult(generated);
      setScopeKey(`netlist-v2:${hash(sourceText)}`);
      setActiveCellId(null);
      if (openingExample) setExampleRequest(id);
      if (!generated.ok) setError(generated.diagnostics.filter(d => d.severity === "error")
        .map(d => `${d.line ? `L${d.line} · ` : ""}${d.message}`).join("\n"));
    } catch (reason) {
      if (id !== request.current) return;
      setError(reason instanceof Error ? reason.message : String(reason));
      setResult(null);
    } finally {
      if (id === request.current) setBusy(false);
    }
  }

  function download(actions: { png: () => void; svg: () => void }) {
    if (!result) return;
    setExportError("");
    if (format === "png") return actions.png();
    if (format === "svg-light") return actions.svg();
    const original = activeCell?.scene ?? result.scene;
    const scene = drawings.get(original) ?? original;
    let data: string;
    let filename: string;
    let mime: string;
    if (format === "svg") {
      data = renderSchematicSvg(scene, { theme, labelFontSize, valueFontSize }).svg;
      filename = `${safeName(scene.title)}.svg`;
      mime = "image/svg+xml";
    } else {
      const { project, warnings, incomplete } = exportAnalogCanvas(scene, {
        cells: exportCells,
        showMosBulk,
      });
      setResult({
        ...result,
        diagnostics: [
          ...result.diagnostics.filter(d => d.code !== "export/analog-canvas"),
          ...warnings.map(message => ({ code: "export/analog-canvas", severity: "warning" as const, message })),
        ],
      });
      if (incomplete.length) {
        setExportError(!showMosBulk && incomplete.some(note => note.includes("Terminal B "))
          ? "Enable “Show matching MOS bulk pins” in Canvas settings → Display and export again."
          : incomplete.join("\n"));
        return;
      }
      data = JSON.stringify(project, null, 2);
      filename = `${safeName(scene.title)}.icproj.json`;
      mime = "application/json";
    }
    const url = URL.createObjectURL(new Blob([data], { type: mime }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <main className={`app-shell theme-${theme}`} onKeyDown={e => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !busy) {
        e.preventDefault();
        void generate();
      }
    }}>
      <header className="topbar">
        <strong className="brand">NetlistDraw</strong>
        <label className="examples"><span>Example</span><select aria-label="Example netlist" value={example} onChange={(event) => {
              const name = event.target.value;
              setExample(name);
              const preset = DEMO_SOURCES[name];
              if (preset !== undefined) {
                setSource(preset);
                 void generate(preset, showHierarchy, true);
              }
            }}><option value="custom">Custom</option>{DEMO_EXAMPLES.map((demo) => <option key={demo.id} value={demo.displayName}>{demo.displayName}</option>)}</select></label>
        <button className="primary" title="Generate schematic (Ctrl+Enter)" onClick={() => void generate()} disabled={busy}>
          {busy ? "Generating…" : "Generate"}
        </button>
        <button aria-pressed={structures} onClick={() => setStructures(!structures)} title="Show recognized analog structures">
          Structures
        </button>
        <div className="export" ref={setExportHost} />
        <button title="Switch theme" aria-label="Switch theme" onClick={() => setTheme(theme === "light" ? "dark" : "light")}>
          <svg viewBox="0 0 20 20" aria-hidden><circle cx="10" cy="10" r="7"/><path fill="currentColor" d="M10 3a7 7 0 0 1 0 14Z"/></svg>
        </button>
              <button
                type="button"
                className={`icon-button ${settingsOpen ? "active" : ""}`}
                title="Canvas settings"
                aria-label="Canvas settings"
                aria-expanded={settingsOpen}
                onClick={() => setSettingsOpen((open) => !open)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m10.4 2.8 1.6-.3 1.6.3.5 2a7.8 7.8 0 0 1 1.6.7l1.8-1 1.3 1.3-.9 1.8c.3.5.6 1 .7 1.6l2 .5.3 1.6-.3 1.6-2 .5a7.8 7.8 0 0 1-.7 1.6l.9 1.8-1.3 1.3-1.8-.9a7.8 7.8 0 0 1-1.6.7l-.5 2-1.6.3-1.6-.3-.5-2a7.8 7.8 0 0 1-1.6-.7l-1.8.9-1.3-1.3.9-1.8a7.8 7.8 0 0 1-.7-1.6l-2-.5-.3-1.6.3-1.6 2-.5a7.8 7.8 0 0 1 .7-1.6l-.9-1.8 1.3-1.3 1.8 1a7.8 7.8 0 0 1 1.6-.7l.5-2Z"/>
                  <circle cx="12" cy="12" r="3.1"/>
                </svg>
              </button>
      </header>
            {settingsOpen && createPortal(
              <div className={`settings-backdrop theme-${theme}`} onMouseDown={(event) => {
                if (event.target === event.currentTarget) setSettingsOpen(false);
              }}>
              <section className="settings-popover" role="dialog" aria-modal="true" aria-labelledby="canvas-settings-title">
                <div className="settings-popover-title">
                  <div><strong id="canvas-settings-title">Canvas settings</strong><small>Placement and wire routing</small></div>
                  <button type="button" className="icon-button close-settings" onClick={() => setSettingsOpen(false)} aria-label="Close settings">×</button>
                </div>
                <div className="settings-group">
                  <span className="settings-caption">Layout</span>
                  <div className="settings-row">
                    <label>Layout engine<select value={engine} onChange={event => setEngine(event.target.value as typeof engine)}><option value="auto">Automatic</option><option value="semantic">Analog</option><option value="elk">ELK</option></select></label>
                    <label>Analog rails<select disabled={engine === "elk" || direction !== "DOWN"} value={rails} onChange={event => setRails(event.target.value as typeof rails)}><option value="auto">Automatic</option><option value="continuous">Continuous</option><option value="distributed">Distributed</option></select></label>
                  </div>
                  <label>Analog placement version
                    <select value={analogPlacement} disabled={engine === "elk" || direction !== "DOWN"}
                      onChange={event => setAnalogPlacement(event.target.value as AnalogPlacement)}>
                      <option value="v1">v1 · Legacy</option>
                      <option value="v2">v2 · Supply-oriented</option>
                      <option value="v3">v3 · Supply domains</option>
                      <option value="v4">v4 · Experimental groups and placement</option>
                    </select>
                  </label>
                  <label>ELK strategy<select value={strategy} onChange={(event) => setStrategy(event.target.value as LayoutStrategy)}><option value="BRANDES_KOEPF">Brandes–Köpf</option><option value="INTERACTIVE">Interactive</option><option value="SIMPLE">Simple</option></select></label>
                  <div className="settings-row">
                    <label>Flow direction<select value={direction} onChange={(event) => setDirection(event.target.value as LayoutDirection)}><option value="DOWN">Top to bottom</option><option value="RIGHT">Left to right</option><option value="LEFT">Right to left</option><option value="UP">Bottom to top</option></select></label>
                    <label>Post-compaction<select value={compaction} onChange={(event) => setCompaction(Number(event.target.value) as CompactionLevel)}>{[0,1,2,3,4].map((n) => <option key={n} value={n}>{n} {n === 2 ? "(default)" : ""}</option>)}</select></label>
                  </div>
                </div>
                <div className="settings-group">
                  <span className="settings-caption">Fine spacing · Interactive</span>
                  <NumberSetting label="Device ↔ device gap" value={nodeNode} onChange={setNodeNode} step={5} hint="ELK node spacing · default 50" />
                  <NumberSetting label="Layer ↔ layer gap" value={betweenLayers} onChange={setBetweenLayers} step={1} hint="Spacing between layout layers · default 50" />
                  <NumberSetting label="Wire ↔ wire gap" value={edgeEdge} onChange={setEdgeEdge} step={2} hint="Separates parallel wires · default 50" />
                  <NumberSetting label="Wire ↔ device gap" value={edgeNode} onChange={setEdgeNode} step={2} hint="Clearance around symbols · default 50" />
                  <CheckSetting label="Prefer straight edges" checked={favorStraightEdges} onChange={setFavorStraightEdges} />
                  <div className="setting-choice">
                    <span>Drag re-route <small>(Shift forces full)</small></span>
                    <div className="segmented-control">
                      <button className={dragMode === "surgical" ? "selected" : ""} onClick={() => setDragMode("surgical")}>Surgical</button>
                      <button className={dragMode === "full" ? "selected" : ""} onClick={() => setDragMode("full")}>Full</button>
                    </div>
                  </div>
                </div>
                <div className="settings-group settings-toggles text-settings">
                  <span className="settings-caption">Text size</span>
                  <RangeSetting label="Device labels" value={labelFontSize} onChange={setLabelFontSize} />
                  <RangeSetting label="Parameter values" value={valueFontSize} onChange={setValueFontSize} />
                </div>
                <div className="settings-group settings-toggles">
                  <span className="settings-caption">Display</span>
                  <CheckSetting label="Show I/O pins" checked={showIoPins} onChange={setShowIoPins} />
                  <CheckSetting label="Show hierarchy blocks" checked={showHierarchy} onChange={(value) => {
                    setShowHierarchy(value);
                    if (result) void generate(source, value);
                  }} />
                  <CheckSetting
                    label="Show matching MOS bulk pins"
                    checked={showMosBulk}
                    onChange={value => {
                      setShowMosBulk(value);
                      setExportError("");
                    }}
                  />
                  <CheckSetting
                    label="Show operating regions"
                    checked={showOperatingRegions}
                    onChange={setShowOperatingRegions}
                  />
                  <CheckSetting
                    label="Color by operating region"
                    checked={colorByOperatingRegion}
                    onChange={setColorByOperatingRegion}
                  />
                  {showOperatingRegions && (
                    <CheckSetting
                      label="Include region badges in SVG/PNG export"
                      checked={includeRegionsInExport}
                      onChange={setIncludeRegionsInExport}
                    />
                  )}
                </div>
                 <p className="settings-note">Analog placement versions apply to top-to-bottom layouts using Automatic or Analog. Unsupported circuits may fall back to Legacy or ELK. Analog rails affect supplies only. Continuous keeps one wired tree per supply; distributed groups nearby taps. Wire spacing and compaction apply to ELK. Operating regions are shown from fresh host-supplied operating-point points; standalone NetlistDraw has no simulation source and shows a no-data notice.</p>
              </section>
              </div>,
              document.body,
            )}
      <section className="workspace">
        {!collapsed && <>
          <aside style={{ width }}>
            <div className="editor-title">
              <strong>Netlist</strong>
              <span>{dirty ? "Modified" : result?.format.toUpperCase()}</span>
              <button title="Collapse editor" aria-label="Collapse editor" onClick={() => setCollapsed(true)}>
                <svg viewBox="0 0 20 20" aria-hidden><path d="M2 3h16v14H2zM7 3v14m7-10-3 3 3 3"/></svg>
              </button>
            </div>
            <NetlistEditor source={source} index={index} selection={selection} preview={hover ? [hover] : preview}
              onChange={text => { setSource(text); setExample("custom"); }}
              onSelect={setSelection} onPreview={setPreview} />
            {structures && <div ref={setLegendHost} className="legend" aria-label="Recognized structures" />}
          </aside>
          <div className="divider" role="separator" aria-label="Editor width" aria-orientation="vertical" tabIndex={0}
            onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerMove={e => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(Math.max(210, Math.min(innerWidth * .65, e.clientX)));
            }}
            onKeyDown={e => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                setWidth(Math.max(210, Math.min(innerWidth * .65, width + (e.key === "ArrowLeft" ? -20 : 20))));
              }
            }} />
        </>}
        {collapsed && <button className="expand" onClick={() => setCollapsed(false)} aria-label="Expand editor">Netlist ›</button>}
        <section className="canvas-area">
          {!result ? <div className="empty-state">{busy ? "Generating…" : "No drawing"}</div> : (
                canvasCircuit && <InteractiveAnalogSchematic
                   key={`${scopeKey}:${activeCellId ?? "top"}:${exampleRequest}`}
                   arrangeOnLoad={drawingExample}
                  renderExportTools={actions => exportHost && createPortal(<>
                    <select aria-label="Export format" value={format} onChange={event => setFormat(event.target.value as ExportFormat)}>
                      <option value="svg">SVG</option>
                      <option value="svg-light">SVG · white</option>
                      <option value="png">PNG · 2×</option>
                      <option value="analog-canvas">Analog Canvas</option>
                    </select>
                    <button onClick={() => download(actions)} disabled={!actions.ready || busy} title="Download current drawing">
                      Export
                    </button>
                  </>, exportHost)}
                  selectionState={[selection, setSelection]}
                  previewKeys={preview}
                  onNodeHover={setHover}
                  showSemanticOverlay={structures}
                  semanticLegendHost={legendHost}
                  devices={canvasCircuit.devices}
                  namedNets={canvasCircuit.namedNets}
                  theme={theme}
                  labelFontSize={labelFontSize}
                  valueFontSize={valueFontSize}
                  scopeKey={`${scopeKey}:${activeCellId ?? "top"}`}
                  vdd={canvasCircuit.power.vdd}
                  gnd={canvasCircuit.power.gnd}
                  layoutStrategy={strategy}
                  engine={engine}
                   rails={rails}
                   {...analogPlacements[analogPlacement]}
                   onDiagnostics={setLayoutDiagnostics}
                  scene={activeCell?.scene ?? result.scene}
                  drawings={drawings}
                  cells={exportCells}
                  showMosBulk={showMosBulk}
                  onShowMosBulkChange={setShowMosBulk}
                  showOperatingRegions={showOperatingRegions}
                  colorByOperatingRegion={colorByOperatingRegion}
                  includeOperatingRegionsInExport={includeRegionsInExport}
                  layoutDirection={direction}
                  compactionLevel={compaction}
                  nodeNode={nodeNode}
                  betweenLayers={betweenLayers}
                  edgeEdge={edgeEdge}
                  edgeNode={edgeNode}
                  favorStraightEdges={favorStraightEdges}
                  dragMode={dragMode}
                  ioNetIds={canvasIoNetIds}
                  blocks={canvasCircuit.blocks}
                  onOpenBlock={(regionId) => {
                    if (result.cells?.some((cell) => cell.id === regionId)) setActiveCellId(regionId);
                  }}
                />
          )}
        </section>
      </section>
      <footer>
        <span role="status">{busy ? "Generating…" : dirty && result ? "Regenerate to sync" : activeCell?.name ?? result?.title ?? "Idle"}</span>
        {activeCell && <button onClick={() => setActiveCellId(null)}>← Top level</button>}
        {canvasCircuit && <span>{count(canvasCircuit.devices.length, "device")} · {count(canvasCircuit.nets.length, "net")} · {count(canvasCircuit.blocks.length, "block")}</span>}
        {result && actualPlacement && <span title="Actual layout used">{actualPlacement}</span>}
        {(error || exportError || warnings.length > 0) && <details className="diagnostics" open={!!(error || exportError)}>
          <summary>{error ? "Generation error" : exportError ? "Export incomplete" : count(warnings.length, "warning")}</summary>
          <div>{error || exportError}{warnings.map((d, i) => <p key={i}>{d.line && `L${d.line} · `}{d.message}</p>)}</div>
        </details>}
        {result && <button onClick={() => { setResult(null); setActiveCellId(null); }}>Clear view</button>}
        <nav>
          <a href={`${import.meta.env.BASE_URL}benchmark/`}>Gallery benchmark</a>
          <a href="https://github.com/flxkrlv/NetlistDraw" target="_blank" rel="noreferrer">GitHub</a>
          <a href="https://github.com/flxkrlv/mmo-chip-a" target="_blank" rel="noreferrer">mmo-chip-a</a>
        </nav>
      </footer>
    </main>
  );
}

function count(n: number, label: string) {
  return `${n} ${label}${n === 1 ? "" : "s"}`;
}

function hash(value: string): string {
  let result = 2166136261;
  for (let i = 0; i < value.length; i++) result = Math.imul(result ^ value.charCodeAt(i), 16777619);
  return (result >>> 0).toString(36);
}

function safeName(value: string): string {
  return value.trim().replace(/[^a-z0-9._-]+/gi, "-").replace(/^-|-$/g, "") || "schematic";
}

function usePersistentState<T>(key: string, initialValue: T) {
  const state = useState<T>(() => {
    try {
      const stored = localStorage.getItem(`netlistdraw:${key}`);
      return stored === null ? initialValue : (JSON.parse(stored) as T);
    } catch {
      return initialValue;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(`netlistdraw:${key}`, JSON.stringify(state[0]));
    } catch {
      // Private browsing or a full storage quota should not block the UI.
    }
  }, [key, state[0]]);
  return state;
}

function NumberSetting({
  label,
  value,
  onChange,
  step,
  hint,
}: {
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  step: number;
  hint: string;
}) {
  return (
    <label className="number-setting">
      <span>{label}</span>
      <input
        type="number"
        min={0}
        step={step}
        value={value ?? ""}
        placeholder="50"
        onChange={(event) => {
          if (event.target.value === "") onChange(50);
          else {
            const parsed = Number(event.target.value);
            if (Number.isFinite(parsed) && parsed >= 0) onChange(parsed);
          }
        }}
      />
      <small>{hint}</small>
    </label>
  );
}

function RangeSetting({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="range-setting">
      <span>{label}</span>
      <input type="range" min={6} max={24} step={1} value={value} onChange={(event) => onChange(Number(event.target.value))} />
      <output>{value}px</output>
    </label>
  );
}

function CheckSetting({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="check-setting">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
    </label>
  );
}
