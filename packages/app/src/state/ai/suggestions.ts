import {
  applySceneSuggestions, parseSceneSuggestions, sameEntity, rebaseSceneSuggestions, reviewSceneSuggestions,
  type Change, type ReviewedSuggestion, type SceneSuggestion, type SceneSuggestions, type Scene, type SuggestionResult,
  type SuggestionSkip,
} from '@home-renderer/scene-core'
import { readLocal, removeLocal, writeLocal } from './local-store.ts'

/**
 * 작업 결과로 만든 제안 묶음과 그 묶음에서 적용한 항목(계획 2.5). 장면, 커밋, 실행 취소에 들어가지 않는다.
 * 처음 결과를 열 때 그때의 장면으로 만들어(before) 이 브라우저에 둔다. 다시 열면 같은 묶음으로 '그사이 바뀜'을 판정한다.
 */
export interface SavedSuggestions {
  jobId: string
  suggestions: SceneSuggestions
  /** 이 묶음에서 적용한 항목 id. 새 요소를 지운 뒤 다시 보면 '다시 만들기'로 구분한다. */
  applied: string[]
}

const PREFIX = 'home-renderer:ai-suggestions:'
const INDEX = 'home-renderer:ai-suggestions'
/** 이 브라우저에 두는 묶음 수. 오래된 것부터 지운다(결과는 서버에 90일 남으므로 다시 만들 수 있다). */
const KEEP = 30

export function loadSuggestions(jobId: string): SavedSuggestions | null {
  const saved = readLocal<SavedSuggestions | null>(PREFIX + jobId, null)
  if (!saved) return null
  try {
    return { jobId, suggestions: parseSceneSuggestions(saved.suggestions), applied: Array.isArray(saved.applied) ? saved.applied.filter((a) => typeof a === 'string') : [] }
  } catch {
    return null
  }
}

export function saveSuggestions(saved: SavedSuggestions) {
  const index = [saved.jobId, ...readLocal<string[]>(INDEX, []).filter((id) => id !== saved.jobId)]
  for (const old of index.slice(KEEP)) removeLocal(PREFIX + old)
  writeLocal(INDEX, index.slice(0, KEEP))
  writeLocal(PREFIX + saved.jobId, saved)
}

/**
 * 화면의 한 줄. same(이미 같은 값)은 보이지 않는다.
 * recreate: 이 묶음으로 만들었던 새 요소를 사용자가 지웠다. 다시 고르면 같은 id로 다시 생긴다.
 * 사용자가 지운 것을 되살리지 않도록 처음에는 고르지 않은 상태로 보인다.
 */
export interface SuggestionRow extends ReviewedSuggestion {
  recreate: boolean
}

export function suggestionRows(scene: Scene, saved: SavedSuggestions): SuggestionRow[] {
  const applied = new Set(saved.applied)
  return reviewSceneSuggestions(scene, saved.suggestions)
    // scene-core는 만든 때와 값이 다르면 먼저 '그사이 바뀜'으로 본다. 지금 값이 이미 제안 값이면(이 묶음을 적용했거나
    // 다른 사람이 같은 값으로 고쳤으면) 고를 것이 없으므로 '이미 같은 값'처럼 숨긴다.
    .filter((row) => row.status !== 'same' && !(row.item.type === 'update' && row.status === 'changed' && sameEntity(row.current, row.item.value)))
    .map((row) => {
      const recreate = row.item.type === 'add' && row.status === 'ready' && applied.has(row.item.id)
      return { ...row, recreate, selected: row.selected && !recreate }
    })
}

/** '그사이 바뀜' 항목을 지금 값으로 다시 본다. 다시 고르게 하므로 고른 상태는 화면이 정한다. */
export function rebase(scene: Scene, saved: SavedSuggestions, itemIds?: readonly string[]): SavedSuggestions {
  return { ...saved, suggestions: rebaseSceneSuggestions(scene, saved.suggestions, itemIds) }
}

