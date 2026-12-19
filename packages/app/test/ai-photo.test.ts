import { PHOTO_RESPONSE_VERSION, deltaE2000, hexToRgb, srgbToLab, type PixelImage } from '@home-renderer/photo-analysis'
import { SAMPLE_ROOM, synthesizeRoomPhoto, syntheticRoomRegions } from '@home-renderer/photo-analysis/testing'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { addEntity, applyChanges, removeEntity, updateEntity, type Scene } from '@home-renderer/scene-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiEstimate, AiJobView, AiUsage } from '../src/state/ai/api.ts'
import { AI_FEATURE_VIEWS, type AiCollectContext } from '../src/state/ai/features.ts'
import type { AiHomeRef, AiRequest } from '../src/state/ai/jobs.ts'
import {
  COLOR_SIDE, MAX_PHOTOS, latestJobs, measurePhoto, parsePhotoResult, photoColorSet, photoFeature, photoSuggestionKey, photosToSend, savedPhotoColor,
  type PhotoColorDetails,
} from '../src/state/ai/photo.ts'
import { combineEstimates } from '../src/state/ai/status.ts'
import { applySuggestions, loadSuggestions, saveSuggestions, suggestionRows, type SavedSuggestions } from '../src/state/ai/suggestions.ts'

const ROOM = 'room-living'
const OTHER_ROOM = 'room-bedroom'
/** 원래 사진 크기(장면의 Photo). 서버는 줄여(SENT) 보내고, 앱은 더 줄인 사본(PIXELS)으로 색을 잰다 */
const PHOTO = { width: 1280, height: 960 }
const SENT = { width: 640, height: 480 }
const PIXELS = { width: 320, height: 240 }

const hash = (n: number) => String(n).repeat(64).slice(0, 64)

beforeEach(() => {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k),
  })
})

/** 거실에 사진을 붙인 예시 집. imageId는 서버 이미지 id 모양(해시:꼬리) */
function withPhotos(scene: Scene, roomId: string, ...ids: string[]): Scene {
  for (const imageId of ids) scene = applyChanges(scene, addEntity(scene, 'photos', { roomId, imageId, ...PHOTO }))
  return scene
}

const result = (n: number, regions = syntheticRoomRegions(SENT)) => ({
  version: PHOTO_RESPONSE_VERSION, image: SENT, original: PHOTO, hash: hash(n), response: regions,
})

const pixelsOf = (seed: number, colors: { floor: string; wall: string; ceiling: string } = SAMPLE_ROOM, extra = {}): PixelImage =>
  synthesizeRoomPhoto({ ...colors, ...PIXELS, seed, ...extra }).pixels

const near = (hex: string, truth: string) => deltaE2000(srgbToLab(...hexToRgb(hex)), srgbToLab(...hexToRgb(truth)))

