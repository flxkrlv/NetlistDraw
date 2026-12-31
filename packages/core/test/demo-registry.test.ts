import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { extname } from "node:path";
import { describe, expect, it } from "vitest";
import * as api from "../src/index";

/** Exact published demo labels, in the order shown in apps/web EXAMPLES. */
const EXPECTED_NAMES = [
  "CMOS inverter",
  "Current mirror",
  "Differential pair",
  "Hierarchical inverter",
  "Bipolar OTA",
  "Cascoded mirror",
  "Two-section RC filter",
  "Two-stage op amp",
  "Common source",
  "Bandgap",
  "LDO",
  "LM2937 hierarchy",
  "AMSchem · Bandgap (06)",
  "AMSchem · Bandgap (14)",
  "AMSchem · Bandgap (15)",
  "AMSchem · Comparator (easy 03)",
  "AMSchem · Comparator (medium 01)",
  "AMSchem · Differential input (medium 02)",
  "AMSchem · Differential output (easy 01)",
  "AMSchem · LDO (medium 02)",
  "AMSchem · Single input/output (01)",
];

/** SHA-256 of the exact input bytes for every file-backed demo. */
const EXPECTED_SHA256: Record<string, string> = {
  "differential-pair": "63864e9fb8540f8f880737f52727abd3288c1b14e5cc875ffb3ebcf2c9724ce1",
  "hierarchical-inverter": "5ee07b41f302e3f7949b9abdbebb237004fbef71af2b1e0d1b39021fd7caa2bd",
  "bipolar-ota": "36d885b0dcbbead97ec3f9d17c8e86fb9e7719f2233a150a73f3474ce38b6611",
  "cascoded-mirror": "3b09d7c298b6e61a2a4767b7d29a19c31087f1febd07b4cd583cebe103c77a1a",
  "two-section-rc-filter": "9c7298ec29f780523aefe77d7f78eecd2ea74ba27c600311bdb64f7056905372",
  "two-stage-op-amp": "6b54e2855ba1205d77687455a78ee3be70b5a06643669330ae1ddc465428a056",
  "common-source": "a7c315005b5aa7b3c4813f764ce170f3bb7daf3f7db0bdecae58d1d39ae5d8a9",
  "bandgap": "6e436f5ab902a4456c3678cd5afb77670f09a198df99ca6806af9026420472b7",
  "ldo": "9354703a9221fcbb14435ee09f42d6b4220a15de1b969921b7686300d8ef4821",
  "lm2937-hierarchy": "b1d3929170f6a0577f89a9968c45e157d054c5a21ec9436268138384874ce28d",
  "amschem-bandgap-06": "27ac9a37f99fc304644da9c9e96a87f6d5eded2a787ed72ee979ebd1080ed3da",
  "amschem-bandgap-14": "e7af3995bbf5b2d440a3f6ba2c1c5bc9f1cc0df156760b5aca74701a7380cd32",
  "amschem-bandgap-15": "2c6b2bfadfe65c7fb5a5220611192424a7fa2a4ee626738130009ff3c56ad5a8",
  "amschem-comparator-easy-03": "d62a5ba820122dcb2a69fdffd09ece6520d05798115dc17927a8aa845d4a3974",
  "amschem-comparator-medium-01": "358111b474c7f8bd300ae85bb606a0a42d746f82b26280b4f71beafed6a817df",
  "amschem-dido-medium-02": "248dd4f2c1230a069f831f51001a2ad4834a2d62c146679efe3cb8b97ec11939",
  "amschem-diso-easy-01": "236adbc952e3cfe7d453c7b7a9795fe7bf022b00ed763449276d369b07ebfdcf",
  "amschem-ldo-medium-02": "b460d079882810531839adbb37813706a81071f58c5abc8837e4a037773c28ff",
  "amschem-siso-01": "44aff406222a6b5dd8b92c5302820134a7427365dd44d130f0dfd2eca126439f",
};

const INLINE_SHA256: Record<string, string> = {
  "cmos-inverter": "8865c5cc59a1aef1f7675fadbbe51eb07c1dedae12c34551406bfba00935004a",
  "current-mirror": "efec13721ced04be74a1d7113f582095726a9457883c6c57d55445ddec2668f7",
};

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

