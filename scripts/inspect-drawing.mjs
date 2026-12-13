// Measure *visible* connectivity, independently of router edge metadata.
// Collapse collinear overdraw before counting crossings and length.
export function inspectDrawing(scene, { pinForTerminal, transformPin, recognizeAnalogStructures }) {
  const { nodes, positions, orientations, wires } = scene;
  const round = x => Math.round(x * 100) / 100;
  const tracks = new Map(), pins = new Map(), errors = [];
  for (const d of scene.devices) {
    if (!nodes.some(n => n.key === (d.instanceName ?? d.id))) errors.push(`missing device ${d.id}`);
  }
  for (const [net, wire] of wires) for (const line of wire.polylines) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], h = round(a.y) === round(b.y);
      if (!h && round(a.x) !== round(b.x)) errors.push(`diagonal ${net}`);
      const c = round(h ? a.y : a.x), x = round(h ? a.x : a.y), y = round(h ? b.x : b.y);
      if (x === y) continue;
      const id = [net, h, c].join();
      if (!tracks.has(id)) tracks.set(id, []);
      tracks.get(id).push({ net, h, c, lo: Math.min(x, y), hi: Math.max(x, y) });
    }
  }
  const segments = [];
  for (const track of tracks.values()) {
    let prev;
    for (const s of track.sort((a, b) => a.lo - b.lo)) {
      if (prev && s.lo <= prev.hi + 0.01) prev.hi = Math.max(prev.hi, s.hi);
      else { segments.push(s); prev = s; }
    }
  }
  const covers = (s, x, y) => Math.abs(s.c - (s.h ? y : x)) < 0.02 &&
    (s.h ? x : y) >= s.lo - 0.02 && (s.h ? x : y) <= s.hi + 0.02;
  const parent = new Map();
  function root(s) { while (parent.has(s)) s = parent.get(s); return s; }
  const bounds = [];
  let overlaps = 0, crossings = 0, contacts = 0, bends = 0, intrusions = 0;
  for (const n of nodes) {
    const { x, y } = positions[n.key], { w, h } = n.size;
    const swap = [90, 270].includes(orientations[n.key]?.rot);
    const dx = swap ? (w - h) / 2 : 0;
    const box = { x: x + dx, y: y - dx, r: x + w - dx, b: y + h + dx };
    for (const b of bounds) if (box.x < b.r && box.r > b.x && box.y < b.b && box.b > b.y) overlaps++;
    bounds.push(box);
    const terms = n.device?.terminals ?? n.terminals ?? [{ netId: Number(n.key.slice(3)), name: "Y" }];
    if (n.kind === "power" && (n.label ?? n.key.split(":")[0]) !== scene.namedNets.get(terms[0].netId))
      errors.push(`wrong supply label ${n.key}`);
    for (const s of segments) {
      if (terms.some(t => t.netId === s.net)) continue;
      if (s.h ? s.c > box.y && s.c < box.b && s.hi > box.x && s.lo < box.r
        : s.c > box.x && s.c < box.r && s.hi > box.y && s.lo < box.b) intrusions++;
    }
    for (const t of terms) {
      const p = n.kind === "block" ? n.blockPorts.find(p => p.terminal === t.name)
        : n.kind === "device" ? pinForTerminal(n.device, t.name, n.template) : n.template.pins[0];
      if (!p) { errors.push(`${n.key}.${t.name} missing anchor`); continue; }
      const { dx, dy } = transformPin(p, w, h, orientations[n.key]);
      if (!pins.has(t.netId)) pins.set(t.netId, []);
      pins.get(t.netId).push({ x: round(x + dx), y: round(y + dy), key: n.key, supply: n.kind === "power" });
    }
  }
  for (const [i, a] of segments.entries()) for (let j = 0; j < i; j++) {
    const b = segments[j];
    if (a.h === b.h) {
      if (a.c === b.c && a.net !== b.net && a.lo <= b.hi && b.lo <= a.hi) contacts++;
      continue;
    }
    const h = a.h ? a : b, v = a.h ? b : a;
    if (!covers(h, v.c, h.c) || !covers(v, v.c, h.c)) continue;
    const endH = h.lo === v.c || h.hi === v.c, endV = v.lo === h.c || v.hi === h.c;
    const dot = net => wires.get(net).junctions.some(p => Math.abs(p.x - v.c) < .51 && Math.abs(p.y - h.c) < .51);
    if (a.net !== b.net) {
      if (endH || endV || dot(a.net) || dot(b.net)) contacts++;
      else crossings++;
    } else {
      if (endH && endV) bends++;
      else if (!dot(a.net)) errors.push(`missing junction ${a.net} at ${v.c},${h.c}`);
      if (root(a) !== root(b)) parent.set(root(a), root(b));
    }
  }
  for (const [net, list] of pins) {
    const components = new Set(segments.filter(s => s.net === net).map(root));
    const marked = new Set();
    for (const p of list) {
      const seg = segments.find(s => s.net === net && covers(s, p.x, p.y));
      if (segments.some(s => s.net !== net && covers(s, p.x, p.y))) errors.push(`foreign wire at ${p.key} net ${net}`);
      if (!seg && list.length > 1) errors.push(`open ${p.key} net ${net}`);
      else if (p.supply) marked.add(root(seg));
    }
    if (components.size > 1 && components.size !== marked.size) errors.push(`split net ${net}`);
  }
  const motifs = recognizeAnalogStructures(scene.devices, scene.namedNets, scene.circuit.power)
    .filter(m => ["current-mirror", "differential-pair"].includes(m.kind));
  const aligned = motifs.filter(m => {
    const keys = m.kind === "current-mirror" ? [...m.devices] : m.devices.slice(0, 2);
    keys.sort((a, b) => positions[a].x - positions[b].x);
    const a = keys[0], b = keys.at(-1);
    const inward = m.kind === "current-mirror";
    return keys.every(k => Math.abs(positions[k].y - positions[a].y) < 1) &&
      (orientations[a]?.flip === "h") === inward && (orientations[b]?.flip === "h") !== inward;
  }).length;
  return { crossings, bends, length: Math.round(segments.reduce((n, s) => n + s.hi - s.lo, 0)),
    contacts, overlaps, intrusions, aligned, motifs: motifs.length, errors };
}