describe('사진 색 결과를 방의 제안으로(M4-9 기준 1, 3)', () => {
  it('앱 기능 표에 있고 사진마다 작업 하나다', () => {
    expect(AI_FEATURE_VIEWS.PHOTO).toBe(photoFeature)
    expect(photoFeature.perImage).toBe(true)
    expect(photoFeature.collect).toBeTypeOf('function')
  })

  it('줄여 보낸 좌표와 더 줄인 픽셀로 잰 색이 참 색에 가깝고, 근거 영역은 원래 사진 좌표다', () => {
    const scene = withPhotos(homeScene, ROOM, `${hash(1)}:a`)
    const set = photoColorSet(scene, {
      id: 'photo-x', roomId: ROOM, photos: [`${hash(1)}:a`],
      colors: [{ photo: { imageId: `${hash(1)}:a`, ...PHOTO }, result: parsePhotoResult(result(1)), pixels: pixelsOf(1) }].map(measurePhoto),
    })
    const items = set.suggestions.items
    expect(items.map((i) => i.type === 'update' && i.field)).toEqual(['floorColor', 'wallColor', 'ceilingColor'])
    for (const item of items) {
      if (item.type !== 'update') throw new Error('update')
      const truth = { floorColor: SAMPLE_ROOM.floor, wallColor: SAMPLE_ROOM.wall, ceilingColor: SAMPLE_ROOM.ceiling }[item.field as 'floorColor']
      expect(near(item.value as string, truth)).toBeLessThan(2)
      expect(item.target).toBe(ROOM)
      expect(item.source).toBe('ai')
      expect(item.evidence?.imageId).toBe(`${hash(1)}:a`)
      // 바닥 다각형은 사진 아래 끝까지 간다: 줄인 크기가 아니라 원래 크기(960) 좌표다.
      const ys = item.evidence!.region!.map((p) => p.y)
      expect(Math.max(...ys)).toBeLessThanOrEqual(PHOTO.height)
    }
    const floor = items.find((i) => i.type === 'update' && i.field === 'floorColor')!
    expect(Math.max(...floor.evidence!.region!.map((p) => p.y))).toBe(PHOTO.height)
    expect(Math.max(...floor.evidence!.region!.map((p) => p.x))).toBe(PHOTO.width)
    const details = set.details as PhotoColorDetails
    expect(details).toMatchObject({ kind: 'photo-colors', roomId: ROOM, used: [`${hash(1)}:a`], photos: [`${hash(1)}:a`], skipped: [] })
    expect(details.surfaces.map((s) => s.surface)).toEqual(['floor', 'wall', 'ceiling'])
  })

  it('사용자가 정한 색은 고르지 않은 상태로, 빈 면은 고른 상태로 보이고, 적용하면 고른 것만 AI 출처로 바뀐다', () => {
    let scene = withPhotos(homeScene, ROOM, `${hash(1)}:a`)
    scene = applyChanges(scene, updateEntity(scene, 'rooms', ROOM, { wallColor: '#123456' }))
    const set = photoColorSet(scene, {
      id: 'photo-x', roomId: ROOM, photos: [`${hash(1)}:a`],
      colors: [{ photo: { imageId: `${hash(1)}:a`, ...PHOTO }, result: parsePhotoResult(result(1)), pixels: pixelsOf(1) }].map(measurePhoto),
    })
    const saved: SavedSuggestions = { jobId: 'k', applied: [], ...set }
    const rows = suggestionRows(scene, saved)
    const row = (field: string) => rows.find((r) => r.item.type === 'update' && r.item.field === field)!
    expect(row('wallColor')).toMatchObject({ userValue: true, selected: false, status: 'ready' })
    expect(row('floorColor')).toMatchObject({ userValue: false, selected: true })
    const chosen = rows.filter((r) => r.selected).map((r) => r.item.id)
    const { result: applied } = applySuggestions(scene, saved, chosen)
    const after = applyChanges(scene, applied.changes)
    expect(after.rooms[ROOM]!.wallColor).toBe('#123456')
    expect(after.rooms[ROOM]!.floorColor).toBe((row('floorColor').item as unknown as { value: string }).value)
    expect(after.rooms[ROOM]!.provenance?.floorColor).toMatchObject({ source: 'ai' })
  })

  it('사진마다 색이 크게 다르면 사진별 색과 함께 보이고, 너무 작은 면은 이유를 남긴다', () => {
    const scene = withPhotos(homeScene, ROOM, `${hash(1)}:a`, `${hash(2)}:b`)
    const tiny = { surfaces: [{ surface: 'floor' as const, polygon: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }], confidence: 0.9 }], excludes: [] }
    const set = photoColorSet(scene, {
      id: 'photo-x', roomId: ROOM, photos: [`${hash(1)}:a`, `${hash(2)}:b`, `${hash(3)}:c`], missing: 1,
      colors: [
        { photo: { imageId: `${hash(1)}:a`, ...PHOTO }, result: parsePhotoResult(result(1)), pixels: pixelsOf(1) },
        { photo: { imageId: `${hash(2)}:b`, ...PHOTO }, result: parsePhotoResult(result(2)), pixels: pixelsOf(2, { ...SAMPLE_ROOM, wall: '#5a7fa8' }) },
        { photo: { imageId: `${hash(3)}:c`, ...PHOTO }, result: parsePhotoResult(result(3, tiny)), pixels: pixelsOf(3) },
      ].map(measurePhoto),
    })
    const details = set.details as PhotoColorDetails
    const wall = details.surfaces.find((s) => s.surface === 'wall')!
    expect(wall.inconsistent).toBe(true)
    expect(wall.photos.map((p) => p.imageId).sort()).toEqual([`${hash(1)}:a`, `${hash(2)}:b`])
    expect(details.surfaces.find((s) => s.surface === 'floor')!.inconsistent).toBe(false)
    expect(details.skipped).toEqual([{ imageId: `${hash(3)}:c`, surface: 'floor', reason: 'too-small' }])
    expect(details.missing).toBe(1)
  })

  it('읽을 수 없는 결과는 화면에 보일 문장으로 거절한다', () => {
    expect(() => parsePhotoResult({ ...result(1), version: 99 })).toThrow(/읽을 수 없는 형식/)
    expect(() => parsePhotoResult({ ...result(1), response: { surfaces: [{ surface: 'floor', polygon: [{ x: 0, y: 0 }, { x: 9999, y: 0 }, { x: 0, y: 1 }], confidence: 1 }], excludes: [] } }))
      .toThrow(/읽지 못했습니다/)
    expect(() => parsePhotoResult(null)).toThrow()
  })
})

