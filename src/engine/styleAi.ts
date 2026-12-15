import { Chess } from 'chess.js';
import { normalizeFen, toNormalizedSquareIndex } from './pgnAnalyzer';
import { stockfishService } from './stockfishService';
import type {
  EngineCandidate,
  MoveDecision,
  OpeningMoveStat,
  PersonaProfile,
  PieceColor,
  PieceTypeKey,
} from '../types/chess';

const CENTER_SQUARES = new Set(['d4', 'd5', 'e4', 'e5']);

/** 일반 체스 평균 기물별 이동 비율(%) — 개인 편차 계산 기준 */
const BASELINE_PIECE_SHARE: Record<PieceTypeKey, number> = {
  p: 27,
  n: 18,
  b: 16,
  r: 16,
  q: 13,
  k: 10,
};

const PIECE_KO_NAME: Record<PieceTypeKey, string> = {
  p: '폰',
  n: '나이트',
  b: '비숍',
  r: '룩',
  q: '퀸',
  k: '킹',
};

export interface StyleAiOptions {
  /** 페르소나 추정 Elo에 더하거나 뺄 난이도 보정값 (예: -300 ~ +300) */
  eloOffset?: number;
  /** 스타일 반영 강도 (0.0 ~ 1.0, 기본 0.8) */
  styleStrength?: number;
}

/**
 * UCI 문자열(예: "e2e4", "e7e8q")을 chess.js move 객체로 변환한다.
 */
function parseUci(uci: string): { from: string; to: string; promotion?: 'q' | 'r' | 'b' | 'n' } {
  return {
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    promotion: uci.length >= 5 ? (uci[4] as 'q' | 'r' | 'b' | 'n') : undefined,
  };
}

/**
 * 두 칸 사이의 체비쇼프 거리
 */
function squareDistance(sq1: string, sq2: string): number {
  const f1 = sq1.charCodeAt(0) - 97;
  const r1 = parseInt(sq1[1], 10);
  const f2 = sq2.charCodeAt(0) - 97;
  const r2 = parseInt(sq2[1], 10);
  return Math.max(Math.abs(f1 - f2), Math.abs(r1 - r2));
}

function findKingSquare(chess: Chess, color: PieceColor): string | null {
  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const p = board[r][f];
      if (p && p.type === 'k' && p.color === color) {
        return p.square;
      }
    }
  }
  return null;
}

/**
 * 1단계: 페르소나의 오프닝북에서 현재 국면에 해당하는 수를 확률적으로 선택한다.
 */
