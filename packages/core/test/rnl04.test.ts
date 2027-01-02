import { describe, expect, it } from "vitest";
import { buildCircuitModel, buildScene, generateSchematic, layoutCircuit, parseNetlist, type PortsMode, type RnlContent } from "../src";
import { exportRnl04 } from "../src/export/rnl04";
import { orientation } from "../src/export/rnl04/layout";
import { routeNet, type Segment } from "../src/export/rnl04/wires";

const mirror = `* Simple current sink
.subckt sink bias load vss
Mref bias bias vss vss nch w=3u l=1u
Mcopy load bias vss vss nch w=6u l=1u
.ends sink
.end
`;

async function exportText(text: string, content: RnlContent = "layout") {
  const result = await generateSchematic(text, { output: { format: "rnl", rnl: { content } } });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  return result.rnl!;
}

describe("native RNL 0.4", () => {
  it("preserves the title, comments, model, continuation, mixed newlines and final line", async () => {
    const source = "\uFEFF* Title\r\n* note\n.model nch NMOS\r\n.subckt cell p a s\r\n" +
      "M1 p a s s nch w=8u\r\n+ l=1u\r\n.ends cell\r\n.end";
    const text = await exportText(source);
    expect(text).toMatch(/^\uFEFF\* Title\r\n\* @RNL\(type="header"\)/);
    expect(text).not.toContain("@DEVICE");
    expect(text.replace(/^\* @RNL[^\r\n]*\r\n(?:\*   .*\r\n)*\* \}\r\n/gm, "")).toBe(source);
    expect(text.indexOf("@PLACE")).toBeLessThan(text.indexOf(".ends"));
    expect(await exportText(source)).toBe(text);
  });

  it.each([
    ["nch_lvt_test", "nmos"], ["pch_lvt_test", "pmos"],
    ["demo.nfet-fast", "nmos"], ["PFET-test", "pmos"],
    ["nmos_test", "nmos"], ["test_pmos", "pmos"],
  ])("binds a delimited MOS type in %s without a card", async (model, type) => {
    const text = await exportText(`* Switch\nMpass pad en src well ${model}\n.end`);
    expect(text).toContain(`@DEVICE(model="${model}", terminals=["d","g","s","b"], type="${type}")`);
    expect(text).toContain(`#Mpass @SET-SYMBOL $${type.toUpperCase()}`);
  });

  it("detects a bare Spectre device with a qualified model", async () => {
    const text = await exportText("Mpass (pad en src well) nch_lvt_test\n");
    expect(text).toContain("// @RNL");
    expect(text).toContain("#Mpass @SET-SYMBOL $NMOS");
  });

  async function exportResolvedLeaves(source: string, prefix: string) {
    // The circuit builder knows the leaf type but the document retains each X call.
    const document = parseNetlist(source);
    const module = document.modules[0];
    const instances = module.instances.map(i => ({ ...i, prefix }));
    const circuit = buildCircuitModel({ ...document, modules: [{ ...module, instances }] });
    const scene = buildScene({ ...circuit, document }, await layoutCircuit(circuit));
    return exportRnl04(source, scene).text;
  }

  it.each([
    ["M", "d g s b", "nmos", '["d","g","s","b"]'],
    ["Q", "c b e", "pnp", '["c","b","e"]'],
    ["Q", "c b e sub", "npn", '["c","b","e","s"]'],
  ])("binds a resolved X leaf as %s with nodes %s", async (prefix, nodes, type, pins) => {
    const source = `* Resolved leaf\nXprobe ${nodes} ${type}_demo\n.end`;
    const text = await exportResolvedLeaves(source, prefix);
    expect(text).toContain(`@DEVICE(name="X*", model="${type}_demo", terminals=${pins}, type="${type}")`);
    expect(text).toContain(`#Xprobe @SET-SYMBOL $${type.toUpperCase()}`);
  });

  it.each([true, false])("retains the longest BJT binding with the four-node call first: %s", async fourFirst => {
    const calls = ["X4 co bias 0 sub npn_demo", "X3 out drive 0 npn_demo"];
    if (!fourFirst) calls.reverse();
    const text = await exportResolvedLeaves(`* Mixed substrate\n${calls.join("\n")}\n.end`, "Q");
    expect(text?.match(/@DEVICE\(/g)).toHaveLength(1);
    expect(text).toContain('@DEVICE(name="X*", model="npn_demo", terminals=["c","b","e","s"], type="npn")');
  });

  it.each(["jfet_nch", "nch_pnp", "mesfet-pch", "pFet.NPN", "bjt_nmos", "diode_pmos"])(
    "rejects the conflicting device family in %s without a card", async model => {
      const source = `M1 (d g s) ${model}`;
      const result = await generateSchematic(source, { output: { format: "rnl" } });
      expect(result.rnl).toBeUndefined();
      expect(result.diagnostics[0]).toMatchObject({ line: 1, message: expect.stringContaining("Cannot confirm") });
    });

  it("keeps inferred bodies out of the model even when real bulk pins are requested", async () => {
    const text = "* Mixed MOS\n.subckt cell y a vss\nM1 y a vss nch\nM2 y a vss vss nch\n.ends";
    const result = await generateSchematic(text, { output: { format: "rnl", showMosBulk: true } });
    expect(result.circuit.devices.map(d => d.terminals.length)).toEqual([3, 4]);
    expect(result.rnl).toContain('#M1 @SET-SYMBOL $NMOS =>');
    expect(result.rnl).toContain('#M2 @SET-SYMBOL $NMOS_4TERM =>');
    expect(result.rnl).not.toContain("#M1::b");
    expect(result.rnl).toContain("#M2::b");
    expect(result.rnl?.match(/@DEVICE/g)).toHaveLength(1);
    expect(await exportText(text)).not.toContain("_4TERM");
  });

  it("keeps a line-one Spectre subckt inside file settings and binds unmodeled BJTs", async () => {
    const source = "subckt stage sig rail ret\nQgain (rail sig ret) npn\nends stage";
    const text = await exportText(source);
    expect(text).toMatch(/^\/\/ [^@].*\n\/\/ @RNL\(type="header"\)/);
    expect(text).toContain('@DEVICE(model="npn", terminals=["c","b","e","s"], type="npn")');
    expect(text).toContain("#Qgain @SET-SYMBOL $NPN");
    expect(text.indexOf("@DEVICE")).toBeLessThan(text.indexOf("subckt stage"));
    expect(text).toContain("// }\nends stage");
  });

  it("detects a flat Spectre deck without dropping the first device", async () => {
    const text = await exportText("Qamp (out in ret) npn\nRload (v out) resistor r=5k\n");
    expect(text).toContain("// @RNL");
    expect(text).toContain("#Qamp @SET-SYMBOL $NPN");
    expect(text).toContain("#Rload @SET-SYMBOL $RESISTOR");
  });

  it.each(["nch", "pch", "nfet", "pfet"])("keeps the first device of a bare Spectre %s mirror", async model => {
    const text = await exportText(`Mref (x x 0 0) ${model}\nMcopy (y x 0 0) ${model}\n`, "both");
    expect(text).toContain("// @RNL");
    expect(text).toContain("#Mref @SET-SYMBOL");
    expect(text).toContain("#Mcopy @SET-SYMBOL");
    expect(text).toContain("$CURRENT_MIRROR_" + model[0].toUpperCase());
  });

  it("keeps indexed instance names in a bare Spectre mirror", async () => {
    const text = await exportText("Mref<0> (x x 0 0) nch\nMcopy<0> (y x 0 0) nch\n", "both");
    expect(text).toContain('#"Mref<0>" @SET-SYMBOL');
    expect(text).toContain('#"Mcopy<0>" @SET-SYMBOL');
    expect(text).toContain("$CURRENT_MIRROR_N");
  });

  it("preserves SPICE control commands without treating them as devices", async () => {
    const block = ".control\nop\ntran 1n 10n\n.endc";
    const text = await exportText(`* test\nR1 out 0 1k\n${block}\n.end`);
    expect(text).toContain(block);
    expect(text).toContain("#R1 @SET-SYMBOL");
  });

  it("keeps ngspice commands out of the divider circuit and preserves their original lines", async () => {
    const block = ".control\r\nop\r\nlet gain = v(out) / v(in)\r\nprint v(out)\r\n.endc";
    const text = await exportText(`* Divider\nVin in 0 1\nR1 in out 10k\n${block}\nR2 out 0 10k\n.end`);
    expect(text).toContain(block);
    expect(text).not.toContain("#let");
    expect(text.match(/@SET-SYMBOL/g)).toHaveLength(3);
    expect(text).toContain("#R2 @SET-SYMBOL");
  });

  it("inserts the header after the entire continued Spectre directive", async () => {
    const directive = "simulator lang=spectre \\\r\n  insensitive=yes \\\r\n  scale=1\r\n";
    const text = await exportText(directive + "R1 (a 0) resistor r=1k\r\n");
    expect(text.startsWith(directive + '// @RNL(type="header")')).toBe(true);
  });

  it.each([
    ["mos1", "M1 (a b 0 0)", "dev", "n", "$NMOS"],
    ["bsim4", "M1 (a b vdd vdd)", "pch", "p", "$PMOS"],
    ["psp103", "M1 (a b 0 0)", "dev", "n", "$NMOS"],
    ["bjt", "Q1 (a b 0)", "bip", "npn", "$NPN"],
  ])("uses the Spectre %s family before interpreting polarity", async (master, instance, model, type, symbol) => {
    const text = await exportText(`simulator lang=spectre\nmodel ${model} ${master} type=${type}\n${instance} ${model}`);
    expect(text).toContain("@SET-SYMBOL " + symbol);
    expect(text).not.toContain("@DEVICE");
  });

  it("supplies pin names for a Spectre model with a SPICE type name", async () => {
    const text = await exportText("simulator lang=spectre\nmodel dev nmos\nM1 (a b 0 0) dev");
    expect(text).toContain('@DEVICE(model="dev", terminals=["d","g","s","b"], type="nmos")');
  });

  it("keeps quoted text, email addresses and disabled records in ordinary comments", async () => {
    const comments = '* contact x@RNL.org\n* /* @RNL { } */\n* note: "@RNL"\n* /* disabled\n* @RNL { }\n* */';
    expect(await exportText(`* Test\n${comments}\nR1 a 0 1k`)).toContain(comments);
  });

  it("keeps a plain SPICE title and labels singleton nets", async () => {
    const text = await exportText("RC low pass filter\nR1 a b 5k\nC1 b 0 10p");
    expect(text).toMatch(/^RC low pass filter\n\* @RNL/);
    expect(text).toContain("$NET_LABEL @ATTACH &a");
    expect(text).toContain("#R1::p");
  });

  it("distinguishes declared ports, supplies and top-level net labels", async () => {
    const text = await exportText(mirror);
    expect(text).toContain("$IO_PORT @ATTACH &bias");
    expect(text).toContain("$GROUND @ATTACH &vss");
    expect(text).toContain("&vss @REMOVE-FROM $PORT_FILL_SET");
    const flat = await generateSchematic("* Flat\nR1 a b 5k\nR2 b 0 9k\n.end", {
      ports: "all", output: { format: "rnl" },
    });
    expect(flat.rnl).toContain("$NET_LABEL @ATTACH &a");
    expect(flat.rnl).not.toContain("$IO_PORT");
    expect(flat.rnl).toMatch(/\* \}\n\.end$/);
  });

  it("binds SPICE ports case-insensitively only for native export", async () => {
    const source = "* Case\n.subckt cell A B\nR1 a b 1k\n.ends cell";
    const modes: PortsMode[] = ["auto", "all", ["A", "B"]];
    for (const ports of modes) {
      const { rnl } = await generateSchematic(source, { ports, output: { format: "rnl" } });
      expect(rnl).toMatch(/\$IO_PORT @ATTACH &a/i);
      expect(rnl).toMatch(/\$IO_PORT @ATTACH &b/i);
      expect(rnl).not.toContain("$PORT_FILL_SET");
    }
    expect((await generateSchematic(source)).circuit.nets).toHaveLength(4);
    const spectre = await exportText("subckt cell A B\nR1 (a b) resistor r=1k\nends cell");
    expect(spectre).not.toContain("$IO_PORT");
    expect(spectre).toContain("&A @REMOVE-FROM $PORT_FILL_SET");
  });

  it("suppresses automatic fill for all undrawn ports", async () => {
    const source = "* Test\n.subckt cell a vss unused\nR1 a vss 1k\n.ends cell";
    const text = await exportText(source);
    expect(text).toContain("&unused @REMOVE-FROM $PORT_FILL_SET");
    expect(text).toContain("&vss @REMOVE-FROM $PORT_FILL_SET");
    expect(text).not.toContain("&a @REMOVE-FROM");
    const { rnl } = await generateSchematic(source, { ports: "none", output: { format: "rnl" } });
    expect(rnl).not.toContain("$IO_PORT");
    expect(rnl?.match(/@REMOVE-FROM \$PORT_FILL_SET/g)).toHaveLength(3);
  });

  it("emits independent layout and low-priority semantics", async () => {
    const layout = await exportText(mirror);
    const semantics = await exportText(mirror, "semantics");
    const both = await exportText(mirror, "both");
    expect(layout).not.toContain("@AS");
    expect(semantics).toContain('#Mref(ref) {#Mcopy}(out) @AS(priority="low") $CURRENT_MIRROR_N');
    expect(semantics).toContain("$DIODE_CONNECTED");
    expect(semantics).not.toMatch(/@(PLACE|ORIENT|WIRE|ATTACH|SET-SYMBOL)/);
    expect(both.replace(/^\*   .*@AS.*\n/gm, "")).toBe(layout);
    expect(layout).toContain('@WIRE(mode="straight")');
    expect(layout).toContain("$JUNCTION @ATTACH");
  });

  it("passes on the detector's missing tail role and BJT stack", async () => {
    const pair = "* Pair\nMleft x a tail 0 nch\nMright y b tail 0 nch\nItail tail 0 2u\n.end";
    for (const content of ["semantics", "both"] as const) {
      const text = await exportText(pair, content);
      expect(text).toContain('(right) @AS(priority="low") $DIFFERENTIAL_PAIR_N');
      expect(text).not.toContain("(tail)");
    }
    const stack = await exportText("* Stack\nQhi out en mid npn\nQlo mid b 0 npn\n.end", "semantics");
    expect(stack).toContain('#Qlo(source) #Qhi(cascode) @AS(priority="low") $CASCODE');
  });

  it("moves a MOS name clear of a returning bulk wire", async () => {
    const text = await exportText("* Body\n.subckt pass a b well\nMpass b a well well pch\n.ends");
    expect(text).toContain("$PMOS_4TERM");
    expect(text).toContain('#Mpass @TEXT("${name}", key="name"');
  });

  it.each([
    ["* test\n* old @RNL { }\nR1 a b 1k", "Existing @RNL", 2],
    ['* test\n* prev @RNL(type="header") { }\nR1 a b 1k', "Existing @RNL", 2],
    ["* test\n* /* disabled */ @RNL { }\nR1 a b 1k", "Existing @RNL", 2],
    ["* test\n* prev @RNL /* drawing */ { }\nR1 a 0 1k", "Existing @RNL", 2],
    ["* test\nR2 a 0 1k\n.subckt top a\nR1 a 0 1k\n.ends top", "outside", 2],
    ["* test\n.subckt top a\nR1 a 0 1k\n.ends top\nR2 a 0 1k", "outside", 5],
    ["* test\nR-load a 0 1k", "instance name", 2],
    ["* test\nIC out 0 1m\nR1 out 0 1k", "skipped", 2],
    ["* test\n.control\nop\n.endc\nIC out 0 1m\nR1 out 0 1k", "skipped", 5],
    ["simulator lang=spectre\nIC<1> (out 0) isource dc=1m\nR1 (out 0) resistor r=1k", "skipped", 2],
    ['* test\n.hdl "part.va"\nR1 out 0 1k', "not expanded", 2],
    ["* test\nR1 a x 1k\nR2 X 0 2k", "differ only in case", 3],
    ['simulator lang=spectre\nahdl_include "part.va"\nR1 (a b) resistor', "not expanded", 2],
    ["simulator lang=spectre\nmodel dev jfet type=n\nM1 (a b 0) dev", "Cannot confirm", 3],
    ["simulator lang=spectre\nmodel dev unknown type=n\nM1 (a b 0) dev", "Cannot confirm", 3],
    ["simulator lang=spectre\nmodel dev bjt type=n\nM1 (a b 0) dev", "Cannot confirm", 3],
    ["* test\nXload a b cell", "Undefined external subcircuit cell at Xload", 2],
    ["Xprobe (z ctl 0) library_npn_test\nXload (y ctl v) library_pnp_test", "at Xprobe", 1],
    ["* test\n.subckt cell a b\n.ends cell\nXload a b cell", "Empty black box cell at Xload", 4],
    ["* test\n.subckt Cell a b\n.ends Cell\nXload a b cell", "Empty black box Cell at Xload", 4],
    ["* test\n.subckt Cell a b\nR1 a b 1k\n.ends Cell\nXload a b cell", "Hierarchy at Xload", 5],
    ["* test\nR1 a 0 1k\nXload a 0 TOP", "Undefined external subcircuit TOP at Xload", 3],
    ["* test\n.subckt cell a b\nR1 a b 1k\n.ends cell\nXload a b cell", "Hierarchy at Xload", 5],
    ["* test\nM1 d g s b custom_dev", "Cannot confirm", 2],
    ["* test\nM1 d g s b my_nchannel", "Cannot confirm", 2],
    ["* test\nM1 d g s b nch_pch", "Cannot confirm", 2],
    ["* test\n.model nch_lvt_test PMOS\nM1 d g s b nch_lvt_test", "Cannot confirm", 3],
    ["* test\n.model nfet_test NJF\nM1 d g s b nfet_test", "Cannot confirm", 3],
    ["* test\n.subckt cell a b\nR1 a b 1k", "not closed", 2],
    ["* test\n.protect\nR1 a b 1k\n.unprotect", "Protected", 2],
    ["simulator lang=spectre\nsimulator lang=spice\nR1 a b 1k", "Mixed", 2],
    ["* test\nM1 a b c mystery", "Cannot confirm", 2],
    ["* test\n.include other.sp\nR1 a b 1k", "not expanded", 2],
    ["R1 a b 1k\nR2 b c 2k", "title", 1],
  ] as const)("rejects unsafe source: %s", async (source, reason, line) => {
    const result = await generateSchematic(source, { output: { format: "rnl" } });
    expect(result.ok).toBe(false);
    expect(result.rnl).toBeUndefined();
    expect(result.diagnostics[0]).toMatchObject({ line, message: expect.stringContaining(reason) });
  });

  it("rejects cross-dialect conversion without producing text", async () => {
    const result = await generateSchematic(mirror, { output: { format: "rnl", rnl: { format: "spectre" } } });
    expect(result.rnl).toBeUndefined();
    expect(result.diagnostics[0].message).toContain("dialect");
  });
});

