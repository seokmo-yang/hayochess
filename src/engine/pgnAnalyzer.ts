import { Chess } from 'chess.js';
import type {
  DeepStyleProfile,
  DetectedPlayer,
  OpeningBook,
  OpeningMoveStat,
  PersonaProfile,
  PieceColor,
  PieceTypeKey,
  StyleDNA,
  TopOpeningSummary,
} from '../types/chess';

/** 오프닝북에 기록할 최대 반수(플라이) — 초반 15수(30플라이)까지 기보 수순 기억 */
const MAX_OPENING_PLIES = 30;

const PIECE_TYPES: PieceTypeKey[] = ['p', 'n', 'b', 'r', 'q', 'k'];

/**
 * 칸 문자열(예: "c4")과 이동 주체 색상을 받아 "내 시점 기준 0~63 인덱스"로 정규화한다.
 * 백: rank 1 -> row 0, rank 8 -> row 7
 * 흑: rank 8 -> row 0, rank 1 -> row 7 (상하 반전으로 백/흑 기물 배치 패턴 통합 학습)
 */
export function toNormalizedSquareIndex(square: string, color: PieceColor): number {
  const file = square.charCodeAt(0) - 97; // 0(a) ~ 7(h)
  const rank = parseInt(square[1], 10); // 1 ~ 8
  const row = color === 'w' ? rank - 1 : 8 - rank;
  return row * 8 + file;
}

const CENTER_SQUARES = new Set(['d4', 'd5', 'e4', 'e5']);
const EXTENDED_CENTER_SQUARES = new Set(['c4', 'c5', 'd4', 'd5', 'e4', 'e5', 'f4', 'f5']);

interface ParsedRawGame {
  headers: Record<string, string>;
  movesText: string;
}

/**
 * FEN에서 반수 카운터(halfmove)와 전체 수 번호(fullmove)를 제외한 앞 4필드만 추출해
 * 동일 국면(수순 전환 포함)을 하나로 매칭한다.
 */
export function normalizeFen(fen: string): string {
  const parts = fen.split(' ');
  return `${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]}`;
}

/**
 * 다중 게임 PGN 텍스트를 개별 게임 헤더 + 수순 텍스트 배열로 분리한다.
 */
function splitPgnGames(pgnText: string): ParsedRawGame[] {
  const normalized = pgnText.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return [];
  }

  const lines = normalized.split('\n');
  const games: ParsedRawGame[] = [];
  let headers: Record<string, string> = {};
  let moveLines: string[] = [];
  let inMoves = false;

  const flushGame = () => {
    const movesText = moveLines.join(' ').trim();
    if (Object.keys(headers).length > 0 || movesText.length > 0) {
      games.push({ headers, movesText });
    }
    headers = {};
    moveLines = [];
    inMoves = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      continue;
    }

    const headerMatch = line.match(/^\[([A-Za-z0-9_]+)\s+"(.*)"\]$/);
    if (headerMatch) {
      if (inMoves) {
        flushGame();
      }
      headers[headerMatch[1]] = headerMatch[2];
    } else {
      inMoves = true;
      moveLines.push(line);
    }
  }
  flushGame();

  return games;
}

/**
 * PGN 수순 문자열에서 주석({ ... }), 변형(( ... )), NAG($1), 수 번호(1., 1...) 및 결과를 제거하고
 * 순수 SAN 토큰 배열만 추출한다.
 */
function extractSanTokens(movesText: string): string[] {
  // 중괄호 주석 및 세미콜론 주석 제거
  let cleaned = movesText.replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ');

  // 괄호 변형 수순(중첩 포함) 제거
  let prev = '';
  while (prev !== cleaned) {
    prev = cleaned;
    cleaned = cleaned.replace(/\([^()]*\)/g, ' ');
  }

  const rawTokens = cleaned.split(/\s+/);
  const tokens: string[] = [];

  for (let i = 0; i < rawTokens.length; i++) {
    let tok = rawTokens[i].trim();
    if (!tok) continue;
    // 결과 기호 제외
    if (tok === '1-0' || tok === '0-1' || tok === '1/2-1/2' || tok === '*') continue;
    // NAG ($1, $2 등) 제외
    if (tok.startsWith('$')) continue;
    // 앞쪽 수 번호 제거 (예: "1.e4" -> "e4", "12...Nf6" -> "Nf6")
    tok = tok.replace(/^\d+\.+/, '');
    if (!tok) continue;
    // 느낌표/물음표 주석 기호 제거 (예: "Qh5+!" -> "Qh5+")
    tok = tok.replace(/[!?]+$/g, '');
    if (!tok) continue;
    tokens.push(tok);
  }

  return tokens;
}

