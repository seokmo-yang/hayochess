import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  Plus,
  RotateCcw,
  Undo2,
  Lightbulb,
  ArrowUpDown,
  Download,
  Trash2,
  Volume2,
  VolumeX,
  Copy,
  Check,
  Swords,
  BookOpen,
  Search,
  Sparkles,
} from 'lucide-react';
import { ChessBoardView } from './components/ChessBoardView';
import { StyleRadarChart } from './components/StyleRadarChart';
import { PersonaManagerModal } from './components/PersonaManagerModal';
import { GameReviewModal } from './components/GameReviewModal';
import { chooseStyledMove } from './engine/styleAi';
import { stockfishService } from './engine/stockfishService';
import {
  deleteLocalPersona,
  exportPersonaSummaryToJson,
  loadAllPersonaSummaries,
  loadPersonaDetail,
  loadRecentOpponentIds,
  recordRecentOpponentId,
  saveLocalPersona,
} from './storage/personaStorage';
import { playMoveSound } from './utils/sound';
import type {
  MoveDecision,
  MoveRecord,
  PersonaProfile,
  PersonaSummary,
  PieceColor,
  ReviewInputMove,
} from './types/chess';

/**
 * 체스 스타일 트레이너 메인 앱
 */
export function App() {
  // 페르소나 목록(경량 요약) & 현재 선택된 상대 상세 데이터
  const [personaList, setPersonaList] = useState<PersonaSummary[]>([]);
  const [recentIds, setRecentIds] = useState<string[]>(() => loadRecentOpponentIds());
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>('');
  const [selectedPersona, setSelectedPersona] = useState<PersonaProfile | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isLoadingPersonas, setIsLoadingPersonas] = useState(true);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [showPersonaModal, setShowPersonaModal] = useState(false);
  const [reviewModalTab, setReviewModalTab] = useState<'current' | 'pgn' | null>(null);

  // 대국 상태
  const chessRef = useRef<Chess>(new Chess());
  const [fen, setFen] = useState<string>(chessRef.current.fen());
  const [userColor, setUserColor] = useState<PieceColor>('w');
  const [orientation, setOrientation] = useState<PieceColor>('w');
  const [moves, setMoves] = useState<MoveRecord[]>([]);
  const [lastMove, setLastMove] = useState<[string, string] | undefined>(undefined);
  const [hintMove, setHintMove] = useState<[string, string] | null>(null);
  const [isAiThinking, setIsAiThinking] = useState(false);
  const [isHintLoading, setIsHintLoading] = useState(false);
  const [lastDecision, setLastDecision] = useState<MoveDecision | null>(null);
  const [whiteEvalCp, setWhiteEvalCp] = useState<number>(0);

  // 연습 설정 (기본값: 기보 주인 원본 기력 0 + 스타일 모방 100%)
  const [eloOffset, setEloOffset] = useState<number>(0);
  const [styleStrength, setStyleStrength] = useState<number>(1.0);
  const [showEvalBar, setShowEvalBar] = useState<boolean>(true);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [copiedPgn, setCopiedPgn] = useState<boolean>(false);
  // 태블릿·모바일(1179px 이하)용 탭 전환 상태
  const [compactTab, setCompactTab] = useState<'opponents' | 'analysis' | 'moves'>('opponents');

  // 대국 세션 ID (새 대국/상대 전환 시 진행 중이던 비동기 AI 응답 무시용)
  const gameSessionRef = useRef<number>(0);

  // 최근 사용한 상대를 최상단에 배치하고, 검색어로 필터링된 상대 목록
  const filteredPersonas = useMemo(() => {
    const recentOrder = new Map<string, number>();
    for (let i = 0; i < recentIds.length; i++) {
      recentOrder.set(recentIds[i], i);
    }

    const sorted = [...personaList].sort((a, b) => {
      const aRank = recentOrder.get(a.id);
      const bRank = recentOrder.get(b.id);
      if (aRank !== undefined && bRank !== undefined) return aRank - bRank;
      if (aRank !== undefined) return -1;
      if (bRank !== undefined) return 1;
      return 0;
    });

    const q = searchQuery.trim().toLowerCase();
    if (!q) return sorted;
    const qCompact = q.replace(/\s+/g, '');
    return sorted.filter((p) => {
      const nameLower = p.name.toLowerCase();
      const targetLower = p.targetPlayer.toLowerCase();
      const descLower = p.description.toLowerCase();
      return (
        nameLower.includes(q) ||
        nameLower.replace(/\s+/g, '').includes(qCompact) ||
        targetLower.includes(q) ||
        targetLower.replace(/\s+/g, '').includes(qCompact) ||
        descLower.includes(q)
      );
    });
  }, [personaList, recentIds, searchQuery]);

  // 초기 페르소나 카탈로그 로드 (마지막으로 상대한 사람을 자동 복원) 및 Stockfish 백그라운드 예열
  useEffect(() => {
    let active = true;
    loadAllPersonaSummaries().then(async (list) => {
      if (!active) return;
      setPersonaList(list);
      setIsLoadingPersonas(false);

      if (list.length > 0) {
        const savedRecent = loadRecentOpponentIds();
        const lastTarget =
          (savedRecent.length > 0 ? list.find((p) => p.id === savedRecent[0]) : undefined) ??
          list[0];
        setSelectedPersonaId(lastTarget.id);
        setIsLoadingDetail(true);
        try {
          const detail = await loadPersonaDetail(lastTarget);
          if (active) {
            setSelectedPersona(detail);
          }
        } finally {
          if (active) setIsLoadingDetail(false);
        }
      }
    });
    stockfishService.init().catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // 게임 종료 상태 계산
  const gameStatus = useMemo(() => {
    const game = chessRef.current;
    if (game.isCheckmate()) {
      const winner = game.turn() === 'w' ? '흑' : '백';
      const userWon =
        (game.turn() === 'w' && userColor === 'b') ||
        (game.turn() === 'b' && userColor === 'w');
      return {
        isOver: true,
        text: userWon
          ? `체크메이트! 승리했어요 🎉 (${winner} 승)`
          : `체크메이트 (${winner} 승) — 무르기로 다시 도전해 보세요!`,
      };
    }
    if (game.isStalemate()) {
      return { isOver: true, text: '스테일메이트 무승부' };
    }
    if (game.isThreefoldRepetition()) {
      return { isOver: true, text: '동일 국면 3회 반복 무승부' };
    }
    if (game.isInsufficientMaterial()) {
      return { isOver: true, text: '기물 부족 무승부' };
    }
    if (game.isDraw()) {
      return { isOver: true, text: '무승부' };
    }
    return { isOver: false, text: '' };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fen, userColor]);

  // AI 착수 실행
  const triggerAiTurn = useCallback(
    async (persona: PersonaProfile, sessionId: number) => {
      const game = chessRef.current;
      if (game.isGameOver()) return;

      setIsAiThinking(true);
      setHintMove(null);

      try {
        // 너무 즉각적으로 튀어나오지 않도록 오프닝북일 때도 최소 280ms 자연스러운 템포 부여
        const startTime = performance.now();
        const decision = await chooseStyledMove(game, persona, {
          eloOffset,
          styleStrength,
        });

        const elapsed = performance.now() - startTime;
        if (elapsed < 280) {
          await new Promise((r) => setTimeout(r, 280 - elapsed));
        }

        // 중간에 새 게임이나 무르기가 발생했으면 응답 폐기
        if (gameSessionRef.current !== sessionId) {
          return;
        }

        const from = decision.uci.slice(0, 2);
        const to = decision.uci.slice(2, 4);
        const promotion =
          decision.uci.length >= 5
            ? (decision.uci[4] as 'q' | 'r' | 'b' | 'n')
            : undefined;

        const moveRes = game.move({ from, to, promotion });
        if (!moveRes) {
          return;
        }

        const newFen = game.fen();
        setFen(newFen);
        setLastMove([moveRes.from, moveRes.to]);
        setLastDecision(decision);
        if (decision.whiteEvalCp !== null) {
          setWhiteEvalCp(decision.whiteEvalCp);
        }

        setMoves((prev) => [
          ...prev,
          {
            moveNumber: Math.floor(prev.length / 2) + 1,
            color: moveRes.color,
            san: moveRes.san,
            uci: decision.uci,
            fenAfter: newFen,
            decision,
          },
        ]);

        if (soundEnabled) {
          if (game.isGameOver()) playMoveSound('gameover');
          else if (game.inCheck()) playMoveSound('check');
          else if (moveRes.flags.includes('c') || moveRes.flags.includes('e'))
            playMoveSound('capture');
          else playMoveSound('move');
        }
      } catch (err) {
        console.error('AI 수 계산 오류:', err);
      } finally {
        if (gameSessionRef.current === sessionId) {
          setIsAiThinking(false);
        }
      }
    },
    [eloOffset, styleStrength, soundEnabled],
  );

  // 새 대국 시작
  const startNewGame = useCallback(
    (nextUserColor: PieceColor = userColor, personaOverride?: PersonaProfile) => {
      stockfishService.stop();
      gameSessionRef.current += 1;
      const sessionId = gameSessionRef.current;

      const fresh = new Chess();
      chessRef.current = fresh;
      setFen(fresh.fen());
      setUserColor(nextUserColor);
      setOrientation(nextUserColor);
      setMoves([]);
      setLastMove(undefined);
      setHintMove(null);
      setLastDecision(null);
      setWhiteEvalCp(0);
      setIsAiThinking(false);

      const targetPersona = personaOverride ?? selectedPersona;
      // 사용자가 흑을 선택했으면 AI(백)가 먼저 착수
      if (nextUserColor === 'b' && targetPersona) {
        void triggerAiTurn(targetPersona, sessionId);
      }
    },
    [userColor, selectedPersona, triggerAiTurn],
  );

  // 사용자 착수 처리
  const handleUserMove = useCallback(
    (from: string, to: string, promotion?: 'q' | 'r' | 'b' | 'n') => {
      const game = chessRef.current;
      if (isAiThinking || game.isGameOver() || game.turn() !== userColor) {
        return;
      }

      let moveRes;
      try {
        moveRes = game.move({ from, to, promotion });
      } catch {
        return;
      }
      if (!moveRes) return;

      const newFen = game.fen();
      setFen(newFen);
      setLastMove([moveRes.from, moveRes.to]);
      setHintMove(null);

      setMoves((prev) => [
        ...prev,
        {
          moveNumber: Math.floor(prev.length / 2) + 1,
          color: moveRes.color,
          san: moveRes.san,
          uci: `${moveRes.from}${moveRes.to}${moveRes.promotion ?? ''}`,
          fenAfter: newFen,
        },
      ]);

      if (soundEnabled) {
        if (game.isGameOver()) playMoveSound('gameover');
        else if (game.inCheck()) playMoveSound('check');
        else if (moveRes.flags.includes('c') || moveRes.flags.includes('e'))
          playMoveSound('capture');
        else playMoveSound('move');
      }

      if (!game.isGameOver() && selectedPersona) {
        void triggerAiTurn(selectedPersona, gameSessionRef.current);
      }
    },
    [isAiThinking, userColor, soundEnabled, selectedPersona, triggerAiTurn],
  );

  // 한 수 무르기 (사용자 차례로 깔끔하게 되돌림)
  const handleUndo = () => {
    const game = chessRef.current;
    if (moves.length === 0) return;

    stockfishService.stop();
    gameSessionRef.current += 1;
    setIsAiThinking(false);
    setHintMove(null);

    // AI가 생각 중이거나 방금 사용자만 둔 상태면 1플라이, AI 응수까지 끝났으면 2플라이 되돌림
    const pliesToUndo = game.turn() === userColor && moves.length >= 2 ? 2 : 1;
    let undone = 0;
    for (let i = 0; i < pliesToUndo; i++) {
      if (game.undo()) {
        undone++;
      }
    }

    if (undone > 0) {
      setFen(game.fen());
      setMoves((prev) => {
        const next = prev.slice(0, prev.length - undone);
        const last = next[next.length - 1];
        setLastMove(last ? [last.uci.slice(0, 2), last.uci.slice(2, 4)] : undefined);
        const lastAiMove = [...next].reverse().find((m) => m.decision);
        setLastDecision(lastAiMove?.decision ?? null);
        return next;
      });
    }
  };

  // 힌트 요청
  const handleRequestHint = async () => {
    const game = chessRef.current;
    if (isAiThinking || isHintLoading || game.isGameOver() || game.turn() !== userColor) {
      return;
    }
    setIsHintLoading(true);
    try {
      const best = await stockfishService.getBestHint(game.fen());
      if (best && best.uci.length >= 4) {
        setHintMove([best.uci.slice(0, 2), best.uci.slice(2, 4)]);
      }
    } finally {
      setIsHintLoading(false);
    }
  };

  // 페르소나 선택 변경 (지연 로딩 + 최근 상대 기록 + 원본 동일 셋팅 초기화)
  const handleSelectPersona = async (summary: PersonaSummary) => {
    setSelectedPersonaId(summary.id);
    setRecentIds(recordRecentOpponentId(summary.id));
    setEloOffset(0);
    setStyleStrength(1.0);
    setIsLoadingDetail(true);
    try {
      const detail = await loadPersonaDetail(summary);
      setSelectedPersona(detail);
      startNewGame(userColor, detail);
    } finally {
      setIsLoadingDetail(false);
    }
  };

  // 새 페르소나 저장
  const handleSavePersona = async (persona: PersonaProfile) => {
    await saveLocalPersona(persona);
    const updated = await loadAllPersonaSummaries();
    setPersonaList(updated);
    setSelectedPersonaId(persona.id);
    setRecentIds(recordRecentOpponentId(persona.id));
    setEloOffset(0);
    setStyleStrength(1.0);
    setSelectedPersona(persona);
    startNewGame(userColor, persona);
  };

  // 로컬 페르소나 삭제
  const handleDeletePersona = async (summary: PersonaSummary) => {
    if (summary.source === 'builtin') return;
    const confirmed = window.confirm(`"${summary.name}" 상대를 이 기기에서 삭제할까요?`);
    if (!confirmed) return;

    await deleteLocalPersona(summary.id);
    const updated = await loadAllPersonaSummaries();
    setPersonaList(updated);
    if (selectedPersonaId === summary.id && updated.length > 0) {
      await handleSelectPersona(updated[0]);
    }
  };

  // 현재 대국 수 목록을 복기 입력 형식으로 변환
  const currentReviewMoves = useMemo<ReviewInputMove[]>(() => {
    const startFen = new Chess().fen();
    return moves.map((m, idx) => ({
      moveNumber: m.moveNumber,
      color: m.color,
      san: m.san,
      uci: m.uci,
      fenBefore: idx === 0 ? startFen : moves[idx - 1].fenAfter,
      fenAfter: m.fenAfter,
    }));
  }, [moves]);

  // 현재 기보 PGN 복사
  const handleCopyPgn = async () => {
    const pgn = chessRef.current.pgn();
    if (!pgn) return;
    await navigator.clipboard.writeText(pgn);
    setCopiedPgn(true);
    window.setTimeout(() => setCopiedPgn(false), 1800);
  };

  // 평가 바 백 승률 환산 (0 ~ 100%)
  const evalWhitePercent = useMemo(() => {
    const clamped = Math.max(-800, Math.min(800, whiteEvalCp));
    return Math.round(50 + (clamped / 800) * 46);
  }, [whiteEvalCp]);

  const effectiveElo = selectedPersona
    ? Math.max(600, Math.min(2600, selectedPersona.estimatedElo + eloOffset))
    : 1350;

  const eloLevelHint = useMemo(() => {
    if (effectiveElo < 900) return '입문 수준 — 실수가 잦아 편하게 연습하기 좋아요';
    if (effectiveElo < 1200) return '초급 수준 — 가끔 전술적 빈틈을 보여줍니다';
    if (effectiveElo < 1500) return '중급 수준 — 기본기가 탄탄하며 적당한 실수가 섞입니다';
    if (effectiveElo < 1800) return '중상급 수준 — 실수가 적고 전술 응수가 날카롭습니다';
    if (effectiveElo < 2100) return '고급 수준 — 거의 정석에 가까운 강한 수로 압박합니다';
    return '마스터 수준 — 최선수 위주의 매우 강한 실전 강도입니다';
  }, [effectiveElo]);

  const styleStrengthHint = useMemo(() => {
    const pct = Math.round(styleStrength * 100);
    if (pct === 0) return '0% — 스타일을 끄고 현재 기력에 맞는 정석 위주로 둡니다.';
    if (pct <= 40) return '약하게 — 정석을 우선하되 상대 습관을 살짝만 섞습니다.';
    if (pct <= 70) return '보통 — 기력 균형과 상대 스타일을 고르게 반영합니다.';
    return '강하게 — 약간의 손해를 감수하더라도 기보 주인의 습관을 적극 따라합니다.';
  }, [styleStrength]);

  const canUserMove =
    !isAiThinking && !gameStatus.isOver && chessRef.current.turn() === userColor && !!selectedPersona;

  return (
    <div className="app-shell">
      <main className="main-layout" data-compact-tab={compactTab}>
        {/* 태블릿·모바일 전용 탭 바 (PC에서는 숨김) */}
        <div className="compact-tabs" role="tablist" aria-label="패널 전환">
          <button
            type="button"
            role="tab"
            aria-selected={compactTab === 'opponents'}
            className={`compact-tab-btn ${compactTab === 'opponents' ? 'active' : ''}`}
            onClick={() => setCompactTab('opponents')}
          >
            상대 선택 ({filteredPersonas.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={compactTab === 'analysis'}
            className={`compact-tab-btn ${compactTab === 'analysis' ? 'active' : ''}`}
            onClick={() => setCompactTab('analysis')}
          >
            스타일·난이도
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={compactTab === 'moves'}
            className={`compact-tab-btn ${compactTab === 'moves' ? 'active' : ''}`}
            onClick={() => setCompactTab('moves')}
          >
            대국 기보 ({moves.length})
          </button>
        </div>

        {/* 좌측: 연습 상대 목록 */}
        <aside className="sidebar-panel">
          <div className="panel-title-row">
            <h2>연습 상대 목록</h2>
            <span className="count-pill">{filteredPersonas.length}명</span>
          </div>

          <div className="search-box">
            <Search size={15} className="search-icon" />
            <input
              type="text"
              placeholder="상대 이름 검색 (예: 양하윤, 김도연, Yang...)"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {isLoadingPersonas ? (
            <p className="muted-text">상대 목록을 불러오는 중...</p>
          ) : filteredPersonas.length === 0 ? (
            <p className="muted-text">검색 결과가 없습니다.</p>
          ) : (
            <div className="persona-list">
              {filteredPersonas.map((p) => {
                const isSelected = selectedPersonaId === p.id;
                return (
                  <div
                    key={p.id}
                    className={`persona-card ${isSelected ? 'selected' : ''}`}
                    onClick={() => handleSelectPersona(p)}
                  >
                    <div className="persona-card-top">
                      <div className="persona-name-wrap">
                        <strong>{p.name}</strong>
                        {p.targetPlayer && p.targetPlayer !== p.name && (
                          <span className="persona-subname">{p.targetPlayer}</span>
                        )}
                      </div>
                      <div className="persona-tag-group">
                        {recentIds.includes(p.id) && (
                          <span className="source-tag recent">최근</span>
                        )}
                        <span className={`source-tag ${p.source}`}>
                          {p.source === 'builtin' ? '기본 내장' : '이 기기'}
                        </span>
                      </div>
                    </div>
                    <p className="persona-card-desc">{p.description}</p>
                    <div className="persona-card-meta">
                      <span>Elo {p.estimatedElo}</span>
                      <span>·</span>
                      <span>기보 {p.gamesAnalyzed}판</span>
                      <div className="persona-card-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="mini-icon-btn"
                          title="리소스용 JSON 내보내기"
                          onClick={() => exportPersonaSummaryToJson(p)}
                        >
                          <Download size={14} />
                        </button>
                        {p.source === 'local' && (
                          <button
                            type="button"
                            className="mini-icon-btn danger"
                            title="삭제"
                            onClick={() => handleDeletePersona(p)}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        {/* 중앙: 체스 보드 & 대국 컨트롤 */}
        <section className="board-section">
          {/* 대국 상태 헤더 */}
          <div className="match-bar">
            <div className="opponent-status">
              <span className="status-dot" data-thinking={isAiThinking} />
              <div>
                <div className="opponent-name">
                  {isLoadingDetail
                    ? '상대 데이터 불러오는 중...'
                    : selectedPersona
                      ? selectedPersona.name
                      : '상대를 선택해 주세요'}
                  <span className="elo-chip">실전 Elo {effectiveElo}</span>
                </div>
                <div className="turn-status">
                  {gameStatus.isOver
                    ? gameStatus.text
                    : isAiThinking
                      ? '상대 스타일로 수를 고민하는 중...'
                      : chessRef.current.turn() === userColor
                        ? `내 차례 (${userColor === 'w' ? '백' : '흑'})`
                        : '상대 차례'}
                </div>
              </div>
            </div>

            <div className="color-toggle">
              <button
                type="button"
                className={`seg-btn ${userColor === 'w' ? 'active' : ''}`}
                onClick={() => startNewGame('w')}
              >
                백으로 두기
              </button>
              <button
                type="button"
                className={`seg-btn ${userColor === 'b' ? 'active' : ''}`}
                onClick={() => startNewGame('b')}
              >
                흑으로 두기
              </button>
            </div>
          </div>

          {/* 보드 + 평가 바 */}
          <div className="board-stage">
            {showEvalBar && (
              <div
                className="eval-bar"
                title={`형세 판단 (백 기준 ${(whiteEvalCp / 100).toFixed(1)})`}
              >
                <div
                  className="eval-bar-white"
                  style={{ height: `${evalWhitePercent}%` }}
                />
                <span className="eval-score-label">
                  {whiteEvalCp >= 0 ? '+' : ''}
                  {(whiteEvalCp / 100).toFixed(1)}
                </span>
              </div>
            )}

            <ChessBoardView
              chess={chessRef.current}
              fen={fen}
              orientation={orientation}
              canMove={canUserMove}
              lastMove={lastMove}
              hintMove={hintMove}
              onUserMove={handleUserMove}
            />
          </div>

          {/* AI 스타일 코멘트 바 */}
          <div className="coach-bar">
            <BookOpen size={16} className="coach-icon" />
            {lastDecision ? (
              <div className="coach-text">
                <span className={`coach-tag ${lastDecision.fromOpeningBook ? 'book' : 'style'}`}>
                  {lastDecision.tag}
                </span>
                <span>
                  상대의 수 <strong>{lastDecision.san}</strong> — {lastDecision.reason}
                </span>
              </div>
            ) : (
              <div className="coach-text muted">
                기물을 드래그하거나 클릭해서 첫 수를 둬 보세요! 상대 기보 스타일에 맞춰 응수합니다.
              </div>
            )}
          </div>

          {/* 연습 도구 버튼 */}
          <div className="controls-bar">
            <button
              type="button"
              className="control-btn"
              onClick={handleUndo}
              disabled={moves.length === 0}
            >
              <Undo2 size={16} />
              한 수 무르기
            </button>
            <button
              type="button"
              className="control-btn"
              onClick={handleRequestHint}
              disabled={!canUserMove || isHintLoading}
            >
              <Lightbulb size={16} />
              {isHintLoading ? '계산 중...' : '힌트 보기'}
            </button>
            <button
              type="button"
              className="control-btn"
              onClick={() => setOrientation((o) => (o === 'w' ? 'b' : 'w'))}
            >
              <ArrowUpDown size={16} />
              보드 뒤집기
            </button>
            <button
              type="button"
              className="control-btn"
              onClick={() => setShowEvalBar((v) => !v)}
            >
              형세 바 {showEvalBar ? '숨기기' : '보기'}
            </button>
            <button
              type="button"
              className="control-btn review-cta-btn"
              onClick={() => setReviewModalTab(moves.length > 0 ? 'current' : 'pgn')}
            >
              <Sparkles size={16} />
              복기하기
            </button>
            <button
              type="button"
              className="control-btn primary-outline"
              onClick={() => startNewGame(userColor)}
            >
              <RotateCcw size={16} />
              새 대국
            </button>
          </div>
        </section>

        {/* 우측: 상대 스타일 DNA & 난이도 조절 & 기보 */}
        <aside className="inspector-panel">
          <div className="inspector-group-analysis">
            {selectedPersona && (
              <>
                <div className="inspector-card">
                  <div className="panel-title-row">
                    <h2>상대 스타일 분석</h2>
                    <span className="muted-small">
                      오프닝 {Object.keys(selectedPersona.openingBook).length}국면
                    </span>
                  </div>
                  <div className="radar-wrap">
                    <StyleRadarChart style={selectedPersona.style} size={205} />
                  </div>

                  {/* 심층 스타일 요약 (기물 취향 & 전개 방향) */}
                  {selectedPersona.deepStyle && (
                    <div className="deep-style-summary">
                      <div className="deep-chip-row">
                        <span className="deep-chip">
                          기물 취향:{' '}
                          <strong>
                            {selectedPersona.deepStyle.bishopOverKnight >= 58
                              ? '비숍 선호'
                              : selectedPersona.deepStyle.bishopOverKnight <= 42
                                ? '나이트 선호'
                                : '균형'}
                          </strong>
                        </span>
                        <span className="deep-chip">
                          주력 전개:{' '}
                          <strong>
                            {selectedPersona.deepStyle.flankPreference.kingside >=
                              selectedPersona.deepStyle.flankPreference.queenside &&
                            selectedPersona.deepStyle.flankPreference.kingside >=
                              selectedPersona.deepStyle.flankPreference.center
                              ? `킹사이드 (${selectedPersona.deepStyle.flankPreference.kingside}%)`
                              : selectedPersona.deepStyle.flankPreference.queenside >=
                                  selectedPersona.deepStyle.flankPreference.center
                                ? `퀸사이드 (${selectedPersona.deepStyle.flankPreference.queenside}%)`
                                : `중앙 (${selectedPersona.deepStyle.flankPreference.center}%)`}
                          </strong>
                        </span>
                      </div>
                    </div>
                  )}

                  {/* 대표 오프닝 */}
                  {(selectedPersona.stats.topWhiteOpenings.length > 0 ||
                    selectedPersona.stats.topBlackOpenings.length > 0) && (
                    <div className="opening-summary">
                      <h3>자주 두는 오프닝</h3>
                      {selectedPersona.stats.topWhiteOpenings.slice(0, 2).map((op) => (
                        <div key={`w-${op.moves}`} className="opening-row">
                          <span className="color-badge white">백</span>
                          <span className="opening-moves">{op.moves}</span>
                          <span className="opening-count">{op.count}회</span>
                        </div>
                      ))}
                      {selectedPersona.stats.topBlackOpenings.slice(0, 2).map((op) => (
                        <div key={`b-${op.moves}`} className="opening-row">
                          <span className="color-badge black">흑</span>
                          <span className="opening-moves">{op.moves}</span>
                          <span className="opening-count">{op.count}회</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 연습 난이도 미세 조절 */}
                <div className="inspector-card">
                  <h2>연습 난이도 조절</h2>
                  <div className="slider-group">
                    <div className="slider-label">
                      <span>기력 보정 (실전 Elo {effectiveElo})</span>
                      <strong>
                        {eloOffset > 0 ? `+${eloOffset}` : eloOffset}
                      </strong>
                    </div>
                    <input
                      type="range"
                      min={-400}
                      max={400}
                      step={50}
                      value={eloOffset}
                      onChange={(e) => setEloOffset(parseInt(e.target.value, 10))}
                    />
                    <p className="slider-help">
                      AI의 실수 빈도와 수 읽기 깊이를 조절합니다. (<code>-</code>는 쉽게,{' '}
                      <code>+</code>는 강하게)
                      <br />
                      <span className="slider-help-status">현재: {eloLevelHint}</span>
                    </p>
                  </div>
                  <div className="slider-group">
                    <div className="slider-label">
                      <span>스타일 모방 강도</span>
                      <strong>{Math.round(styleStrength * 100)}%</strong>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={10}
                      value={Math.round(styleStrength * 100)}
                      onChange={(e) => setStyleStrength(parseInt(e.target.value, 10) / 100)}
                    />
                    <p className="slider-help">
                      오프닝 이후 기보 주인의 습관(공격·교환·캐슬링 등)을 얼마나 강하게 반영할지
                      정합니다.
                      <br />
                      <span className="slider-help-status">{styleStrengthHint}</span>
                    </p>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* 기보 기록 */}
          <div className="inspector-card moves-card inspector-group-moves">
            <div className="panel-title-row">
              <h2>대국 기보</h2>
              <button
                type="button"
                className="mini-text-btn"
                onClick={handleCopyPgn}
                disabled={moves.length === 0}
              >
                {copiedPgn ? <Check size={13} /> : <Copy size={13} />}
                {copiedPgn ? '복사됨' : 'PGN 복사'}
              </button>
            </div>
            <div className="moves-grid">
              {moves.length === 0 ? (
                <p className="muted-text">아직 진행한 수가 없습니다.</p>
              ) : (
                Array.from({ length: Math.ceil(moves.length / 2) }).map((_, rowIdx) => {
                  const wMove = moves[rowIdx * 2];
                  const bMove = moves[rowIdx * 2 + 1];
                  return (
                    <div key={rowIdx} className="move-pair-row">
                      <span className="move-num">{rowIdx + 1}.</span>
                      <span className="move-san">{wMove?.san ?? ''}</span>
                      <span className="move-san">{bMove?.san ?? ''}</span>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </aside>
      </main>

      {/* 하단 푸터 바 (브랜드 타이틀 + 소리 옵션 + 새 상대 학습) */}
      <footer className="bottom-footer">
        <div className="brand">
          <Swords size={22} className="brand-icon" />
          <div>
            <h1>HayoChess</h1>
            <p>특정 기보(PGN) 상대의 스타일에 맞춰 연습하는 맞춤 AI 대국</p>
          </div>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="icon-pill-btn"
            onClick={() => setReviewModalTab('pgn')}
            title="외부 기보(PGN) 복기"
          >
            <Sparkles size={16} />
            <span>기보 복기</span>
          </button>
          <button
            type="button"
            className="icon-pill-btn"
            onClick={() => setSoundEnabled((v) => !v)}
            title={soundEnabled ? '소리 끄기' : '소리 켜기'}
          >
            {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
            <span>{soundEnabled ? '소리 켜짐' : '음소거'}</span>
          </button>
          <button
            type="button"
            className="primary-btn"
            onClick={() => setShowPersonaModal(true)}
          >
            <Plus size={17} />
            새 상대 학습 (PGN)
          </button>
        </div>
      </footer>

      {showPersonaModal && (
        <PersonaManagerModal
          onClose={() => setShowPersonaModal(false)}
          onSavePersona={handleSavePersona}
        />
      )}

      {reviewModalTab && (
        <GameReviewModal
          currentGameMoves={currentReviewMoves}
          currentWhiteName={
            userColor === 'w' ? '나 (백)' : selectedPersona?.name ?? 'AI'
          }
          currentBlackName={
            userColor === 'b' ? '나 (흑)' : selectedPersona?.name ?? 'AI'
          }
          defaultOrientation={userColor}
          initialTab={reviewModalTab}
          onClose={() => setReviewModalTab(null)}
        />
      )}
    </div>
  );
}
export default App;
