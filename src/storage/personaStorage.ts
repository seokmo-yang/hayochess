import type { PersonaProfile, PersonaSummary } from '../types/chess';

const DB_NAME = 'ChessStyleTrainerDB';
const DB_VERSION = 1;
const STORE_NAME = 'personas';
const RECENT_STORAGE_KEY = 'hayochess_recent_opponents_v1';
const MAX_RECENT_COUNT = 30;

/**
 * 최근 상대한 페르소나 ID 목록을 최신순으로 불러온다.
 */
export function loadRecentOpponentIds(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string');
  } catch {
    return [];
  }
}

/**
 * 선택한 상대를 최근 사용 목록 최상단에 기록한다.
 */
export function recordRecentOpponentId(id: string): string[] {
  const prev = loadRecentOpponentIds();
  const next = [id, ...prev.filter((item) => item !== id)].slice(0, MAX_RECENT_COUNT);
  try {
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 스토리지 접근 제한 환경 무시
  }
  return next;
}

/** 이미 로드한 내장/로컬 페르소나 상세 데이터 메모리 캐시 */
const detailCache = new Map<string, PersonaProfile>();

/**
 * 브라우저 내장 IndexedDB를 열어 로컬 저장된 페르소나 저장소에 접근한다.
 */
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('IndexedDB 열기에 실패했습니다.'));
  });
}

/**
 * `public/personas/catalog.json` 1개 파일만 읽어 수백 명의 내장 상대 목록을 즉시 불러온다.
 * 상세 오프닝북/스타일 데이터는 해당 상대를 선택할 때 지연 로딩한다.
 */
export async function loadBuiltinCatalog(): Promise<PersonaSummary[]> {
  try {
    const base = import.meta.env.BASE_URL;
    const res = await fetch(`${base}personas/catalog.json`, { cache: 'no-cache' });
    if (res.ok) {
      const items = (await res.json()) as PersonaSummary[];
      if (Array.isArray(items)) {
        return items.map((item) => ({ ...item, source: 'builtin' }));
      }
    }
  } catch {
    // catalog.json이 없으면 구버전 index.json 폴백 시도
  }

  try {
    const base = import.meta.env.BASE_URL;
    const indexRes = await fetch(`${base}personas/index.json`, { cache: 'no-cache' });
    if (!indexRes.ok) return [];
    const fileList: string[] = await indexRes.json();
    if (!Array.isArray(fileList)) return [];

    const loaded: PersonaSummary[] = [];
    for (let i = 0; i < fileList.length; i++) {
      try {
        const res = await fetch(`${base}personas/${fileList[i]}`, { cache: 'no-cache' });
        if (!res.ok) continue;
        const data = (await res.json()) as PersonaProfile;
        if (data && data.id && data.style && data.openingBook) {
          const withSource: PersonaProfile = { ...data, source: 'builtin', file: fileList[i] };
          detailCache.set(withSource.id, withSource);
          loaded.push({
            id: withSource.id,
            name: withSource.name,
            description: withSource.description,
            targetPlayer: withSource.targetPlayer,
            source: 'builtin',
            gamesAnalyzed: withSource.gamesAnalyzed,
            estimatedElo: withSource.estimatedElo,
            file: fileList[i],
          });
        }
      } catch {
        // 개별 파일 오류 무시
      }
    }
    return loaded;
  } catch {
    return [];
  }
}

/**
 * 브라우저 IndexedDB에 저장된 로컬 페르소나 목록을 불러온다.
 */
export async function loadLocalPersonas(): Promise<PersonaProfile[]> {
  try {
    const db = await openDatabase();
    return await new Promise<PersonaProfile[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result as PersonaProfile[]) ?? [];
        items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const normalized = items.map((p) => ({ ...p, source: 'local' as const }));
        for (let i = 0; i < normalized.length; i++) {
          detailCache.set(normalized[i].id, normalized[i]);
        }
        resolve(normalized);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

/**
 * 내장 카탈로그 + 로컬 IndexedDB 요약 목록을 합쳐 초고속으로 반환한다.
 */
export async function loadAllPersonaSummaries(): Promise<PersonaSummary[]> {
  const [builtins, locals] = await Promise.all([
    loadBuiltinCatalog(),
    loadLocalPersonas(),
  ]);

  const seenIds = new Set(builtins.map((p) => p.id));
  const localSummaries: PersonaSummary[] = locals
    .filter((p) => !seenIds.has(p.id))
    .map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      targetPlayer: p.targetPlayer,
      source: 'local',
      gamesAnalyzed: p.gamesAnalyzed,
      estimatedElo: p.estimatedElo,
    }));

  // 사용자가 직접 추가한 로컬 상대를 최상단에, 그 아래 내장 카탈로그 배치
  return [...localSummaries, ...builtins];
}

