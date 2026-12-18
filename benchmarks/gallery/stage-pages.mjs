#!/usr/bin/env node
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE = join(ROOT, "benchmarks/gallery");
const REPORT = join(SOURCE, "report");
const DATASET = join(SOURCE, "dataset");
const DESTINATION = join(ROOT, "apps/web/dist/benchmark");

for (const required of [
  join(REPORT, "index.html"),
  join(REPORT, "results.json"),
  join(DATASET, "index.json"),
]) {
  if (!existsSync(required))
    throw new Error(`Missing benchmark publication input: ${required}`);
}

const datasetIndex = JSON.parse(
  readFileSync(join(DATASET, "index.json"), "utf8"),
);
const reportResults = JSON.parse(
  readFileSync(join(REPORT, "results.json"), "utf8"),
);
const datasetIds = datasetIndex.circuits.map((circuit) => circuit.id).sort();
const reportIds = reportResults.results.map((circuit) => circuit.id).sort();
if (JSON.stringify(datasetIds) !== JSON.stringify(reportIds))
  throw new Error("Benchmark report and dataset circuit selections differ");

mkdirSync(DESTINATION, { recursive: true });
const PUBLISHED_BASELINE = join(DESTINATION, "baseline");
const PUBLISHED_P0 = join(DESTINATION, "p0");
if (!existsSync(join(REPORT, "p0", "index.html")))
  throw new Error("Missing local P0 report; run npm run gallery:p0 first");
cpSync(REPORT, PUBLISHED_BASELINE, {
  recursive: true,
  force: true,
  filter: (source) => source !== join(REPORT, "p0"),
});
cpSync(join(REPORT, "p0"), PUBLISHED_P0, { recursive: true, force: true });
const publishedDataset = join(DESTINATION, "dataset");
mkdirSync(publishedDataset, { recursive: true });
cpSync(join(DATASET, "index.json"), join(publishedDataset, "index.json"));
for (const id of datasetIds) {
  const source = join(DATASET, "circuits", id);
  if (!existsSync(source))
    throw new Error(`Missing selected benchmark source files: ${source}`);
  cpSync(source, join(publishedDataset, "circuits", id), {
    recursive: true,
    force: true,
  });
}

const reportHtml = readFileSync(join(PUBLISHED_BASELINE, "index.html"), "utf8");
if (!reportHtml.includes('href="../dataset/index.json"'))
  throw new Error("Benchmark report dataset link was not found");
writeFileSync(
  join(PUBLISHED_BASELINE, "index.html"),
  reportHtml,
);
const p0Html = readFileSync(join(PUBLISHED_P0, "index.html"), "utf8")
  .replaceAll('href="../index.html"', 'href="../baseline/index.html"')
  .replaceAll('href="../circuits/', 'href="../baseline/circuits/')
  .replaceAll('href="../../dataset/', 'href="../dataset/');
writeFileSync(join(PUBLISHED_P0, "index.html"), p0Html);
writeFileSync(
  join(DESTINATION, "index.html"),
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=p0/"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NetlistDraw Gallery P0 benchmark</title></head><body><p>The updated benchmark is at <a href="p0/">NetlistDraw P0 · Gallery comparison</a>. <a href="baseline/">Open the original baseline report</a>.</p></body></html>\n`,
);
console.log(
  `Staged the P0 Gallery page and unchanged baseline with ${reportIds.length} circuits at ${DESTINATION}`,
);
