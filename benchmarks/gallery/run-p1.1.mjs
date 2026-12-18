#!/usr/bin/env node
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { inspectDrawing } from "../../scripts/inspect-drawing.mjs";
import { openMeasurementBrowser } from "./svg-metrics.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DATASET = join(ROOT, "benchmarks/gallery/dataset");
const BASELINE = join(ROOT, "benchmarks/gallery/report");
const REPORT = join(BASELINE, "p1.1");
const CORE = join(ROOT, "packages/core/dist/index.js");
const AC_VERSION = "0.17.170";
const AC_BUNDLE_SHA256 =
  "09eaf55eff93f9099bc14a14ac2cbe2bdacd92ef60420bc881668593153beb2c";
const DEFAULT_BUNDLE = join(
  process.env.LOCALAPPDATA ?? "",
  "Temp/opencode/ac-bench-tools/ac-headless/analog-canvas-headless.mjs",
);
const IMAGE_WIDTH = 1040;
const IMAGE_HEIGHT = 760;
const PNG_DENSITY = 144;
const PARAMETER_RELATIVE_TOLERANCE = 1e-8;
const LAYOUT_OPTIONS = Object.freeze({ engine: "auto", rails: "auto" });

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/gu, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

function relativeDifference(a, b) {
  return Math.abs(a - b) / Math.max(1, Math.abs(a), Math.abs(b));
}

function canonicalCircuit(model) {
  const netMembers = new Map();
  for (const net of model.nets) {
    const members = net.terminals.map(
      ({ device, terminal }) => `${device.toLowerCase()}.${terminal.toLowerCase()}`,
    ).sort();
    netMembers.set(net.id, members.join("|"));
  }
  const devices = model.devices.map((device) => ({
    id: (device.instanceName ?? device.id).toLowerCase(),
    kind: device.kind,
    model: (device.modelName ?? "").toLowerCase(),
    terminals: device.terminals.map((terminal) => ({
      name: terminal.name.toLowerCase(),
      net: netMembers.get(terminal.netId) ?? `unresolved:${terminal.netId}`,
    })),
    geometry: device.geometry ?? {},
  })).sort((a, b) => a.id.localeCompare(b.id));
  const ports = model.ports.map((port) => ({
    name: port.name,
    direction: port.direction ?? "inout",
    net: netMembers.get(port.netId) ?? `unresolved:${port.netId}`,
  }));
  return { devices, ports, nets: [...netMembers.values()].sort() };
}

