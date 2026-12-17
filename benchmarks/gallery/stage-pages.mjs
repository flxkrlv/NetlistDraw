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
cpSync(REPORT, DESTINATION, { recursive: true, force: true });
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

const reportHtml = readFileSync(join(DESTINATION, "index.html"), "utf8");
if (!reportHtml.includes('href="../dataset/index.json"'))
  throw new Error("Benchmark report dataset link was not found");
writeFileSync(
  join(DESTINATION, "index.html"),
  reportHtml.replace(
    'href="../dataset/index.json"',
    'href="dataset/index.json"',
  ),
);
console.log(
  `Staged benchmark page with ${reportIds.length} circuits at ${DESTINATION}`,
);
