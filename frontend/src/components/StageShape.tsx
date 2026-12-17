import type { Stage } from "../layout/layoutModel";

export default function StageShape({
  stage,
  onPointerDown,
  fill = "#ffffff",
  textColor = "#000000",
}: {
  stage: Stage;
  onPointerDown?: (e: React.PointerEvent) => void;
  fill?: string;
  textColor?: string;
}) {
  const cx = stage.x + stage.w / 2;
  const cy = stage.y + stage.h / 2;
  return (
    <g onPointerDown={onPointerDown} style={onPointerDown ? { cursor: "move" } : undefined}>
      <rect x={stage.x} y={stage.y} width={stage.w} height={stage.h} rx={24} fill={fill} />
      <text
        x={cx}
        y={cy}
        fontSize={Math.min(90, Math.min(stage.w, stage.h) * 0.6, Math.max(stage.w, stage.h) / 7)}
        fontWeight={800}
        letterSpacing={6}
        textAnchor="middle"
        dominantBaseline="central"
        fill={textColor}
        transform={stage.h > stage.w ? `rotate(-90 ${cx} ${cy})` : undefined}
      >
        ESCENARIO
      </text>
    </g>
  );
}
