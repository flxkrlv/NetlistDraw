import { describe, expect, it } from "vitest";
import { layoutCircuit, loadCircuit, measureTracks, reserveAnnotations, type LayoutOptions } from "../src/index";
import { measureWireGeometry } from "../src/layout/placementV2";

const dividers = `* independent dividers
R1 VDD a 1k
R2 a 0 1k
R3 VDD b 1k
R4 b 0 1k`;
const amps = `* independent common-source stages
.model n nmos level=1
R1 VDD a 10k
M1 a in1 0 0 n
R2 VDD b 10k
M2 b in2 0 0 n`;
const run = (text: string, extra: LayoutOptions = {}) => layoutCircuit(loadCircuit(text + "\n.end"),
  { engine: "semantic", rails: "continuous", layoutShape: "analog", experimentalV4: true,
    separateIndependentGroups: true, ...extra });

describe("independent groups", () => {
  it.each([[dividers, dividers + "\nC1 a b 1p"], [amps, amps.replace("in2", "in1")]])(
    "separates and reconnects %#", async (text, connected) => {
      const scene = await run(text);
      expect(scene.components?.groups).toHaveLength(2);
      expect(scene.components?.violations).toEqual([]);
      expect(scene.components!.groups[1].bbox!.left).toBeGreaterThan(scene.components!.groups[0].bbox!.right);
      expect(scene.wires.size).toBeGreaterThanOrEqual(4);
      expect(measureTracks(scene.wires).contacts).toBe(0);
      expect((await run(text)).positions).toEqual(scene.positions);
      expect((await run(connected)).components?.groups).toHaveLength(1);
      expect((await run(text, { separateIndependentGroups: false })).components).toBeUndefined();
    });
  it("keeps locked positions and checks the global row span", async () => {
    const scene = await run(dividers);
    const withCaps = await run(dividers + "\nC2 VDD 0 1p\nC3 VDD 0 2p");
    expect(withCaps.components?.groups.filter(g => g.service).map(g => g.members.length)).toEqual([2]);
    const strict = await run(dividers, { verticalPlacement: { mode: "strict", maxRows: 2 } });
    expect(strict.diagnostics?.rowLimitSatisfied).toBe(true);
    expect(strict.diagnostics?.components?.violations).toEqual([]);
    const [a, b] = scene.components!.groups[0].members;
    const lockedPositions = { [a]: scene.positions[a], [b]: { ...scene.positions[b], y: 1200 } };
    const locked = await run(dividers, { lockedPositions, verticalPlacement: { mode: "strict", maxRows: 2 } });
    expect(locked.positions).toMatchObject(lockedPositions);
    expect(locked.diagnostics?.rowLimitSatisfied).toBe(false);
  });
  it("unions overdraw and reserves text without covering contacts", () => {
    const h = [{ x: 0, y: 0 }, { x: 20, y: 0 }];
    const wires = new Map([[1, { polylines: [h, h], junctions: [] }],
      [2, { polylines: [[{ x: 10, y: -10 }, { x: 10, y: 10 }]], junctions: [] }]]);
    expect(measureWireGeometry(wires)).toMatchObject({ wireLength: 60, crossings: 2 });
    expect(measureTracks(wires)).toMatchObject({ wireLength: 40, crossings: 1 });
    const slots = reserveAnnotations([{ key: "a", width: 40, height: 18,
      body: { left: 0, top: 0, right: 40, bottom: 40 } }],
    [{ left: 40, right: 100, top: -100, bottom: 100 }]);
    expect(slots.labels.get("a")!.right).toBeLessThan(0);
    expect(slots.badges.get("a")!.bottom).toBeLessThan(slots.labels.get("a")!.top);
    const occupied = reserveAnnotations([{ key: "a", width: 26, height: 18,
      body: { left: 0, top: 0, right: 40, bottom: 40 } }], [
      { left: -100, right: 0, top: -100, bottom: 100 },
      { left: 40, right: 100, top: -100, bottom: 7 },
      { left: 40, right: 100, top: 33, bottom: 100 },
    ], true);
    expect(occupied.labels.size).toBe(0);
    expect(occupied.badges.get("a")).toEqual({ left: 46, right: 72, top: 11, bottom: 29 });
  });
});
