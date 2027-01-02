import { describe, expect, it } from "vitest";
import { buildCircuitModel, generateSchematic, loadCircuit, parseNetlist } from "../src";

describe("PDK subcircuit calls", () => {
  it.each([
    ["sky130_fd_pr__nfet_01v8", "nmos"],
    ["sky130_fd_pr__pfet_01v8_lvt", "pmos"],
    ["sg13_lv_nmos", "nmos"],
    ["SG13_HV_PMOS", "pmos"],
    ["gf180mcu_fd_pr__nfet_03v3", "nmos"],
    ["gf180mcu_fd_pr__pfet_06v0", "pmos"],
  ])("builds %s with the original identity and MOS parameters", (model, mosType) => {
    const doc = parseNetlist(`X1 drain ctrl source well ${model} w=3u l=600n nf=2 m=3`);
    for (const flatten of [false, true]) {
      const circuit = buildCircuitModel(doc, { flatten });
      expect(circuit.devices).toMatchObject([{
        instanceName: "X1", modelName: model, kind: "mos",
        geometry: { mosType, W_um: 3, L_um: expect.closeTo(0.6, 10), fingers: 2, multiplier: 3, totalW_um: 18 },
      }]);
      expect(circuit.devices[0].terminals.map(t => [t.name, circuit.namedNets.get(t.netId)]))
        .toEqual([["D", "drain"], ["G", "ctrl"], ["S", "source"], ["B", "well"]]);
    }
    expect(doc.modules[0].instances[0]).toMatchObject({ prefix: "X", name: "X1", model });
  });

  it("uses parent bindings for a nested device when flattened", () => {
    const circuit = loadCircuit(`.subckt clamp a b
XMguard a a b b sg13_lv_nmos
.ends clamp
Xouter pad 0 clamp`, { flatten: true });
    expect(circuit.devices[0].instanceName).toBe("Xouter.XMguard");
    expect(circuit.devices[0].terminals.map(t => circuit.namedNets.get(t.netId))).toEqual(["pad", "pad", "0", "0"]);
  });

  it.each(["", "Rinside d s 3k"])("respects a local definition containing '%s'", body => {
    const source = `.subckt sg13_lv_pmos d g s b
${body}
.ends sg13_lv_pmos
Xlocal out in rail well sg13_lv_pmos`;
    const circuit = loadCircuit(source);
    expect(circuit.blocks.map(b => b.regionId)).toEqual(["Xlocal"]);
    expect(circuit.devices).toHaveLength(0);
    const flat = loadCircuit(source, { flatten: true });
    expect(flat.devices.map(d => d.instanceName)).toEqual(body ? ["Xlocal.Rinside"] : []);
  });

  it("keeps the caller as the SPICE root when the local model differs in case", () => {
    const source = `.subckt SG13_LV_NMOS d g s b
Rpath d s 90
.ends SG13_LV_NMOS
Xgate a b c d sg13_lv_nmos`;
    expect(loadCircuit(source).blocks[0].regionId).toBe("Xgate");
    expect(loadCircuit(source, { flatten: true }).devices[0].id).toBe("Xgate.Rpath");
  });

  it.each(["TOP", "top"])("keeps the loose circuit separate from a declared %s", name => {
    const source = `.subckt ${name} a b
Rinside a b 4k
.ends ${name}
Xouter pad 0 ${name}
V1 pad 0 2`;
    const circuit = loadCircuit(source);
    expect(circuit.devices.map(d => d.id)).toEqual(["V1"]);
    expect(circuit.blockModules.get("Xouter")).toBe(name);
    expect(loadCircuit(source, { flatten: true }).devices.map(d => d.id)).toEqual(["Xouter.Rinside", "V1"]);
  });

  it("does not resolve a missing subcircuit to the implicit top level", () => {
    const circuit = loadCircuit("R1 a 0 1k\nX1 a 0 TOP", { flatten: true });
    expect(circuit.devices.map(d => d.id)).toEqual(["R1"]);
    expect(circuit.diagnostics).toContainEqual(expect.objectContaining({ code: "parse/unknown-subckt", line: 2 }));
  });

  it("keeps loose Spectre devices selectable alongside the last uncalled definition", () => {
    const text = `simulator lang=spectre
subckt spare (a b)
Rinside (a b) resistor r=1k
ends spare
Rpad (pad 0) resistor r=2k`;
    expect(loadCircuit(text).devices.map(d => d.id)).toEqual(["Rinside"]);
    expect(loadCircuit(text, { module: "top" }).devices.map(d => d.id)).toEqual(["Rpad"]);
  });

  it.each(["tran1 tran stop=100n", "simulatorOptions options reltol=1e-3"])(
    "keeps the Spectre root circuit when followed by %s", statement => {
      const circuit = loadCircuit(`simulator lang=spectre
subckt amp (a b)
Rload (a b) resistor r=3k
ends amp
${statement}`);
      expect(circuit.moduleName).toBe("amp");
      expect(circuit.devices.map(d => d.id)).toEqual(["Rload"]);
    });

  it("rejects a truncated X name before binding local subcircuit pins", () => {
    const source = `.subckt sg13_lv_nmos d g s b
Rsense d g 1k
.ends sg13_lv_nmos
X-1 a b c sg13_lv_nmos`;
    for (const flatten of [false, true]) {
      const circuit = loadCircuit(source, { flatten });
      expect(circuit.blocks).toHaveLength(0);
      expect(circuit.devices).toHaveLength(0);
      expect([...circuit.namedNets.values()]).not.toContain("-1");
      expect(circuit.diagnostics).toContainEqual(expect.objectContaining({
        code: "parse/unknown-subckt", line: 4, subject: "X-1",
      }));
    }
  });

  it.each(["/ sg13_lv_nmos", "sg13_lv_nmos PARAMS:", "/ sg13_lv_nmos Params:"])(
    "keeps X separators out of the device and its node list for %s", call => {
      const text = `X1 d g s b ${call} w=3u`;
      const circuit = loadCircuit(text);
      expect(circuit.document.modules[0].instances[0]).toMatchObject({
        name: "X1", model: "sg13_lv_nmos", nodes: ["d", "g", "s", "b"], params: { w: "3u" }, text,
      });
      expect(circuit.devices[0].geometry).toMatchObject({ mosType: "nmos", W_um: 3 });
    });

  it.each(["X1 d g s / sg13_lv_nmos", "X-1 d g s sg13_lv_nmos", "X-1 c b e sky130_fd_pr__npn_05v5_W1p00L2p00"])(
    "does not turn stray tokens into PDK terminals in %s", source => {
      const doc = parseNetlist(source, { format: "cdl" });
      for (const flatten of [false, true]) {
        const circuit = buildCircuitModel(doc, { flatten });
        expect(circuit.devices).toHaveLength(0);
        expect(circuit.diagnostics).toContainEqual(expect.objectContaining({ code: "parse/unknown-subckt" }));
      }
    });

  it.each(["a b c d custom_nfet", "a b c sg13_hv_nmos", "a b c d e sky130_fd_pr__pfet_01v8",
    "a b c d sg13_lv_pmos_wrapper", "a b sky130_fd_pr__npn_05v5_W1p00L1p00"])(
    "retains the unknown-subcircuit warning for %s", call => {
      for (const flatten of [false, true]) {
        const circuit = loadCircuit(`Xother ${call}`, { flatten });
        expect(circuit.devices).toHaveLength(0);
        expect(circuit.diagnostics).toContainEqual(expect.objectContaining({
          code: "parse/unknown-subckt", subject: "Xother", line: 1,
        }));
      }
    });

  it("uses the bipolar drawing convention and retains the substrate in the document", () => {
    const circuit = loadCircuit(`Xhigh a b v sky130_fd_pr__pnp_05v5_W3p40L3p40
Xlow a c 0 sub sky130_fd_pr__npn_05v5_W1p00L2p00`);
    expect(circuit.devices.map(d => d.kind)).toEqual(["bjt_pnp", "bjt_npn"]);
    expect(circuit.devices[1].terminals.map(t => t.name)).toEqual(["C", "B", "E"]);
    expect(circuit.document.modules[0].instances[1].nodes).toEqual(["a", "c", "0", "sub"]);
  });

  it("recognizes a Spectre stack with parenthesized terminals", async () => {
    const r = await generateSchematic(`simulator lang=spectre
Xupper (load bias mid 0) sg13_hv_nmos
Xlower (mid signal 0 0) sg13_hv_nmos`);
    expect(r.layout.structures).toContainEqual(expect.objectContaining({
      kind: "cascode", devices: ["Xupper", "Xlower"],
    }));
    expect(r.scene.positions.Xupper.x).toBe(r.scene.positions.Xlower.x);
  });

  it("recognizes and draws a pair and mirror with the original X names", async () => {
    const r = await generateSchematic(`* Differential stage
Xleft sum a join 0 sg13_lv_nmos
Xright y b join 0 sg13_lv_nmos
Xbias join bias 0 0 sg13_lv_nmos
Xref sum sum rail rail sg13_lv_pmos
Xcopy y sum rail rail sg13_lv_pmos`, { output: { format: "svg" } });
    expect(r.ok).toBe(true);
    expect(r.layout.structures).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "differential-pair", devices: ["Xleft", "Xright", "Xbias"] }),
      expect.objectContaining({ kind: "current-mirror", devices: ["Xref", "Xcopy"] }),
    ]));
    expect(r.scene.positions.Xleft.y).toBe(r.scene.positions.Xright.y);
    expect(r.svg).toContain("Xcopy");
  });
});
