import { useMemo, useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  exportAnalogCanvas,
  generateSchematic,
  renderSchematicSvg,
  type GenerateResult,
  type LayoutDirection,
  type LayoutStrategy,
  type SchematicScene,
  type CompactionLevel,
} from "netlistdraw";
import { InteractiveAnalogSchematic } from "./components/InteractiveSchematic";

const STARTER = `* CMOS inverter
.subckt cmos_inverter in out
.param wn=2u wp=4u lch=0.18u
VDD vdd 0 1.8
VIN in 0 0
MP out in vdd vdd pch w={wp} l={lch}
MN out in 0 0 nch w={wn} l={lch}
CL out 0 10f
.ends cmos_inverter
`;

import amsBandgap06 from "../../../examples/amschem/AMSchem-Bandgap-06.scs?raw";
import amsBandgap14 from "../../../examples/amschem/AMSchem-Bandgap-14.scs?raw";
import amsBandgap15 from "../../../examples/amschem/AMSchem-Bandgap-15.scs?raw";
import amsComparatorEasy03 from "../../../examples/amschem/AMSchem-Comparator-easy-03.scs?raw";
import amsComparatorMedium01 from "../../../examples/amschem/AMSchem-Comparator-medium-01.scs?raw";
import amsDidoMedium02 from "../../../examples/amschem/AMSchem-DIDO-medium-02.scs?raw";
import amsDisoEasy01 from "../../../examples/amschem/AMSchem-DISO-easy-01.scs?raw";
import amsLdoMedium02 from "../../../examples/amschem/AMSchem-LDO-medium-02.scs?raw";
import amsSiso01 from "../../../examples/amschem/AMSchem-SISO-01.scs?raw";
import diffPair from "../../../examples/diff-pair.sp?raw";
import hierarchicalInverter from "../../../examples/hierarchical-inverter.sp?raw";
import ota from "../../../examples/bipolar-ota.sp?raw";
import cascode from "../../../examples/cascode-mirror.sp?raw";
import rcLadder from "../../../examples/rc-ladder.sp?raw";
import opamp from "../../../examples/opamp-2stage.sp?raw";
import bandgap from "../../../examples/bandgap.sp?raw";
import commonSource from "../../../examples/common-source.sp?raw";
import regulator from "../../../examples/ldo.sp?raw";
import lm2937 from "../../../examples/lm2937-bandgap.cir?raw";

const EXAMPLES: Record<string, string> = {
  "CMOS inverter": STARTER,
  "Current mirror": `* NMOS current mirror
.subckt current_mirror d1 out
VDD vdd 0 1.8
IREF vdd d1 10u
M1 d1 d1 0 nch w=2u l=0.18u
M2 out d1 0 nch w=2u l=0.18u
RLOAD vdd out 10k
.ends current_mirror
`,
  "Differential pair": diffPair,
  "Hierarchical inverter": hierarchicalInverter,
  "Bipolar OTA": ota,
  "Cascoded mirror": cascode,
  "Two-section RC filter": rcLadder,
  "Two-stage op amp": opamp,
  "Common source": commonSource,
  "Bandgap": bandgap,
  "LDO": regulator,
  "LM2937 hierarchy": lm2937,
  "AMSchem · Bandgap (06)": amsBandgap06,
  "AMSchem · Bandgap (14)": amsBandgap14,
  "AMSchem · Bandgap (15)": amsBandgap15,
  "AMSchem · Comparator (easy 03)": amsComparatorEasy03,
  "AMSchem · Comparator (medium 01)": amsComparatorMedium01,
  "AMSchem · Differential input (medium 02)": amsDidoMedium02,
  "AMSchem · Differential output (easy 01)": amsDisoEasy01,
  "AMSchem · LDO (medium 02)": amsLdoMedium02,
  "AMSchem · Single input/output (01)": amsSiso01,
};

type ExportFormat = "svg" | "analog-canvas";
type Theme = "light" | "dark";

