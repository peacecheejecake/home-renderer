import type { PixelImage } from '@home-renderer/photo-analysis'
import { createSceneSuggestions, type Scene, type SceneSuggestions, type SuggestionDraft } from '@home-renderer/scene-core'
import { floorplanFeature } from './floorplan.ts'
import type { AiHomeRef, AiJobs, AiRequest } from './jobs.ts'
import { partsFeature } from './parts.ts'
import { pageFeature } from './product-link.ts'
import { photoFeature } from './photo.ts'
import { screenshotFeature } from './screenshot.ts'
import type { SuggestionDependency } from './suggestions.ts'

/**
 * 앱 쪽의 AI 기능 하나. 서버 기능 이름(FLOORPLAN 등)과 같은 이름으로 찾는다.
 * 기능 화면(평면도·색·스크린샷, M4-7·M4-9~12)이 여기에 더한다. 공통 화면은 이 표만 본다.
 */
export interface AiFeatureView {
  name: string
  /** 화면에 보일 이름 */
  title: string
  /** 전송 안내에 쓰는 '무엇이' 보내지는지. 예: '평면도 그림', '방 사진' */
  sends: string
  /** 끝난 작업의 결과를 지금 장면의 제안 묶음으로. 묶음 id는 작업 id로 한다(새 요소의 id가 정해진다). */
  toSuggestions(result: unknown, context: AiResultContext): SceneSuggestions
  /**
   * 제안 묶음에 기본 선택과 경고, 기능 화면이 보일 내용을 더할 때 쓴다(평면도, M4-7). 있으면 toSuggestions 대신 부른다.
   * 결과를 읽을 수 없으면 Error를 던진다. 그 문장이 화면에 그대로 보인다.
   */
  toSuggestionSet?(result: unknown, context: AiResultContext): AiSuggestionSet
  /**
   * 이미지마다 작업 하나(사진 색, M4-9). 요청의 이미지를 한 장씩 나눠 작업을 만든다. 같은 이미지면 서버가 이전 결과를
   * 비용 없이 돌려주므로(M4-3 재사용 열쇠) 이미지를 더해 다시 보내도 이미 분석한 것은 다시 부르지 않는다.
   */
  perImage?: boolean
  /**
   * 여러 작업의 결과를 모아 제안 묶음 하나로 만드는 기능(사진 색: 사진마다 작업 하나, 방마다 제안 하나). 있으면
   * toSuggestions·toSuggestionSet 대신 부른다. 결과를 읽을 수 없으면 Error를 던진다. 그 문장이 화면에 그대로 보인다.
   */
  collect?(context: AiCollectContext): Promise<AiCollected>
  /** 작업 목록에서 작업마다 붙일 설명(예: '거실 사진 2'). 이 브라우저에서 시작한 작업만 요청을 안다 */
  jobLabel?(request: AiRequest, scene: Scene): string | null
  /** 시험 기능. 서버가 처리한다고 알릴 때만 보인다(개발 설정의 가짜 AI) */
  test?: boolean
  /**
   * 결과를 이 공통 제안 창이 아니라 기능 화면이 직접 보이는 기능(스크린샷 읽기 M4-10b, 부품 제안 M4-11은 가구 등록 양식).
   * 작업 목록에서 '제안 보기'·'다시 시도' 대신 이 안내를 보이고, 끝남 알림을 띄우지 않는다.
   */
  elsewhere?: string
}

export interface AiResultContext {
  scene: Scene
  jobId: string
  /** 이 브라우저에서 시작한 작업의 요청. 다른 기기에서 시작했으면 null */
  request: AiRequest | null
}

export interface AiCollectContext extends AiResultContext {
  home: AiHomeRef
  jobs: Pick<AiJobs, 'forHome' | 'requestOf' | 'result' | 'waitingFor'>
  /** 오래 걸리는 계산의 진행을 알린다. 예: '사진 2/5의 색을 재는 중' */
  progress?(text: string): void
  /** 이미지의 픽셀. 긴 변을 maxSide 이하로 줄인 사본이다. 읽지 못하면 던진다 */
  pixels(imageId: string, maxSide: number): Promise<PixelImage>
}

/**
 * 모은 작업. key로 이 브라우저에 저장하고, 저장한 묶음의 sources(모은 작업 id)가 같으면 build를 부르지 않고 저장한 것을 다시 쓴다.
 * 그래야 열 때마다 '그사이 바뀜'의 기준(제안을 만든 때의 값)이 바뀌지 않는다.
 */