/** 서버 작업 목록과 결과를 흉내 낸다 */
function fakeJobs(home: AiHomeRef) {
  const list: AiJobView[] = []
  const requests = new Map<string, AiRequest>()
  const results = new Map<string, unknown>()
  const reads: string[] = []
  /** 서버 대기열이 차서 이 브라우저가 기다리는 사진 */
  const waiting: string[] = []
  let clock = 0
  const add = (id: string, imageId: string | null, raw: unknown, state: AiJobView['state'] = 'done') => {
    clock += 1
    list.unshift({
      id, feature: 'PHOTO', state, source: 'space', spaceId: home.kind === 'server' ? home.spaceId : null, createdAt: clock,
      startedAt: clock, finishedAt: state === 'done' ? clock : null, reused: false, maxUsd: 0.01, costUsd: 0.01, uncertainCost: false,
    })
    if (imageId !== null) requests.set(id, { feature: 'PHOTO', home, images: [imageId] })
    results.set(id, raw)
  }
  return {
    add, reads, waiting,
    jobs: {
      forHome: () => [...list],
      requestOf: (id: string) => requests.get(id) ?? null,
      waitingFor: () => waiting.map((imageId) => ({ request: { feature: 'PHOTO', home, images: [imageId] }, input: {} })),
      result: async (id: string) => {
        reads.push(id)
        return { ...list.find((j) => j.id === id)!, result: results.get(id) }
      },
    } as unknown as AiCollectContext['jobs'],
  }
}

const server: AiHomeRef = { kind: 'server', spaceId: 'space-1' }

