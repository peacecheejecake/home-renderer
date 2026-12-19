import {
  FLOORPLAN_RESPONSE_VERSION, draftFloorplan, floorplanRequestSpec,
  type DimensionResult, type FloorplanDraft, type FloorplanNotice, type ImageSize,
} from '@home-renderer/floorplan/recognition'
import type { Level, Scene } from '@home-renderer/scene-core'
import { needsScale } from '../guide.ts'
import type { AiFeatureView, AiResultContext, AiSuggestionSet } from './features.ts'
import type { SuggestionDependency } from './suggestions.ts'

/**
 * 평면도 인식(M4-7)의 앱 쪽. 서버 FLOORPLAN 작업의 결과(서버 src/ai/floorplan.ts의 FloorplanJobResult)를
 * floorplan 모듈의 draftFloorplan으로 지금 장면의 제안으로 바꾼다. 계산은 모두 floorplan 모듈이 한다.
 */

/** 제안 화면의 평면도 부분이 읽는 내용. 이 브라우저에 제안과 함께 저장된다. */
export interface FloorplanDetails {
  levelId: string
  scale: FloorplanDraft['scale']
  /** 결과를 열 때의 배경 축척 */
  currentMmPerPixel: number
  dimensions: DimensionResult[]
  notices: { code: FloorplanNotice['code']; message: string }[]
}

export const SCALE_WARNING = '축척 제안을 빼면 초안이 평면도 그림과 어긋납니다. 초안의 벽·문·방은 제안한 축척으로 계산했습니다.'

const imageSize = (v: unknown): v is ImageSize =>
  typeof v === 'object' && v !== null && Number.isFinite((v as ImageSize).width) && Number.isFinite((v as ImageSize).height)
    && (v as ImageSize).width > 0 && (v as ImageSize).height > 0

/** 이미지 id에서 해시 부분(서버 이미지 id는 '해시' 또는 '해시:꼬리') */
const hashOf = (imageId: string) => imageId.split(':')[0]

/**
 * 인식한 그림이 배경인 층. 이 브라우저에서 시작했으면 보낸 이미지 id로, 다른 기기에서 시작했으면 서버가 알려 준 해시로 찾는다.
 * 그사이 배경을 바꿨으면 없다.
 */
function levelOf(scene: Scene, imageId: string | null, hash: string | null): Level | undefined {
  const levels = Object.values(scene.levels).sort((a, b) => a.elevation - b.elevation)
  return levels.find((l) => l.underlay && (imageId !== null ? l.underlay.imageId === imageId : hash !== null && hashOf(l.underlay.imageId) === hash))
}

/**
 * 사용자가 FP-3으로 축척을 맞췄는지. 깔 때 넣은 어림값 그대로면 맞추지 않은 것이다(needsScale).
 * 앞선 인식의 축척 제안을 받은 것도 맞춘 것으로 본다. 어림값 위에 받은 값은 사용자 값으로 남기 때문이다(M4-4 assumed).
 */
export function isCalibrated(level: Level): boolean {
  return level.underlay !== undefined && !needsScale(level.underlay)
}

export function floorplanSuggestionSet(result: unknown, { scene, jobId, request }: AiResultContext): AiSuggestionSet {
  const raw = (typeof result === 'object' && result !== null ? result : {}) as { version?: unknown; image?: unknown; hash?: unknown; response?: unknown }
  if (raw.version !== FLOORPLAN_RESPONSE_VERSION) throw new Error('이 앱이 읽을 수 없는 형식의 인식 결과입니다. 앱을 새로 고치거나 다시 인식해 주세요.')
  if (!imageSize(raw.image)) throw new Error('인식 결과를 읽지 못했습니다. 다시 인식해 주세요.')
  const parsed = floorplanRequestSpec.parse(raw.response, raw.image)
  if (!parsed.ok) throw new Error('인식 결과를 읽지 못했습니다. 다시 인식해 주세요.')
  const level = levelOf(scene, request?.images[0] ?? null, typeof raw.hash === 'string' ? raw.hash : null)
  if (!level?.underlay) throw new Error('인식한 평면도 그림이 이 집의 어느 층에도 없습니다. 그림을 바꿨다면 다시 인식해 주세요.')
  const draft = draftFloorplan({
    scene, levelId: level.id, response: parsed.value, image: raw.image, calibrated: isCalibrated(level), id: jobId,
  })
  const existing = new Set(draft.existing)
  const unselected = draft.unselected.map((id) => ({
    id,
    reason: existing.has(id) ? '이미 있음' : id.startsWith('room-') ? '벽이 닫히지 않음' : '이미 있는 문·창과 겹침',
  }))
  const details: FloorplanDetails = {
    levelId: level.id, scale: draft.scale, currentMmPerPixel: level.underlay.mmPerPixel,
    dimensions: [...draft.dimensions],
    notices: draft.notices.map((n) => ({ code: n.code, message: n.message })),
  }
  // 사용자 벽에 다시 붙인 문·창(refs 없이 기존 벽을 가리킴)은 그 벽의 양 끝으로 위치를 계산했다.
  const depends: SuggestionDependency[] = draft.suggestions.items.flatMap((item) => {
    if (item.type !== 'add' || item.kind !== 'openings' || item.refs?.wallId) return []
    const wallId = (item.entity as { position?: { wallId?: unknown } }).position?.wallId
    const wall = typeof wallId === 'string' ? scene.walls[wallId] : undefined
    return wall ? [{ id: item.id, kind: 'walls' as const, target: wall.id, fields: { start: wall.start, end: wall.end } }] : []
  })
  return {
    suggestions: draft.suggestions,
    unselected,
    depends,
    required: draft.required.map((id) => ({ id, warning: SCALE_WARNING })),
    details,
  }
}

export const floorplanFeature: AiFeatureView = {
  name: 'FLOORPLAN',
  title: '평면도 자동 인식',
  sends: '평면도 그림',
  toSuggestions: (result, context) => floorplanSuggestionSet(result, context).suggestions,
  toSuggestionSet: floorplanSuggestionSet,
}

/** 저장된 details가 평면도 내용인지 */
export const isFloorplanDetails = (v: unknown): v is FloorplanDetails =>
  typeof v === 'object' && v !== null && typeof (v as FloorplanDetails).levelId === 'string'
    && Array.isArray((v as FloorplanDetails).notices) && Array.isArray((v as FloorplanDetails).dimensions)
