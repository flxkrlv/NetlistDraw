import { voltageOverlayColor, type VoltageOverlayLabel } from "netlistdraw";

/**
 * Independent DC voltage annotation layer. Values are supplied by the host
 * (already simulated); unknown nets never reach this component. Labels are
 * drawn in scene coordinates so pan/zoom stays aligned with the schematic.
 */
export function VoltageOverlay({
  labels,
  theme,
  scale = 1,
}: {
  labels: readonly VoltageOverlayLabel[];
  theme: "light" | "dark";
  scale?: number;
}) {
  if (!labels.length) return null;
  const color = voltageOverlayColor(theme);
  const compact = scale < 0.7;
  return (
    <g
      className="nd-voltage-overlay"
      aria-label="DC operating point voltages"
      fill={color}
      fontSize={9}
      fontFamily='"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
    >
      {labels.map((label) => (
        <g key={label.netId} data-net={label.netName} data-voltage={label.voltage}>
          <title>{label.fullText}</title>
          <text
            x={label.x}
            y={label.y}
            textAnchor={label.anchor}
            paintOrder="stroke"
            stroke="var(--canvas-bg, var(--card, #ffffff))"
            strokeWidth={3}
            strokeLinejoin="round"
            style={{ pointerEvents: "auto", cursor: "help", userSelect: "none" }}
          >
            {compact ? label.text : label.label}
          </text>
        </g>
      ))}
    </g>
  );
}