describe('방의 사진 작업을 모아 제안 하나로(M4-9 기준 1, 2)', () => {
  const context = (scene: Scene, jobs: ReturnType<typeof fakeJobs>, jobId: string, request: AiRequest | null, home: AiHomeRef = server) => ({
    scene, jobId, request, home, jobs: jobs.jobs,
    pixels: vi.fn(async (_id: string, maxSide: number) => {
      expect(maxSide).toBe(COLOR_SIDE)
      return pixelsOf(1)
    }),
  })

  it('사진을 더 붙이고 다시 제안하면 같은 방의 같은 열쇠로 갱신되고, 사진마다 가장 최근 작업만 쓴다', async () => {
    const a = `${hash(1)}:a`
    const b = `${hash(2)}:b`
    let scene = withPhotos(homeScene, ROOM, a)
    const fake = fakeJobs(server)
    fake.add('job-a', a, result(1))
    const request = { feature: 'PHOTO', home: server, images: [a], target: ROOM }
    const first = await photoFeature.collect!(context(scene, fake, 'job-a', request))
    expect(first.key).toBe(photoSuggestionKey(server, ROOM))
    expect(first.sources).toEqual(['job-a'])
    const firstSet = await first.build()
    expect((firstSet.details as PhotoColorDetails).used).toEqual([a])

    // 사진 하나를 더 붙이고 그 사진을 분석한다. 앞 사진은 다시 보내면 재사용 결과(새 작업 id)가 온다.
    scene = withPhotos(scene, ROOM, b)
    fake.add('job-b', b, result(2))
    fake.add('job-a2', a, result(1))
    const ctx = context(scene, fake, 'job-b', { ...request, images: [b] })
    const second = await photoFeature.collect!(ctx)
    expect(second.key).toBe(first.key)
    expect(second.sources).toEqual(['job-a2', 'job-b'])
    const set = await second.build()
    expect((set.details as PhotoColorDetails).used).toEqual([a, b])
    expect(ctx.pixels).toHaveBeenCalledTimes(2)
    // 새 방을 만들지 않고 같은 방의 색 세 개만 제안한다.
    expect(set.suggestions.items.every((i) => i.type === 'update' && i.kind === 'rooms' && i.target === ROOM)).toBe(true)
    expect(set.suggestions.items).toHaveLength(3)
  })

  it('다른 방의 사진, 실패한 작업은 모으지 않고, 분석 중·분석 안 한 사진 수를 센다', async () => {
    const [a, b, c, d, e] = [1, 2, 3, 4, 5].map((n) => `${hash(n)}:x`) as [string, string, string, string, string]
    let scene = withPhotos(homeScene, ROOM, a, b, c, e)
    scene = withPhotos(scene, OTHER_ROOM, d)
    const fake = fakeJobs(server)
    fake.add('job-a', a, result(1))
    fake.add('job-b', b, null, 'running')
    fake.add('job-c', c, null, 'failed')
    fake.add('job-d', d, result(4))
    fake.waiting.push(e)
    const collected = await photoFeature.collect!(context(scene, fake, 'job-a', { feature: 'PHOTO', home: server, images: [a], target: ROOM }))
    expect(collected.sources).toEqual(['job-a'])
    const details = (await collected.build()).details as PhotoColorDetails
    expect(details).toMatchObject({ photos: [a, b, c, e], used: [a], pending: 2, missing: 1, unreadable: 0 })
  })

  it('다른 기기에서 시작한 서버 집 작업은 결과의 해시로 사진과 방을 찾는다', async () => {
    const a = `${hash(1)}:a`
    const b = `${hash(2)}:b`
    const scene = withPhotos(homeScene, ROOM, a, b)
    const fake = fakeJobs(server)
    fake.add('job-a', null, result(1))
    fake.add('job-b', null, result(2))
    const collected = await photoFeature.collect!(context(scene, fake, 'job-b', null))
    expect(collected.key).toBe(photoSuggestionKey(server, ROOM))
    expect(collected.sources).toEqual(['job-a', 'job-b'])
  })

  it('이 기기의 집은 이 브라우저가 보낸 이미지 id로만 찾는다(올린 사본의 해시는 다를 수 있다)', async () => {
    const local: AiHomeRef = { kind: 'local', homeId: 'h' }
    const scene = withPhotos(homeScene, ROOM, 'local-a', 'local-b')
    const fake = fakeJobs(local)
    fake.add('job-a', 'local-a', result(7))
    fake.add('job-x', null, result(8))
    const collected = await photoFeature.collect!(context(scene, fake, 'job-a', { feature: 'PHOTO', home: local, images: ['local-a'], target: ROOM }, local))
    expect(collected.sources).toEqual(['job-a'])
    expect(fake.reads).not.toContain('job-x')
  })

  it('방이 지워졌거나 사진이 어느 방에도 없으면 알린다. 사진을 읽지 못하면 그 사진만 빼고 센다', async () => {
    const a = `${hash(1)}:a`
    const scene = withPhotos(homeScene, ROOM, a)
    const fake = fakeJobs(server)
    fake.add('job-a', a, result(1))
    const gone = applyChanges(scene, removeEntity(scene, 'rooms', ROOM))
    await expect(photoFeature.collect!(context(gone, fake, 'job-a', { feature: 'PHOTO', home: server, images: [a], target: ROOM })))
      .rejects.toThrow(/방이 지워져/)
    await expect(photoFeature.collect!(context(homeScene, fake, 'job-a', null))).rejects.toThrow(/어느 방에도 없습니다/)
    const ctx = context(scene, fake, 'job-a', { feature: 'PHOTO', home: server, images: [a], target: ROOM })
    ctx.pixels.mockRejectedValueOnce(new Error('없음'))
    const collected = await photoFeature.collect!(ctx)
    const set = await collected.build()
    expect(set.details).toMatchObject({ used: [], unreadable: 1 })
    // 사진을 읽지 못한 묶음은 저장했어도 다시 만든다. 다 읽은 묶음은 다시 쓴다.
    expect(collected.reusable!({ details: set.details })).toBe(false)
    const fine = await (await photoFeature.collect!(ctx)).build()
    expect(collected.reusable!({ details: fine.details })).toBe(true)
  })

  it('가장 최근에 끝난 작업을 고른다', () => {
    const job = (id: string, finishedAt: number) => ({ id, finishedAt, createdAt: 0 }) as AiJobView
    const chosen = latestJobs([{ imageId: 'x' }, { imageId: `${hash(5)}:q` }, { imageId: 'none' }], [
      { job: job('old', 1), imageId: 'x', hash: null },
      { job: job('new', 2), imageId: 'x', hash: null },
      { job: job('h', 3), imageId: null, hash: hash(5) },
    ])
    expect([...chosen].map(([k, v]) => [k, v.id])).toEqual([['x', 'new'], [`${hash(5)}:q`, 'h']])
  })
})