function compareCircuits(sourceText, resultText, nd) {
  const source = nd.loadCircuit(sourceText, { format: "spectre" });
  const result = nd.loadCircuit(resultText, { format: "spectre" });
  const sourceCanonical = canonicalCircuit(source);
  const resultCanonical = canonicalCircuit(result);
  const failures = [];

  const sourceById = new Map(sourceCanonical.devices.map((item) => [item.id, item]));
  const resultById = new Map(resultCanonical.devices.map((item) => [item.id, item]));
  for (const id of new Set([...sourceById.keys(), ...resultById.keys()])) {
    const expected = sourceById.get(id);
    const actual = resultById.get(id);
    if (!expected || !actual) {
      failures.push(`device ${id} ${expected ? "missing" : "added"}`);
      continue;
    }
    if (expected.kind !== actual.kind)
      failures.push(`device ${id} family ${expected.kind} → ${actual.kind}`);
    if (expected.model !== actual.model)
      failures.push(`device ${id} model ${expected.model || "(none)"} → ${actual.model || "(none)"}`);
    if (JSON.stringify(expected.terminals) !== JSON.stringify(actual.terminals))
      failures.push(`device ${id} terminal connectivity changed`);
    const fields = new Set([
      ...Object.keys(expected.geometry),
      ...Object.keys(actual.geometry),
    ]);
    for (const field of fields) {
      const a = expected.geometry[field];
      const b = actual.geometry[field];
      if (typeof a === "number" && typeof b === "number") {
        if (relativeDifference(a, b) > PARAMETER_RELATIVE_TOLERANCE)
          failures.push(`device ${id} parameter ${field}: ${a} → ${b}`);
      } else if (JSON.stringify(a) !== JSON.stringify(b)) {
        failures.push(`device ${id} parameter ${field}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
      }
    }
  }
  if (JSON.stringify(sourceCanonical.ports) !== JSON.stringify(resultCanonical.ports))
    failures.push("formal port names, order, direction, or connectivity changed");
  if (JSON.stringify(sourceCanonical.nets) !== JSON.stringify(resultCanonical.nets))
    failures.push("electrical net membership changed");
  const parseFindings = [...source.diagnostics, ...result.diagnostics]
    .filter((item) =>
      item.severity === "error" ||
      item.code.startsWith("parse/unsupported") ||
      item.code.startsWith("parse/unknown-subckt") ||
      item.code === "parse/unknown-line",
    )
    .map((item) => `${item.code}: ${item.message}`);
  failures.push(...parseFindings);
  return {
    status: failures.length ? "fail" : "pass",
    toleranceRelative: PARAMETER_RELATIVE_TOLERANCE,
    sourceDevices: sourceCanonical.devices.length,
    resultDevices: resultCanonical.devices.length,
    sourceNets: sourceCanonical.nets.length,
    resultNets: resultCanonical.nets.length,
    sourcePorts: sourceCanonical.ports.length,
    resultPorts: resultCanonical.ports.length,
    failures,
  };
}

function labelSvg(title, method) {
  const safeTitle = escapeHtml(title);
  const safeMethod = escapeHtml(method);
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${IMAGE_WIDTH}" height="56">` +
      `<rect width="100%" height="100%" fill="#fff"/>` +
      `<text x="20" y="23" font-family="Arial,sans-serif" font-size="16" font-weight="700" fill="#222">${safeTitle}</text>` +
      `<text x="20" y="45" font-family="Arial,sans-serif" font-size="13" fill="#555">${safeMethod}</text>` +
      `</svg>`,
  );
}

async function writeComparison(drawings, title, outputPath) {
  const panelWidth = IMAGE_WIDTH;
  const panelHeight = IMAGE_HEIGHT - 56;
  const renderPanel = async (svg, method) => {
    const image = await sharp(Buffer.from(svg), { density: PNG_DENSITY })
      .resize(panelWidth, panelHeight, {
        fit: "contain",
        background: "#ffffff",
      })
      .png()
      .toBuffer();
    const header = labelSvg(title, method);
    return sharp({
      create: {
        width: panelWidth,
        height: IMAGE_HEIGHT,
        channels: 4,
        background: "#ffffff",
      },
    })
      .composite([
        { input: header, top: 0, left: 0 },
        { input: image, top: 56, left: 0 },
      ])
      .png()
      .toBuffer();
  };
  const panels = await Promise.all(drawings.map(([svg, name]) => renderPanel(svg, name)));
  const gutter = 4;
  await sharp({
    create: {
      width: (panelWidth + gutter) * panels.length - gutter,
      height: IMAGE_HEIGHT,
      channels: 4,
      background: "#d8dce2",
    },
  })
    .composite(panels.map((input, i) => ({ input, top: 0, left: i * (panelWidth + gutter) })))
    .png()
    .toFile(outputPath);
}

const topDocument = project => project.documents.find(item => item.id === project.topDocumentId);
const methods = ["original", "baseline", "p1_1"];
const metricLabels = {
  crossings: "Visible wire crossings", visibleLength: "Visible wire length (SVG units)",
  componentOverlaps: "Component box overlaps", labelOverlaps: "Label–label or label–component overlaps",
  labelsTouchingWires: "Labels intersecting wires", explicitBulk: "MOS devices with an explicit bulk route",
};

function htmlReport(results, snapshot) {
  const successful = results.filter((item) => item.validation.status === "pass");
  const sum = (method, key) => results.reduce((total, item) => total + item.rendered[method][key], 0);
  const row = (label, values) => `<tr><th scope="row">${label}</th>${values.map(value => `<td>${value ?? "—"}</td>`).join("")}</tr>`;
  const table = rows => `<table><thead><tr><th>Measurement</th><th>Gallery Original</th><th>NetlistDraw Baseline</th><th>NetlistDraw P1.1</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
  const totals = table(Object.entries(metricLabels).map(([key, label]) => row(label,
    methods.map(method => sum(method, key).toFixed(key === "visibleLength" ? 1 : 0)))));
  const cards = results.map((item) => {
    const id = escapeHtml(item.id);
    const baseline = `../circuits/${id}/netlistdraw.svg`;
    const generated = `circuits/${id}/netlistdraw.png`;
    const comparison = `circuits/${id}/comparison.png`;
    const sourceSvg = `circuits/${id}/original.svg`;
    const generatedSvg = `circuits/${id}/netlistdraw.svg`;
    const validation = item.validation;
    const metrics = table([
      row("Electrical equivalence", [item.originalValidation.status, item.baselineValidation.status, validation.status]),
      row("Generation (median, ms)", [null, item.baselineRuntimeMs, item.runtimeMs]),
      ...Object.entries(metricLabels).map(([key, label]) => row(label, methods.map(method => item.rendered[method][key]))),
    ]);
    return `<article class="circuit" id="${id}">
      <header><div><h2>${escapeHtml(item.title)}</h2>
      <p class="meta">${escapeHtml(item.category)} · ${item.componentCount} components · ${item.author ? `by ${escapeHtml(item.author)}` : "author not listed"}</p></div>
      <a class="source" href="${escapeHtml(item.sourceUrl)}" rel="noreferrer">Gallery source ↗</a></header>
      <a class="comparison" href="${comparison}" target="_blank" rel="noreferrer"><img loading="lazy" src="${comparison}" alt="${escapeHtml(item.title)} — Gallery Original, NetlistDraw Baseline and P1.1"></a>
      <details><summary>Full-resolution files and measurements</summary>
        <p><a href="${sourceSvg}">Original SVG</a> · <a href="${baseline}">Baseline SVG</a> · <a href="${generatedSvg}">P1.1 SVG</a> · <a href="${generated}">P1.1 PNG</a> · <a href="circuits/${id}/netlistdraw.icproj.json">P1.1 Project</a> · <a href="circuits/${id}/netlistdraw.scs">P1.1 Spectre</a></p>
        ${metrics}
        <p>P1.1 layout: ${item.netlistdraw.layoutEngine}. Source revision: <code>${escapeHtml(item.revisionId)}</code>.</p>
        ${validation.failures.length ? `<p class="fail">${escapeHtml(validation.failures.join("; "))}</p>` : ""}
        ${item.warnings.length ? `<p class="warning"><strong>Warnings:</strong> ${escapeHtml(item.warnings.join("; "))}</p>` : ""}
      </details>
    </article>`;
  }).join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Analog Canvas Gallery — NetlistDraw P1.1</title>
<style>
:root{color-scheme:light;--ink:#17202b;--muted:#596575;--line:#dce2e9;--blue:#1257a6}
*{box-sizing:border-box}body{margin:0;background:#f4f6f9;color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1500px;margin:auto;padding:28px 24px 64px}h1{font-size:clamp(2rem,4vw,3rem);line-height:1.12;margin:.25em 0}
h2{font-size:1.3rem;line-height:1.25;margin:0}.lede{max-width:1000px;color:var(--muted)}
.summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:24px 0}
.stat,.method,.circuit{background:#fff;border:1px solid var(--line);border-radius:12px}
.stat{padding:14px 16px}.stat strong{display:block;font-size:1.45rem}.stat span,.meta{color:var(--muted)}
.method{padding:18px 20px;margin:12px 0}.method h2{margin-bottom:6px}.method p{margin:6px 0}
.circuit{padding:18px;margin:18px 0;box-shadow:0 2px 8px #1320330b}.circuit header{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:12px}
.meta{margin:5px 0 0}.source,a{color:var(--blue)}.source{white-space:nowrap}
.comparison{display:block;background:white}.comparison img{display:block;width:100%;height:auto;border:1px solid var(--line)}
 details{margin-top:12px}summary{cursor:pointer;font-weight:650}dl{display:grid;grid-template-columns:minmax(210px,260px) 1fr;gap:4px 14px}
 table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:.4em;border-bottom:1px solid var(--line)}
dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}.pass{color:#087443}.fail{color:#b42318}.warning{color:#805400}
code{font-size:.9em;overflow-wrap:anywhere}.foot{font-size:.9rem;color:var(--muted);border-top:1px solid var(--line);margin-top:32px;padding-top:16px}
@media(max-width:700px){main{padding:18px 10px 40px}.circuit{padding:12px}.circuit header{display:block}dl{grid-template-columns:1fr;gap:0}dd{margin-bottom:8px}}
</style></head>
<body><main>
<p>Reproducible benchmark · Analog Canvas ${AC_VERSION} · NetlistDraw ${escapeHtml(snapshot.netlistdraw.version)}</p>
<h1>Analog Canvas Gallery — NetlistDraw P1.1</h1>
<p class="lede">Readability comparison on the same ${results.length} frozen CC0 transistor-level analog designs. NetlistDraw Baseline and P1.1 use identical Abstract Spectre input, with no coordinates, manual edits or refinement. <a href="../index.html">Open the unchanged baseline report</a>.</p>
<section class="summary">
<div class="stat"><strong>${results.length}</strong><span>frozen circuits</span></div>
<div class="stat"><strong>${successful.length}/${results.length}</strong><span>electrical checks passed</span></div>
</section>
<section class="method"><h2>Totals measured on the formal SVGs</h2>${totals}</section>
<section class="method"><h2>Visual observations</h2>
<p>Formal names make the signal and supply boundaries easier to read. MOS bulk membership is retained electrically; a native hidden-pin variant suppresses only an unambiguous standard-rail lead. Body-bias and ambiguous-domain connections remain visible. Independent supply domains can trade long trunks for repeated named markers.</p></section>
<section class="method"><h2>Method and limits</h2>
<p><strong>Netlist input:</strong> Analog Canvas ${AC_VERSION} Abstract Spectre export, frozen by hash. It avoids PDK-specific subcircuit definitions and ASCII numeric values are understood consistently by the current NetlistDraw parser. The source Project is not read by the automatic layout stage.</p>
<p><strong>Rendering:</strong> all panels use the same pinned Analog Canvas renderer with embedded fonts. Baseline images are the frozen artifacts. The panels are fit individually with their original aspect ratios.</p>
<p><strong>Electrical equivalence:</strong> device identity/family, model names, terminal-to-net membership, formal ports, and extracted numeric parameters are compared after NetlistDraw's Analog Canvas export/re-import. Numeric values allow relative error up to ${PARAMETER_RELATIVE_TOLERANCE}. This is a structural check, not a simulator run or proof of model semantics.</p>
<p><strong>Geometry:</strong> proper crossings between different nets, and conductor centerline length after merging same-net collinear spans, are measured in SVG coordinates before panel fitting. Overlaps use rendered text and device bounding boxes; a box hit can count incidental whitespace. Bulk counts are MOS devices with a visible route ending at B in the top document. Fewer visible lines can result from presentation changes even without a routing improvement.</p>
<p><strong>Runtime:</strong> median of five generation runs after warm-up for each implementation, including parsing and layout; excludes Canvas I/O, rendering and validation. Authored drawings have no comparable runtime.</p></section>
<h2>Per-circuit comparisons</h2>
${cards}
<p class="foot">Snapshot prepared ${escapeHtml(snapshot.preparedAt)}. See <a href="results.json">results and toolchain hashes</a> and the <a href="../../dataset/index.json">frozen dataset index</a>.</p>
</main></body></html>`;
}

if (!existsSync(CORE))
  throw new Error("NetlistDraw core build missing. Run `npm run build:core` first.");
const coreHash = hash(readFileSync(CORE));
const nd = await import(pathToFileURL(CORE).href);
if (!process.env.ND_BASELINE_CORE) throw new Error("Set ND_BASELINE_CORE to the baseline dist/index.js.");
const baselineCore = resolve(process.env.ND_BASELINE_CORE);
const baselineHash = hash(readFileSync(baselineCore));
const old = await import(pathToFileURL(baselineCore).href);
const localPackage = readJson(join(ROOT, "packages/core/package.json"));
const bundle = resolve(process.env.AC_HEADLESS_BUNDLE ?? DEFAULT_BUNDLE);
if (!existsSync(bundle))
  throw new Error(
    `Analog Canvas headless bundle not found: ${bundle}; set AC_HEADLESS_BUNDLE`,
  );
const bundleHash = hash(readFileSync(bundle));
if (bundleHash !== AC_BUNDLE_SHA256)
  throw new Error(
    `Analog Canvas bundle hash mismatch: ${bundleHash}; expected ${AC_BUNDLE_SHA256}`,
  );
const ac = await import(pathToFileURL(bundle).href);
const snapshot = readJson(join(DATASET, "index.json"));
const selection = readJson(join(ROOT, "benchmarks/gallery/selection.json"));
const baselineResults = readJson(join(BASELINE, "results.json"));
if (snapshot.analogCanvas?.version !== AC_VERSION)
  throw new Error(`Dataset was prepared with a different Analog Canvas version`);
if (!snapshot.circuits?.length)
  throw new Error("Dataset has no frozen circuits. Run `npm run gallery:prepare`.");
const selectedIds = selection.circuits.map((item) => item.id);
const frozenIds = snapshot.circuits.map((item) => item.id);
if (JSON.stringify(selectedIds) !== JSON.stringify(frozenIds))
  throw new Error(
    "Frozen dataset differs from selection.json. Run `npm run gallery:prepare -- --refresh` to intentionally refresh the snapshot.",
  );
mkdirSync(REPORT, { recursive: true });

const results = [];
const browser = await openMeasurementBrowser();
try {
for (const item of snapshot.circuits) {
  const dir = join(DATASET, "circuits", item.id);
  const meta = readJson(join(dir, "meta.json"));
  const projectText = readFileSync(join(dir, "source.icproj.json"), "utf8");
  const sourceNetlist = readFileSync(join(dir, "source.scs"), "utf8");
  const sourceSvg = readFileSync(join(dir, "original.svg"), "utf8");
  if (
    hash(projectText) !== meta.hashes.projectTextSha256 ||
    hash(sourceNetlist) !== meta.hashes.sourceNetlistSha256 ||
    hash(sourceSvg) !== meta.hashes.originalSvgSha256
  )
    throw new Error(`${item.id}: frozen dataset artifact hash mismatch`);
  const outputDir = join(REPORT, "circuits", item.id);
  mkdirSync(outputDir, { recursive: true });
  const project = ac.parseProject(projectText);
  const options = {
    format: "spectre",
    name: meta.title,
    layout: LAYOUT_OPTIONS,
    cells: true,
  };
  let generated = await nd.generateSchematic(sourceNetlist, options);
  let baseline = await old.generateSchematic(sourceNetlist, options);
  const generatedTimes = [], baselineTimes = [];
  for (let trial = 0; trial < 5; trial++) {
    let start = performance.now();
    baseline = await old.generateSchematic(sourceNetlist, options);
    baselineTimes.push(performance.now() - start);
    start = performance.now();
    generated = await nd.generateSchematic(sourceNetlist, options);
    generatedTimes.push(performance.now() - start);
  }
  const runtimeMs = generatedTimes.sort((a, b) => a - b)[2];
  const baselineRuntimeMs = baselineTimes.sort((a, b) => a - b)[2];
  const warnings = generated.diagnostics
    .filter((diagnostic) => diagnostic.severity === "warning")
    .map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`);
  const generatedProjectResult = nd.exportAnalogCanvas(generated.scene, {
    name: meta.title,
    cells: generated.cells,
  });
  const generatedProject = ac.parseProject(
    JSON.stringify(generatedProjectResult.project),
  );
  const baselineProject = ac.parseProject(JSON.stringify(old.exportAnalogCanvas(baseline.scene, {
    name: meta.title, cells: baseline.cells,
  }).project));
    const baselineSvg = readFileSync(join(BASELINE, "circuits", item.id, "netlistdraw.svg"), "utf8");
  const frozen = baselineResults.results.find(result => result.id === item.id);
  if (hash(baselineSvg) !== frozen.netlistdraw.svgSha256 || hash(await ac.workspaceSvg(baselineProject)) !== frozen.netlistdraw.svgSha256)
    throw new Error(`${item.id}: baseline core did not reproduce the frozen formal SVG`);
  const baselineNetlist = ac.workspaceNetlist(baselineProject, "spectre", "abstract");
  const originalNetlist = ac.workspaceNetlist(project, "spectre", "abstract");
  if (baselineNetlist.status !== "ready" || originalNetlist.status !== "ready")
    throw new Error(`${item.id}: benchmark references must have exportable netlists`);
  const generatedNetlist = ac.workspaceNetlist(
    generatedProject,
    "spectre",
    "abstract",
  );
  const validation = generatedNetlist.status === "ready"
    ? compareCircuits(sourceNetlist, generatedNetlist.text, nd)
    : {
        status: "fail",
        toleranceRelative: PARAMETER_RELATIVE_TOLERANCE,
        sourceDevices: generated.stats.devices,
        resultDevices: null,
        sourceNets: generated.stats.nets,
        resultNets: null,
        sourcePorts: generated.stats.ports,
        resultPorts: null,
        failures: [
          `Generated Project Spectre export blocked: ${generatedNetlist.messages.join("; ")}`,
        ],
      };
  validation.failures.push(...generatedProjectResult.incomplete);
  if (!generated.ok)
    validation.failures.push(
      ...generated.diagnostics
        .filter((diagnostic) => diagnostic.severity === "error")
        .map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`),
    );
  if (generatedProjectResult.incomplete.length)
    validation.status = "fail";

  const generatedSvg = await ac.workspaceSvg(generatedProject);
  const originalPngPath = join(outputDir, "original.png");
  const generatedPngPath = join(outputDir, "netlistdraw.png");
  const originalSvgPath = join(outputDir, "original.svg");
  const generatedSvgPath = join(outputDir, "netlistdraw.svg");
  const comparisonPath = join(outputDir, "comparison.png");
  writeFileSync(originalSvgPath, sourceSvg);
  writeFileSync(generatedSvgPath, generatedSvg);
  writeFileSync(join(outputDir, "netlistdraw.icproj.json"), `${JSON.stringify(generatedProjectResult.project)}\n`);
  writeFileSync(join(outputDir, "netlistdraw.scs"), generatedNetlist.text ?? "");
  await sharp(Buffer.from(sourceSvg), { density: PNG_DENSITY })
    .png()
    .toFile(originalPngPath);
  await sharp(Buffer.from(generatedSvg), { density: PNG_DENSITY })
    .png()
    .toFile(generatedPngPath);
  await writeComparison([
    [sourceSvg, "Gallery Original"],
    [baselineSvg, "NetlistDraw Baseline"],
    [generatedSvg, "NetlistDraw P1.1"],
  ], meta.title, comparisonPath);

  const inspected = inspectDrawing(generated.scene, nd);
  const generatedMetrics = {
    crossings: inspected.crossings,
    bends: inspected.bends,
    length: inspected.length,
    contacts: inspected.contacts,
    overlaps: inspected.overlaps,
    intrusions: inspected.intrusions,
    alignedAnalogMotifs: inspected.aligned,
    recognizedAnalogMotifs: inspected.motifs,
    errors: inspected.errors,
  };
  const result = {
    id: item.id,
    title: meta.title,
    author: meta.author,
    category: item.category,
    sourceUrl: meta.sourceUrl,
    revisionId: meta.revisionId,
    componentCount: meta.componentCount,
    runtimeMs: Number(runtimeMs.toFixed(3)),
    baselineRuntimeMs: Number(baselineRuntimeMs.toFixed(3)),
    validation,
    baselineValidation: compareCircuits(sourceNetlist, baselineNetlist.text, nd),
    originalValidation: compareCircuits(sourceNetlist, originalNetlist.text, nd),
    rendered: {
      original: await browser.measure(sourceSvg, topDocument(project)),
      baseline: await browser.measure(baselineSvg, topDocument(baselineProject)),
      p1_1: await browser.measure(generatedSvg, topDocument(generatedProject)),
    },
    warnings: [
      ...warnings,
      ...generatedProjectResult.warnings,
      ...generatedNetlist.warnings,
    ],
    original: {
      svgSha256: hash(sourceSvg),
      png: basename(originalPngPath),
    },
    netlistdraw: {
      deviceCount: generated.stats.devices,
      netCount: generated.stats.nets,
      portCount: generated.stats.ports,
      layoutEngine: generated.layout.engine,
      layoutStrategy: generated.layout.applied?.strategy ?? null,
      metrics: generatedMetrics,
      svgSha256: hash(generatedSvg),
      png: basename(generatedPngPath),
    },
    artifacts: {
      originalSvg: basename(originalSvgPath),
      netlistdrawSvg: basename(generatedSvgPath),
      comparisonPng: basename(comparisonPath),
    },
  };
  results.push(result);
  writeFileSync(
    join(outputDir, "metrics.json"),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  console.log(
    `${item.id}  ${validation.status.toUpperCase()}  ${runtimeMs.toFixed(1)} ms  ` +
      `${generatedMetrics.crossings} crossings / ${generatedMetrics.overlaps} overlaps`,
  );
}
} finally {
  await browser.close();
}

const resultFile = {
  schemaVersion: 2,
  generatedAt: new Date().toISOString(),
  toolchain: {
    analogCanvasVersion: AC_VERSION,
    analogCanvasHeadlessBundleSha256: bundleHash,
    netlistdrawVersion: localPackage.version,
    netlistdrawBaselineCommit: snapshot.netlistdraw?.gitCommit ?? null,
    netlistdrawBaselineCoreSha256: baselineHash,
    netlistdrawCoreSha256: coreHash,
    netlistdrawLayoutOptions: LAYOUT_OPTIONS,
    nodeVersion: process.version,
    chromiumVersion: browser.version,
    pngDensityDpi: PNG_DENSITY,
    parameterRelativeTolerance: PARAMETER_RELATIVE_TOLERANCE,
  },
  datasetIndexSha256: hash(readFileSync(join(DATASET, "index.json"))),
  results,
};
writeFileSync(
  join(REPORT, "results.json"),
  `${JSON.stringify(resultFile, null, 2)}\n`,
);
writeFileSync(
  join(REPORT, "index.html"),
  htmlReport(
    results,
    {
      ...snapshot,
      netlistdraw: { version: localPackage.version },
    },
  ).replace(/[ \t]+$/gmu, ""),
);
const passed = results.filter((result) => result.validation.status === "pass").length;
console.log(`\nReport: ${join(REPORT, "index.html")}`);
console.log(`Electrical checks: ${passed}/${results.length} passed`);
if (results.some(result => [result.validation, result.originalValidation, result.baselineValidation]
  .some(check => check.status !== "pass"))) process.exitCode = 1;
