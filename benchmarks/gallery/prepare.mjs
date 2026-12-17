#!/usr/bin/env node
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DATASET = join(ROOT, "benchmarks/gallery/dataset");
const SELECTION = join(ROOT, "benchmarks/gallery/selection.json");
const BASE = "https://analog-canvas.tokenzhang.com";
const AC_VERSION = "0.17.170";
const AC_BUNDLE_SHA256 =
  "09eaf55eff93f9099bc14a14ac2cbe2bdacd92ef60420bc881668593153beb2c";
const DEFAULT_BUNDLE = join(
  process.env.LOCALAPPDATA ?? "",
  "Temp/opencode/ac-bench-tools/ac-headless/analog-canvas-headless.mjs",
);
const refresh = process.argv.includes("--refresh");

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function countElectricalNodes(spectre) {
  const nodes = new Set();
  for (const line of spectre.split(/\r?\n/u)) {
    if (/^\s*(?:simulator|subckt|ends|model|parameters)\b/iu.test(line))
      continue;
    const instance = /^\s*[A-Za-z][A-Za-z0-9_.$<>]*\s*\(([^)]*)\)/u.exec(line);
    if (!instance) continue;
    for (const node of instance[1].split(/[\s,]+/u).filter(Boolean))
      nodes.add(node);
  }
  if (!nodes.size)
    throw new Error("Could not count electrical nodes in Abstract Spectre export");
  return nodes.size;
}

function writeAtomic(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, content);
  renameSync(temp, path);
}

async function getJson(path) {
  let lastError;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const response = await fetch(`${BASE}${path}`, {
        headers: { "user-agent": "NetlistDraw-Gallery-Baseline/1.0" },
        signal: AbortSignal.timeout(90_000),
      });
      if (!response.ok)
        throw new Error(`${path}: HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt < 5)
        await new Promise((done) => setTimeout(done, 1500 * (attempt + 1)));
    }
  }
  throw lastError;
}

const bundle = resolve(process.env.AC_HEADLESS_BUNDLE ?? DEFAULT_BUNDLE);
if (!existsSync(bundle))
  throw new Error(
    `Analog Canvas headless bundle not found: ${bundle}\n` +
      "Set AC_HEADLESS_BUNDLE to the official 0.17.170 release bundle.",
  );
const bundleHash = hash(readFileSync(bundle));
if (bundleHash !== AC_BUNDLE_SHA256)
  throw new Error(
    `Analog Canvas bundle hash mismatch: ${bundleHash}; expected ${AC_BUNDLE_SHA256}`,
  );

const ac = await import(pathToFileURL(bundle).href);
const selection = JSON.parse(readFileSync(SELECTION, "utf8"));
const index = {
  schemaVersion: 1,
  preparedAt: new Date().toISOString(),
  source: BASE,
  analogCanvas: {
    version: AC_VERSION,
    headlessBundleSha256: bundleHash,
  },
  netlistdraw: {
    packageVersion: JSON.parse(
      readFileSync(join(ROOT, "packages/core/package.json"), "utf8"),
    ).version,
    gitCommit: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: ROOT,
      encoding: "utf8",
    }).trim(),
  },
  netlistExport: selection.netlistExport,
  circuits: [],
};

for (const chosen of selection.circuits) {
  const downloaded = await getJson(`/api/gallery/${chosen.id}?download=1`);
  const entry = downloaded.entry;
  const rights = downloaded.rights ?? entry?.rights;
  if (!entry || entry.id !== chosen.id)
    throw new Error(`${chosen.id}: Gallery returned a mismatched entry`);
  if (
    entry.verified !== true ||
    entry.netlistable !== true ||
    entry.aiGenerated === true ||
    rights?.mode !== "open-circuit" ||
    rights?.license !== "CC0-1.0" ||
    rights?.withdrawn === true ||
    !(rights.scope ?? []).includes("drawing") ||
    !downloaded.projectText
  )
    throw new Error(
      `${chosen.id}: active Gallery entry does not meet the locked rights and eligibility criteria`,
    );
  if (entry.componentCount < 5 || entry.componentCount > 15)
    throw new Error(
      `${chosen.id}: component count ${entry.componentCount} is outside 5–15`,
    );

  const project = ac.parseProject(downloaded.projectText);
  const netlist = ac.workspaceNetlist(project, "spectre", "abstract");
  if (netlist.status !== "ready")
    throw new Error(
      `${chosen.id}: Abstract Spectre export blocked: ${netlist.messages.join("; ")}`,
    );
  const originalSvg = await ac.workspaceSvg(project);
  const circuitDir = join(DATASET, "circuits", chosen.id);
  const projectPath = join(circuitDir, "source.icproj.json");
  const netlistPath = join(circuitDir, "source.scs");
  const svgPath = join(circuitDir, "original.svg");
  const metaPath = join(circuitDir, "meta.json");
  const prior = [projectPath, netlistPath, svgPath, metaPath].filter(existsSync);
  if (prior.length && !refresh)
    throw new Error(
      `${chosen.id}: frozen dataset files already exist; refusing to replace them. Use --refresh intentionally.`,
    );

  const projectHash = hash(downloaded.projectText);
  const netlistText = netlist.text.replace(/^\n+/u, "");
  const electricalNodeCount = countElectricalNodes(netlistText);
  const record = {
    id: entry.id,
    title: entry.name,
    author: entry.author,
    category: chosen.category,
    sourceUrl: `${BASE}/g/${entry.id}`,
    apiUrl: `${BASE}/api/gallery/${entry.id}`,
    publicationRevision: entry.publicationRevision,
    revisionId: entry.revisionId,
    schemaVersion: entry.schemaVersion,
    componentCount: entry.componentCount,
    electricalNodeCount,
    verified: entry.verified,
    netlistable: entry.netlistable,
    aiGenerated: entry.aiGenerated ?? false,
    rights,
    simulationCheck: downloaded.simulationCheck
      ? {
          status: downloaded.simulationCheck.status,
          simulator: downloaded.simulationCheck.simulator,
          checkedAt: downloaded.simulationCheck.checkedAt,
        }
      : null,
    exportWarnings: netlist.warnings,
    hashes: {
      projectTextSha256: projectHash,
      sourceNetlistSha256: hash(netlistText),
      originalSvgSha256: hash(originalSvg),
    },
  };
  writeAtomic(projectPath, downloaded.projectText);
  writeAtomic(netlistPath, netlistText);
  writeAtomic(svgPath, originalSvg);
  writeAtomic(metaPath, `${JSON.stringify(record, null, 2)}\n`);
  index.circuits.push({
    id: entry.id,
    title: entry.name,
    author: entry.author,
    category: chosen.category,
    componentCount: entry.componentCount,
    electricalNodeCount,
    revisionId: entry.revisionId,
    projectTextSha256: projectHash,
    sourceNetlistSha256: record.hashes.sourceNetlistSha256,
  });
  console.log(
    `${entry.id}  ${entry.name}  (${entry.componentCount} components)  ${rights.license}`,
  );
}

writeAtomic(
  join(DATASET, "index.json"),
  `${JSON.stringify(index, null, 2)}\n`,
);
console.log(`\nFrozen ${index.circuits.length} circuits in ${DATASET}`);
