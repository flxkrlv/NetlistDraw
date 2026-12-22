import { orientedSize, type AnalogStructure, type DeviceOrientationLike, type Point, type SceneNode } from "netlistdraw";

const STYLES = {
  "diode-connected": { label: "Diode-connected", light: "#475569", dark: "#cbd5e1" },
  "current-mirror": { label: "Current mirror", light: "#1d4ed8", dark: "#93c5fd" },
  "differential-pair": { label: "Differential pair", light: "#047857", dark: "#6ee7b7" },
  "active-load": { label: "Active load", light: "#9a3412", dark: "#fdba74" },
  cascode: { label: "Cascode", light: "#6d28d9", dark: "#c4b5fd" },
  "cascode-mirror": { label: "Cascode mirror", light: "#6d28d9", dark: "#c4b5fd" },
  "gain-stage": { label: "Gain stage", light: "#9a3412", dark: "#fdba74" },
  inverter: { label: "Inverter", light: "#a21caf", dark: "#f0abfc" },
  "cross-coupled": { label: "Cross-coupled pair", light: "#a21caf", dark: "#f0abfc" },
  "shared-bias": { label: "Shared bias", light: "#0e7490", dark: "#67e8f9" },
} satisfies Record<AnalogStructure["kind"], { label: string; light: string; dark: string }>;

const PADDING = 10;
const LABEL_HEIGHT = 16;

export function semanticFrames(
  structures: readonly AnalogStructure[],
  nodes: readonly SceneNode[],
  positions: Record<string, Point>,
  orientations: Record<string, DeviceOrientationLike>,
) {
  if (!structures.length) return [];
  const symbols = new Map(nodes.filter(node => node.kind === "device").map(node => [node.key, node.size]));
  const labelRows = new Map<number, Array<{ left: number; right: number }>>();

  return structures.flatMap(structure => {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const key of structure.devices) {
      const position = positions[key];
      const size = symbols.get(key);
      if (!position || !size) return []; // No partial frames across hierarchy scopes.

      // DeviceNode rotates the artwork about the centre of its original box.
      const oriented = orientedSize(size, orientations[key]);
      const x = position.x + (size.w - oriented.w) / 2;
      const y = position.y + (size.h - oriented.h) / 2;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + oriented.w);
      bottom = Math.max(bottom, y + oriented.h);
    }

    const style = STYLES[structure.kind];
    const x = left - PADDING;
    const labelRight = x + 12 + style.label.length * 6.1;
    let y = Math.floor((top - PADDING - LABEL_HEIGHT) / LABEL_HEIGHT) * LABEL_HEIGHT;
    // A symbol can belong to multiple matches. Stack overlapping captions so
    // all matches remain readable even when they share the same devices.
    while (labelRows.get(y)?.some(label => x < label.right && labelRight > label.left)) {
      y -= LABEL_HEIGHT;
    }
    const label = { left: x, right: labelRight };
    const row = labelRows.get(y);
    if (row) row.push(label);
    else labelRows.set(y, [label]);

    return [{
      structure,
      style,
      x,
      y,
      width: Math.max(right + PADDING, labelRight) - x,
      height: bottom + PADDING - y,
    }];
  });
}

export function SemanticOverlay({ frames, theme, captions = true }: {
  frames: ReturnType<typeof semanticFrames>;
  theme: "light" | "dark";
  captions?: boolean;
}) {
  return (
    <g pointerEvents="none" aria-label="Recognized analog structures">
      {frames.map(({ structure, style, x, y, width, height }) => (
        <g
          key={JSON.stringify([structure.kind, structure.net, structure.devices])}
          data-semantic-structure={structure.kind}
          fill={style[theme]}
          aria-label={`${style.label}: ${structure.devices.join(", ")}`}
        >
          <rect x={x} y={y} width={width} height={height} rx={4}
            fill={style[theme]} fillOpacity={0.045}
            stroke={style[theme]} strokeWidth={1} strokeOpacity={0.85}
            strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />
          {captions && <text x={x + 6} y={y + 12} fill={style[theme]} fontSize={10}
            fontFamily="monospace" paintOrder="stroke"
            stroke="var(--canvas-bg, var(--card, white))" strokeWidth={3} strokeLinejoin="round">
            {style.label}
          </text>}
        </g>
      ))}
    </g>
  );
}
