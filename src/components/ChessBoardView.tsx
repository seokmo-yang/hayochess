import { useEffect, useRef, useState } from 'react';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Key } from 'chessground/types';
import type { DrawShape } from 'chessground/draw';
import type { Chess } from 'chess.js';
import type { PieceColor } from '../types/chess';

export interface BoardArrow {
  from: string;
  to: string;
  brush: 'green' | 'red' | 'yellow' | 'blue';
}

interface ChessBoardViewProps {
  /** 현재 체스 게임 인스턴스 */
  chess: Chess;
  /** 보드 갱신 트리거용 FEN */
  fen: string;
  /** 보드 방향 ('w' | 'b') */
  orientation: PieceColor;
  /** 사용자가 지금 기물을 움직일 수 있는지 여부 */
  canMove: boolean;
  /** 마지막 수 하이라이트 [from, to] */
  lastMove?: [string, string];
  /** 힌트 화살표 [from, to] */
  hintMove?: [string, string] | null;
  /** 복기 등 추가 화살표 목록 */
  arrows?: BoardArrow[];
  /** 사용자가 수를 뒀을 때 콜백 */
  onUserMove: (from: string, to: string, promotion?: 'q' | 'r' | 'b' | 'n') => void;
}

interface PendingPromotion {
  from: string;
  to: string;
  color: PieceColor;
}

/**
 * Lichess 공식 Chessground 기반 체스보드 컴포넌트.
 * PC 마우스 드래그/클릭은 물론 아이패드·갤럭시탭 터치 조작을 완벽하게 지원한다.
 */
export function ChessBoardView({
  chess,
  fen,
  orientation,
  canMove,
  lastMove,
  hintMove,
  arrows,
  onUserMove,
}: ChessBoardViewProps) {
  const boardContainerRef = useRef<HTMLDivElement | null>(null);
  const groundRef = useRef<Api | null>(null);
  const onUserMoveRef = useRef(onUserMove);
  const chessRef = useRef(chess);
  const [pendingPromotion, setPendingPromotion] = useState<PendingPromotion | null>(null);

  onUserMoveRef.current = onUserMove;
  chessRef.current = chess;

  // 합법 수 맵(출발칸 -> 도착칸 목록) 계산
  const computeDests = (game: Chess): Map<Key, Key[]> => {
    const dests = new Map<Key, Key[]>();
    const moves = game.moves({ verbose: true });
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const from = m.from as Key;
      const to = m.to as Key;
      const existing = dests.get(from);
      if (existing) {
        if (!existing.includes(to)) {
          existing.push(to);
        }
      } else {
        dests.set(from, [to]);
      }
    }
    return dests;
  };

  // 최초 마운트 시 Chessground 인스턴스 생성
  useEffect(() => {
    if (!boardContainerRef.current) {
      return;
    }

    const ground = Chessground(boardContainerRef.current, {
      fen,
      orientation: orientation === 'w' ? 'white' : 'black',
      coordinates: true,
      animation: {
        enabled: true,
        duration: 220,
      },
      highlight: {
        lastMove: true,
        check: true,
      },
      movable: {
        free: false,
        showDests: true,
        events: {
          after: (orig: Key, dest: Key) => {
            const game = chessRef.current;
            const piece = game.get(orig as Parameters<Chess['get']>[0]);
            const isPawn = piece?.type === 'p';
            const reachesLastRank =
              (piece?.color === 'w' && dest[1] === '8') ||
              (piece?.color === 'b' && dest[1] === '1');

            // 폰 프로모션 상황이면 선택 팝업 표시
            if (isPawn && reachesLastRank && piece) {
              setPendingPromotion({ from: orig, to: dest, color: piece.color });
              return;
            }
            onUserMoveRef.current(orig, dest);
          },
        },
      },
      draggable: {
        enabled: true,
        showGhost: true,
      },
      selectable: {
        enabled: true,
      },
    });

    groundRef.current = ground;

    return () => {
      ground.destroy();
      groundRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 국면(FEN), 방향, 차례, 힌트 화살표 변경 시 보드 동기화
  useEffect(() => {
    const ground = groundRef.current;
    if (!ground) {
      return;
    }

    const turnColor = chess.turn() === 'w' ? 'white' : 'black';
    const dests = canMove ? computeDests(chess) : new Map<Key, Key[]>();

    const autoShapes: DrawShape[] = [];
    if (arrows && arrows.length > 0) {
      for (let i = 0; i < arrows.length; i++) {
        autoShapes.push({
          orig: arrows[i].from as Key,
          dest: arrows[i].to as Key,
          brush: arrows[i].brush,
        });
      }
    }
    if (hintMove) {
      autoShapes.push({
        orig: hintMove[0] as Key,
        dest: hintMove[1] as Key,
        brush: 'green',
      });
    }

    ground.set({
      fen,
      orientation: orientation === 'w' ? 'white' : 'black',
      turnColor,
      check: chess.inCheck() ? turnColor : false,
      lastMove: lastMove ? ([lastMove[0] as Key, lastMove[1] as Key]) : undefined,
      movable: {
        free: false,
        color: canMove ? turnColor : undefined,
        dests,
      },
      drawable: {
        autoShapes,
      },
    });
  }, [chess, fen, orientation, canMove, lastMove, hintMove, arrows]);

  const handleSelectPromotion = (piece: 'q' | 'r' | 'b' | 'n') => {
    if (!pendingPromotion) {
      return;
    }
    const { from, to } = pendingPromotion;
    setPendingPromotion(null);
    onUserMove(from, to, piece);
  };

  const handleCancelPromotion = () => {
    setPendingPromotion(null);
    // 보드 위치를 원래 FEN으로 되돌림
    groundRef.current?.set({ fen });
  };

  return (
    <div className="board-wrapper">
      <div ref={boardContainerRef} className="chess-board-container" />

      {pendingPromotion && (
        <div className="promotion-overlay" onClick={handleCancelPromotion}>
          <div className="promotion-dialog" onClick={(e) => e.stopPropagation()}>
            <p className="promotion-title">승급할 기물을 선택하세요</p>
            <div className="promotion-choices">
              {(
                [
                  { code: 'q', label: '퀸', symbol: pendingPromotion.color === 'w' ? '♕' : '♛' },
                  { code: 'r', label: '룩', symbol: pendingPromotion.color === 'w' ? '♖' : '♜' },
                  { code: 'b', label: '비숍', symbol: pendingPromotion.color === 'w' ? '♗' : '♝' },
                  { code: 'n', label: '나이트', symbol: pendingPromotion.color === 'w' ? '♘' : '♞' },
                ] as const
              ).map((item) => (
                <button
                  key={item.code}
                  type="button"
                  className="promotion-btn"
                  onClick={() => handleSelectPromotion(item.code)}
                >
                  <span className="promotion-symbol">{item.symbol}</span>
                  <span className="promotion-label">{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
