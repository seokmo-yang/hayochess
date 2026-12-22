import { Chess } from 'chess.js';
import { stockfishService } from './stockfishService';
import type {
  GameReviewReport,
  MoveClassification,
  MoveReview,
  ReviewInputMove,
  ReviewSummary,
} from '../types/chess';

/**
 * 센티폰(cp) 평가치를 백 기준 기대 승률(0 ~ 100%)로 변환한다.
 * Lichess 공개 근사 곡선을 사용해, 이미 크게 유리/불리한 국면에서
 * 작은 평가치 변동을 과하게 블런더로 판정하는 문제를 방지한다.
 */
export function cpToWinPercent(cp: number): number {
  const clamped = Math.max(-1200, Math.min(1200, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

/**
 * UCI 문자열을 SAN 표기로 안전하게 변환한다.
 */
function uciToSan(fen: string, uci: string | null): string | null {
  if (!uci || uci.length < 4) return null;
  try {
    const temp = new Chess(fen);
    const move = temp.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length >= 5 ? (uci[4] as 'q' | 'r' | 'b' | 'n') : undefined,
    });
    return move ? move.san : uci;
  } catch {
    return uci;
  }
}

/**
 * 기대 승률 손실(winLoss)과 센티폰 손실(cpLoss)을 기반으로 수의 등급을 판정한다.
 */
function classifyMove(
  playedUci: string,
  bestMoveUci: string | null,
  winLoss: number,
  cpLoss: number,
  gaveAwayMate: boolean,
): MoveClassification {
  if (bestMoveUci && playedUci === bestMoveUci) {
    return 'best';
  }
  if (gaveAwayMate) {
    return 'blunder';
  }
  if (winLoss <= 2.2 || cpLoss <= 18) {
    return 'best';
  }
  if (winLoss <= 5.5 || cpLoss <= 45) {
    return 'good';
  }
  if (winLoss <= 11 || cpLoss <= 95) {
    return 'inaccuracy';
  }
  if (winLoss <= 20 || cpLoss <= 190) {
    return 'mistake';
  }
  return 'blunder';
}

/**
 * 한쪽 진영의 MoveReview 목록으로부터 정확도(%)와 등급별 카운트를 집계한다.
 */
function buildSummary(sideMoves: MoveReview[]): ReviewSummary {
  const counts: Record<MoveClassification, number> = {
    best: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
  };

  if (sideMoves.length === 0) {
    return { accuracy: 100, avgCpLoss: 0, counts };
  }

  let totalAccuracy = 0;
  let totalCpLoss = 0;

  for (let i = 0; i < sideMoves.length; i++) {
    const m = sideMoves[i];
    counts[m.classification]++;
    totalCpLoss += Math.min(m.cpLoss, 600);
    // 각 수별 정확도 (Lichess 수별 정확도 공식 근사)
    const moveAcc = 103.1668 * Math.exp(-0.04354 * m.winLoss) - 3.1669;
    totalAccuracy += Math.max(0, Math.min(100, moveAcc));
  }

  return {
    accuracy: Math.round((totalAccuracy / sideMoves.length) * 10) / 10,
    avgCpLoss: Math.round(totalCpLoss / sideMoves.length),
    counts,
  };
}

/**
 * 현재 대국(MoveRecord 배열) 또는 외부 PGN을 복기 입력 배열로 변환한다.
 */
export function parsePgnForReview(pgnText: string): {
  moves: ReviewInputMove[];
  whiteName: string;
  blackName: string;
  result: string;
} {
  const trimmed = pgnText.trim();
  if (!trimmed) {
    throw new Error('복기할 PGN 기보를 입력해 주세요.');
  }

  // 헤더 정보 추출
  const whiteMatch = trimmed.match(/\[White\s+"([^"]*)"\]/);
  const blackMatch = trimmed.match(/\[Black\s+"([^"]*)"\]/);
  const resultMatch = trimmed.match(/\[Result\s+"([^"]*)"\]/);

  const game = new Chess();
  try {
    game.loadPgn(trimmed);
  } catch {
    // 헤더가 손상되었거나 결과 기호(*)만 있는 경우 수순만 직접 파싱 재시도
    const stripped = trimmed
      .replace(/^\[[^\]]*\]\s*$/gm, ' ')
      .replace(/\{[^}]*\}/g, ' ')
      .replace(/\([^()]*\)/g, ' ')
      .replace(/\$\d+/g, ' ')
      .replace(/\b(1-0|0-1|1\/2-1\/2|\*)\b/g, ' ')
      .trim();

    const tokens = stripped
      .split(/\s+/)
      .map((t) => t.replace(/^\d+\.+/, '').replace(/[!?]+$/g, '').trim())
      .filter((t) => t.length > 0);

    if (tokens.length === 0) {
      throw new Error('올바른 PGN 수순을 찾지 못했습니다.');
    }

    const replay = new Chess();
    for (let i = 0; i < tokens.length; i++) {
      try {
        replay.move(tokens[i]);
      } catch {
        break;
      }
    }
    const verbose = replay.history({ verbose: true });
    if (verbose.length === 0) {
      throw new Error('유효한 체스 수를 읽지 못했습니다.');
    }
    return {
      moves: verbose.map((m, idx) => ({
        moveNumber: Math.floor(idx / 2) + 1,
        color: m.color,
        san: m.san,
        uci: `${m.from}${m.to}${m.promotion ?? ''}`,
        fenBefore: m.before,
        fenAfter: m.after,
      })),
      whiteName: whiteMatch?.[1] || '백',
      blackName: blackMatch?.[1] || '흑',
      result: resultMatch?.[1] || '*',
    };
  }

  const verbose = game.history({ verbose: true });
  if (verbose.length === 0) {
    throw new Error('복기할 수순이 없습니다. 최소 1수 이상 포함된 기보를 넣어 주세요.');
  }

  return {
    moves: verbose.map((m, idx) => ({
      moveNumber: Math.floor(idx / 2) + 1,
      color: m.color,
      san: m.san,
      uci: `${m.from}${m.to}${m.promotion ?? ''}`,
      fenBefore: m.before,
      fenAfter: m.after,
    })),
    whiteName: whiteMatch?.[1] || '백',
    blackName: blackMatch?.[1] || '흑',
    result: resultMatch?.[1] || '*',
  };
}

