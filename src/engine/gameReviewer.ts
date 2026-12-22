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

export interface ParsedReviewGame {
  /** PGN 내 대국 순번 (1부터 시작) */
  index: number;
  /** 표시용 제목 (예: Event 또는 ChapterName) */
  title: string;
  /** 날짜 */
  date: string;
  /** 오프닝 이름 */
  opening: string;
  whiteName: string;
  blackName: string;
  result: string;
  moves: ReviewInputMove[];
}

/**
 * 다중 PGN 텍스트를 개별 게임 블록(헤더 + 본문)으로 분리한다.
 */
function splitRawPgnBlocks(pgnText: string): { headers: Record<string, string>; body: string; raw: string }[] {
  const normalized = pgnText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const blocks: { headers: Record<string, string>; body: string; raw: string }[] = [];
  let headers: Record<string, string> = {};
  let moveLines: string[] = [];
  let rawLines: string[] = [];
  let inMoves = false;

  const flush = () => {
    const body = moveLines.join(' ').trim();
    if (body.length > 0 || Object.keys(headers).length > 0) {
      blocks.push({ headers, body, raw: rawLines.join('\n').trim() });
    }
    headers = {};
    moveLines = [];
    rawLines = [];
    inMoves = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const headerMatch = line.match(/^\[([A-Za-z0-9_]+)\s+"(.*)"\]$/);
    if (headerMatch) {
      if (inMoves) {
        flush();
      }
      headers[headerMatch[1]] = headerMatch[2];
      rawLines.push(line);
    } else {
      inMoves = true;
      moveLines.push(line);
      rawLines.push(line);
    }
  }
  flush();

  return blocks.filter((b) => b.body.length > 0);
}

/**
 * `[White]`/`[Black]` 헤더가 없을 때 `ChapterName`이나 `Event`의
 * `"최정운-양하윤"` / `"A vs B"` 패턴에서 백/흑 이름을 추론한다.
 */
function resolvePlayerNames(headers: Record<string, string>): {
  whiteName: string;
  blackName: string;
  title: string;
} {
  let whiteName = (headers.White ?? '').trim();
  let blackName = (headers.Black ?? '').trim();
  const chapter = (headers.ChapterName ?? '').trim();
  const event = (headers.Event ?? '').trim();
  const title = chapter || event || '기보 대국';

  const isInvalid = (n: string) => !n || n === '?' || n === 'White' || n === 'Black';

  if (isInvalid(whiteName) || isInvalid(blackName)) {
    const sourceText = chapter || event.replace(/^[^:]+:\s*/, '');
    const pairMatch = sourceText.match(/^(.+?)\s*(?:[-–—]|vs\.?)\s*(.+?)$/i);
    if (pairMatch) {
      if (isInvalid(whiteName)) whiteName = pairMatch[1].trim();
      if (isInvalid(blackName)) blackName = pairMatch[2].trim();
    }
  }

  return {
    whiteName: whiteName && whiteName !== '?' ? whiteName : '백',
    blackName: blackName && blackName !== '?' ? blackName : '흑',
    title,
  };
}

/**
 * 단일 PGN 블록의 수순을 파싱해 ReviewInputMove 배열로 변환한다.
 */
function parseMovesFromBlock(raw: string, body: string): ReviewInputMove[] {
  const game = new Chess();
  try {
    game.loadPgn(raw);
    const verbose = game.history({ verbose: true });
    if (verbose.length > 0) {
      return verbose.map((m, idx) => ({
        moveNumber: Math.floor(idx / 2) + 1,
        color: m.color,
        san: m.san,
        uci: `${m.from}${m.to}${m.promotion ?? ''}`,
        fenBefore: m.before,
        fenAfter: m.after,
      }));
    }
  } catch {
    // 폴백으로 토큰 직접 파싱
  }

  const stripped = body
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\([^()]*\)/g, ' ')
    .replace(/\$\d+/g, ' ')
    .replace(/\b(1-0|0-1|1\/2-1\/2|\*)\b/g, ' ')
    .trim();

  const tokens = stripped
    .split(/\s+/)
    .map((t) => t.replace(/^\d+\.+/, '').replace(/[!?]+$/g, '').trim())
    .filter((t) => t.length > 0);

  const replay = new Chess();
  for (let i = 0; i < tokens.length; i++) {
    try {
      replay.move(tokens[i]);
    } catch {
      break;
    }
  }

  const verbose = replay.history({ verbose: true });
  return verbose.map((m, idx) => ({
    moveNumber: Math.floor(idx / 2) + 1,
    color: m.color,
    san: m.san,
    uci: `${m.from}${m.to}${m.promotion ?? ''}`,
    fenBefore: m.before,
    fenAfter: m.after,
  }));
}

/**
 * 외부 PGN 텍스트(단일 또는 다중 대국)를 전부 파싱해 목록으로 반환한다.
 */
export function parsePgnGamesForReview(pgnText: string): ParsedReviewGame[] {
  const trimmed = pgnText.trim();
  if (!trimmed) {
    throw new Error('복기할 PGN 기보를 입력해 주세요.');
  }

  const blocks = splitRawPgnBlocks(trimmed);
  const games: ParsedReviewGame[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const moves = parseMovesFromBlock(block.raw, block.body);
    if (moves.length === 0) continue;
    const { whiteName, blackName, title } = resolvePlayerNames(block.headers);
    games.push({
      index: games.length + 1,
      title,
      date: (block.headers.Date ?? '').trim(),
      opening: (block.headers.Opening ?? '').trim(),
      whiteName,
      blackName,
      result: (block.headers.Result ?? '*').trim(),
      moves,
    });
  }

  if (games.length === 0) {
    throw new Error('유효한 체스 수순을 찾지 못했습니다. PGN 형식을 확인해 주세요.');
  }

  return games;
}

/**
 * 하위 호환용 단일 게임 파서
 */
export function parsePgnForReview(pgnText: string): ParsedReviewGame {
  return parsePgnGamesForReview(pgnText)[0];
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
