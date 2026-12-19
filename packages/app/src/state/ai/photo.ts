import {
  PHOTO_RESPONSE_VERSION, SURFACES, computeSurfaceColors, mergeSurfaceColors, photoRequestSpec, roomColorDrafts,
  type ImageSize, type PhotoColors, type PhotoRegions, type PixelImage, type Point, type SkipReason, type Surface,
} from '@home-renderer/photo-analysis'
import { createSceneSuggestions, type Photo, type Scene } from '@home-renderer/scene-core'
import { photosOf } from '../properties.ts'
import type { AiJobView } from './api.ts'
import type { AiCollectContext, AiCollected, AiFeatureView, AiSuggestionSet } from './features.ts'
import type { AiHomeRef } from './jobs.ts'
import { loadSuggestions } from './suggestions.ts'

/**
 * 사진 색 제안(M4-9, PH-3·PH-5)의 앱 쪽. 서버 PHOTO 작업은 사진 한 장의 영역(다각형)만 돌려주고(서버 src/ai/photo.ts의
 * PhotoJobResult), 대표색은 이 브라우저가 가진 사진 픽셀로 photo-analysis가 계산한다(계획 2.7: 두 집 모두 앱이 사진을 갖고 있고
 * 1GB 서버의 메모리를 아낀다). 사진 한 장에 작업 하나이고, 제안은 방 하나에 하나다. 방의 사진마다 가장 최근에 끝난 작업을 모아
 * 합치므로 사진을 더 붙이고 다시 제안하면 새 방을 만들지 않고 같은 방의 제안이 갱신된다(PH-5).
 */

export const PHOTO_FEATURE = 'PHOTO'

/**
 * 색을 재는 사본의 긴 변. 사진은 이미 긴 변 2048로 저장되지만(Photos.tsx) 더 줄여 잰다. 대표색은 면마다 수만 픽셀의
 * 중앙값이라 1024로 줄여도 거의 같고, 계산은 크게 준다(4000×3000 원본이 Node에서 약 0.5초, 1024×768은 Node 약 0.18초·
 * 데스크톱 Chromium 약 0.12초). 줄일 때 이웃 픽셀이 섞이지만 영역 경계는 Claude가 안쪽으로 짚고(지시문) 밝기 위아래를 잘라 내므로
 * 영향이 작다. 그래도 한 장이 화면을 잠시 멈추므로 사진마다 따로 계산하고 그 사이에 화면에 차례를 넘긴다(collect).
 */
export const COLOR_SIDE = 1024

/**
 * '사진으로 색 제안' 한 번에 보내는 사진 수의 한도. 이 기기의 집은 사진을 분석 입력으로 올리는데 서버가 쓰지 않은 입력을
 * 사람마다 20개까지만 받는다(M4-3). 이미 분석한 사진은 서버가 비용 없이 이전 결과를 돌려준다.
 */
export const MAX_PHOTOS = 12

/** 작업 결과에서 앱이 쓰는 것 */
export interface PhotoResult {
  /** 영역 좌표가 가리키는(서버가 줄여 보낸) 이미지 크기 */
  image: ImageSize
  /** 보낸 원래 사진의 해시 */
  hash: string
  regions: PhotoRegions
}

const imageSize = (v: unknown): v is ImageSize =>
  typeof v === 'object' && v !== null && Number.isFinite((v as ImageSize).width) && Number.isFinite((v as ImageSize).height)
    && (v as ImageSize).width > 0 && (v as ImageSize).height > 0

/** 저장된 결과를 다시 검사한다. 읽을 수 없으면 화면에 그대로 보일 문장으로 던진다. */
export function parsePhotoResult(result: unknown): PhotoResult {
  const raw = (typeof result === 'object' && result !== null ? result : {}) as { version?: unknown; image?: unknown; hash?: unknown; response?: unknown }
  if (raw.version !== PHOTO_RESPONSE_VERSION) throw new Error('이 앱이 읽을 수 없는 형식의 사진 분석 결과입니다. 앱을 새로 고치거나 다시 분석해 주세요.')
  if (!imageSize(raw.image) || typeof raw.hash !== 'string') throw new Error('사진 분석 결과를 읽지 못했습니다. 다시 분석해 주세요.')
  const parsed = photoRequestSpec.parse(raw.response, raw.image)
  if (!parsed.ok) throw new Error('사진 분석 결과를 읽지 못했습니다. 다시 분석해 주세요.')
  return { image: raw.image, hash: raw.hash, regions: parsed.value }
}

