/**
 * 체스 스타일 학습 및 AI 대국 프로그램 핵심 데이터 타입 정의
 */

export type PieceColor = 'w' | 'b';

/**
 * 플레이어의 체스 스타일 DNA (각 지표는 0 ~ 100 스케일)
 */
export interface StyleDNA {
  /** 공격성: 체크, 상대 진영 침투, 킹 주변 압박, 희생 빈도 */
  aggression: number;
  /** 기물 교환 선호도: 높을수록 적극적으로 기물을 교환해 단순화 */
  tradeTendency: number;
  /** 퀸 유지 성향: 높을수록 퀸을 오래 살려두며 복잡한 미들게임 선호 */
  queenTradeAversion: number;
  /** 수비·안정성: 빠른 캐슬링, 안전한 킹 관리 성향 */
  kingSafetyFocus: number;
  /** 전술·날카로움: 강제수, 포획/체크 연속, 이종 캐슬링 등 날카로운 국면 선호 */
  tacticalSharpness: number;
  /** 중앙 지배력: 중앙 4칸(d4, d5, e4, e5) 점유 및 압박 선호 */
  centerControl: number;
}

/**
 * 오프닝북의 특정 국면(FEN)에서 해당 플레이어가 둔 후보 수 통계
 */
export interface OpeningMoveStat {
  /** UCI 표기 (예: e2e4, g1f3) */
  uci: string;
  /** SAN 표기 (예: e4, Nf3) */
  san: string;
  /** 해당 수를 둔 총 횟수 */
  count: number;
  /** 해당 수를 둔 게임의 승/무/패 횟수 */
  wins: number;
  draws: number;
  losses: number;
}

/**
 * 정규화된 FEN(앞 4필드) -> 후보 수 통계 배열 매핑
 */
export type OpeningBook = Record<string, OpeningMoveStat[]>;

/**
 * 대표 오프닝 요약 항목
 */
export interface TopOpeningSummary {
  /** 첫 1~4수 수순 문자열 (예: 1. e4 c5 2. Nf3) */
  moves: string;
  /** 플레이 색상 */
  color: PieceColor;
  /** 등장 횟수 */
  count: number;
  /** 승률 (0 ~ 100) */
  winRate: number;
}

/**
 * 분석된 플레이어 세부 통계
 */
export interface PersonaStats {
  whiteGames: number;
  blackGames: number;
  wins: number;
  draws: number;
  losses: number;
  avgMovesPerGame: number;
  kingsideCastleRate: number;
  queensideCastleRate: number;
  topWhiteOpenings: TopOpeningSummary[];
  topBlackOpenings: TopOpeningSummary[];
  /** 표본 수 기반 신뢰도 */
  confidence: 'low' | 'medium' | 'high';
}

/**
 * 목록 표시 및 검색용 경량 페르소나 요약 정보 (200명 이상 대용량 목록 고속 로딩용)
 */
export interface PersonaSummary {
  id: string;
  name: string;
  description: string;
  targetPlayer: string;
  source: 'builtin' | 'local';
  gamesAnalyzed: number;
  estimatedElo: number;
  /** 내장 리소스 JSON 파일명 (예: "yang_ha_yoon.json") */
  file?: string;
}

export type PieceTypeKey = 'p' | 'n' | 'b' | 'r' | 'q' | 'k';

/**
 * 심층 스타일 프로파일 (v2):
 * 조용한 중반 턴에서도 기보 주인의 고유한 기물 배치·취향·전개 방향을 재현하기 위한 통계 데이터
 */
export interface DeepStyleProfile {
  /**
   * 64칸 기물별 선호 도착 칸 히트맵 (0~100 정규화, 길이 64 배열).
   * 인덱스 = row * 8 + file (백 기준 rank 1->8, 흑은 상하 반전하여 내 시점으로 통일)
   */
  pieceSquareHeat: Record<PieceTypeKey, number[]>;
  /** 전체 착수 중 각 기물을 움직인 비율 (합계 ~100%) */
  pieceMoveShare: Record<PieceTypeKey, number>;
  /** 비숍 vs 나이트 보존 선호도 (0: 나이트 극선호 ~ 50: 중립 ~ 100: 비숍 극선호) */
  bishopOverKnight: number;
  /** 전개 방향(측면) 선호 비율 (퀸사이드 a~c / 중앙 d~e / 킹사이드 f~h, 합계 100) */
  flankPreference: {
    queenside: number;
    center: number;
    kingside: number;
  };
}

