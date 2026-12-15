import { useState } from 'react';
import { Upload, FileJson, Download, Sparkles, X, Check } from 'lucide-react';
import {
  analyzePgnForPlayer,
  extractPlayersFromPgn,
} from '../engine/pgnAnalyzer';
import {
  exportPersonaToJson,
  parsePersonaJson,
} from '../storage/personaStorage';
import { StyleRadarChart } from './StyleRadarChart';
import type { DetectedPlayer, PersonaProfile } from '../types/chess';

interface PersonaManagerModalProps {
  onClose: () => void;
  onSavePersona: (persona: PersonaProfile) => Promise<void>;
}

/**
 * PGN 파일을 업로드해 특정 플레이어의 스타일을 학습하고,
 * 브라우저에 저장하거나 내장 리소스용 JSON으로 내보내는 모달.
 */
export function PersonaManagerModal({
  onClose,
  onSavePersona,
}: PersonaManagerModalProps) {
  const [tab, setTab] = useState<'pgn' | 'json'>('pgn');
  const [pgnText, setPgnText] = useState('');
  const [detectedPlayers, setDetectedPlayers] = useState<DetectedPlayer[]>([]);
  const [selectedPlayer, setSelectedPlayer] = useState<string>('');
  const [displayName, setDisplayName] = useState('');
  const [eloInput, setEloInput] = useState('');
  const [memo, setMemo] = useState('');
  const [analyzedPersona, setAnalyzedPersona] = useState<PersonaProfile | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const handlePgnSourceChange = (text: string) => {
    setPgnText(text);
    setAnalyzedPersona(null);
    setErrorMsg(null);

    if (!text.trim()) {
      setDetectedPlayers([]);
      setSelectedPlayer('');
      return;
    }

    const players = extractPlayersFromPgn(text);
    setDetectedPlayers(players);
    if (players.length > 0) {
      const top = players[0];
      setSelectedPlayer(top.name);
      setDisplayName(top.name);
      setEloInput(top.avgElo ? String(top.avgElo) : '');
    } else {
      setSelectedPlayer('');
    }
  };

  const handlePgnFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    handlePgnSourceChange(text);
  };

  const handleSelectPlayer = (player: DetectedPlayer) => {
    setSelectedPlayer(player.name);
    setDisplayName(player.name);
    setEloInput(player.avgElo ? String(player.avgElo) : '');
    setAnalyzedPersona(null);
    setErrorMsg(null);
  };

  const handleAnalyze = () => {
    setErrorMsg(null);
    if (!pgnText.trim()) {
      setErrorMsg('먼저 PGN 파일을 올리거나 기보 텍스트를 붙여넣어 주세요.');
      return;
    }
    if (!selectedPlayer.trim()) {
      setErrorMsg('학습할 플레이어 이름을 선택하거나 입력해 주세요.');
      return;
    }

    try {
      const parsedElo = eloInput.trim() ? parseInt(eloInput.trim(), 10) : null;
      const eloOverride =
        parsedElo !== null && !Number.isNaN(parsedElo) && parsedElo >= 400 && parsedElo <= 3200
          ? parsedElo
          : null;

      const profile = analyzePgnForPlayer(pgnText, selectedPlayer, {
        displayName: displayName.trim() || selectedPlayer.trim(),
        description: memo.trim(),
        eloOverride,
      });
      setAnalyzedPersona(profile);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '기보 분석 중 오류가 발생했습니다.');
    }
  };

  const handleSaveAndUse = async () => {
    if (!analyzedPersona) return;
    setIsSaving(true);
    try {
      await onSavePersona(analyzedPersona);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '저장에 실패했습니다.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleJsonFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      const text = await file.text();
      const persona = parsePersonaJson(text);
      await onSavePersona(persona);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'JSON 불러오기에 실패했습니다.');
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>새 연습 상대 학습 / 추가</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기">
            <X size={20} />
          </button>
        </div>

        <div className="modal-tabs">
          <button
            type="button"
            className={`tab-btn ${tab === 'pgn' ? 'active' : ''}`}
            onClick={() => {
              setTab('pgn');
              setErrorMsg(null);
            }}
          >
            <Sparkles size={16} />
            PGN 기보로 스타일 학습
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === 'json' ? 'active' : ''}`}
            onClick={() => {
              setTab('json');
              setErrorMsg(null);
            }}
          >
            <FileJson size={16} />
            학습된 JSON 불러오기
          </button>
        </div>

        {errorMsg && <div className="error-banner">{errorMsg}</div>}

        {tab === 'pgn' ? (
          <div className="modal-body">
            {/* 1단계: PGN 파일 업로드 또는 붙여넣기 */}
            <div className="form-section">
              <label className="section-label">1. PGN 기보 파일 선택 (또는 아래에 붙여넣기)</label>
              <label className="file-dropzone">
                <Upload size={20} />
                <span>.pgn 파일 선택하기 (Lichess / Chess.com 다중 기보 지원)</span>
                <input
                  type="file"
                  accept=".pgn,.txt"
                  onChange={handlePgnFileUpload}
                  hidden
                />
              </label>
              <textarea
                className="pgn-textarea"
                rows={4}
                placeholder='[Event "..."]&#10;[White "PlayerA"]&#10;[Black "PlayerB"]&#10;1. e4 c5 2. Nf3 d6 ...'
                value={pgnText}
                onChange={(e) => handlePgnSourceChange(e.target.value)}
              />
            </div>

            {/* 2단계: 감지된 플레이어 선택 */}
            {detectedPlayers.length > 0 && (
              <div className="form-section">
                <label className="section-label">
                  2. 누구의 스타일을 학습할까요? (가장 많이 등장한 순)
                </label>
                <div className="player-chip-list">
                  {detectedPlayers.slice(0, 8).map((p) => (
                    <button
                      key={p.name}
                      type="button"
                      className={`player-chip ${selectedPlayer === p.name ? 'selected' : ''}`}
                      onClick={() => handleSelectPlayer(p)}
                    >
                      <strong>{p.name}</strong>
                      <span>
                        {p.games}판{p.avgElo ? ` · ${p.avgElo}` : ''}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 3단계: 표시 이름 및 추정 기력 설정 */}
            <div className="form-grid">
              <div className="form-field">
                <label>화면에 표시할 상대 이름</label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="예: 김민수 (전국대회 4강 상대)"
                />
              </div>
              <div className="form-field">
                <label>추정 기력 (Elo, 비워두면 자동)</label>
                <input
                  type="number"
                  min={400}
                  max={3000}
                  step={50}
                  value={eloInput}
                  onChange={(e) => setEloInput(e.target.value)}
                  placeholder="예: 1400"
                />
              </div>
            </div>

            <div className="form-field">
              <label>메모 (선택 — 비워두면 AI가 스타일 요약을 자동 작성)</label>
              <input
                type="text"
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
                placeholder="예: 흑으로 시실리안을 자주 두고 킹사이드 공격을 좋아함"
              />
            </div>

            <button
              type="button"
              className="primary-btn full-width"
              onClick={handleAnalyze}
              disabled={!pgnText.trim() || !selectedPlayer.trim()}
            >
              <Sparkles size={18} />
              기보 분석 & 스타일 학습하기
            </button>

            {/* 분석 결과 미리보기 */}
            {analyzedPersona && (
              <div className="analysis-preview">
                <div className="preview-top">
                  <div>
                    <h3>{analyzedPersona.name}</h3>
                    <p className="preview-desc">{analyzedPersona.description}</p>
                    <div className="preview-badges">
                      <span className="badge">분석 {analyzedPersona.gamesAnalyzed}판</span>
                      <span className="badge">추정 Elo {analyzedPersona.estimatedElo}</span>
                      <span className="badge">
                        오프닝 국면 {Object.keys(analyzedPersona.openingBook).length}개
                      </span>
                      <span className={`badge conf-${analyzedPersona.stats.confidence}`}>
                        신뢰도:{' '}
                        {analyzedPersona.stats.confidence === 'high'
                          ? '높음'
                          : analyzedPersona.stats.confidence === 'medium'
                            ? '보통'
                            : '표본 적음'}
                      </span>
                    </div>
                  </div>
                  <StyleRadarChart style={analyzedPersona.style} size={180} />
                </div>

                <div className="preview-actions">
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => exportPersonaToJson(analyzedPersona)}
                  >
                    <Download size={16} />
                    리소스용 JSON 저장
                  </button>
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={handleSaveAndUse}
                    disabled={isSaving}
                  >
                    <Check size={16} />
                    이 기기에 저장하고 바로 대국하기
                  </button>
                </div>
                <p className="helper-note">
                  💡 <strong>영구 내장 팁:</strong> 「리소스용 JSON 저장」으로 받은 파일을 프로젝트의{' '}
                  <code>public/personas/</code> 폴더에 넣고 <code>index.json</code>에 파일명을 추가해
                  배포하면 모든 태블릿·PC에서 영구적으로 기본 표시됩니다.
                </p>
              </div>
            )}
          </div>
        ) : (
          <div className="modal-body">
            <p className="helper-note" style={{ marginTop: 0 }}>
              PC에서 미리 학습해 내보낸 <code>.json</code> 페르소나 파일을 선택하면 바로 목록에
              추가됩니다.
            </p>
            <label className="file-dropzone large">
              <FileJson size={28} />
              <span>페르소나 .json 파일 선택하기</span>
              <input
                type="file"
                accept=".json,application/json"
                onChange={handleJsonFileImport}
                hidden
              />
            </label>
          </div>
        )}
      </div>
    </div>
  );
}