/** 이미지 id에서 해시 부분(서버 이미지 id는 '해시' 또는 '해시:꼬리') */
const hashOf = (imageId: string) => imageId.split(':')[0]

const homeKey = (home: AiHomeRef) => (home.kind === 'server' ? `s:${home.spaceId}` : `l:${home.homeId}`)

/** 방 하나의 색 제안을 이 브라우저에 저장하는 열쇠. 작업 id가 아니라 방으로 저장해 사진을 더해도 같은 제안이 갱신된다. */
export const photoSuggestionKey = (home: AiHomeRef, roomId: string) => `${PHOTO_FEATURE}:${homeKey(home)}:${roomId}`

/** 제안 화면의 사진 색 부분(PhotoColorReview)과 점 찍기 화면이 읽는 내용. 제안과 함께 이 브라우저에 저장된다. */
export interface PhotoColorDetails {
  kind: 'photo-colors'
  roomId: string
  /** 방에 붙은 사진(이미지 id, 사진 칸의 차례). '사진 1'처럼 부를 때 쓴다 */
  photos: string[]
  /** 색 계산에 쓴 사진(이미지 id) */
  used: string[]
  /** 아직 분석 중인 사진 수 */
  pending: number
  /** 분석한 적이 없거나(7일 넘게 지난 것 포함) 실패한 사진 수 */
  missing: number
  /** 분석은 끝났지만 이 기기에서 사진을 읽지 못한 수 */
  unreadable: number
  surfaces: PhotoSurfaceDetail[]
  skipped: { imageId: string; surface: Surface; reason: SkipReason }[]
}

export interface PhotoSurfaceDetail {
  surface: Surface
  hex: string
  confidence: number
  /** 사진마다 색이 크게 달라 사진별 값을 함께 보인다 */
  inconsistent: boolean
  photos: { imageId: string; hex: string; deltaE: number }[]
  /** 근거 사진과 영역(원래 사진 픽셀 좌표) */
  evidence: { imageId: string; region: Point[] }
}

export const isPhotoColorDetails = (v: unknown): v is PhotoColorDetails =>
  typeof v === 'object' && v !== null && (v as PhotoColorDetails).kind === 'photo-colors' && Array.isArray((v as PhotoColorDetails).surfaces)

/** 분석이 끝난 사진 하나와 그 픽셀(줄인 사본이어도 된다) */
export interface AnalyzedPhoto {
  photo: Pick<Photo, 'imageId' | 'width' | 'height'>
  result: PhotoResult
  pixels: PixelImage
}

/** 사진 한 장의 면별 대표색. 결과 좌표는 원래 사진(Photo의 width, height) 기준이라 근거 영역이 사진 위에 맞는다 */
export function measurePhoto({ photo, result, pixels }: AnalyzedPhoto): PhotoColors {
  return computeSurfaceColors({
    imageId: photo.imageId, pixels, regions: result.regions, regionsImage: result.image, photo: { width: photo.width, height: photo.height },
  })
}

/**
 * 방 사진들의 대표색(measurePhoto)으로 그 방의 바닥·벽·천장 색 제안을 만든다. 합치기는 photo-analysis가, 사용자 값 보호와
 * '그사이 바뀜'은 scene-core가 한다.
 */
export function photoColorSet(scene: Scene, input: {
  id: string
  roomId: string
  colors: readonly PhotoColors[]
  /** 방에 붙은 사진의 이미지 id */
  photos: readonly string[]
  pending?: number
  missing?: number
  unreadable?: number
}): AiSuggestionSet {
  const merged = mergeSurfaceColors(input.colors)
  const suggestions = createSceneSuggestions(scene, { id: input.id, items: roomColorDrafts(input.roomId, merged) })
  const surfaces = SURFACES.flatMap((surface): PhotoSurfaceDetail[] => {
    const m = merged.surfaces[surface]
    if (!m) return []
    return [{
      surface, hex: m.hex, confidence: m.confidence, inconsistent: m.inconsistent,
      photos: m.photos.map((p) => ({ imageId: p.imageId, hex: p.hex, deltaE: p.deltaE })),
      evidence: { imageId: m.evidence.imageId, region: m.evidence.region.map((p) => ({ x: p.x, y: p.y })) },
    }]
  })
  const details: PhotoColorDetails = {
    kind: 'photo-colors', roomId: input.roomId, photos: [...input.photos], used: input.colors.map((c) => c.imageId),
    pending: input.pending ?? 0, missing: input.missing ?? 0, unreadable: input.unreadable ?? 0,
    surfaces, skipped: [...merged.skipped],
  }
  return { suggestions, details }
}

