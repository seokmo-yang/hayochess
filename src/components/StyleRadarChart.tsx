import type { StyleDNA } from '../types/chess';

interface StyleRadarChartProps {
  style: StyleDNA;
  size?: number;
}

const AXES: { key: keyof StyleDNA; label: string }[] = [
  { key: 'aggression', label: '공격성' },
  { key: 'tacticalSharpness', label: '전술' },
  { key: 'queenTradeAversion', label: '퀸 유지' },
  { key: 'centerControl', label: '중앙 지배' },
  { key: 'kingSafetyFocus', label: '수비 안정' },
  { key: 'tradeTendency', label: '기물 교환' },
];

/**
 * 6각형 SVG 스타일 DNA 레이더 차트 (외부 라이브러리 없이 선명하고 가볍게 렌더링)
 */
export function StyleRadarChart({ style, size = 220 }: StyleRadarChartProps) {
  const cx = size * 0.5;
  const cy = size * 0.5;
  const maxRadius = size * 0.34;
  const levels = [0.25, 0.5, 0.75, 1.0];

  const getPoint = (index: number, ratio: number): [number, number] => {
    const angle = (Math.PI * 2 * index) / AXES.length - Math.PI * 0.5;
    return [cx + Math.cos(angle) * maxRadius * ratio, cy + Math.sin(angle) * maxRadius * ratio];
  };

  const dataPoints = AXES.map((axis, idx) => {
    const val = Math.max(0, Math.min(100, style[axis.key])) / 100;
    const [x, y] = getPoint(idx, val);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="radar-svg"
      role="img"
      aria-label="상대 체스 스타일 레이더 차트"
    >
      {/* 동심 다각형 그리드 */}
      {levels.map((lvl) => {
        const pts = AXES.map((_, idx) => {
          const [x, y] = getPoint(idx, lvl);
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        }).join(' ');
        return (
          <polygon
            key={lvl}
            points={pts}
            fill="none"
            stroke="rgba(148, 163, 184, 0.25)"
            strokeWidth="1"
          />
        );
      })}

      {/* 축 보조선 */}
      {AXES.map((axis, idx) => {
        const [x, y] = getPoint(idx, 1);
        return (
          <line
            key={axis.key}
            x1={cx}
            y1={cy}
            x2={x}
            y2={y}
            stroke="rgba(148, 163, 184, 0.25)"
            strokeWidth="1"
          />
        );
      })}

      {/* 실제 스타일 DNA 영역 */}
      <polygon
        points={dataPoints}
        fill="rgba(56, 189, 248, 0.28)"
        stroke="#38bdf8"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />

      {/* 각 꼭짓점 점 & 라벨 */}
      {AXES.map((axis, idx) => {
        const val = Math.max(0, Math.min(100, style[axis.key]));
        const [px, py] = getPoint(idx, val / 100);
        const [lx, ly] = getPoint(idx, 1.24);
        return (
          <g key={axis.key}>
            <circle cx={px} cy={py} r="3.5" fill="#38bdf8" />
            <text
              x={lx}
              y={ly}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize="11"
              fontWeight="600"
              fill="#cbd5e1"
            >
              {axis.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
