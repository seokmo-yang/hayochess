import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  X,
  SkipBack,
  ChevronLeft,
  ChevronRight,
  SkipForward,
  AlertTriangle,
  ArrowUpDown,
  Upload,
  Sparkles,
  FileText,
} from 'lucide-react';
import { ChessBoardView, type BoardArrow } from './ChessBoardView';
import { EvalGraph } from './EvalGraph';
import {
  analyzeGameForReview,
  CLASSIFICATION_META,
  parsePgnGamesForReview,
  type ParsedReviewGame,
} from '../engine/gameReviewer';
import { stockfishService } from '../engine/stockfishService';
import type {
  GameReviewReport,
  MoveReview,
  PieceColor,
  ReviewInputMove,
} from '../types/chess';

interface GameReviewModalProps {
  /** 현재 대국의 수 목록 */
  currentGameMoves: ReviewInputMove[];
  /** 현재 대국 백/흑 이름 */
  currentWhiteName: string;
  currentBlackName: string;
  /** 기본 보드 방향 */
  defaultOrientation: PieceColor;
  /** 시작 시 열 탭 */
  initialTab?: 'current' | 'pgn';
  onClose: () => void;
}

/**
 * 아이 눈높이에 맞춘 친절한 한국어 해설 문구 생성
 */
function buildMoveFeedback(
  move: MoveReview,
  whiteName: string,
  blackName: string,
): string {
  const bestSan = move.bestMoveSan;
  const playerName = move.color === 'w' ? whiteName : blackName;
  const colorLabel = move.color === 'w' ? '백' : '흑';
  const sideLabel =
    playerName !== '백' && playerName !== '흑'
      ? `${playerName}(${colorLabel})`
      : colorLabel;
  const prefix = `${move.moveNumber}.${move.color === 'b' ? '..' : ''} ${move.san}`;

  if (move.classification === 'best') {
    return `${sideLabel}의 ${prefix} — 완벽한 최선수예요! 정말 잘 찾았어요.`;
  }
  if (move.classification === 'good') {
    return `${sideLabel}의 ${prefix} — 아주 좋은 수예요! 흐름을 안정적으로 잘 이어갔어요.`;
  }
  if (move.classification === 'inaccuracy') {
    return bestSan
      ? `${sideLabel}의 ${prefix} — 조금 아쉬운 수예요. 대신 ${bestSan} 수를 뒀으면 더 좋았어요.`
      : `${sideLabel}의 ${prefix} — 조금 아쉬운 수예요.`;
  }
  if (move.classification === 'mistake') {
    return bestSan
      ? `${sideLabel}의 ${prefix} — 실수였어요! 이 수 대신 ${bestSan} 수를 뒀어야 유리했어요.`
      : `${sideLabel}의 ${prefix} — 실수였어요.`;
  }
  return bestSan
    ? `${sideLabel}의 ${prefix} — 앗, 큰 실수(블런더)예요! ${bestSan} 수를 먼저 살펴봤으면 훨씬 좋았어요.`
    : `${sideLabel}의 ${prefix} — 앗, 큰 실수(블런더)예요!`;
}