export function App() {
  const [source, setSource] = useState(STARTER);
  const [example, setExample] = useState("CMOS inverter");
  const [strategy, setStrategy] = usePersistentState<LayoutStrategy>("strategy", "BRANDES_KOEPF");
  const [engine, setEngine] = usePersistentState<"auto" | "semantic" | "elk">("engine", "auto");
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
  const [labelFontSize, setLabelFontSize] = usePersistentState("label-font-size", 10);
  const [valueFontSize, setValueFontSize] = usePersistentState("value-font-size", 9);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeCellId, setActiveCellId] = useState<string | null>(null);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [exportError, setExportError] = useState("");
  const [format, setFormat] = useState<ExportFormat>("svg");
  const [theme, setTheme] = usePersistentState<Theme>("theme", "dark");

  const [scopeKey, setScopeKey] = useState("");
  const activeCell = activeCellId ? result?.cells?.find((cell) => cell.id === activeCellId) : undefined;
  const canvasCircuit = activeCell?.scene.circuit ?? result?.circuit;
  const generatedLayout = activeCell?.scene.layout ?? result?.layout;
  const appliedEngine = generatedLayout?.usedFallback ? "Grid fallback"
    : generatedLayout?.engine === "semantic" ? "Semantic layout"
    : generatedLayout?.engine === "elk" ? "ELK" : undefined;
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

  async function generate(sourceText = source, showHierarchyOverride = showHierarchy) {
    setBusy(true);
    setError("");
    setExportError("");
    try {
      const generated = await generateSchematic(sourceText, {
        flatten: !showHierarchyOverride,
        layout: {
          engine, rails,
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
      setResult(generated);
      setScopeKey(`netlist-v2:${hash(sourceText)}`);
      setActiveCellId(null);
      if (!generated.ok) setError(generated.diagnostics.filter((d) => d.severity === "error").map((d) => d.message).join("\n"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setResult(null);
    } finally {
      setBusy(false);
    }
  }

  function download() {
    if (!result) return;
    setExportError("");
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
        setExportError(incomplete.join("\n"));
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
    <main className={`app-shell theme-${theme}`}>
      <header className="topbar">
        <div className="brand"><span className="brand-mark">N</span><div><strong>NetlistDraw</strong><small>Automatic schematic generation from SPICE · <a href={`${import.meta.env.BASE_URL}benchmark/`}>Gallery benchmark</a> · <a href="https://github.com/flxkrlv/NetlistDraw" target="_blank" rel="noreferrer">GitHub</a> · <a href="https://github.com/flxkrlv/mmo-chip-a" target="_blank" rel="noreferrer">mmo-chip-a</a></small></div></div>
        <div className="top-actions">
          <button className="button" onClick={() => setTheme((current) => current === "light" ? "dark" : "light")} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}>{theme === "light" ? "Dark theme" : "Light theme"}</button>
          <label className="select-wrap"><span>Export</span><select value={format} onChange={(event) => setFormat(event.target.value as ExportFormat)}><option value="svg">SVG</option><option value="analog-canvas">Analog Canvas project</option></select></label>
          <button className="button primary" onClick={() => void generate()} disabled={busy}>{busy ? "Generating…" : "Generate schematic"}</button>
          <button className="button" onClick={download} disabled={!result}>Download</button>
        </div>
      </header>

      <section className="workspace">
        <aside className="sidebar">
          <section className="panel editor-panel">
            <div className="panel-heading"><div><h2>Netlist</h2><p>SPICE, CDL or Spectre</p></div><select aria-label="Example netlist" value={example} onChange={(event) => {
              const name = event.target.value;
              setExample(name);
              const preset = EXAMPLES[name];
              if (preset !== undefined) {
                setSource(preset);
                void generate(preset);
              }
            }}><option value="custom">Custom</option>{Object.keys(EXAMPLES).map((name) => <option key={name}>{name}</option>)}</select></div>
            <textarea spellCheck={false} aria-label="Netlist source" value={source} onChange={(event) => { setSource(event.target.value); setExample("custom"); }} />
          </section>

          <section className="panel settings">
            <div className="panel-heading">
               <div><h2>Layout</h2><p>{engine === "auto" && appliedEngine ? `Auto · ${appliedEngine}`
                 : engine === "elk" ? "ELK placement" : engine === "semantic" ? "Analog placement" : "Automatic placement"}</p></div>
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
            </div>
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
                    onChange={setShowMosBulk}
                  />
                </div>
                <p className="settings-note">Analog rails affect supplies only. Continuous keeps one wired tree per supply; distributed groups nearby taps. Wire spacing and compaction apply to ELK.</p>
              </section>
              </div>,
              document.body,
            )}
            {result && <div className="stats"><span><b>{result.stats.devices}</b> devices</span><span><b>{result.stats.nets}</b> nets</span><span><b>{result.stats.blocks}</b> blocks</span></div>}
          </section>

           {(error || exportError || result?.diagnostics.some((d) => d.severity === "warning")) && <section className={`diagnostics ${error || exportError ? "has-error" : ""}`}><h2>{error ? "Could not generate" : exportError ? "Analog Canvas export incomplete" : "Diagnostics"}</h2>{(error || exportError) && <pre>{error || exportError}</pre>}{result?.diagnostics.filter((d) => d.severity === "warning" || d.severity === "error").map((d, index) => <p key={`${d.code}-${index}`}><b>{d.code}</b> {d.message}</p>)}</section>}
        </aside>

        <section className="canvas-area">
          {!result ? <div className="empty-state"><div className="empty-icon">⌁</div><h1>Your schematic starts here</h1><p>Enter a netlist and generate an interactive schematic.</p><button className="button primary" onClick={() => void generate()} disabled={busy}>{busy ? "Generating…" : "Generate schematic"}</button></div> : (
            <div className="canvas-frame">
              <div className="canvas-title">
                <div className="canvas-breadcrumb">
                  {activeCellId && <button className="button small back-button" onClick={() => setActiveCellId(null)} title="Return to top-level schematic">← Top level</button>}
                  <div><strong>{activeCellId ? result.cells?.find((cell) => cell.id === activeCellId)?.name ?? result.title : result.title}</strong><span>{activeCellId ? "Hierarchy cell" : `${result.format.toUpperCase()} · ${result.stats.devices} devices · ${result.stats.nets} nets`}</span></div>
                </div>
                <button className="button small" onClick={() => { setResult(null); setActiveCellId(null); }}>Clear view</button>
              </div>
              <div className="canvas-content">
                {canvasCircuit && <InteractiveAnalogSchematic
                  key={`${scopeKey}:${activeCellId ?? "top"}`}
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
                  scene={activeCell?.scene ?? result.scene}
                  drawings={drawings}
                  cells={exportCells}
                  showMosBulk={showMosBulk}
                  onShowMosBulkChange={setShowMosBulk}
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
                />}
              </div>
            </div>
          )}
        </section>
      </section>
    </main>
  );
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
