import fs from 'node:fs';
import path from 'node:path';

interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  targetPlayer: string;
  gamesAnalyzed: number;
  estimatedElo: number;
  file: string;
  source: 'builtin';
}

const ROOT_DIR = process.cwd();
const PERSONAS_DIR = path.join(ROOT_DIR, 'public', 'personas');
const MAP_PATH = path.join(ROOT_DIR, 'scripts', 'name-ko-map.json');
const CATALOG_PATH = path.join(PERSONAS_DIR, 'catalog.json');
const INDEX_PATH = path.join(PERSONAS_DIR, 'index.json');

function main() {
  const nameMap = JSON.parse(fs.readFileSync(MAP_PATH, 'utf-8')) as Record<string, string>;
  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf-8')) as CatalogEntry[];

  let updated = 0;

  for (let i = 0; i < catalog.length; i++) {
    const entry = catalog[i];
    const koName = nameMap[entry.name] ?? nameMap[entry.targetPlayer];
    if (!koName) {
      continue;
    }

    entry.name = koName;

    // 개별 페르소나 JSON 파일에도 한국어 이름 반영 (영문 원명은 targetPlayer에 유지)
    const detailPath = path.join(PERSONAS_DIR, entry.file);
    if (fs.existsSync(detailPath)) {
      const detail = JSON.parse(fs.readFileSync(detailPath, 'utf-8'));
      detail.name = koName;
      fs.writeFileSync(detailPath, JSON.stringify(detail), 'utf-8');
    }
    updated++;
  }

  // 가나다순 정렬 (기본 샘플 2명은 맨 아래로 배치해 실제 선수들이 먼저 보이게)
  catalog.sort((a, b) => {
    const aSample = a.file === 'mikhail_tal.json' || a.file === 'capablanca.json' ? 1 : 0;
    const bSample = b.file === 'mikhail_tal.json' || b.file === 'capablanca.json' ? 1 : 0;
    if (aSample !== bSample) return aSample - bSample;
    return a.name.localeCompare(b.name, 'ko-KR');
  });

  fs.writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2), 'utf-8');
  fs.writeFileSync(
    INDEX_PATH,
    JSON.stringify(
      catalog.map((c) => c.file),
      null,
      2,
    ),
    'utf-8',
  );

  console.log(`한국어 이름 반영 완료! 총 ${updated}명 업데이트, 가나다순 정렬 완료.`);
}

main();