export function GameReviewModal({
  currentGameMoves,
  currentWhiteName,
  currentBlackName,
  defaultOrientation,
  initialTab = 'current',
  onClose,
}: GameReviewModalProps) {
  const [tab, setTab] = useState<'current' | 'pgn'>(
    initialTab === 'current' && currentGameMoves.length === 0 ? 'pgn' : initialTab,
  );
  const [pgnInput, setPgnInput] = useState('');
  const [parsedGames, setParsedGames] = useState<ParsedReviewGame[]>([]);
  const [activeGameMeta, setActiveGameMeta] = useState<{
    index: number;
    total: number;
    date?: string;
    opening?: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [whiteName, setWhiteName] = useState(currentWhiteName);
  const [blackName, setBlackName] = useState(currentBlackName);
  const [orientation, setOrientation] = useState<PieceColor>(defaultOrientation);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [report, setReport] = useState<GameReviewReport | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number>(-1); // -1: 시작 국면
  // 실수/부정확 수에서 "추천 최선수 보기(수 두기 직전 국면 + 화살표)" 모드 토글
  const [showBestSuggestion, setShowBestSuggestion] = useState<boolean>(true);

  const cancelledRef = useRef(false);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      stockfishService.stop();
    };
  }, []);

  // 키보드 방향키로 수 탐색
  useEffect(() => {
    if (!report) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        setSelectedIdx((i) => Math.max(-1, i - 1));
      } else if (e.key === 'ArrowRight') {
        setSelectedIdx((i) => Math.min(report.moves.length - 1, i + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [report]);

  const startReview = async (
    movesToAnalyze: ReviewInputMove[],
    wName: string,
    bName: string,
    meta: { index: number; total: number; date?: string; opening?: string } | null = null,
  ) => {
    setErrorMsg(null);
    if (movesToAnalyze.length === 0) {
      setErrorMsg('복기할 수순이 없습니다. 최소 1수 이상 둔 대국이나 PGN을 입력해 주세요.');
      return;
    }

    cancelledRef.current = false;
    setWhiteName(wName);
    setBlackName(bName);
    setActiveGameMeta(meta);
    setReport(null);
    setSelectedIdx(-1);
    setIsAnalyzing(true);
    setProgress({ current: 0, total: movesToAnalyze.length + 1 });

    try {
      const result = await analyzeGameForReview(movesToAnalyze, {
        depth: 11,
        maxTimeMsPerMove: 600,
        isCancelled: () => cancelledRef.current,
        onProgress: (p) => setProgress({ current: p.current, total: p.total }),
      });

      if (!result || cancelledRef.current) {
        return;
      }

      setReport(result);
      // 첫 번째 블런더/실수로 자동 포커스해 주거나, 없으면 첫 수로 이동
      const firstBigIssue = result.moves.findIndex(
        (m) => m.classification === 'blunder' || m.classification === 'mistake',
      );
      setSelectedIdx(firstBigIssue >= 0 ? firstBigIssue : 0);
      setShowBestSuggestion(firstBigIssue >= 0);
    } catch (err) {
      if (!cancelledRef.current) {
        setErrorMsg(err instanceof Error ? err.message : '복기 분석 중 오류가 발생했습니다.');
      }
    } finally {
      if (!cancelledRef.current) {
        setIsAnalyzing(false);
      }
    }
  };

  // 현재 대국 탭 진입 시 버튼 한 번으로 명확히 시작
  const handleStartCurrentReview = () => {
    setParsedGames([]);
    void startReview(currentGameMoves, currentWhiteName, currentBlackName, null);
  };

  // PGN 텍스트 변경 시 포함된 대국 목록 자동 감지
  const handlePgnTextChange = (text: string) => {
    setPgnInput(text);
    setErrorMsg(null);
    if (!text.trim()) {
      setParsedGames([]);
      return;
    }
    try {
      const games = parsePgnGamesForReview(text);
      setParsedGames(games);
    } catch {
      setParsedGames([]);
    }
  };

  const handleRunParsedGame = (game: ParsedReviewGame, totalCount: number) => {
    void startReview(game.moves, game.whiteName, game.blackName, {
      index: game.index,
      total: totalCount,
      date: game.date,
      opening: game.opening,
    });
  };

  const handleStartPgnReview = () => {
    setErrorMsg(null);
    try {
      const games = parsePgnGamesForReview(pgnInput);
      setParsedGames(games);
      if (games.length === 1) {
        handleRunParsedGame(games[0], 1);
      }
      // 2개 이상이면 아래 대국 선택 카드에서 원하는 대국을 클릭하게 유도
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'PGN 파싱에 실패했습니다.');
    }
  };

  const handlePgnFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    handlePgnTextChange(text);
  };

  const handleCancelAnalysis = () => {
    cancelledRef.current = true;
    stockfishService.stop();
    setIsAnalyzing(false);
  };

  const handleJumpNextIssue = () => {
    if (!report) return;
    const startFrom = selectedIdx + 1;
    const nextIdx = report.moves.findIndex(
      (m, idx) =>
        idx >= startFrom &&
        (m.classification === 'blunder' ||
          m.classification === 'mistake' ||
          m.classification === 'inaccuracy'),
    );
    if (nextIdx >= 0) {
      setSelectedIdx(nextIdx);
      setShowBestSuggestion(true);
    } else {
      // 처음부터 다시 순환 검색
      const wrapIdx = report.moves.findIndex(
        (m) =>
          m.classification === 'blunder' ||
          m.classification === 'mistake' ||
          m.classification === 'inaccuracy',
      );
      if (wrapIdx >= 0) {
        setSelectedIdx(wrapIdx);
        setShowBestSuggestion(true);
      }
    }
  };

  const selectedMove = useMemo(
    () => (report && selectedIdx >= 0 ? report.moves[selectedIdx] : null),
    [report, selectedIdx],
  );

  const isIssueMove =
    selectedMove !== null &&
    (selectedMove.classification === 'inaccuracy' ||
      selectedMove.classification === 'mistake' ||
      selectedMove.classification === 'blunder');

  // 보드에 표시할 국면(FEN)과 화살표 계산
  const boardViewState = useMemo(() => {
    if (!report || !selectedMove) {
      const startFen =
        report && report.moves.length > 0 ? report.moves[0].fenBefore : new Chess().fen();
      return {
        fen: startFen,
        lastMove: undefined as [string, string] | undefined,
        arrows: [] as BoardArrow[],
      };
    }

    // 실수/부정확 수에서 "추천 수 보기"가 켜져 있으면 직전 국면에 실제 수(빨강) vs 추천 수(초록) 화살표 동시 표시
    if (showBestSuggestion && isIssueMove && selectedMove.bestMoveUci) {
      const arrows: BoardArrow[] = [];
      if (selectedMove.uci.length >= 4) {
        arrows.push({
          from: selectedMove.uci.slice(0, 2),
          to: selectedMove.uci.slice(2, 4),
          brush: 'red',
        });
      }
      if (selectedMove.bestMoveUci.length >= 4) {
        arrows.push({
          from: selectedMove.bestMoveUci.slice(0, 2),
          to: selectedMove.bestMoveUci.slice(2, 4),
          brush: 'green',
        });
      }
      return {
        fen: selectedMove.fenBefore,
        lastMove: undefined as [string, string] | undefined,
        arrows,
      };
    }

    return {
      fen: selectedMove.fenAfter,
      lastMove: [selectedMove.uci.slice(0, 2), selectedMove.uci.slice(2, 4)] as [string, string],
      arrows: [] as BoardArrow[],
    };
  }, [report, selectedMove, showBestSuggestion, isIssueMove]);

  const previewChess = useMemo(
    () => new Chess(boardViewState.fen),
    [boardViewState.fen],
  );

  const evalLabel = useMemo(() => {
    if (!report) return '+0.0';
    if (!selectedMove) {
      const cp = report.moves.length > 0 ? report.moves[0].evalBeforeWhiteCp : 0;
      return `${cp >= 0 ? '+' : ''}${(cp / 100).toFixed(1)}`;
    }
    if (selectedMove.mateAfter === 0) return 'M';
    if (selectedMove.mateAfter !== null) {
      return `M${Math.abs(selectedMove.mateAfter)}`;
    }
    return `${selectedMove.evalAfterWhiteCp >= 0 ? '+' : ''}${(
      selectedMove.evalAfterWhiteCp / 100
    ).toFixed(1)}`;
  }, [report, selectedMove]);

  const progressPct =
    progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="review-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>AI 대국 복기 (블런더 · 실수 분석)</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기">
            <X size={20} />
          </button>
        </div>

        {/* 분석 완료 전: 소스 선택(현재 대국 / 외부 PGN) */}
        {!report && !isAnalyzing && (
          <div className="modal-body">
            <div className="modal-tabs">
              <button
                type="button"
                className={`tab-btn ${tab === 'current' ? 'active' : ''}`}
                onClick={() => {
                  setTab('current');
                  setErrorMsg(null);
                }}
              >
                <Sparkles size={16} />
                현재 대국 복기 ({currentGameMoves.length}수)
              </button>
              <button
                type="button"
                className={`tab-btn ${tab === 'pgn' ? 'active' : ''}`}
                onClick={() => {
                  setTab('pgn');
                  setErrorMsg(null);
                }}
              >
                <FileText size={16} />
                외부 PGN 기보 복기
              </button>
            </div>

            {errorMsg && <div className="error-banner">{errorMsg}</div>}

            {tab === 'current' ? (
              <div className="review-start-box">
                <p>
                  방금 둔 <strong>{currentWhiteName}</strong> vs <strong>{currentBlackName}</strong>{' '}
                  대국(총 {currentGameMoves.length}반수)을 한 수씩 분석해{' '}
                  <strong style={{ color: '#34d399' }}>최선수(★)</strong>,{' '}
                  <strong style={{ color: '#fbbf24' }}>부정확(?!)</strong>,{' '}
                  <strong style={{ color: '#fb923c' }}>실수(?)</strong>,{' '}
                  <strong style={{ color: '#f87171' }}>블런더(??)</strong>를 찾아드립니다.
                </p>
                <p className="muted-small">
                  예상 소요 시간: 약 {Math.max(2, Math.round(currentGameMoves.length * 0.4))}초 (기기
                  안에서 안전하게 계산)
                </p>
                <button
                  type="button"
                  className="primary-btn full-width"
                  onClick={handleStartCurrentReview}
                  disabled={currentGameMoves.length === 0}
                >
                  <Sparkles size={18} />
                  현재 대국 복기 시작하기
                </button>
              </div>
            ) : (
              <div className="form-section">
                <label className="section-label">
                  학원·리체스·체스닷컴 기보(.pgn) 파일을 열거나 아래에 붙여넣어 주세요
                </label>
                <label className="file-dropzone">
                  <Upload size={18} />
                  <span>.pgn 파일 선택하기</span>
                  <input type="file" accept=".pgn,.txt" onChange={handlePgnFileUpload} hidden />
                </label>
                <textarea
                  className="pgn-textarea"
                  rows={5}
                  placeholder='1. e4 e5 2. Nf3 Nc6 3. d4 exd4 ...'
                  value={pgnInput}
                  onChange={(e) => handlePgnTextChange(e.target.value)}
                />

                {parsedGames.length > 1 && (
                  <div className="parsed-games-panel">
                    <div className="parsed-games-title">
                      총 <strong>{parsedGames.length}개</strong> 대국이 감지됐어요! 복기할 대국을
                      선택하세요:
                    </div>
                    <div className="parsed-games-list">
                      {parsedGames.map((g) => (
                        <button
                          key={g.index}
                          type="button"
                          className="parsed-game-card"
                          onClick={() => handleRunParsedGame(g, parsedGames.length)}
                        >
                          <div className="parsed-game-top">
                            <span className="game-index-badge">{g.index}번째 대국</span>
                            <span className="parsed-game-players">
                              <span className="color-badge white">백</span> {g.whiteName}
                              <span className="vs-sep">vs</span>
                              <span className="color-badge black">흑</span> {g.blackName}
                            </span>
                            <span className="muted-small">
                              {Math.ceil(g.moves.length / 2)}수
                            </span>
                          </div>
                          {(g.date || g.opening) && (
                            <div className="parsed-game-meta">
                              {g.date && <span>{g.date}</span>}
                              {g.opening && <span>{g.opening}</span>}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {parsedGames.length <= 1 && (
                  <button
                    type="button"
                    className="primary-btn full-width"
                    onClick={handleStartPgnReview}
                    disabled={!pgnInput.trim()}
                  >
                    <Sparkles size={18} />
                    {parsedGames.length === 1
                      ? `${parsedGames[0].whiteName}(백) vs ${parsedGames[0].blackName}(흑) 복기 시작하기`
                      : '이 기보 복기 시작하기'}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* 분석 진행 중 화면 */}
        {isAnalyzing && (
          <div className="review-progress-box">
            <Sparkles size={28} className="brand-icon" />
            <h3>한 수씩 꼼꼼하게 분석하는 중...</h3>
            <p className="muted-text">
              {progress.current} / {progress.total} 국면 ({progressPct}%)
            </p>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
            <button type="button" className="secondary-btn" onClick={handleCancelAnalysis}>
              분석 취소
            </button>
          </div>
        )}

        {/* 분석 완료 화면 */}
        {report && !isAnalyzing && (
          <>
            <div className="review-banner">
              <div className="review-banner-left">
                {activeGameMeta && (
                  <span className="game-index-badge">
                    {activeGameMeta.total > 1
                      ? `${activeGameMeta.index} / ${activeGameMeta.total}번째 대국`
                      : '1번째 대국'}
                  </span>
                )}
                <span className="review-banner-players">
                  <span className="color-badge white">백</span> <strong>{whiteName}</strong>
                  <span className="vs-sep">vs</span>
                  <span className="color-badge black">흑</span> <strong>{blackName}</strong>
                </span>
              </div>
              <div className="review-banner-right">
                {activeGameMeta?.date && (
                  <span className="muted-small">{activeGameMeta.date}</span>
                )}
                {activeGameMeta?.opening && (
                  <span className="banner-opening">{activeGameMeta.opening}</span>
                )}
              </div>
            </div>

            <div className="review-result-layout">
            {/* 왼쪽: 복기 보드 + 컨트롤 */}
            <div className="review-board-col">
              <div className="review-match-meta">
                <span>
                  <span className="color-badge white">백</span> {whiteName} ({report.white.accuracy}%)
                </span>
                <span>
                  <span className="color-badge black">흑</span> {blackName} ({report.black.accuracy}%)
                </span>
                <span className="eval-pill">형세 {evalLabel}</span>
              </div>

              <div className="review-board-frame">
                <ChessBoardView
                  chess={previewChess}
                  fen={boardViewState.fen}
                  orientation={orientation}
                  canMove={false}
                  lastMove={boardViewState.lastMove}
                  arrows={boardViewState.arrows}
                  onUserMove={() => {}}
                />
              </div>

              {isIssueMove && selectedMove?.bestMoveUci && (
                <div className="arrow-toggle-row">
                  <button
                    type="button"
                    className={`seg-btn ${showBestSuggestion ? 'active' : ''}`}
                    onClick={() => setShowBestSuggestion(true)}
                  >
                    추천 수 화살표 보기 (직전)
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${!showBestSuggestion ? 'active' : ''}`}
                    onClick={() => setShowBestSuggestion(false)}
                  >
                    실제 둔 결과 보기
                  </button>
                </div>
              )}

              <div className="review-nav-bar">
                <button
                  type="button"
                  className="control-btn"
                  onClick={() => setSelectedIdx(-1)}
                  disabled={selectedIdx <= -1}
                  title="처음"
                >
                  <SkipBack size={16} />
                </button>
                <button
                  type="button"
                  className="control-btn"
                  onClick={() => setSelectedIdx((i) => Math.max(-1, i - 1))}
                  disabled={selectedIdx <= -1}
                  title="이전 수"
                >
                  <ChevronLeft size={16} />
                </button>
                <button
                  type="button"
                  className="control-btn"
                  onClick={() => setSelectedIdx((i) => Math.min(report.moves.length - 1, i + 1))}
                  disabled={selectedIdx >= report.moves.length - 1}
                  title="다음 수"
                >
                  <ChevronRight size={16} />
                </button>
                <button
                  type="button"
                  className="control-btn"
                  onClick={() => setSelectedIdx(report.moves.length - 1)}
                  disabled={selectedIdx >= report.moves.length - 1}
                  title="끝"
                >
                  <SkipForward size={16} />
                </button>
                <button
                  type="button"
                  className="control-btn primary-outline"
                  onClick={handleJumpNextIssue}
                  disabled={
                    !report.moves.some(
                      (m) =>
                        m.classification === 'blunder' ||
                        m.classification === 'mistake' ||
                        m.classification === 'inaccuracy',
                    )
                  }
                >
                  <AlertTriangle size={15} />
                  다음 실수
                </button>
                <button
                  type="button"
                  className="control-btn"
                  onClick={() => setOrientation((o) => (o === 'w' ? 'b' : 'w'))}
                  title="보드 뒤집기"
                >
                  <ArrowUpDown size={15} />
                </button>
              </div>
            </div>

            {/* 오른쪽: 요약 카드 + 형세 그래프 + 해설 + 수순 리스트 */}
            <div className="review-info-col">
              {/* 백 / 흑 정확도 및 판정 카운트 */}
              <div className="accuracy-grid">
                <div className="accuracy-card">
                  <div className="accuracy-head">
                    <span className="color-badge white">백</span>
                    <strong>{whiteName}</strong>
                    <span className="accuracy-score">{report.white.accuracy}%</span>
                  </div>
                  <div className="count-chips">
                    {(['best', 'inaccuracy', 'mistake', 'blunder'] as const).map((cls) => (
                      <span
                        key={cls}
                        className="mini-stat-chip"
                        style={{
                          color: CLASSIFICATION_META[cls].color,
                          background: CLASSIFICATION_META[cls].bg,
                        }}
                      >
                        {CLASSIFICATION_META[cls].label} {report.white.counts[cls]}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="accuracy-card">
                  <div className="accuracy-head">
                    <span className="color-badge black">흑</span>
                    <strong>{blackName}</strong>
                    <span className="accuracy-score">{report.black.accuracy}%</span>
                  </div>
                  <div className="count-chips">
                    {(['best', 'inaccuracy', 'mistake', 'blunder'] as const).map((cls) => (
                      <span
                        key={cls}
                        className="mini-stat-chip"
                        style={{
                          color: CLASSIFICATION_META[cls].color,
                          background: CLASSIFICATION_META[cls].bg,
                        }}
                      >
                        {CLASSIFICATION_META[cls].label} {report.black.counts[cls]}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {/* 형세 변화 그래프 */}
              <EvalGraph
                moves={report.moves}
                selectedIndex={selectedIdx}
                onSelectIndex={(idx) => setSelectedIdx(idx)}
              />

              {/* 선택된 수 해설 카드 */}
              <div className="review-feedback-card">
                {selectedMove ? (
                  <>
                    <div className="feedback-head">
                      <span
                        className="class-badge"
                        style={{
                          color: CLASSIFICATION_META[selectedMove.classification].color,
                          background: CLASSIFICATION_META[selectedMove.classification].bg,
                        }}
                      >
                        {CLASSIFICATION_META[selectedMove.classification].symbol}{' '}
                        {CLASSIFICATION_META[selectedMove.classification].label}
                      </span>
                      {selectedMove.cpLoss > 0 && (
                        <span className="muted-small">
                          평가 손실 -{(selectedMove.cpLoss / 100).toFixed(1)}
                        </span>
                      )}
                    </div>
                    <p className="feedback-text">
                      {buildMoveFeedback(selectedMove, whiteName, blackName)}
                    </p>
                    {isIssueMove && selectedMove.bestMoveSan && (
                      <p className="feedback-legend">
                        <span className="legend-dot" style={{ background: '#f87171' }} /> 빨간
                        화살표: 실제 둔 수 ({selectedMove.san}) &nbsp;·&nbsp;
                        <span className="legend-dot" style={{ background: '#34d399' }} /> 초록
                        화살표: 추천 최선수 ({selectedMove.bestMoveSan})
                      </p>
                    )}
                  </>
                ) : (
                  <p className="feedback-text muted">
                    시작 국면입니다. 아래 수순을 클릭하거나 <strong>다음 수</strong> /{' '}
                    <strong>다음 실수</strong> 버튼을 눌러보세요!
                  </p>
                )}
              </div>

              {/* 전체 수순 리스트 */}
              <div className="review-moves-list">
                {Array.from({ length: Math.ceil(report.moves.length / 2) }).map((_, rowIdx) => {
                  const wMove = report.moves[rowIdx * 2];
                  const bMove = report.moves[rowIdx * 2 + 1];
                  return (
                    <div key={rowIdx} className="review-move-row">
                      <span className="move-num">{rowIdx + 1}.</span>
                      {[wMove, bMove].map((mv, col) => {
                        if (!mv) return <span key={col} />;
                        const meta = CLASSIFICATION_META[mv.classification];
                        const isSelected = selectedIdx === mv.plyIndex;
                        return (
                          <button
                            key={col}
                            type="button"
                            className={`review-move-chip ${isSelected ? 'selected' : ''}`}
                            onClick={() => {
                              setSelectedIdx(mv.plyIndex);
                              setShowBestSuggestion(
                                mv.classification === 'inaccuracy' ||
                                  mv.classification === 'mistake' ||
                                  mv.classification === 'blunder',
                              );
                            }}
                          >
                            <span>{mv.san}</span>
                            {mv.classification !== 'good' && (
                              <span
                                className="move-symbol-tag"
                                style={{ color: meta.color, background: meta.bg }}
                              >
                                {meta.symbol}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>

              <div className="review-footer-actions">
                <button
                  type="button"
                  className="secondary-btn full-width"
                  onClick={() => {
                    setReport(null);
                    setTab('pgn');
                  }}
                >
                  {parsedGames.length > 1 ? '다른 대국 선택 / 다른 PGN 복기하기' : '다른 기보(PGN) 복기하기'}
                </button>
              </div>
            </div>
          </div>
          </>
        )}
      </div>
    </div>
  );
}
