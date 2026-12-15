import type { EngineCandidate } from '../types/chess';

/**
 * Stockfish 19 Lite Single-Thread WASM Web Worker 관리 서비스.
 * COOP/COEP 헤더 없이 GitHub Pages, Cloudflare Pages, 아이패드/갤럭시탭 등 모든 브라우저에서 동작한다.
 */
export interface AnalyzeOptions {
  /** 탐색 깊이 (기본 12) */
  depth?: number;
  /** 상위 후보 수 개수 (MultiPV, 기본 10) */
  multiPv?: number;
  /** 최대 탐색 시간(ms, 기본 1200ms) */
  maxTimeMs?: number;
}

interface PendingSearch {
  resolve: (candidates: EngineCandidate[]) => void;
  reject: (err: Error) => void;
  candidates: Map<number, EngineCandidate>;
  timeoutId: number | null;
}

class StockfishService {
  private _worker: Worker | null = null;
  private _isReady = false;
  private _initPromise: Promise<void> | null = null;
  private _pendingSearch: PendingSearch | null = null;
  private _currentMultiPv = 1;

  /**
   * 엔진 워커를 초기화하고 UCI 준비 완료(readyok)까지 대기한다.
   */
  public async init(): Promise<void> {
    if (this._isReady && this._worker) {
      return;
    }
    if (this._initPromise) {
      return this._initPromise;
    }

    this._initPromise = new Promise<void>((resolve, reject) => {
      try {
        // Vite BASE_URL을 사용해 GitHub Pages 서브경로에서도 정확히 로드
        const workerUrl = `${import.meta.env.BASE_URL}engine/stockfish-19-lite-single.js`;
        const worker = new Worker(workerUrl);
        this._worker = worker;

        const onInitMessage = (ev: MessageEvent<string>) => {
          const line = typeof ev.data === 'string' ? ev.data : String(ev.data);
          if (line === 'uciok') {
            worker.postMessage('isready');
          } else if (line === 'readyok') {
            this._isReady = true;
            worker.removeEventListener('message', onInitMessage);
            worker.addEventListener('message', this._handleMessage);
            resolve();
          }
        };

        worker.addEventListener('message', onInitMessage);
        worker.addEventListener('error', (err) => {
          this._isReady = false;
          this._initPromise = null;
          reject(new Error(`Stockfish 워커 로드 실패: ${err.message}`));
        });

        worker.postMessage('uci');
      } catch (err) {
        this._initPromise = null;
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    return this._initPromise;
  }

  /**
   * 진행 중인 탐색이 있다면 즉시 중단한다.
   */
  public stop(): void {
    if (this._worker && this._pendingSearch) {
      this._worker.postMessage('stop');
    }
  }

  /**
   * 주어진 FEN 국면을 분석하여 MultiPV 상위 후보 수 목록을 반환한다.
   */
  public async analyzePosition(
    fen: string,
    options: AnalyzeOptions = {},
  ): Promise<EngineCandidate[]> {
    await this.init();
    if (!this._worker) {
      throw new Error('Stockfish 워커가 초기화되지 않았습니다.');
    }

    // 이전 탐색이 남아 있으면 안전하게 종료
    if (this._pendingSearch) {
      const prev = this._pendingSearch;
      this._pendingSearch = null;
      if (prev.timeoutId !== null) {
        window.clearTimeout(prev.timeoutId);
      }
      this._worker.postMessage('stop');
      prev.resolve(this._sortCandidates(prev.candidates));
    }

    const depth = options.depth ?? 12;
    const multiPv = options.multiPv ?? 10;
    const maxTimeMs = options.maxTimeMs ?? 1500;

    if (this._currentMultiPv !== multiPv) {
      this._worker.postMessage(`setoption name MultiPV value ${multiPv}`);
      this._currentMultiPv = multiPv;
    }

    return new Promise<EngineCandidate[]>((resolve, reject) => {
      const candidates = new Map<number, EngineCandidate>();

      const timeoutId = window.setTimeout(() => {
        if (this._pendingSearch && this._worker) {
          this._worker.postMessage('stop');
        }
      }, maxTimeMs);

      this._pendingSearch = {
        resolve,
        reject,
        candidates,
        timeoutId,
      };

      this._worker!.postMessage(`position fen ${fen}`);
      this._worker!.postMessage(`go depth ${depth} movetime ${maxTimeMs}`);
    });
  }

  /**
   * 따님 연습용 최선 힌트 1수를 빠르게 계산한다.
   */
  public async getBestHint(fen: string): Promise<EngineCandidate | null> {
    const candidates = await this.analyzePosition(fen, {
      depth: 12,
      multiPv: 1,
      maxTimeMs: 900,
    });
    return candidates.length > 0 ? candidates[0] : null;
  }

  /**
   * 워커에서 수신되는 UCI info / bestmove 라인을 파싱한다.
   */
  private _handleMessage = (ev: MessageEvent<string>): void => {
    const line = typeof ev.data === 'string' ? ev.data : String(ev.data);
    const pending = this._pendingSearch;
    if (!pending) {
      return;
    }

    if (line.startsWith('info ') && line.includes(' pv ')) {
      const parsed = this._parseInfoLine(line);
      if (parsed) {
        pending.candidates.set(parsed.multipv, parsed.candidate);
      }
      return;
    }

    if (line.startsWith('bestmove')) {
      if (pending.timeoutId !== null) {
        window.clearTimeout(pending.timeoutId);
      }
      this._pendingSearch = null;

      // info 라인이 비어 있는 경우(합법 수가 1개뿐일 때 등) bestmove로 최소 후보 생성
      if (pending.candidates.size === 0) {
        const parts = line.split(/\s+/);
        const bestMove = parts[1];
        if (bestMove && bestMove !== '(none)') {
          pending.candidates.set(1, {
            uci: bestMove,
            pv: [bestMove],
            scoreCp: 0,
            mate: null,
            depth: 1,
          });
        }
      }

      pending.resolve(this._sortCandidates(pending.candidates));
    }
  };

  /**
   * UCI `info depth ... multipv ... score (cp|mate) ... pv ...` 라인 파싱
   */
  private _parseInfoLine(
    line: string,
  ): { multipv: number; candidate: EngineCandidate } | null {
    // upperbound / lowerbound 중간 추정치는 무시하고 확정 평가만 사용
    if (line.includes('upperbound') || line.includes('lowerbound')) {
      return null;
    }

    const depthMatch = line.match(/\bdepth\s+(\d+)/);
    const multipvMatch = line.match(/\bmultipv\s+(\d+)/);
    const scoreMatch = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);
    const pvMatch = line.match(/\bpv\s+(.+)$/);

    if (!scoreMatch || !pvMatch) {
      return null;
    }

    const pvMoves = pvMatch[1].trim().split(/\s+/);
    if (pvMoves.length === 0) {
      return null;
    }

    const depth = depthMatch ? parseInt(depthMatch[1], 10) : 1;
    const multipv = multipvMatch ? parseInt(multipvMatch[1], 10) : 1;
    const scoreType = scoreMatch[1];
    const scoreValue = parseInt(scoreMatch[2], 10);

    let scoreCp = 0;
    let mate: number | null = null;
    if (scoreType === 'cp') {
      scoreCp = scoreValue;
    } else {
      mate = scoreValue;
      // 메이트 수순은 일반 센티폰보다 압도적으로 크되, 짧은 메이트가 더 높은 점수를 갖도록 환산
      scoreCp = scoreValue > 0 ? 10000 - scoreValue * 10 : -10000 - scoreValue * 10;
    }

    return {
      multipv,
      candidate: {
        uci: pvMoves[0],
        pv: pvMoves,
        scoreCp,
        mate,
        depth,
      },
    };
  }

  private _sortCandidates(map: Map<number, EngineCandidate>): EngineCandidate[] {
    return Array.from(map.entries())
      .sort((a, b) => a[0] - b[0])
      .map((entry) => entry[1]);
  }
}

export const stockfishService = new StockfishService();