function pickOpeningBookMove(
  chess: Chess,
  persona: PersonaProfile,
): { stat: OpeningMoveStat; totalCount: number; probabilityPct: number } | null {
  const fenKey = normalizeFen(chess.fen());
  const bookMoves = persona.openingBook[fenKey];
  if (!bookMoves || bookMoves.length === 0) {
    return null;
  }

  // 현재 국면에서 실제 합법 수인지 검증
  const legalUcis = new Set(
    chess.moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ''}`),
  );
  const validMoves = bookMoves.filter((m) => legalUcis.has(m.uci));
  if (validMoves.length === 0) {
    return null;
  }

  let totalCount = 0;
  for (let i = 0; i < validMoves.length; i++) {
    totalCount += validMoves[i].count;
  }

  // 빈도 기반 가중 랜덤 선택
  let roll = Math.random() * totalCount;
  let chosen = validMoves[0];
  for (let i = 0; i < validMoves.length; i++) {
    roll -= validMoves[i].count;
    if (roll <= 0) {
      chosen = validMoves[i];
      break;
    }
  }

  const probabilityPct = Math.round((chosen.count / totalCount) * 100);
  return { stat: chosen, totalCount, probabilityPct };
}

/**
 * 목표 Elo에 따라 최선수 대비 허용할 최대 센티폰 손실과 탐색 깊이를 계산한다.
 */
function getEloParams(targetElo: number): {
  maxCpLoss: number;
  depth: number;
  temperature: number;
} {
  const elo = Math.max(600, Math.min(2600, targetElo));

  if (elo < 900) {
    return { maxCpLoss: 300, depth: 8, temperature: 110 };
  }
  if (elo < 1200) {
    return { maxCpLoss: 190, depth: 10, temperature: 75 };
  }
  if (elo < 1500) {
    return { maxCpLoss: 115, depth: 11, temperature: 50 };
  }
  if (elo < 1800) {
    return { maxCpLoss: 65, depth: 12, temperature: 32 };
  }
  if (elo < 2100) {
    return { maxCpLoss: 35, depth: 13, temperature: 20 };
  }
  return { maxCpLoss: 18, depth: 14, temperature: 12 };
}

interface ScoredCandidate {
  candidate: EngineCandidate;
  san: string;
  styleBonusCp: number;
  totalScore: number;
  dominantReason: string;
  dominantTag: string;
}

/**
 * 후보 수 하나를 임시 보드에서 실행해 보고 페르소나의 스타일 DNA와 얼마나 일치하는지 점수를 매긴다.
 */
function scoreCandidateByStyle(
  baseFen: string,
  candidate: EngineCandidate,
  persona: PersonaProfile,
  styleStrength: number,
): ScoredCandidate | null {
  const temp = new Chess(baseFen);
  const aiColor = temp.turn();
  const enemyColor: PieceColor = aiColor === 'w' ? 'b' : 'w';

  let moveRes;
  try {
    moveRes = temp.move(parseUci(candidate.uci));
  } catch {
    return null;
  }
  if (!moveRes) {
    return null;
  }

  const dna = persona.style;
  const isCapture = moveRes.flags.includes('c') || moveRes.flags.includes('e');
  const isCastleK = moveRes.flags.includes('k');
  const isCastleQ = moveRes.flags.includes('q');
  const isCheck = temp.inCheck();

  let bonus = 0;
  let bestFeatureScore = 0;
  let dominantReason = '기력 수준에 맞는 균형 잡힌 수 선택';
  let dominantTag = '균형 운영';

  const applyFeature = (delta: number, reason: string, tag: string) => {
    bonus += delta;
    if (delta > bestFeatureScore) {
      bestFeatureScore = delta;
      dominantReason = reason;
      dominantTag = tag;
    }
  };

  // 1. 공격성 & 전술: 체크
  if (isCheck) {
    const aggFactor = ((dna.aggression - 50) + (dna.tacticalSharpness - 50)) * 0.5;
    applyFeature(
      aggFactor * 1.1,
      '체크로 상대 킹을 몰아붙이는 공격 성향 반영',
      '공격 압박',
    );
  }

  // 2. 공격성: 상대 킹 주변(거리 2 이내) 압박
  const enemyKingSq = findKingSquare(temp, enemyColor);
  if (enemyKingSq && squareDistance(moveRes.to, enemyKingSq) <= 2) {
    const delta = (dna.aggression - 48) * 0.9;
    applyFeature(
      delta,
      '상대 킹 근처로 기물을 몰아 압박하는 스타일 반영',
      '킹 압박',
    );
  }

  // 3. 공격성: 상대 진영 침투
  const destRank = parseInt(moveRes.to[1], 10);
  if ((aiColor === 'w' && destRank >= 5) || (aiColor === 'b' && destRank <= 4)) {
    const delta = (dna.aggression - 50) * 0.5;
    applyFeature(
      delta,
      '상대 진영으로 과감하게 전진하는 스타일 반영',
      '전진 압박',
    );
  }

  // 4. 기물 교환 성향 & 퀸 유지 성향
  if (isCapture) {
    if (moveRes.captured === 'q') {
      // 퀸 유지 성향이 높으면 퀸 교환에 패널티, 낮으면 보너스
      const delta = (50 - dna.queenTradeAversion) * 1.4;
      applyFeature(
        delta,
        delta >= 0
          ? '퀸을 교환해 엔드게임으로 단순화하는 스타일 반영'
          : '퀸을 살려두고 복잡한 싸움을 이어가는 스타일 반영',
        delta >= 0 ? '단순화' : '퀸 유지',
      );
    } else {
      const delta = (dna.tradeTendency - 50) * 0.85;
      applyFeature(
        delta,
        delta >= 0
          ? '적극적으로 기물을 교환하는 스타일 반영'
          : '기물 교환을 아끼며 긴장을 유지하는 스타일 반영',
        delta >= 0 ? '기물 교환' : '긴장 유지',
      );
    }
  }

  // 5. 수비·안정성: 캐슬링 선호 (특히 기보의 킹/퀸사이드 캐슬링 방향까지 반영)
  if (isCastleK || isCastleQ) {
    let delta = (dna.kingSafetyFocus - 42) * 1.1;
    if (isCastleK && persona.stats.kingsideCastleRate >= 50) {
      delta += 18;
    } else if (isCastleQ && persona.stats.queensideCastleRate >= 25) {
      delta += 22;
    }
    applyFeature(
      delta,
      isCastleQ
        ? '퀸사이드 캐슬링으로 날카롭게 전개하는 습관 반영'
        : '킹을 빠르게 안전지대로 옮기는 수비 성향 반영',
      '킹 안전',
    );
  }

  // 6. 중앙 지배력
  if (CENTER_SQUARES.has(moveRes.to)) {
    const delta = (dna.centerControl - 48) * 0.8;
    applyFeature(
      delta,
      '중앙 핵심 칸을 장악하려는 포지션 스타일 반영',
      '중앙 지배',
    );
  }

  // 7~10. 심층 스타일(v2): 조용한 중반 턴에서도 기보 주인의 고유 습관을 강하게 반영
  const deep = persona.deepStyle;
  if (deep) {
    const movedPiece = moveRes.piece as PieceTypeKey;
    const pieceKo = PIECE_KO_NAME[movedPiece];

    // 7. 64칸 기물별 선호 배치 칸 히트맵 (Piece-Square Preference)
    const normSq = toNormalizedSquareIndex(moveRes.to, aiColor);
    const heat = deep.pieceSquareHeat[movedPiece]?.[normSq] ?? 0;
    if (heat >= 35) {
      const heatBonus = (heat - 25) * 0.52;
      applyFeature(
        heatBonus,
        `기보에서 ${pieceKo}을(를) ${moveRes.to} 칸에 자주 배치하는 습관 반영`,
        '배치 습관',
      );
    }

    // 8. 기물별 활용 빈도 선호 (평균 대비 유독 자주 움직이는 기물 가산점)
    const shareDiff =
      (deep.pieceMoveShare[movedPiece] ?? BASELINE_PIECE_SHARE[movedPiece]) -
      BASELINE_PIECE_SHARE[movedPiece];
    if (Math.abs(shareDiff) >= 3) {
      applyFeature(
        shareDiff * 2.2,
        `평소 ${pieceKo} 활용 비중이 높은 플레이 습관 반영`,
        `${pieceKo} 선호`,
      );
    }

    // 9. 비숍 vs 나이트 교환 취향
    if (isCapture && (movedPiece === 'b' || movedPiece === 'n')) {
      const captured = moveRes.captured;
      if (movedPiece === 'b' && captured === 'n') {
        // 비숍으로 나이트를 잡는 교환: 비숍 선호형은 기피(-), 나이트 선호형은 선호(+)
        const delta = (50 - deep.bishopOverKnight) * 0.9;
        applyFeature(
          delta,
          delta >= 0
            ? '나이트를 중시해 비숍-나이트 교환을 선호하는 취향 반영'
            : '비숍을 아끼고 유지하려는 기물 취향 반영',
          delta >= 0 ? '나이트 선호' : '비숍 보존',
        );
      } else if (movedPiece === 'n' && captured === 'b') {
        // 나이트로 비숍을 잡는 교환: 비숍 선호형은 선호(+), 나이트 선호형은 기피(-)
        const delta = (deep.bishopOverKnight - 50) * 0.9;
        applyFeature(
          delta,
          delta >= 0
            ? '상대 비숍을 제거하고 내 비숍을 살리는 취향 반영'
            : '나이트를 오래 살려두려는 기물 취향 반영',
          delta >= 0 ? '비숍 우위' : '나이트 보존',
        );
      }
    }

    // 10. 전개 방향(측면) 선호도 (퀸사이드 a~c / 중앙 d~e / 킹사이드 f~h)
    const destFile = moveRes.to.charCodeAt(0) - 97;
    if (destFile <= 2) {
      const diff = deep.flankPreference.queenside - 33;
      if (Math.abs(diff) >= 4) {
        applyFeature(
          diff * 1.4,
          '퀸사이드 측면 확장을 선호하는 전개 스타일 반영',
          '퀸사이드 전개',
        );
      }
    } else if (destFile >= 5) {
      const diff = deep.flankPreference.kingside - 33;
      if (Math.abs(diff) >= 4) {
        applyFeature(
          diff * 1.4,
          '킹사이드 측면 공략을 선호하는 전개 스타일 반영',
          '킹사이드 전개',
        );
      }
    }
  }

  const scaledBonus = bonus * styleStrength;
  const totalScore = candidate.scoreCp + scaledBonus;

  return {
    candidate,
    san: moveRes.san,
    styleBonusCp: Math.round(scaledBonus),
    totalScore,
    dominantReason,
    dominantTag,
  };
}

/**
 * 페르소나의 오프닝북 + 스타일 DNA + Stockfish MultiPV를 결합해 최종 AI 수를 결정한다.
 */
export async function chooseStyledMove(
  chess: Chess,
  persona: PersonaProfile,
  options: StyleAiOptions = {},
): Promise<MoveDecision> {
  const aiColor = chess.turn();
  const styleStrength = options.styleStrength ?? 0.85;
  const effectiveElo = persona.estimatedElo + (options.eloOffset ?? 0);

  // 1단계: 기보 오프닝북 우선 조회
  const bookPick = pickOpeningBookMove(chess, persona);
  if (bookPick) {
    return {
      uci: bookPick.stat.uci,
      san: bookPick.stat.san,
      fromOpeningBook: true,
      reason: `기보 오프닝북 일치 (총 ${bookPick.totalCount}회 중 ${bookPick.stat.count}회, ${bookPick.probabilityPct}%)`,
      tag: '기보 오프닝',
      whiteEvalCp: null,
    };
  }

  // 2단계: Stockfish MultiPV 분석
  const { maxCpLoss, depth, temperature } = getEloParams(effectiveElo);
  const fen = chess.fen();
  const candidates = await stockfishService.analyzePosition(fen, {
    depth,
    multiPv: 10,
    maxTimeMs: 1300,
  });

  if (candidates.length === 0) {
    // 비상 폴백: 합법 수 중 첫 번째
    const legal = chess.moves({ verbose: true });
    if (legal.length === 0) {
      throw new Error('둘 수 있는 합법 수가 없습니다.');
    }
    const fallback = legal[0];
    return {
      uci: `${fallback.from}${fallback.to}${fallback.promotion ?? ''}`,
      san: fallback.san,
      fromOpeningBook: false,
      reason: '엔진 응답 지연으로 기본 수 선택',
      tag: '기본',
      whiteEvalCp: 0,
    };
  }

  const bestScore = candidates[0].scoreCp;
  const whiteEvalCp = aiColor === 'w' ? bestScore : -bestScore;

  // 1수 메이트 등 확실한 승리 수순은 기력 1000 이상이면 바로 둠
  if (candidates[0].mate === 1 && effectiveElo >= 900) {
    const temp = new Chess(fen);
    const m = temp.move(parseUci(candidates[0].uci));
    return {
      uci: candidates[0].uci,
      san: m ? m.san : candidates[0].uci,
      fromOpeningBook: false,
      reason: '체크메이트 결정타 포착',
      tag: '체크메이트',
      whiteEvalCp,
    };
  }

  // 3단계: 기력 기반 허용 오차 범위 필터링
  const eligible = candidates.filter((c) => bestScore - c.scoreCp <= maxCpLoss);
  const pool = eligible.length > 0 ? eligible : [candidates[0]];

  // 4단계: 각 후보 수에 스타일 DNA 가중치 부여
  const scored: ScoredCandidate[] = [];
  for (let i = 0; i < pool.length; i++) {
    const item = scoreCandidateByStyle(fen, pool[i], persona, styleStrength);
    if (item) {
      scored.push(item);
    }
  }

  if (scored.length === 0) {
    const top = candidates[0];
    const temp = new Chess(fen);
    const m = temp.move(parseUci(top.uci));
    return {
      uci: top.uci,
      san: m ? m.san : top.uci,
      fromOpeningBook: false,
      reason: '최선수 선택',
      tag: '최선수',
      whiteEvalCp,
    };
  }

  // Softmax 확률 분포로 자연스러운 인간적 다양성 + 스타일 편향 반영
  let maxTotal = -Infinity;
  for (let i = 0; i < scored.length; i++) {
    if (scored[i].totalScore > maxTotal) {
      maxTotal = scored[i].totalScore;
    }
  }

  const weights: number[] = [];
  let weightSum = 0;
  for (let i = 0; i < scored.length; i++) {
    const w = Math.exp((scored[i].totalScore - maxTotal) / temperature);
    weights.push(w);
    weightSum += w;
  }

  let roll = Math.random() * weightSum;
  let chosen = scored[0];
  for (let i = 0; i < scored.length; i++) {
    roll -= weights[i];
    if (roll <= 0) {
      chosen = scored[i];
      break;
    }
  }

  return {
    uci: chosen.candidate.uci,
    san: chosen.san,
    fromOpeningBook: false,
    reason: chosen.dominantReason,
    tag: chosen.dominantTag,
    whiteEvalCp,
  };
}
