import { CLASSIFICATION_META } from '../engine/gameReviewer';
import type { MoveReview } from '../types/chess';

interface EvalGraphProps {
  moves: MoveReview[];
  selectedIndex: number; // -1: 시작 국면, 0..n-1: 해당 수 둔 직후
  onSelectIndex: (index: number) => void;
}

/**
 * 대국 전체의 형세 흐름을 보여주는 클릭 가능 SVG 그래프.
 * 블런더(??) / 실수(?) 위치를 점으로 표시해 역전 지점을 한눈에 찾을 수 있다.
 */
export function EvalGraph({ moves, selectedIndex, onSelectIndex }: EvalGraphProps) {
  const width = 460;
  const height = 104;
  const padX = 8;
  const padY = 10;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const midY = padY + innerH * 0.5;

  const totalPoints = moves.length + 1;
  const getX = (pointIdx: number) => {
    if (totalPoints <= 1) return padX;
    return padX + (pointIdx / (totalPoints - 1)) * innerW;
  };

  // 백 기준 cp를 그래프 Y좌표로 변환 (위쪽=백 유리, 아래쪽=흑 유리)
  const getY = (whiteCp: number) => {
    const clamped = Math.max(-800, Math.min(800, whiteCp));
    return midY - (clamped / 800) * (innerH * 0.48);
  };

  const points: { x: number; y: number }[] = [
    { x: getX(0), y: getY(moves.length > 0 ? moves[0].evalBeforeWhiteCp : 0) },
  ];
  for (let i = 0; i < moves.length; i++) {
    points.push({ x: getX(i + 1), y: getY(moves[i].evalAfterWhiteCp) });
  }

  const linePath = points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');

  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${midY.toFixed(1)} L ${points[0].x.toFixed(1)} ${midY.toFixed(1)} Z`;

  const cursorIdx = Math.max(0, Math.min(moves.length, selectedIndex + 1));
  const cursorX = getX(cursorIdx);

  const handleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - padX) / Math.max(1, rect.width - padX * 2)));
    const pointIdx = Math.round(ratio * (totalPoints - 1));
    onSelectIndex(pointIdx - 1);
  };

  return (
    <div className="eval-graph-wrap">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="eval-graph-svg"
        onClick={handleClick}
        role="img"
        aria-label="대국 형세 변화 그래프"
      >
        {/* 배경 */}
        <rect x="0" y="0" width={width} height={height} rx="8" fill="#0f172a" />
        {/* 중앙 균형선 */}
        <line
          x1={padX}
          y1={midY}
          x2={width - padX}
          y2={midY}
          stroke="rgba(148, 163, 184, 0.35)"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        {/* 채우기 영역 */}
        <path d={areaPath} fill="rgba(226, 232, 240, 0.18)" />
        {/* 평가 곡선 */}
        <path
          d={linePath}
          fill="none"
          stroke="#e2e8f0"
          strokeWidth="2"
          strokeLinejoin="round"
        />

        {/* 현재 선택된 수 위치 커서 */}
        <line
          x1={cursorX}
          y1={padY - 4}
          x2={cursorX}
          y2={height - padY + 4}
          stroke="#38bdf8"
          strokeWidth="2"
        />

        {/* 실수/블런더 마커 */}
        {moves.map((m, idx) => {
          if (m.classification !== 'blunder' && m.classification !== 'mistake') {
            return null;
          }
          const pt = points[idx + 1];
          const meta = CLASSIFICATION_META[m.classification];
          return (
            <circle
              key={idx}
              cx={pt.x}
              cy={pt.y}
              r={m.classification === 'blunder' ? 4.2 : 3.2}
              fill={meta.color}
              stroke="#0f172a"
              strokeWidth="1.2"
            />
          );
        })}
      </svg>
      <div className="eval-graph-legend">
        <span>위: 백 유리 · 아래: 흑 유리</span>
        <span>
          <span className="legend-dot" style={{ background: '#fb923c' }} /> 실수(?)
          &nbsp;&nbsp;
          <span className="legend-dot" style={{ background: '#f87171' }} /> 블런더(??)
        </span>
      </div>
    </div>
  );
}
