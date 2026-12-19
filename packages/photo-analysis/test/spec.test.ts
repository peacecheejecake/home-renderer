import { describe, expect, it } from 'vitest'
import { DEFAULT_PRICE_TABLE, createAiRunner, structuredOutputProblems, toOutputFormat, type AiRequest } from '@home-renderer/ai'
import { createFakeTransport, fakeMessage } from '@home-renderer/ai/testing'
import {
  PHOTO_RESPONSE_VERSION, REGION_LIMITS, checkPhotoRegions, createFakeAnalyzer, photoRegionsSchema, photoRequestSpec,
  type PhotoRegions,
} from '../src/index.ts'
import { SAMPLE_ROOM, synthesizeRoomPhoto } from '../src/testing.ts'
import { rect, surface } from './helpers.ts'

const IMAGE = { width: 320, height: 240 }
const good = (): PhotoRegions => synthesizeRoomPhoto({ ...SAMPLE_ROOM, furniture: true }).regions

/** 머리 부분만 맞는 PNG(ai 패키지가 크기를 읽는 데 필요한 만큼) */
function pngBytes(width: number, height: number): Uint8Array {
  const out = new Uint8Array(33)
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const view = new DataView(out.buffer)
  view.setUint32(8, 13)
  out.set([0x49, 0x48, 0x44, 0x52], 12)
  view.setUint32(16, width)
  view.setUint32(20, height)
  out.set([8, 6, 0, 0, 0], 24)
  return out
}

describe('응답 형식', () => {
  it('구조화 출력 제한(선택·합집합 필드 수, 키 없는 객체, oneOf, minItems 등)을 지킨다', () => {
    expect(structuredOutputProblems(toOutputFormat(photoRegionsSchema).schema)).toEqual([])
  })

  it('판 번호와 기능 이름', () => {
    expect(photoRequestSpec.version).toBe(PHOTO_RESPONSE_VERSION)
    expect(photoRequestSpec.feature).toBe('photo')
    expect(photoRequestSpec.buildUser({ image: IMAGE })).toContain('320×240')
  })

  it('합성 사진의 참 영역은 검사를 통과한다', () => {
    expect(photoRequestSpec.parse(good(), IMAGE)).toEqual({ ok: true, value: good() })
  })

  it('조금 밖으로 나간 좌표는 받고, 이미지 크기 넘게 먼 좌표는 문제로 알린다', () => {
    const near: PhotoRegions = { surfaces: [surface('floor', rect(-50, 100, 400, 300))], excludes: [] }
    expect(checkPhotoRegions(near, IMAGE)).toEqual([])
    const far: PhotoRegions = {
      surfaces: [surface('floor', rect(0, 0, 10, 10)), surface('wall', rect(0, 0, 641, 10))],
      excludes: [{ kind: 'window', polygon: rect(0, -241, 10, 10) }],
    }
    const problems = checkPhotoRegions(far, IMAGE)
    expect(problems).toHaveLength(2)
    expect(problems[0]).toMatch(/^surfaces\[1\].*641/)
    expect(problems[1]).toMatch(/^excludes\[0\].*-241/)
    expect(photoRequestSpec.check(far, { images: [IMAGE] })).toEqual(problems)
    expect(photoRequestSpec.check(near, { images: [] })).toEqual(['사진이 없다'])
  })

  it('항목 수·꼭짓점 수·confidence 범위·모르는 키를 형식에서 거절한다', () => {
    const polygon = rect(0, 0, 10, 10)
    const tooMany = { surfaces: Array.from({ length: REGION_LIMITS.surfaces + 1 }, () => surface('wall', polygon)), excludes: [] }
    expect(photoRequestSpec.parse(tooMany, IMAGE).ok).toBe(false)
    const manyPoints = Array.from({ length: REGION_LIMITS.points + 1 }, (_, i) => ({ x: i, y: i % 2 }))
    expect(photoRequestSpec.parse({ surfaces: [surface('wall', manyPoints)], excludes: [] }, IMAGE).ok).toBe(false)
    expect(photoRequestSpec.parse({ surfaces: [surface('wall', polygon.slice(0, 2))], excludes: [] }, IMAGE).ok).toBe(false)
    expect(photoRequestSpec.parse({ surfaces: [surface('wall', polygon, 1.5)], excludes: [] }, IMAGE).ok).toBe(false)
    expect(photoRequestSpec.parse({ surfaces: [{ ...surface('wall', polygon), color: '#fff' }], excludes: [] }, IMAGE).ok).toBe(false)
    expect(photoRequestSpec.parse({ surfaces: [surface('door' as 'wall', polygon)], excludes: [] }, IMAGE).ok).toBe(false)
    expect(photoRequestSpec.parse({ surfaces: [], excludes: [{ kind: 'tv', polygon }] }, IMAGE).ok).toBe(false)
  })
})

describe('ai 패키지와의 연결', () => {
  it('명세로 만든 요청을 ai 실행 함수가 보내고, 범위를 벗어난 응답은 성공으로 돌려주지 않는다', async () => {
    const outside = { ...good(), excludes: [{ kind: 'light', polygon: rect(5000, 0, 5010, 10) }] }
    const transport = createFakeTransport([fakeMessage({ body: outside }), fakeMessage({ body: good() })])
    const runner = createAiRunner({ transport, prices: DEFAULT_PRICE_TABLE })
    const request: AiRequest<PhotoRegions> = {
      feature: photoRequestSpec.feature,
      system: photoRequestSpec.system,
      text: photoRequestSpec.buildUser({ image: IMAGE }),
      images: [{ mediaType: 'image/png', data: pngBytes(IMAGE.width, IMAGE.height) }],
      schema: photoRequestSpec.schema,
      check: photoRequestSpec.check,
      maxOutputTokens: photoRequestSpec.maxOutputTokens,
    }
    const result = await runner.run(request, { model: 'claude-sonnet-5-5' })
    expect(result.ok).toBe(true)
    expect(transport.sent).toHaveLength(2)
    if (result.ok) expect(result.value).toEqual(good())
  })
})

describe('가짜 분석기', () => {
  it('기록한 응답을 검사해 돌려준다. 사진마다 다른 응답을 줄 수 있다', async () => {
    const analyzer = createFakeAnalyzer((request: { imageId: string }) =>
      request.imageId === 'a' ? good() : { surfaces: [], excludes: [] }, { image: IMAGE })
    expect(await analyzer.analyze({ imageId: 'a', image: { width: 3200, height: 2400 } }))
      .toEqual({ regions: good(), image: IMAGE, version: PHOTO_RESPONSE_VERSION })
    expect((await analyzer.analyze({ imageId: 'b', image: IMAGE })).regions.surfaces).toEqual([])
    expect(analyzer.calls.map((c) => c.imageId)).toEqual(['a', 'b'])
  })

  it('형식이 틀린 기록은 INVALID_RESPONSE 오류다', async () => {
    const analyzer = createFakeAnalyzer({ surfaces: [surface('wall', rect(0, 0, 9999, 10))], excludes: [] })
    await expect(analyzer.analyze({ imageId: 'a', image: IMAGE })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('취소하면 ABORTED 오류다', async () => {
    const analyzer = createFakeAnalyzer(good(), { delayMs: 10_000 })
    const controller = new AbortController()
    const pending = analyzer.analyze({ imageId: 'a', image: IMAGE, signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' })
  })
})