export interface AppliedSuggestions {
  result: SuggestionResult
  saved: SavedSuggestions
}

/** 고른 항목을 적용한 변경과, 적용한 항목을 더한 묶음 */
export function applySuggestions(scene: Scene, saved: SavedSuggestions, selected: Iterable<string>): AppliedSuggestions {
  const result = applySceneSuggestions(scene, saved.suggestions, selected)
  return { result, saved: { ...saved, applied: [...new Set([...saved.applied, ...result.applied])] } }
}

const SKIP_TEXT: Record<SuggestionSkip['reason'], string> = {
  CHANGED: '그사이 바뀜', GONE: '대상 없음', SAME: '이미 같은 값', APPLIED: '이미 만듦', NEEDS: '딸린 새 요소를 고르지 않음',
  PROTECTED: '직접 정한 값', INVALID: '적용할 수 없음',
}

/** 적용 결과 알림(M4-5 기준 5) */
export function resultText(result: SuggestionResult): string {
  const applied = result.applied.length
  if (result.skipped.length === 0) return `제안 ${applied}개를 적용했습니다.`
  const counts = new Map<string, number>()
  for (const skip of result.skipped) counts.set(SKIP_TEXT[skip.reason], (counts.get(SKIP_TEXT[skip.reason]) ?? 0) + 1)
  const reasons = [...counts].map(([reason, n]) => `${reason} ${n}`).join(', ')
  return applied === 0
    ? `적용한 제안이 없습니다. ${result.skipped.length}개를 건너뛰었습니다(${reasons}).`
    : `제안 ${applied}개를 적용했습니다. ${result.skipped.length}개는 건너뛰었습니다(${reasons}).`
}

export const skipText = (reason: SuggestionSkip['reason']) => SKIP_TEXT[reason]

/**
 * 공동 편집 묶음 하나의 크기 한도(서버 ROOM_LIMITS.maxMessageBytes 4MB)를 넘지 않게 나눈다(계획 2.5).
 * 순서를 지키므로 앞 묶음이 만든 요소를 뒤 묶음이 가리켜도 된다. 한도의 절반을 기준으로 해 묶음의 다른 내용에 여유를 둔다.
 */
export const LIVE_BATCH_BYTES = 2 * 1024 * 1024

export function splitChanges(changes: readonly Change[], maxBytes = LIVE_BATCH_BYTES): Change[][] {
  const parts: Change[][] = []
  let part: Change[] = []
  let size = 0
  for (const change of changes) {
    const bytes = new TextEncoder().encode(JSON.stringify(change)).length + 1
    if (part.length > 0 && size + bytes > maxBytes) {
      parts.push(part)
      part = []
      size = 0
    }
    part.push(change)
    size += bytes
  }
  if (part.length > 0) parts.push(part)
  return parts
}

/** 제안 항목의 필드 이름 */
const FIELD_NAMES: Record<string, string> = {
  name: '이름', type: '종류', kind: '종류', floorColor: '바닥 색', wallColor: '벽 색', ceilingColor: '천장 색',
  thickness: '두께', height: '높이', width: '폭', offset: '위치', sillHeight: '바닥에서의 높이', ceilingHeight: '천장 높이',
  elevation: '높이', rotation: '방향', size: '크기', position: '위치', anchor: '이름표 위치', swing: '열림', underlay: '평면도 그림',
}
export const fieldName = (field: string) => FIELD_NAMES[field] ?? field

/** 값을 짧은 글로. 색은 글과 함께 견본으로 보이므로 그대로 둔다. */
export function valueText(value: unknown): string {
  if (value === undefined) return '(비어 있음)'
  if (typeof value === 'string') return value === '' ? '(빈 글)' : value
  if (typeof value === 'number') return value.toLocaleString('ko-KR')
  if (typeof value === 'boolean') return value ? '예' : '아니오'
  const text = JSON.stringify(value)
  return text.length > 80 ? `${text.slice(0, 77)}…` : text
}

export const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)

export type { SceneSuggestion }