/**
 * 학습된 기보 주인 프로필 (JSON 리소스 내보내기/불러오기 및 IndexedDB 저장 단위)
 */
export interface PersonaProfile extends PersonaSummary {
  /** 스타일 DNA 벡터 */
  style: StyleDNA;
  /** 심층 스타일 데이터 (64칸 기물 히트맵, 기물 취향, 전개 방향) */
  deepStyle?: DeepStyleProfile;
  /** 오프닝 레퍼토리 트리 */
  openingBook: OpeningBook;
  /** 요약 통계 */
  stats: PersonaStats;
  /** 생성 시각 (ISO 문자열) */
  createdAt: string;
}

/**
 * Stockfish MultiPV 후보 수 평가 결과
 */
export interface EngineCandidate {
  /** UCI 수 표기 */
  uci: string;
  /** 예상 최선 수순 (PV) */
  pv: string[];
  /** 현재 차례 플레이어 기준 센티폰 평가치 */
  scoreCp: number;
  /** 메이트까지 남은 수 (양수: 이기는 메이트, 음수: 지는 메이트, null: 일반) */
  mate: number | null;
  /** 탐색 깊이 */
  depth: number;
}

/**
 * AI가 최종 선택한 수와 그 이유 (연습 화면 피드백용)
 */
export interface MoveDecision {
  uci: string;
  san: string;
  /** 오프닝북에서 선택했는지 여부 */
  fromOpeningBook: boolean;
  /** 사용자에게 보여줄 한국어 선택 이유 */
  reason: string;
  /** 스타일 태그 (예: "오프닝북", "공격 성향", "안정 수비", "기물 교환") */
  tag: string;
  /** 백 기준 평가치 (Eval Bar 표시용, 센티폰) */
  whiteEvalCp: number | null;
}

/**
 * 기보 기록용 한 수 정보
 */
export interface MoveRecord {
  moveNumber: number;
  color: PieceColor;
  san: string;
  uci: string;
  fenAfter: string;
  decision?: MoveDecision;
}

/**
 * PGN에서 감지된 플레이어 목록 항목
 */
export interface DetectedPlayer {
  name: string;
  games: number;
  whiteGames: number;
  blackGames: number;
  avgElo: number | null;
}

/**
 * 복기 수 판정 등급
 */
export type MoveClassification =
  | 'best'
  | 'good'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder';

/**
 * 복기 분석 대상이 되는 개별 수 입력 데이터
 */
export interface ReviewInputMove {
  moveNumber: number;
  color: PieceColor;
  san: string;
  uci: string;
  fenBefore: string;
  fenAfter: string;
}

/**
 * 복기 분석이 완료된 개별 수 결과
 */
export interface MoveReview extends ReviewInputMove {
  plyIndex: number;
  /** 해당 수 두기 직전 엔진이 추천한 최선수 UCI */
  bestMoveUci: string | null;
  /** 해당 수 두기 직전 엔진이 추천한 최선수 SAN */
  bestMoveSan: string | null;
  /** 수 두기 직전 백 기준 평가치 (센티폰) */
  evalBeforeWhiteCp: number;
  /** 수 둔 직후 백 기준 평가치 (센티폰) */
  evalAfterWhiteCp: number;
  /** 수 둔 직후 메이트 정보 (양수: 백 승, 음수: 흑 승) */
  mateAfter: number | null;
  /** 실제 수를 둔 플레이어 기준 평가치 손실 (0 이상) */
  cpLoss: number;
  /** 기대 승률 손실 (0 ~ 100%) */
  winLoss: number;
  /** 최종 판정 등급 */
  classification: MoveClassification;
}

/**
 * 백/흑 한쪽의 복기 요약 통계
 */
export interface ReviewSummary {
  /** 정확도 점수 (0 ~ 100%) */
  accuracy: number;
  /** 평균 센티폰 손실 */
  avgCpLoss: number;
  counts: Record<MoveClassification, number>;
}

/**
 * 전체 대국 복기 리포트
 */
export interface GameReviewReport {
  moves: MoveReview[];
  white: ReviewSummary;
  black: ReviewSummary;
}