export interface ReviewProgress {
  current: number;
  total: number;
  lastMoveSan?: string;
}

export interface ReviewOptions {
  depth?: number;
  maxTimeMsPerMove?: number;
  isCancelled?: () => boolean;
  onProgress?: (progress: ReviewProgress) => void;
}

/**
 * 게임 전체의 각 국면을 Stockfish로 분석해 수별 블런더/실수/부정확/최선수 판정 리포트를 만든다.
 * 중복 국면 분석을 피하기 위해 N수 대국에서 N+1개 국면만 순서대로 계산한다.
 */
export async function analyzeGameForReview(
  inputMoves: ReviewInputMove[],
  options: ReviewOptions = {},
): Promise<GameReviewReport | null> {
  if (inputMoves.length === 0) {
    return {
      moves: [],
      white: buildSummary([]),
      black: buildSummary([]),
    };
  }

  const depth = options.depth ?? 11;
  const maxTimeMs = options.maxTimeMsPerMove ?? 650;
  const totalPositions = inputMoves.length + 1;

  const evals: {
    whiteCp: number;
    mate: number | null;
    bestMoveUci: string | null;
  }[] = [];

  for (let i = 0; i < totalPositions; i++) {
    if (options.isCancelled?.()) {
      return null;
    }

    const fen = i < inputMoves.length ? inputMoves[i].fenBefore : inputMoves[i - 1].fenAfter;
    const tempBoard = new Chess(fen);

    if (tempBoard.isGameOver()) {
      let whiteCp = 0;
      let mate: number | null = null;
      if (tempBoard.isCheckmate()) {
        // 현재 차례인 쪽이 체크메이트 당한 상태
        const whiteLost = tempBoard.turn() === 'w';
        whiteCp = whiteLost ? -10000 : 10000;
        mate = 0;
      }
      evals.push({ whiteCp, mate, bestMoveUci: null });
    } else {
      const candidates = await stockfishService.analyzePosition(fen, {
        depth,
        multiPv: 1,
        maxTimeMs,
      });
      if (options.isCancelled?.()) {
        return null;
      }
      const turnIsWhite = tempBoard.turn() === 'w';
      if (candidates.length > 0) {
        const top = candidates[0];
        const whiteCp = turnIsWhite ? top.scoreCp : -top.scoreCp;
        const mate = top.mate === null ? null : turnIsWhite ? top.mate : -top.mate;
        evals.push({ whiteCp, mate, bestMoveUci: top.uci });
      } else {
        evals.push({ whiteCp: 0, mate: null, bestMoveUci: null });
      }
    }

    options.onProgress?.({
      current: i + 1,
      total: totalPositions,
      lastMoveSan: i > 0 ? inputMoves[i - 1].san : undefined,
    });
  }

  const reviewedMoves: MoveReview[] = [];
  for (let i = 0; i < inputMoves.length; i++) {
    const move = inputMoves[i];
    const before = evals[i];
    const after = evals[i + 1];

    const sign = move.color === 'w' ? 1 : -1;
    const cpBeforeMover = before.whiteCp * sign;
    const cpAfterMover = after.whiteCp * sign;
    const cpLoss = Math.max(0, Math.round(cpBeforeMover - cpAfterMover));

    const winBeforeMover = cpToWinPercent(cpBeforeMover);
    const winAfterMover = cpToWinPercent(cpAfterMover);
    const winLoss = Math.max(0, winBeforeMover - winAfterMover);

    // 자신이 이기는 메이트를 놓쳤거나, 상대에게 메이트를 허용한 경우 감지
    const gaveAwayMate =
      (after.mate !== null && after.mate * sign < 0 && !(before.mate !== null && before.mate * sign < 0)) ||
      (before.mate !== null && before.mate * sign > 0 && !(after.mate !== null && after.mate * sign > 0) && cpAfterMover < 400);

    const classification = classifyMove(
      move.uci,
      before.bestMoveUci,
      winLoss,
      cpLoss,
      gaveAwayMate,
    );

    const bestMoveSan = uciToSan(move.fenBefore, before.bestMoveUci);

    reviewedMoves.push({
      ...move,
      plyIndex: i,
      bestMoveUci: before.bestMoveUci,
      bestMoveSan,
      evalBeforeWhiteCp: before.whiteCp,
      evalAfterWhiteCp: after.whiteCp,
      mateAfter: after.mate,
      cpLoss,
      winLoss: Math.round(winLoss * 10) / 10,
      classification,
    });
  }

  const whiteMoves = reviewedMoves.filter((m) => m.color === 'w');
  const blackMoves = reviewedMoves.filter((m) => m.color === 'b');

  return {
    moves: reviewedMoves,
    white: buildSummary(whiteMoves),
    black: buildSummary(blackMoves),
  };
}

/**
 * 판정 등급에 대한 한국어 라벨, 기호, 색상 정보
 */
export const CLASSIFICATION_META: Record<
  MoveClassification,
  { label: string; symbol: string; color: string; bg: string }
> = {
  best: {
    label: '최선수',
    symbol: '★',
    color: '#34d399',
    bg: 'rgba(52, 211, 153, 0.16)',
  },
  good: {
    label: '양호',
    symbol: '○',
    color: '#60a5fa',
    bg: 'rgba(96, 165, 250, 0.16)',
  },
  inaccuracy: {
    label: '부정확',
    symbol: '?!',
    color: '#fbbf24',
    bg: 'rgba(251, 191, 36, 0.16)',
  },
  mistake: {
    label: '실수',
    symbol: '?',
    color: '#fb923c',
    bg: 'rgba(251, 146, 60, 0.18)',
  },
  blunder: {
    label: '블런더',
    symbol: '??',
    color: '#f87171',
    bg: 'rgba(248, 113, 113, 0.2)',
  },
};
