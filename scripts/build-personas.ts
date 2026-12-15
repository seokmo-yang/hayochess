import fs from 'node:fs';
import path from 'node:path';
import {
  analyzePgnForPlayer,
  extractPlayersFromPgn,
} from '../src/engine/pgnAnalyzer.ts';
import type { PersonaProfile } from '../src/types/chess.ts';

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
const PLAYERS_DIR = path.join(ROOT_DIR, 'players');
const OUT_DIR = path.join(ROOT_DIR, 'public', 'personas');

function toSafeSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9가-힣]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'player'
  );
}

/**
 * 파일명과 가장 잘 일치하는 플레이어를 찾고, 없으면 최다 등장 플레이어를 선택한다.
 */
function pickTargetPlayer(fileBaseName: string, pgnText: string): string | null {
  const players = extractPlayersFromPgn(pgnText);
  if (players.length === 0) return null;

  const baseNorm = fileBaseName.toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
  for (let i = 0; i < players.length; i++) {
    const pNorm = players[i].name.toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
    if (pNorm === baseNorm) {
      return players[i].name;
    }
  }

  // 부분 일치(예: 파일명이 성만 있는 경우 "Abylaykyzy" vs "Abylaykyzy, ...")
  for (let i = 0; i < players.length; i++) {
    const pNorm = players[i].name.toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
    if (pNorm.includes(baseNorm) || baseNorm.includes(pNorm)) {
      return players[i].name;
    }
  }

  // 그 외에는 해당 PGN 파일에서 가장 많이 등장한 플레이어(주인공) 선택
  return players[0].name;
}

function main() {
  if (!fs.existsSync(PLAYERS_DIR)) {
    console.error(`players 폴더를 찾을 수 없습니다: ${PLAYERS_DIR}`);
    process.exit(1);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });

  const mapPath = path.join(ROOT_DIR, 'scripts', 'name-ko-map.json');
  const koNameMap: Record<string, string> = fs.existsSync(mapPath)
    ? (JSON.parse(fs.readFileSync(mapPath, 'utf-8')) as Record<string, string>)
    : {};

  const pgnFiles = fs
    .readdirSync(PLAYERS_DIR)
    .filter((f) => f.toLowerCase().endsWith('.pgn'))
    .sort((a, b) => a.localeCompare(b));

  console.log(`총 ${pgnFiles.length}개의 PGN 파일을 학습합니다...`);

  const catalog: CatalogEntry[] = [];
  let successCount = 0;
  let skippedCount = 0;
  const usedSlugs = new Set<string>();

  for (let i = 0; i < pgnFiles.length; i++) {
    const fileName = pgnFiles[i];
    const fileBaseName = path.basename(fileName, path.extname(fileName));
    const displayName = koNameMap[fileBaseName] ?? fileBaseName;
    const fullPath = path.join(PLAYERS_DIR, fileName);
    const pgnText = fs.readFileSync(fullPath, 'utf-8');

    const targetPlayer = pickTargetPlayer(fileBaseName, pgnText);
    if (!targetPlayer) {
      console.warn(`[건너뜀] 플레이어 감지 실패: ${fileName}`);
      skippedCount++;
      continue;
    }

    try {
      const profile: PersonaProfile = analyzePgnForPlayer(pgnText, targetPlayer, {
        displayName,
      });

      let slug = toSafeSlug(fileBaseName);
      if (usedSlugs.has(slug)) {
        slug = `${slug}_${i}`;
      }
      usedSlugs.add(slug);

      const id = `builtin_${slug}`;
      const jsonFileName = `${slug}.json`;
      const finalProfile: PersonaProfile = {
        ...profile,
        id,
        source: 'builtin',
      };

      fs.writeFileSync(
        path.join(OUT_DIR, jsonFileName),
        JSON.stringify(finalProfile),
        'utf-8',
      );

      catalog.push({
        id,
        name: finalProfile.name,
        description: finalProfile.description,
        targetPlayer: finalProfile.targetPlayer,
        gamesAnalyzed: finalProfile.gamesAnalyzed,
        estimatedElo: finalProfile.estimatedElo,
        file: jsonFileName,
        source: 'builtin',
      });

      successCount++;
    } catch (err) {
      console.warn(
        `[건너뜀] 분석 실패 (${fileName}):`,
        err instanceof Error ? err.message : String(err),
      );
      skippedCount++;
    }
  }

  // 기본 샘플(미하일 탈, 카파블랑카)이 존재하면 맨 뒤에 참고용으로 유지
  const sampleFiles = ['mikhail_tal.json', 'capablanca.json'];
  for (const sf of sampleFiles) {
    const samplePath = path.join(OUT_DIR, sf);
    if (fs.existsSync(samplePath)) {
      const sample = JSON.parse(fs.readFileSync(samplePath, 'utf-8')) as PersonaProfile;
      catalog.push({
        id: sample.id,
        name: sample.name,
        description: sample.description,
        targetPlayer: sample.targetPlayer,
        gamesAnalyzed: sample.gamesAnalyzed,
        estimatedElo: sample.estimatedElo,
        file: sf,
        source: 'builtin',
      });
    }
  }

  // 가나다순 정렬 (기본 샘플 2명은 맨 아래 배치)
  catalog.sort((a, b) => {
    const aSample = a.file === 'mikhail_tal.json' || a.file === 'capablanca.json' ? 1 : 0;
    const bSample = b.file === 'mikhail_tal.json' || b.file === 'capablanca.json' ? 1 : 0;
    if (aSample !== bSample) return aSample - bSample;
    return a.name.localeCompare(b.name, 'ko-KR');
  });

  fs.writeFileSync(
    path.join(OUT_DIR, 'catalog.json'),
    JSON.stringify(catalog, null, 2),
    'utf-8',
  );

  // 하위 호환용 index.json도 함께 갱신
  fs.writeFileSync(
    path.join(OUT_DIR, 'index.json'),
    JSON.stringify(
      catalog.map((c) => c.file),
      null,
      2,
    ),
    'utf-8',
  );

  console.log(
    `완료! 성공: ${successCount}명, 건너뜀: ${skippedCount}명, 카탈로그 총 ${catalog.length}명`,
  );
}

main();
