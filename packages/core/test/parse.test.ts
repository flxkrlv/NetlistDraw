import { describe, it, expect } from "vitest";
import { parseNetlist } from "../src/parse/netlist";
import { loadCircuit, buildCircuitModel, circuitFromDevices } from "../src/circuit";
import { parseQuantity, evaluateExpression } from "../src/parse/values";

describe("SPICE values", () => {
  it("parses SI suffixes in each base unit", () => {
    expect(parseQuantity("10k", "ohm")).toBe(10_000);
    expect(parseQuantity("4.7k", "ohm")).toBeCloseTo(4_700);
    expect(parseQuantity("2.2u", "farad")).toBeCloseTo(2.2e9); // 2.2 µF = 2.2e9 fF
    expect(parseQuantity("3.4f", "farad")).toBeCloseTo(3.4);
    expect(parseQuantity("1p", "farad")).toBeCloseTo(1000); // 1 pF = 1000 fF
    expect(parseQuantity("1u", "meter")).toBeCloseTo(1);
    expect(parseQuantity("0.18u", "meter")).toBeCloseTo(0.18);
    expect(parseQuantity("1meg", "ohm")).toBe(1_000_000);
    expect(parseQuantity("2.5m", "ohm")).toBeCloseTo(0.0025);
  });

  it("evaluates .param arithmetic without eval", () => {
    expect(evaluateExpression("1.9*Rp", { rp: 1000 })).toMatchObject({ ok: true, value: 1900 });
    expect(evaluateExpression("(w+1)/2", { w: 3 })).toMatchObject({ ok: true, value: 2 });
    expect(evaluateExpression("w*", {})).toMatchObject({ ok: false });
  });
});

const simple = `* simple resistor divider
.param rp=1k
V1 in 0 DC 5
R1 in mid {2*rp}
R2 mid 0 1k
`;

describe("parseNetlist", () => {
  it("keeps comments, .param and expression values", () => {
    const doc = parseNetlist(simple);
    const mod = doc.modules.find((m) => m.name === doc.topModule)!;
    expect(mod.instances.map((i) => i.name)).toEqual(["V1", "R1", "R2"]);
  });

  it("detects 3- and 4-terminal MOS devices", () => {
    const text = `M1 d g s nch w=2u l=0.18u
M2 d2 g s b pch w=4u l=0.18u
`;
    const circuit = loadCircuit(text, { vdd: "VDD", gnd: "0" });
    expect(circuit.devices).toHaveLength(2);
    const [m1, m2] = circuit.devices;
    expect(m1.terminals.map((t) => t.name)).toEqual(["D", "G", "S"]);
    expect(m2.terminals.map((t) => t.name)).toEqual(["D", "G", "S", "B"]);
    expect(m2.modelName).toBe("pch");
  });

  it("ignores a fourth Spectre bulk node on NPN and PNP devices", () => {
    const circuit = loadCircuit(
      `Q19 Net_102 Net_101 VCC 0 pnp
Q20 c b e bulk npn`,
    );
    expect(circuit.devices.map((device) => device.terminals.map((terminal) => terminal.name)))
      .toEqual([["C", "B", "E"], ["C", "B", "E"]]);
    expect(circuit.nets.filter((net) => ["0", "bulk"].includes(net.name ?? "")).map((net) => net.id))
      .toEqual([]);
  });

  it("drops extra BJT terminals from extracted device inputs too", () => {
    const circuit = circuitFromDevices({
      moduleName: "extracted",
      devices: [{
        id: "Q1",
        kind: "bjt_npn",
        geometry: {},
        cellTypeId: "",
        terminals: [
          { name: "C", netId: 1 },
          { name: "B", netId: 2 },
          { name: "E", netId: 3 },
          { name: "S", netId: 4 },
        ],
      }],
    });
    expect(circuit.devices[0].terminals.map((terminal) => terminal.name)).toEqual(["C", "B", "E"]);
  });

  it("joins + continuation lines", () => {
    const text = `M1 d g s nch
+ w=10u l=0.5u
`;
    const circuit = loadCircuit(text);
    expect(circuit.devices[0].geometry).toMatchObject({ W_um: 10, L_um: 0.5 });
  });

  it("keeps the resistor value through an expression", () => {
    const circuit = loadCircuit(simple);
    const r1 = circuit.devices.find((d) => d.instanceName === "R1")!;
    expect((r1.geometry as { resistance_ohms?: number }).resistance_ohms).toBe(2000);
  });

  it("warns about unsupported and unknown lines instead of dropping silently", () => {
    const circuit = loadCircuit(`K1 L1 L2 0.9\n?broken line\nR1 a b 1k\n`);
    const codes = circuit.diagnostics.map((d) => d.code);
    expect(codes).toContain("parse/unsupported-element");
    expect(codes).toContain("parse/unknown-line");
  });

  it("treats named ground 0 as a power net", () => {
    const circuit = loadCircuit(`R1 a 0 1k\nR2 a VDD 1k\n`);
    expect(circuit.power.gnd).toBe("GND");
    expect(circuit.namedNets.get(circuit.nets.find((n) => n.name === "0")!.id)).toBe("0");
  });

  it("builds hierarchy blocks and child modules from .subckt", () => {
    const text = `.subckt inv a y vdd vss
M1 y a vss nch w=1u l=0.18u
M2 y a vdd pch w=2u l=0.18u
.ends

XM1 in out VDD 0 inv
R1 out 0 10k
`;
    const doc = parseNetlist(text);
    expect(doc.topModule).toBe("top");
    const circuit = buildCircuitModel(doc);
    expect(circuit.blocks).toHaveLength(1);
    expect(circuit.blocks[0].regionId).toBe("XM1");
    expect(circuit.blockModules.get("XM1")).toBe("inv");
    // power nets are not block pins
    expect(circuit.blocks[0].nets.map((n) => n.name)).toEqual(["in", "out"]);
  });

  it("flattens nested subcircuits on request", () => {
    const text = `.subckt inv a y vdd vss
M1 y a vss nch
M2 y a vdd pch
.ends
.subckt buf a y vdd vss
X1 a mid vdd vss inv
X2 mid y vdd vss inv
R1 y vss 1k
.ends
Xbuf in out VDD 0 buf
`;
    const doc = parseNetlist(text);
    // The loose Xbuf instance forms the implicit top module.
    expect(doc.topModule).toBe("top");
    expect(doc.modules.some((m) => m.name === "buf")).toBe(true);
    const circuit = buildCircuitModel(doc, { module: "buf", flatten: true });
    expect(circuit.devices.map((d) => d.instanceName).sort()).toEqual(
      ["R1", "X1.M1", "X1.M2", "X2.M1", "X2.M2"].sort(),
    );
  });
});