/**
 * PGN 파일에 등장하는 모든 플레이어 목록과 판수, 평균 Elo를 빠르게 추출한다.
 */
export function extractPlayersFromPgn(pgnText: string): DetectedPlayer[] {
  const games = splitPgnGames(pgnText);
  const map = new Map<
    string,
    { whiteGames: number; blackGames: number; eloSum: number; eloCount: number }
  >();

  const recordPlayer = (name: string | undefined, color: PieceColor, eloStr: string | undefined) => {
    if (!name || name === '?') return;
    const trimmed = name.trim();
    if (!trimmed) return;

    let entry = map.get(trimmed);
    if (!entry) {
      entry = { whiteGames: 0, blackGames: 0, eloSum: 0, eloCount: 0 };
      map.set(trimmed, entry);
    }

    if (color === 'w') entry.whiteGames++;
    else entry.blackGames++;

    if (eloStr) {
      const parsed = parseInt(eloStr, 10);
      if (!Number.isNaN(parsed) && parsed >= 300 && parsed <= 3500) {
        entry.eloSum += parsed;
        entry.eloCount++;
      }
    }
  };

  for (let i = 0; i < games.length; i++) {
    const h = games[i].headers;
    recordPlayer(h.White, 'w', h.WhiteElo);
    recordPlayer(h.Black, 'b', h.BlackElo);
  }

  const players: DetectedPlayer[] = [];
  map.forEach((val, name) => {
    players.push({
      name,
      games: val.whiteGames + val.blackGames,
      whiteGames: val.whiteGames,
      blackGames: val.blackGames,
      avgElo: val.eloCount > 0 ? Math.round(val.eloSum / val.eloCount) : null,
    });
  });

  players.sort((a, b) => b.games - a.games);
  return players;
}

/**
 * 두 칸 사이의 체비쇼프 거리(킹 이동 거리)를 반환한다.
 */
function squareDistance(sq1: string, sq2: string): number {
  const f1 = sq1.charCodeAt(0) - 97;
  const r1 = parseInt(sq1[1], 10);
  const f2 = sq2.charCodeAt(0) - 97;
  const r2 = parseInt(sq2[1], 10);
  return Math.max(Math.abs(f1 - f2), Math.abs(r1 - r2));
}

/**
 * 현재 보드에서 특정 색상의 킹 위치(예: "g8")를 찾는다.
 */
function findKingSquare(chess: Chess, color: PieceColor): string | null {
  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const piece = board[r][f];
      if (piece && piece.type === 'k' && piece.color === color) {
        return piece.square;
      }
    }
  }
  return null;
}

/**
 * 0~100 범위로 클램프 및 표본 수 기반 베이지안 스무딩(극단치 방지)을 적용한다.
 */
function smoothScore(rawScore: number, gamesCount: number, prior = 50): number {
  const clamped = Math.max(5, Math.min(98, rawScore));
  const weight = gamesCount / (gamesCount + 5);
  return Math.round(clamped * weight + prior * (1 - weight));
}

export interface AnalyzePgnOptions {
  /** 화면에 표시할 이름 (미지정 시 targetPlayer 사용) */
  displayName?: string;
  /** 사용자 메모 */
  description?: string;
  /** 수동 기력 오버라이드 (PGN에 Elo 헤더가 없을 때 유용) */
  eloOverride?: number | null;
}

/**
 * PGN 텍스트에서 특정 플레이어의 게임을 전부 분석해 PersonaProfile을 생성한다.
 */