/** 방 필드 이름 → 사진 분석의 면 */
export const SURFACE_KEYS: Record<'floorColor' | 'wallColor' | 'ceilingColor', Surface> = { floorColor: 'floor', wallColor: 'wall', ceilingColor: 'ceiling' }

/** 이 브라우저에 저장된 방의 색 제안 중 한 면. 점 찍기 화면이 '사진으로 제안한 색'으로 보인다. */
export function savedPhotoColor(home: AiHomeRef, roomId: string, surface: Surface, scope: string | null): PhotoSurfaceDetail | null {
  const details = loadSuggestions(photoSuggestionKey(home, roomId), scope)?.details
  return isPhotoColorDetails(details) && details.roomId === roomId ? details.surfaces.find((s) => s.surface === surface) ?? null : null
}

/** 작업 하나가 분석한 사진. 이 브라우저에서 시작했으면 보낸 이미지 id로, 다른 기기에서 시작했으면 결과의 해시로 찾는다. */
interface Candidate {
  job: AiJobView
  imageId: string | null
  hash: string | null
}

/**
 * 방의 사진마다 가장 최근에 끝난 작업. 이 기기의 집은 올린 사본의 해시가 이 기기의 이미지 id와 다를 수 있어 보낸 id로만 찾는다.
 * 다른 기기에서 시작한 작업은 서버 집에만 있고, 서버 이미지 id의 해시로 찾는다.
 */
export function latestJobs(photos: readonly Pick<Photo, 'imageId'>[], candidates: readonly Candidate[]): Map<string, AiJobView> {
  const sorted = [...candidates].sort((a, b) => (b.job.finishedAt ?? b.job.createdAt) - (a.job.finishedAt ?? a.job.createdAt) || (a.job.id < b.job.id ? -1 : 1))
  const chosen = new Map<string, AiJobView>()
  for (const photo of photos) {
    const found = sorted.find((c) => (c.imageId !== null ? c.imageId === photo.imageId : c.hash !== null && c.hash === hashOf(photo.imageId)))
    if (found) chosen.set(photo.imageId, found.job)
  }
  return chosen
}

const sameImage = (photo: Pick<Photo, 'imageId'>, imageId: string | null, hash: string | null) =>
  imageId !== null ? photo.imageId === imageId : hash !== null && hashOf(photo.imageId) === hash

/**
 * 끝난 작업 하나를 열면 그 사진이 붙은 방의 제안을 연다. 그 방의 사진마다 가장 최근에 끝난 작업을 모으고(sources),
 * 저장된 제안과 모은 작업이 같으면 다시 계산하지 않는다(Ai.tsx). 사진 픽셀은 build에서만 읽는다.
 */