export interface AiCollected {
  key: string
  sources: string[]
  build(): Promise<AiSuggestionSet>
  /** 저장한 묶음을 다시 써도 되는지. 없으면 sources만 본다(예: 사진을 읽지 못했던 묶음은 다시 만든다) */
  reusable?(saved: { details?: unknown }): boolean
}

/** 제안 묶음과 화면이 함께 보일 것 */
export interface AiSuggestionSet {
  suggestions: SceneSuggestions
  /** 기본으로 고르지 않을 항목과 그 까닭(항목 옆에 배지로 보인다). 예: 이미 있음 */
  unselected?: { id: string; reason: string }[]
  /** 빼면 고른 다른 항목이 어긋나는 항목. 다른 것을 고른 채 이 항목을 빼면 warning을 보인다 */
  required?: { id: string; warning: string }[]
  /** 새 요소가 기대는 기존 요소의 값(suggestions.ts의 SuggestionDependency) */
  depends?: SuggestionDependency[]
  /** 기능 화면(AiFeatureDetails)이 읽는 JSON 값. 이 브라우저에 제안과 함께 저장한다 */
  details?: unknown
}

/**
 * 시험 기능 TEST_SUGGEST(서버 src/ai/testing.ts). 서버의 가짜 전송이 보낸 옵션의 items를 그대로 돌려주므로,
 * 공통 흐름(비용, 동의, 진행, 제안 목록)을 실제 Claude 없이 시험한다. 운영 서버는 이 기능을 등록하지 않는다.
 */
export const testSuggestFeature: AiFeatureView = {
  name: 'TEST_SUGGEST',
  title: 'AI 시험 분석',
  sends: '고른 그림',
  test: true,
  toSuggestions(result, { scene, jobId }) {
    const items = (result as { items?: unknown }).items
    const drafts = Array.isArray(items) ? items.map((text) => JSON.parse(String(text)) as SuggestionDraft) : []
    return createSceneSuggestions(scene, { id: jobId, items: drafts })
  },
}

export const AI_FEATURE_VIEWS: Readonly<Record<string, AiFeatureView>> = {
  [testSuggestFeature.name]: testSuggestFeature,
  [floorplanFeature.name]: floorplanFeature,
  [photoFeature.name]: photoFeature,
  [screenshotFeature.name]: screenshotFeature,
  [partsFeature.name]: partsFeature,
  [pageFeature.name]: pageFeature,
}

/**
 * 시험 분석이 돌려받을 제안 초안. 지금 층의 방 두 개(id 순)로 만든다.
 * - 첫 방의 바닥 색(비어 있으면 기본으로 고른 상태), 첫 방의 이름(사용자가 정한 값이면 '직접 정한 값')
 * - 둘째 방의 바닥 색, 둘째 방 가운데에 새 설비 하나
 */
export function testSuggestDrafts(scene: Scene, levelId: string, imageId: string): SuggestionDraft[] {
  const rooms = Object.values(scene.rooms).filter((r) => r.levelId === levelId).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, 2)
  const region = [{ x: 10, y: 10 }, { x: 120, y: 10 }, { x: 120, y: 90 }, { x: 10, y: 90 }]
  const drafts: SuggestionDraft[] = []
  const [first, second] = rooms
  if (first) {
    drafts.push(
      { type: 'update', id: 'floor-1', kind: 'rooms', target: first.id, field: 'floorColor', value: '#c8a27a', source: 'ai', confidence: 0.8, evidence: { imageId, region, text: '밝은 나무 바닥' } },
      { type: 'update', id: 'name-1', kind: 'rooms', target: first.id, field: 'name', value: `${first.name || '방'} (AI)`, source: 'ai', confidence: 0.6, evidence: { imageId, text: `${first.name} (AI)` } },
    )
  }
  if (second) {
    drafts.push(
      { type: 'update', id: 'floor-2', kind: 'rooms', target: second.id, field: 'floorColor', value: '#e8e4dc', source: 'ai', confidence: 0.4, evidence: { imageId } },
      {
        type: 'add', id: 'fixture', kind: 'fixtures', key: 'fixture', source: 'ai', confidence: 0.7, evidence: { imageId, region },
        entity: { levelId, name: 'AI 시험 설비', kind: 'other', position: { x: second.anchor.x, y: second.anchor.y, elevation: 0 }, rotation: 0, size: { width: 600, depth: 600, height: 900 } },
      },
    )
  }
  return drafts
}