describe("shared demo registry", () => {
  it("lists exactly the 21 published demos in menu order", () => {
    expect(api.DEMO_EXAMPLES).toHaveLength(21);
    expect(api.demoDisplayNames()).toEqual(EXPECTED_NAMES);
    expect(api.DEMO_EXAMPLES.map((d) => d.order)).toEqual(
      Array.from({ length: 21 }, (_, i) => i + 1),
    );
    expect(new Set(api.DEMO_EXAMPLES.map((d) => d.id)).size).toBe(21);
    for (const demo of api.DEMO_EXAMPLES) {
      expect(api.demoDefinitionByName(demo.displayName)).toBe(demo);
      expect(api.demoDefinitionById(demo.id)).toBe(demo);
    }
    expect(api.demoDefinitionByName("Custom")).toBeUndefined();
    expect(api.demoDefinitionByName("Unknown")).toBeUndefined();
  });

  it("resolves exact inputs with pinned SHA-256 hashes", () => {
    for (const demo of api.DEMO_EXAMPLES) {
      if (api.isBuiltinDemo(demo)) {
        expect(demo.source).toBe(`builtin:${demo.id}`);
        expect(demo.inlineSource).toBeTypeOf("string");
        expect(sha256(demo.inlineSource!)).toBe(INLINE_SHA256[demo.id]);
      } else {
        expect(demo.inlineSource).toBeUndefined();
        expect(demo.source.startsWith("examples/")).toBe(true);
        expect(existsSync(demo.source)).toBe(true);
        // Pin Git's canonical LF text, including the final newline. Older
        // Windows checkouts can still contain CRLF from before .gitattributes.
        const text = readFileSync(demo.source, "utf8").replace(/\r\n/g, "\n");
        expect(sha256(text)).toBe(EXPECTED_SHA256[demo.id]);
        expect(extname(demo.source).slice(1)).toBe(demo.format === "spectre" ? "scs" : demo.format === "spice" ? (demo.source.endsWith(".cir") ? "cir" : "sp") : "");
      }
    }
  });

  it("reproduces the built-in starter and current mirror text exactly", () => {
    expect(api.STARTER_DEMO_SOURCE).toBe(
      "* CMOS inverter\n" +
        ".subckt cmos_inverter in out\n" +
        ".param wn=2u wp=4u lch=0.18u\n" +
        "VDD vdd 0 1.8\n" +
        "VIN in 0 0\n" +
        "MP out in vdd vdd pch w={wp} l={lch}\n" +
        "MN out in 0 0 nch w={wn} l={lch}\n" +
        "CL out 0 10f\n" +
        ".ends cmos_inverter\n",
    );
    expect(api.demoDefinitionByName("CMOS inverter")?.inlineSource).toBe(api.STARTER_DEMO_SOURCE);
    expect(api.demoDefinitionByName("Current mirror")?.inlineSource).toBe(
      "* NMOS current mirror\n" +
        ".subckt current_mirror d1 out\n" +
        "VDD vdd 0 1.8\n" +
        "IREF vdd d1 10u\n" +
        "M1 d1 d1 0 nch w=2u l=0.18u\n" +
        "M2 out d1 0 nch w=2u l=0.18u\n" +
        "RLOAD vdd out 10k\n" +
        ".ends current_mirror\n",
    );
  });

  it("parses every demo input into a usable circuit model", () => {
    for (const demo of api.DEMO_EXAMPLES) {
      const text = demo.inlineSource ?? readFileSync(demo.source, "utf8");
      const format = api.detectFormat(text);
      if (demo.format === "spectre") expect(format, demo.displayName).toBe("spectre");
      else expect(["spice", "cdl"], demo.displayName).toContain(format);
      const circuit = api.loadCircuit(text);
      expect(circuit.devices.length, demo.displayName).toBeGreaterThan(0);
      expect(circuit.nets.length, demo.displayName).toBeGreaterThan(0);
      expect(circuit.moduleName, demo.displayName).toBeTruthy();
    }
  });

  it("keeps apps/web derived from the shared registry with no second list", () => {
    const app = readFileSync("apps/web/src/App.tsx", "utf8");
    const sources = readFileSync("apps/web/src/demoSources.ts", "utf8");
    expect(app).toContain("DEMO_EXAMPLES");
    expect(app).toContain("DEMO_SOURCES");
    expect(app).toContain("STARTER_DEMO_SOURCE");
    expect(app).not.toMatch(/const\s+EXAMPLES\b/);
    expect(app).not.toContain("?raw");
    expect(app).not.toContain("Current mirror\": `");
    expect(sources).toContain("import.meta.glob");
    expect(sources).toContain("examples/**/*.{sp,scs,cir}");
    for (const demo of api.DEMO_EXAMPLES) {
      expect(app, demo.displayName).not.toContain(JSON.stringify(demo.displayName) + ":");
    }
  });

  it("marks AMSchem provenance and license separately from MIT examples", () => {
    const amschem = api.DEMO_EXAMPLES.filter((d) => d.origin === "amschem");
    expect(amschem).toHaveLength(9);
    for (const demo of amschem) {
      expect(demo.provenance).toContain("AMSchem");
      expect(demo.provenance).toContain("https://www.amschem.com/benchmark");
      expect(demo.license).toContain("not relicensed under MIT");
    }
    const mit = api.DEMO_EXAMPLES.filter((d) => d.origin !== "amschem");
    expect(mit).toHaveLength(12);
    for (const demo of mit) {
      expect(demo.license).toBe("MIT (NetlistDraw)");
    }
  });
});