async function collect(context: AiCollectContext): Promise<AiCollected> {
  const { scene, jobId, request, jobs, home } = context
  const opened = parsePhotoResult((await jobs.result(jobId)).result)
  const sent = request?.images[0] ?? null
  const target = request?.target
  if (target !== undefined && !scene.rooms[target]) throw new Error('사진을 붙였던 방이 지워져 제안할 곳이 없습니다.')
  const roomId = target ?? Object.values(scene.photos).find((p) => sameImage(p, sent, sent === null ? opened.hash : null))?.roomId
  if (!roomId || !scene.rooms[roomId]) throw new Error('분석한 사진이 이 집의 어느 방에도 없습니다. 사진을 지웠다면 다시 붙이고 제안을 받아 주세요.')

  const photos = uniqueImages(photosOf(scene, roomId))
  const mine = jobs.forHome(home).filter((j) => j.feature === PHOTO_FEATURE)
  const done = mine.filter((j) => j.state === 'done' && j.id !== jobId)
  const candidates: Candidate[] = [{ job: await jobs.result(jobId), imageId: sent, hash: sent === null ? opened.hash : null }]
  for (const job of done) {
    const imageId = jobs.requestOf(job.id)?.images[0] ?? null
    // 다른 기기에서 시작한 작업은 결과를 읽어야 어느 사진인지 안다. 이 방의 사진일 수 있는 서버 집 작업만 읽는다.
    let hash: string | null = null
    if (imageId === null) {
      if (home.kind !== 'server') continue
      try {
        hash = parsePhotoResult((await jobs.result(job.id)).result).hash
      } catch {
        continue
      }
    }
    candidates.push({ job, imageId, hash })
  }
  const chosen = latestJobs(photos, candidates)
  // 도는 작업과, 서버 대기열이 차서 이 브라우저가 기다리는 작업
  const waiting = new Set([
    ...mine.filter((j) => j.state === 'queued' || j.state === 'running').flatMap((j) => jobs.requestOf(j.id)?.images ?? []),
    ...jobs.waitingFor(home).filter((d) => d.request.feature === PHOTO_FEATURE).flatMap((d) => d.request.images),
  ])
  const pending = photos.filter((p) => !chosen.has(p.imageId) && waiting.has(p.imageId)).length
  const sources = [...chosen.values()].map((j) => j.id).sort()
  return {
    key: photoSuggestionKey(home, roomId),
    sources,
    // 사진을 읽지 못했던 묶음은 일시적인 문제(연결 등)일 수 있어 다시 만든다.
    reusable: (saved) => !(isPhotoColorDetails(saved.details) && saved.details.unreadable > 0),
    async build() {
      const colors: PhotoColors[] = []
      let unreadable = 0
      const targets = photos.filter((p) => chosen.has(p.imageId))
      for (const [i, photo] of targets.entries()) {
        context.progress?.(`사진 ${i + 1}/${targets.length}의 색을 재는 중…`)
        const result = parsePhotoResult((await jobs.result(chosen.get(photo.imageId)!.id)).result)
        let pixels: PixelImage
        try {
          pixels = await context.pixels(photo.imageId, COLOR_SIDE)
        } catch {
          unreadable += 1
          continue
        }
        colors.push(measurePhoto({ photo, result, pixels }))
        // 한 장의 계산이 화면을 잠시 멈추므로 다음 장 전에 그리기와 입력 처리에 차례를 넘긴다.
        await nextTask()
      }
      return photoColorSet(scene, {
        id: `photo-${roomId}`, roomId, colors, photos: photos.map((p) => p.imageId), pending, missing: photos.length - chosen.size - pending, unreadable,
      })
    },
  }
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** 같은 이미지를 두 번 붙였으면 한 번만 센다 */
function uniqueImages(photos: readonly Photo[]): Photo[] {
  const seen = new Set<string>()
  return photos.filter((p) => !seen.has(p.imageId) && seen.add(p.imageId))
}

/** '사진으로 색 제안'이 보낼 사진. 같은 이미지는 한 번만, 한도까지 */
export function photosToSend(scene: Scene, roomId: string): string[] {
  return uniqueImages(photosOf(scene, roomId)).slice(0, MAX_PHOTOS).map((p) => p.imageId)
}

export const photoFeature: AiFeatureView = {
  name: PHOTO_FEATURE,
  title: '사진 색 분석',
  sends: '방 사진',
  perImage: true,
  toSuggestions() {
    // collect가 있으면 공통 화면이 이것을 부르지 않는다. 사진 픽셀 없이는 색을 낼 수 없다.
    throw new Error('사진 색 제안은 방 사진을 읽어야 만들 수 있습니다.')
  },
  collect,
  jobLabel(request, scene) {
    const roomId = request.target
    const room = roomId ? scene.rooms[roomId] : undefined
    if (!room || !roomId) return null
    const index = uniqueImages(photosOf(scene, roomId)).findIndex((p) => p.imageId === request.images[0])
    return index < 0 ? `${room.name || '방'} 사진(지금은 없음)` : `${room.name || '방'} 사진 ${index + 1}`
  },
}