describe('보낼 사진과 저장(M4-9 기준 2, 3)', () => {
  it('같은 이미지는 한 번만, 한도까지 보낸다', () => {
    const ids = Array.from({ length: MAX_PHOTOS + 2 }, (_, i) => `img-${i}`)
    const scene = withPhotos(homeScene, ROOM, 'img-0', ...ids)
    expect(photosToSend(scene, ROOM)).toEqual(ids.slice(0, MAX_PHOTOS))
    expect(photosToSend(scene, OTHER_ROOM)).toEqual([])
  })

  it('저장한 제안의 작업 목록과 면별 색을 다시 읽는다. 점 찍기 화면이 이 색을 보인다', () => {
    const a = `${hash(1)}:a`
    const scene = withPhotos(homeScene, ROOM, a)
    const set = photoColorSet(scene, {
      id: 'photo-x', roomId: ROOM, photos: [a],
      colors: [measurePhoto({ photo: { imageId: a, ...PHOTO }, result: parsePhotoResult(result(1)), pixels: pixelsOf(1) })],
    })
    const key = photoSuggestionKey(server, ROOM)
    const me = 'user:u1'
    expect(savedPhotoColor(server, ROOM, 'floor', me)).toBeNull()
    saveSuggestions({ jobId: key, applied: [], sources: ['job-a'], ...set }, me)
    expect(loadSuggestions(key, me)?.sources).toEqual(['job-a'])
    const floor = savedPhotoColor(server, ROOM, 'floor', me)!
    expect(floor.hex).toBe((set.details as PhotoColorDetails).surfaces[0]!.hex)
    expect(floor.evidence.imageId).toBe(a)
    expect(savedPhotoColor({ kind: 'server', spaceId: 'other' }, ROOM, 'floor', me)).toBeNull()
    // 다른 사람으로 로그인하면 앞 사람의 제안 색을 보이지 않는다.
    expect(savedPhotoColor(server, ROOM, 'floor', 'user:u2')).toBeNull()
  })

  it('사진마다 나눈 비용을 합친다. 모두 재사용일 때만 재사용이다', () => {
    const usage = { status: 'ok' } as AiUsage
    const e = (maxUsd: number, typicalUsd: number | null, reuse = false): AiEstimate => ({ feature: 'PHOTO', model: 'm', reuse, maxUsd, typicalUsd, usage })
    expect(combineEstimates([])).toBeNull()
    expect(combineEstimates([e(0.1, 0.02), e(0, 0, true)])).toMatchObject({ reuse: false, maxUsd: 0.1, typicalUsd: 0.02 })
    expect(combineEstimates([e(0, 0, true), e(0, 0, true)])).toMatchObject({ reuse: true, maxUsd: 0 })
    expect(combineEstimates([e(0.1, null), e(0.2, 0.1)])!.typicalUsd).toBeNull()
  })
})

describe('사진마다 따로 계산하고 화면에 차례를 넘긴다(재리뷰 지적 2)', () => {
  it('사진마다 진행을 알리고, 사진 사이에 다른 작업(그리기·입력)이 끼어들 수 있다', async () => {
    const [a, b, c] = [1, 2, 3].map((n) => `${hash(n)}:p`) as [string, string, string]
    const scene = withPhotos(homeScene, ROOM, a, b, c)
    const fake = fakeJobs(server)
    fake.add('job-a', a, result(1))
    fake.add('job-b', b, result(2))
    fake.add('job-c', c, result(3))
    const events: string[] = []
    const collected = await photoFeature.collect!({
      scene, jobId: 'job-a', request: { feature: 'PHOTO', home: server, images: [a], target: ROOM }, home: server, jobs: fake.jobs,
      pixels: async () => {
        events.push('계산')
        // 이 계산 뒤에 화면 차례가 오는지 본다.
        setTimeout(() => events.push('화면'), 0)
        return pixelsOf(1)
      },
      progress: (text) => events.push(text),
    })
    await collected.build()
    expect(events).toEqual([
      '사진 1/3의 색을 재는 중…', '계산', '화면', '사진 2/3의 색을 재는 중…', '계산', '화면', '사진 3/3의 색을 재는 중…', '계산', '화면',
    ])
  })
})

describe('작업 목록의 설명(재리뷰 지적 4)', () => {
  it('어느 방의 몇 번째 사진인지 보인다', () => {
    const scene = withPhotos(homeScene, ROOM, 'x', 'y')
    const request = (imageId: string, target?: string): AiRequest => ({ feature: 'PHOTO', home: server, images: [imageId], ...(target && { target }) })
    expect(photoFeature.jobLabel!(request('y', ROOM), scene)).toBe('거실 사진 2')
    expect(photoFeature.jobLabel!(request('z', ROOM), scene)).toBe('거실 사진(지금은 없음)')
    expect(photoFeature.jobLabel!(request('x'), scene)).toBeNull()
  })
})