/**
 * 선택된 상대의 전체 상세 데이터(스타일 DNA + 오프닝북 + 통계)를 지연 로딩한다.
 */
export async function loadPersonaDetail(summary: PersonaSummary): Promise<PersonaProfile> {
  const cached = detailCache.get(summary.id);
  if (cached) {
    return cached;
  }

  if (summary.source === 'builtin' && summary.file) {
    const base = import.meta.env.BASE_URL;
    const res = await fetch(`${base}personas/${summary.file}`, { cache: 'force-cache' });
    if (!res.ok) {
      throw new Error(`상대 데이터(${summary.name})를 불러오지 못했습니다.`);
    }
    const data = (await res.json()) as PersonaProfile;
    const full: PersonaProfile = { ...data, source: 'builtin', file: summary.file };
    detailCache.set(full.id, full);
    return full;
  }

  // 로컬 IndexedDB 단건 조회
  const db = await openDatabase();
  const local = await new Promise<PersonaProfile | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(summary.id);
    req.onsuccess = () => resolve(req.result as PersonaProfile | undefined);
    req.onerror = () => reject(req.error);
  });

  if (!local) {
    throw new Error(`상대 데이터(${summary.name})를 찾을 수 없습니다.`);
  }
  const normalized: PersonaProfile = { ...local, source: 'local' };
  detailCache.set(normalized.id, normalized);
  return normalized;
}

/**
 * 페르소나를 브라우저 IndexedDB에 저장(또는 덮어쓰기)한다.
 */
export async function saveLocalPersona(persona: PersonaProfile): Promise<void> {
  const db = await openDatabase();
  const toSave: PersonaProfile = { ...persona, source: 'local' };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(toSave);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  detailCache.set(toSave.id, toSave);
}

/**
 * 로컬 IndexedDB에서 특정 페르소나를 삭제한다.
 */
export async function deleteLocalPersona(id: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  detailCache.delete(id);
}

/**
 * 페르소나를 JSON 파일로 다운로드한다.
 */
export function exportPersonaToJson(persona: PersonaProfile): void {
  const exportData: PersonaProfile = {
    ...persona,
    source: 'builtin',
  };
  const json = JSON.stringify(exportData, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  const safeFileName =
    persona.name
      .trim()
      .replace(/[^a-zA-Z0-9가-힣_-]+/g, '_')
      .slice(0, 40) || 'persona';

  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeFileName}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * 요약 정보에서 상세 데이터를 로드한 뒤 JSON으로 내보낸다.
 */
export async function exportPersonaSummaryToJson(summary: PersonaSummary): Promise<void> {
  const detail = await loadPersonaDetail(summary);
  exportPersonaToJson(detail);
}

/**
 * 백업/공유받은 JSON 문자열을 파싱해 PersonaProfile로 검증 및 복원한다.
 */
export function parsePersonaJson(jsonText: string): PersonaProfile {
  const parsed = JSON.parse(jsonText) as Partial<PersonaProfile>;
  if (!parsed || !parsed.name || !parsed.style || !parsed.openingBook) {
    throw new Error('올바른 페르소나 JSON 파일 형식이 아닙니다.');
  }

  return {
    id: parsed.id || `persona_${Date.now()}`,
    name: parsed.name,
    description: parsed.description ?? '',
    targetPlayer: parsed.targetPlayer ?? parsed.name,
    source: 'local',
    gamesAnalyzed: parsed.gamesAnalyzed ?? 1,
    estimatedElo: parsed.estimatedElo ?? 1350,
    style: parsed.style,
    openingBook: parsed.openingBook,
    stats: parsed.stats ?? {
      whiteGames: 0,
      blackGames: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      avgMovesPerGame: 35,
      kingsideCastleRate: 60,
      queensideCastleRate: 15,
      topWhiteOpenings: [],
      topBlackOpenings: [],
      confidence: 'medium',
    },
    createdAt: parsed.createdAt ?? new Date().toISOString(),
  };
}