export function analyzePgnForPlayer(
  pgnText: string,
  targetPlayer: string,
  options: AnalyzePgnOptions = {},
): PersonaProfile {
  const rawGames = splitPgnGames(pgnText);
  const targetLower = targetPlayer.trim().toLowerCase();

  const openingBook: OpeningBook = {};
  const whiteOpeningLines = new Map<string, { count: number; wins: number; draws: number }>();
  const blackOpeningLines = new Map<string, { count: number; wins: number; draws: number }>();

  let gamesAnalyzed = 0;
  let whiteGames = 0;
  let blackGames = 0;
  let wins = 0;
  let draws = 0;
  let losses = 0;
  let eloSum = 0;
  let eloCount = 0;

  // 스타일 통계 누적 변수
  let totalTargetMoves = 0;
  let totalGamePlies = 0;
  let checkMoves = 0;
  let captureMoves = 0;
  let deepInvasionMoves = 0;
  let nearEnemyKingMoves = 0;
  let centerMoves = 0;
  let consecutiveTradeMoves = 0;

  let castledGames = 0;
  let earlyCastleGames = 0;
  let kingsideCastles = 0;
  let queensideCastles = 0;
  let oppositeCastleGames = 0;

  let earlyQueenTradeGames = 0;
  let gamesWithEnoughPliesForQueen = 0;

  // 심층 스타일(v2) 누적 변수: 64칸 기물 배치 히트맵, 기물 활용 비율, 비숍/나이트 선호, 전개 방향
  const pieceSquareCounts: Record<PieceTypeKey, number[]> = {
    p: new Array<number>(64).fill(0),
    n: new Array<number>(64).fill(0),
    b: new Array<number>(64).fill(0),
    r: new Array<number>(64).fill(0),
    q: new Array<number>(64).fill(0),
    k: new Array<number>(64).fill(0),
  };
  const pieceMoveCounts: Record<PieceTypeKey, number> = {
    p: 0,
    n: 0,
    b: 0,
    r: 0,
    q: 0,
    k: 0,
  };
  let flankQueensideMoves = 0;
  let flankCenterMoves = 0;
  let flankKingsideMoves = 0;
  let bishopMinusKnightSum = 0;
  let minorPieceSampleGames = 0;

  for (let gIdx = 0; gIdx < rawGames.length; gIdx++) {
    const raw = rawGames[gIdx];
    const whiteName = (raw.headers.White ?? '').trim();
    const blackName = (raw.headers.Black ?? '').trim();

    let targetColor: PieceColor | null = null;
    if (whiteName.toLowerCase() === targetLower) {
      targetColor = 'w';
    } else if (blackName.toLowerCase() === targetLower) {
      targetColor = 'b';
    } else {
      continue;
    }

    const tokens = extractSanTokens(raw.movesText);
    if (tokens.length < 4) {
      continue;
    }

    // 결과 판정
    const resultStr = raw.headers.Result ?? '*';
    let outcome: 'win' | 'draw' | 'loss' = 'draw';
    if (resultStr === '1-0') {
      outcome = targetColor === 'w' ? 'win' : 'loss';
    } else if (resultStr === '0-1') {
      outcome = targetColor === 'b' ? 'win' : 'loss';
    }

    // Elo 수집
    const eloHeader = targetColor === 'w' ? raw.headers.WhiteElo : raw.headers.BlackElo;
    if (eloHeader) {
      const parsedElo = parseInt(eloHeader, 10);
      if (!Number.isNaN(parsedElo) && parsedElo >= 300 && parsedElo <= 3500) {
        eloSum += parsedElo;
        eloCount++;
      }
    }

    const chess = new Chess();
    let targetCastledSide: 'k' | 'q' | null = null;
    let enemyCastledSide: 'k' | 'q' | null = null;
    let targetEarlyCastled = false;
    let queenTradedEarly = false;
    let prevWasCapture = false;
    let validPlies = 0;
    const openingSans: string[] = [];

    for (let ply = 0; ply < tokens.length; ply++) {
      const fenBefore = chess.fen();
      const moverColor = chess.turn();
      let moveResult;
      try {
        moveResult = chess.move(tokens[ply]);
      } catch {
        // PGN 중간에 비표준/손상된 수가 있으면 해당 시점까지만 반영
        break;
      }
      if (!moveResult) {
        break;
      }

      validPlies++;
      if (openingSans.length < 6) {
        openingSans.push(moveResult.san);
      }

      const isCastleK = moveResult.flags.includes('k');
      const isCastleQ = moveResult.flags.includes('q');
      const isCapture = moveResult.flags.includes('c') || moveResult.flags.includes('e');
      const uci = `${moveResult.from}${moveResult.to}${moveResult.promotion ?? ''}`;

      if (moverColor === targetColor) {
        totalTargetMoves++;

        // 1. 오프닝북 누적
        if (ply < MAX_OPENING_PLIES) {
          const fenKey = normalizeFen(fenBefore);
          let list = openingBook[fenKey];
          if (!list) {
            list = [];
            openingBook[fenKey] = list;
          }
          let existing: OpeningMoveStat | undefined;
          for (let k = 0; k < list.length; k++) {
            if (list[k].uci === uci) {
              existing = list[k];
              break;
            }
          }
          if (!existing) {
            existing = { uci, san: moveResult.san, count: 0, wins: 0, draws: 0, losses: 0 };
            list.push(existing);
          }
          existing.count++;
          if (outcome === 'win') existing.wins++;
          else if (outcome === 'draw') existing.draws++;
          else existing.losses++;
        }

        // 2. 스타일 지표 누적
        if (chess.inCheck()) {
          checkMoves++;
        }
        if (isCapture) {
          captureMoves++;
          if (prevWasCapture) {
            consecutiveTradeMoves++;
          }
        }

        // 상대 진영 침투 여부 (백은 5~8랭크, 흑은 1~4랭크)
        const destRank = parseInt(moveResult.to[1], 10);
        if ((targetColor === 'w' && destRank >= 5) || (targetColor === 'b' && destRank <= 4)) {
          deepInvasionMoves++;
        }

        // 상대 킹 주변(거리 2 이내) 압박 여부
        const enemyColor: PieceColor = targetColor === 'w' ? 'b' : 'w';
        const enemyKingSq = findKingSquare(chess, enemyColor);
        if (enemyKingSq && squareDistance(moveResult.to, enemyKingSq) <= 2) {
          nearEnemyKingMoves++;
        }

        // 중앙 지배
        if (CENTER_SQUARES.has(moveResult.to)) {
          centerMoves += 1.2;
        } else if (EXTENDED_CENTER_SQUARES.has(moveResult.to)) {
          centerMoves += 0.5;
        }

        // 심층 스타일(v2): 64칸 기물별 배치 히트맵, 기물 이동 빈도, 전개 방향(퀸사이드/중앙/킹사이드)
        const movedPiece = moveResult.piece as PieceTypeKey;
        const normSqIdx = toNormalizedSquareIndex(moveResult.to, targetColor);
        if (normSqIdx >= 0 && normSqIdx < 64) {
          pieceSquareCounts[movedPiece][normSqIdx]++;
        }
        pieceMoveCounts[movedPiece]++;

        const destFile = moveResult.to.charCodeAt(0) - 97; // 0(a)~7(h)
        if (destFile <= 2) flankQueensideMoves++;
        else if (destFile <= 4) flankCenterMoves++;
        else flankKingsideMoves++;

        // 캐슬링 기록
        if (isCastleK || isCastleQ) {
          targetCastledSide = isCastleK ? 'k' : 'q';
          if (ply <= 26) {
            targetEarlyCastled = true;
          }
        }
      } else {
        if (isCastleK || isCastleQ) {
          enemyCastledSide = isCastleK ? 'k' : 'q';
        }
      }

      // 25수(50플라이) 이내 퀸 교환 감지
      if (ply < 50 && moveResult.captured === 'q') {
        queenTradedEarly = true;
      }

      prevWasCapture = isCapture;
    }

    if (validPlies < 6) {
      continue;
    }

    gamesAnalyzed++;
    totalGamePlies += validPlies;
    if (targetColor === 'w') whiteGames++;
    else blackGames++;

    if (outcome === 'win') wins++;
    else if (outcome === 'draw') draws++;
    else losses++;

    if (targetCastledSide) {
      castledGames++;
      if (targetCastledSide === 'k') kingsideCastles++;
      else queensideCastles++;
      if (targetEarlyCastled) earlyCastleGames++;
      if (enemyCastledSide && enemyCastledSide !== targetCastledSide) {
        oppositeCastleGames++;
      }
    }

    if (validPlies >= 30) {
      gamesWithEnoughPliesForQueen++;
      if (queenTradedEarly) {
        earlyQueenTradeGames++;
      }

      // 중반 이후 보드에 남아있는 비숍 vs 나이트 개수로 기물 보존 취향 측정
      let remainingBishops = 0;
      let remainingKnights = 0;
      const finalBoard = chess.board();
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const sqPiece = finalBoard[r][f];
          if (sqPiece && sqPiece.color === targetColor) {
            if (sqPiece.type === 'b') remainingBishops++;
            else if (sqPiece.type === 'n') remainingKnights++;
          }
        }
      }
      bishopMinusKnightSum += remainingBishops - remainingKnights;
      minorPieceSampleGames++;
    }

    // 대표 오프닝 수순 집계 (최대 6플라이)
    if (openingSans.length >= 4) {
      const lineStr = formatOpeningLine(openingSans);
      const targetMap = targetColor === 'w' ? whiteOpeningLines : blackOpeningLines;
      const cur = targetMap.get(lineStr) ?? { count: 0, wins: 0, draws: 0 };
      cur.count++;
      if (outcome === 'win') cur.wins++;
      else if (outcome === 'draw') cur.draws++;
      targetMap.set(lineStr, cur);
    }
  }

  if (gamesAnalyzed === 0) {
    throw new Error(`"${targetPlayer}" 플레이어의 유효한 기보를 찾지 못했습니다.`);
  }

  // 오프닝북 각 항목을 빈도순으로 정렬
  const bookKeys = Object.keys(openingBook);
  for (let i = 0; i < bookKeys.length; i++) {
    openingBook[bookKeys[i]].sort((a, b) => b.count - a.count);
  }

  const movesDenom = Math.max(1, totalTargetMoves);
  const checkRate = checkMoves / movesDenom; // 일반 0.04 ~ 0.14
  const captureRate = captureMoves / movesDenom; // 일반 0.15 ~ 0.28
  const invasionRate = deepInvasionMoves / movesDenom; // 일반 0.25 ~ 0.50
  const nearKingRate = nearEnemyKingMoves / movesDenom; // 일반 0.05 ~ 0.20
  const centerRate = centerMoves / movesDenom; // 일반 0.15 ~ 0.35
  const tradeChainRate = consecutiveTradeMoves / movesDenom; // 일반 0.05 ~ 0.14
  const castleRate = castledGames / gamesAnalyzed;
  const earlyCastleRate = earlyCastleGames / gamesAnalyzed;
  const oppositeRate = oppositeCastleGames / gamesAnalyzed;
  const earlyQueenTradeRate =
    gamesWithEnoughPliesForQueen > 0
      ? earlyQueenTradeGames / gamesWithEnoughPliesForQueen
      : 0.35;

  // 각 지표를 0~100 스케일로 정규화하고 베이지안 스무딩 적용
  const style: StyleDNA = {
    aggression: smoothScore(
      checkRate * 320 + invasionRate * 95 + nearKingRate * 220,
      gamesAnalyzed,
    ),
    tradeTendency: smoothScore(
      captureRate * 240 + tradeChainRate * 260,
      gamesAnalyzed,
    ),
    queenTradeAversion: smoothScore(
      (1 - earlyQueenTradeRate) * 100,
      gamesAnalyzed,
    ),
    kingSafetyFocus: smoothScore(
      castleRate * 55 + earlyCastleRate * 55,
      gamesAnalyzed,
    ),
    tacticalSharpness: smoothScore(
      checkRate * 280 + captureRate * 140 + oppositeRate * 120,
      gamesAnalyzed,
    ),
    centerControl: smoothScore(centerRate * 270, gamesAnalyzed),
  };

  const estimatedElo =
    options.eloOverride ??
    (eloCount > 0 ? Math.round(eloSum / eloCount) : 1350);

  const confidence: 'low' | 'medium' | 'high' =
    gamesAnalyzed >= 30 ? 'high' : gamesAnalyzed >= 10 ? 'medium' : 'low';

  const summaryText = options.description?.trim() || buildAutoDescription(style);

  // 심층 스타일(v2) 정규화
  const pieceSquareHeat: Record<PieceTypeKey, number[]> = {
    p: new Array<number>(64).fill(0),
    n: new Array<number>(64).fill(0),
    b: new Array<number>(64).fill(0),
    r: new Array<number>(64).fill(0),
    q: new Array<number>(64).fill(0),
    k: new Array<number>(64).fill(0),
  };
  const pieceMoveShare: Record<PieceTypeKey, number> = {
    p: 0,
    n: 0,
    b: 0,
    r: 0,
    q: 0,
    k: 0,
  };

  for (let i = 0; i < PIECE_TYPES.length; i++) {
    const pt = PIECE_TYPES[i];
    const counts = pieceSquareCounts[pt];
    let maxVal = 0;
    for (let sq = 0; sq < 64; sq++) {
      if (counts[sq] > maxVal) maxVal = counts[sq];
    }
    if (maxVal > 0) {
      for (let sq = 0; sq < 64; sq++) {
        pieceSquareHeat[pt][sq] = Math.round((counts[sq] / maxVal) * 100);
      }
    }
    pieceMoveShare[pt] = Math.round((pieceMoveCounts[pt] / movesDenom) * 100);
  }

  const avgBishopDiff =
    minorPieceSampleGames > 0 ? bishopMinusKnightSum / minorPieceSampleGames : 0;
  // avgBishopDiff가 +0.5 이상이면 강한 비숍 선호, -0.5 이하면 강한 나이트 선호
  const bishopOverKnight = smoothScore(50 + avgBishopDiff * 55, minorPieceSampleGames, 50);

  const flankTotal = Math.max(1, flankQueensideMoves + flankCenterMoves + flankKingsideMoves);
  const qPct = Math.round((flankQueensideMoves / flankTotal) * 100);
  const cPct = Math.round((flankCenterMoves / flankTotal) * 100);
  const kPct = Math.max(0, 100 - qPct - cPct);

  const deepStyle: DeepStyleProfile = {
    pieceSquareHeat,
    pieceMoveShare,
    bishopOverKnight,
    flankPreference: {
      queenside: qPct,
      center: cPct,
      kingside: kPct,
    },
  };

  return {
    id: `persona_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: options.displayName?.trim() || targetPlayer.trim(),
    description: summaryText,
    targetPlayer: targetPlayer.trim(),
    source: 'local',
    gamesAnalyzed,
    estimatedElo,
    style,
    deepStyle,
    openingBook,
    stats: {
      whiteGames,
      blackGames,
      wins,
      draws,
      losses,
      avgMovesPerGame: Math.round(totalGamePlies / gamesAnalyzed / 2),
      kingsideCastleRate: Math.round((kingsideCastles / gamesAnalyzed) * 100),
      queensideCastleRate: Math.round((queensideCastles / gamesAnalyzed) * 100),
      topWhiteOpenings: summarizeTopOpenings(whiteOpeningLines, 'w'),
      topBlackOpenings: summarizeTopOpenings(blackOpeningLines, 'b'),
      confidence,
    },
    createdAt: new Date().toISOString(),
  };
}

function formatOpeningLine(sans: string[]): string {
  const parts: string[] = [];
  for (let i = 0; i < sans.length; i += 2) {
    const moveNum = Math.floor(i / 2) + 1;
    const white = sans[i];
    const black = sans[i + 1];
    parts.push(black ? `${moveNum}.${white} ${black}` : `${moveNum}.${white}`);
  }
  return parts.join(' ');
}

function summarizeTopOpenings(
  map: Map<string, { count: number; wins: number; draws: number }>,
  color: PieceColor,
): TopOpeningSummary[] {
  return Array.from(map.entries())
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 4)
    .map(([moves, stat]) => ({
      moves,
      color,
      count: stat.count,
      winRate: Math.round(((stat.wins + stat.draws * 0.5) / stat.count) * 100),
    }));
}

/**
 * 추출된 스타일 DNA를 바탕으로 따님이 직관적으로 이해할 수 있는 한 줄 요약을 생성한다.
 */
export function buildAutoDescription(style: StyleDNA): string {
  const traits: string[] = [];

  if (style.aggression >= 65) traits.push('공격적인 압박');
  else if (style.aggression <= 38) traits.push('차분한 포지션 운영');

  if (style.queenTradeAversion >= 68) traits.push('퀸을 살려두는 복잡한 싸움 선호');
  else if (style.queenTradeAversion <= 38) traits.push('빠른 퀸 교환·엔드게임 지향');

  if (style.tradeTendency >= 65) traits.push('적극적인 기물 교환');
  if (style.kingSafetyFocus >= 68) traits.push('견고한 캐슬링 수비');
  if (style.tacticalSharpness >= 68) traits.push('날카로운 전술 성향');
  if (style.centerControl >= 65) traits.push('탄탄한 중앙 지배');

  if (traits.length === 0) {
    return '공격과 수비가 고르게 균형 잡힌 올라운더 스타일';
  }
  return `${traits.slice(0, 3).join(' · ')} 스타일`;
}
