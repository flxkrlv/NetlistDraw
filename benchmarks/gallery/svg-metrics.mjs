import { pathToFileURL } from "node:url";

/** Measure the same formal SVG output that appears in all three panels. */
export async function openMeasurementBrowser() {
  const module = process.env.PLAYWRIGHT_CORE;
  const { chromium } = await import(module ? pathToFileURL(module).href : "playwright-core");
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const page = await browser.newPage();
  return {
    version: browser.version(),
    close: () => browser.close(),
    measure: async (svg, document) => {
      await page.setContent(svg);
      const { lines, bodies, labels } = await page.evaluate(async () => {
        await globalThis.document.fonts.ready;
        const svg = globalThis.document.querySelector("svg");
        const bounds = node => {
          const box = node.getBBox();
          const matrix = svg.getCTM().inverse().multiply(node.getCTM());
          const corners = [
            [box.x, box.y], [box.x + box.width, box.y],
            [box.x, box.y + box.height], [box.x + box.width, box.y + box.height],
          ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(matrix));
          return {
            left: Math.min(...corners.map(p => p.x)), right: Math.max(...corners.map(p => p.x)),
            top: Math.min(...corners.map(p => p.y)), bottom: Math.max(...corners.map(p => p.y)),
          };
        };
        const list = selector => [...svg.querySelectorAll(selector)];
        return {
          lines: list('[data-layer="routes"] polyline[data-net-id]').map(polyline => ({
            net: polyline.dataset.netId,
            routeId: polyline.dataset.objectId,
            dashed: polyline.dataset.routePresentation === "bulk-dashed",
            points: [...polyline.points].map(point => [point.x, point.y]),
          })),
          bodies: list('[data-layer="symbols"] [data-symbol-id]').map(node => ({
            ...bounds(node), id: node.dataset.objectId, symbol: node.dataset.symbolId,
          })),
          labels: list('[data-layer="annotations"] text').map(node => ({
            ...bounds(node), text: node.textContent, id: node.dataset.objectId,
          })),
        };
      });
      return measureGeometry({ lines, bodies, labels }, document);
    },
  };
}

function measureGeometry({ lines, bodies: artwork, labels }, document) {
  const markers = new Set(["port", "port-filled", "ground", "named-ground", "vdd-port"]);
  const bodies = artwork.filter(body => !markers.has(body.symbol));
  const overlap = (a, b) => a.left < b.right - 0.1 && a.right > b.left + 0.1 &&
    a.top < b.bottom - 0.1 && a.bottom > b.top + 0.1;
  const tracks = new Map();
  const diagonals = [];
  for (const { net, points } of lines) for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1], [xx, yy] = points[i];
    if (x === xx && y === yy) continue;
    if (x !== xx && y !== yy) {
      diagonals.push({ net, x, y, xx, yy });
      continue;
    }
    const horizontal = y === yy;
    const axis = horizontal ? y : x;
    const key = JSON.stringify([net, horizontal, axis]);
    const track = tracks.get(key) ?? { net, horizontal, axis, spans: [] };
    track.spans.push(horizontal ? [Math.min(x, xx), Math.max(x, xx)] : [Math.min(y, yy), Math.max(y, yy)]);
    tracks.set(key, track);
  }
  const segments = [...diagonals];
  for (const { net, horizontal, axis, spans } of tracks.values()) {
    const merged = [];
    for (const span of spans.sort((a, b) => a[0] - b[0])) {
      const last = merged.at(-1);
      if (last && last[1] >= span[0]) last[1] = Math.max(last[1], span[1]);
      else merged.push(span);
    }
    for (const [start, end] of merged) segments.push(horizontal
      ? { net, x: start, y: axis, xx: end, yy: axis }
      : { net, x: axis, y: start, xx: axis, yy: end });
  }
  const cross = (a, b) => {
    if (a.net === b.net) return false;
    const dx = a.xx - a.x, dy = a.yy - a.y, ex = b.xx - b.x, ey = b.yy - b.y;
    const determinant = dx * ey - dy * ex;
    if (determinant === 0) return false;
    const x = b.x - a.x, y = b.y - a.y;
    const t = (x * ey - y * ex) / determinant, u = (x * dy - y * dx) / determinant;
    return t > 0 && t < 1 && u > 0 && u < 1;
  };
  const bulkIds = new Set();
  const visibleRoutes = new Set(lines.map(line => line.routeId));
  const mos = new Set(artwork.filter(item => /^(?:[np]mos|[np]dmos|[np]mos4)$/.test(item.symbol)).map(item => item.id));
  for (const route of document?.routes ?? []) {
    if (!visibleRoutes.has(route.id)) continue;
    for (const endpoint of [route.start, ...route.legs.map(leg => leg.to.endpoint)]) {
      if (endpoint?.kind === "terminal" && endpoint.pinName === "B" && mos.has(endpoint.instanceId))
        bulkIds.add(endpoint.instanceId);
    }
  }
  const wireTouches = (box, wire) => {
    const { x, y, xx, yy } = wire;
    if (y === yy) return y > box.top && y < box.bottom && x < box.right && xx > box.left;
    if (x === xx) return x > box.left && x < box.right && y < box.bottom && yy > box.top;
    return false;
  };
  const pairs = (items, condition) =>
    items.reduce((count, item, i) => count + items.slice(0, i).filter(other => condition(item, other)).length, 0);
  return {
    crossings: pairs(segments, cross),
    visibleLength: Number(segments.reduce((sum, wire) => sum + Math.hypot(wire.xx - wire.x, wire.yy - wire.y), 0).toFixed(1)),
    componentOverlaps: pairs(bodies, overlap),
    labelOverlaps: pairs(labels, overlap) + labels.reduce((sum, label) => sum + bodies.filter(body => overlap(label, body)).length, 0),
    labelsTouchingWires: labels.filter(label => segments.some(wire => wireTouches(label, wire))).length,
    explicitBulk: document ? bulkIds.size : null,
    dashedBulkRoutes: lines.filter(line => line.dashed).length,
  };
}