describe("RNL geometry", () => {
  it.each([
    [0, "R0", "MY", "MX"], [90, "R270", "MYR90", "MXR90"],
    [180, "R180", "MX", "MY"], [270, "R90", "MXR90", "MYR90"],
  ] as const)("maps all flips at %i degrees", (rot, normal, horizontal, vertical) => {
    expect(orientation({ rot, flip: "none" })).toBe(normal);
    expect(orientation({ rot, flip: "h" })).toBe(horizontal);
    expect(orientation({ rot, flip: "v" })).toBe(vertical);
  });

  it("splits overlapping trunks at a T and emits one shared dot", () => {
    const p = { x: 0, y: 0 }, q = { x: 60, y: 0 }, r = { x: 30, y: 40 }, t = { x: 30, y: 0 };
    const pins = [p, q, r].map((raw, i) => ({
      raw, at: { x: raw.x / 10, y: -raw.y / 10 }, name: "#R" + i + "::p",
    }));
    const output: string[] = [], segments: Segment[] = [];
    routeNet("bus", pins, { polylines: [[p, q], [q, t, r], [t, p]], junctions: [] }, output, segments);
    expect(segments).toHaveLength(3);
    expect(output.filter(s => s.includes("$JUNCTION"))).toEqual(["$JUNCTION @ATTACH %j0 => @PLACE(3, 0);"]);
    expect(output.filter(s => s.includes("@WIRE") && s.includes("%j0"))).toHaveLength(3);
    expect(segments.every(([a, b]) => a.x === b.x || a.y === b.y)).toBe(true);
  });
});
