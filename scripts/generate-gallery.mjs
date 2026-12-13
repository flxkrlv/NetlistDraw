import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import { inspectDrawing } from "./inspect-drawing.mjs";
import * as api from "../packages/core/dist/index.js";

// Use the SAME inspector with a historical dist, without modifying that checkout.
const [engine = "auto", rails = "auto", core = "packages/core/dist/index.js"] = process.argv.slice(2);
const { generateSchematic, renderSchematicSvg } = await import(pathToFileURL(core));
if (!["auto", "semantic", "elk"].includes(engine) || !["auto", "continuous", "distributed"].includes(rails))
  throw Error("Usage: npm run gallery -- [auto|semantic|elk] [auto|continuous|distributed] [historical dist/index.js]");
const out = `testdata/tmp/${process.argv[4] ? "baseline" : `${engine}-${rails}`}`;
const examples = process.argv[4] ? resolve(dirname(core), "../../../examples") : "examples";
mkdirSync(out, { recursive: true });
const rows = [], tiles = [];
for (const path of readdirSync(examples, { recursive: true }).sort()) {
  if (!/\.(sp|cir|scs|cdl)$/i.test(path)) continue;
  const text = readFileSync(join(examples, path), "utf8");
  const result = await generateSchematic(text, { cells: true, layout: { engine, rails } });
  if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
  for (const { id, scene } of [{ id: "", scene: result.scene }, ...result.cells]) {
    const name = basename(path) + (id ? `-${id}` : "");
    const { svg } = renderSchematicSvg(scene);
    writeFileSync(join(out, `${name}.svg`), svg);
    // Historical BJT symbols had duplicate fill attributes. Keep the SVG
    // verbatim; normalize ONLY the historical raster preview.
    const preview = process.argv[4] ? svg.replace(/ (fill|stroke)="[^"]*"(?=[^>]* \1=")/g, "") : svg;
    const image = sharp(Buffer.from(preview), { density: 144 });
    await image.clone().png().toFile(join(out, `${name}.png`));
    const top = Math.floor(rows.length / 3) * 340, left = (rows.length % 3) * 560;
    tiles.push({ top: top + 24, left, input: await image.resize(550, 310, { fit: "contain", background: "#fff" }).png().toBuffer() },
      { top, left, input: Buffer.from(`<svg width="550" height="24"><text x="8" y="18" fill="#246" font-size="15">${name.replace(/[<>&]/g, "")}</text></svg>`) });
    rows.push({ name, engine: scene.layout.engine ?? "elk", devices: scene.devices.length, ...inspectDrawing(scene, api) });
  }
}
await sharp({ create: { width: 1680, height: 340 * Math.ceil(rows.length / 3), channels: 3, background: "#fff" } })
  .composite(tiles).png().toFile(join(out, "sheet.png"));
const report = rows.map(r => ({ ...r, errors: r.errors.length }));
function totals(name, rows) {
  const sums = { name };
  for (const key of Object.keys(rows[0] ?? {})) {
    if (typeof rows[0][key] === "number") sums[key] = rows.reduce((sum, r) => sum + r[key], 0);
  }
  return sums;
}
console.table([...report, totals("Total", report)]);
writeFileSync(join(out, "metrics.json"), JSON.stringify(rows, null, 2) + "\n");
console.log(`Gallery: ${out}`);
