import { describe, expect, it } from 'vitest'
import { DEFAULT_PRICE_TABLE, createAiRunner, structuredOutputProblems, toOutputFormat, type AiRequest } from '@home-renderer/ai'
import { createFakeTransport, fakeMessage } from '@home-renderer/ai/testing'
import {
  FLOORPLAN_RESPONSE_VERSION, RECOGNITION_LIMITS, checkFloorplanResponse, createFakeRecognizer, floorplanRequestSpec,
  floorplanResponseSchema, type FloorplanResponse,
} from '../../src/recognition/index.ts'
import { recording } from './helpers.ts'

const IMAGE = { width: 1200, height: 900 }
const empty = (): FloorplanResponse => ({ dimensions: [], walls: [], openings: [], rooms: [], fixtures: [] })
const dimension = (over: Partial<FloorplanResponse['dimensions'][number]> = {}): FloorplanResponse['dimensions'][number] => ({
  id: 'd', text: '1000', valueMm: 1000, start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, chain: null, role: 'part', confidence: 1, ...over,
})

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
  it('구조화 출력 제한(선택·합집합 필드 수, 키 없는 객체, oneOf 등)을 지킨다', () => {
    expect(structuredOutputProblems(toOutputFormat(floorplanResponseSchema).schema)).toEqual([])
  })

  it('판 번호가 명세와 같다', () => {
    expect(floorplanRequestSpec.version).toBe(FLOORPLAN_RESPONSE_VERSION)
    expect(floorplanRequestSpec.feature).toBe('floorplan')
  })

  it('지시문 2판: 가려진 치수를 값 null로 빼지 않고 같은 사슬에 넣게 한다(M4-1 보고서 8장 6번)', () => {
    // 지시문을 바꾸면 판 번호를 올려야 이전 결과를 다시 쓰지 않는다(재사용 열쇠에 판 번호가 들어간다).
    expect(floorplanRequestSpec.promptVersion).toBe(2)
    expect(floorplanRequestSpec.system).toContain('가려지거나 지워지거나 낙서로 읽을 수 없는 치수도 빼지 않는다')
    expect(floorplanRequestSpec.system).toContain('값이 null인 치수도, 그 줄 전체를 재는 치수도 같은 chain에 넣는다')
  })

  it('이미지 밖 좌표, 이미지보다 긴 길이, 길이 0인 벽, 겹친 치수 id를 문제로 알린다', () => {
    const value: FloorplanResponse = {
      ...empty(),
      dimensions: [dimension({ end: { x: 1201, y: 0 } }), dimension({ start: { x: 5, y: 5 }, end: { x: 5, y: 5 } })],
      walls: [
        { start: { x: 0, y: 0 }, end: { x: 0, y: 0 }, thickness: 10, confidence: 1 },
        { start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, thickness: 1201, confidence: 1 },
      ],
      openings: [{ kind: 'door', center: { x: 10, y: 10 }, width: 10, hinge: { x: 10, y: 901 }, opensToward: null, confidence: 1 }],
      rooms: [{ text: '거실', at: { x: -1, y: 0 }, type: 'living', confidence: 1 }],
      fixtures: [{ kind: 'toilet', box: { x: 1190, y: 0, width: 20, height: 20 }, confidence: 1 }],
    }
    const problems = checkFloorplanResponse(value, IMAGE)
    expect(problems.join('\n')).toMatch(/dimensions\[0\].*밖/)
    expect(problems.join('\n')).toMatch(/dimensions\[1\]: id d가 겹친다/)
    expect(problems.join('\n')).toMatch(/dimensions\[1\]: 양 끝이 같다/)
    expect(problems.join('\n')).toMatch(/walls\[0\]: 양 끝이 같다/)
    expect(problems.join('\n')).toMatch(/walls\[1\]: 길이 1201/)
    expect(problems.join('\n')).toMatch(/openings\[0\].*밖/)
    expect(problems.join('\n')).toMatch(/rooms\[0\].*밖/)
    expect(problems.join('\n')).toMatch(/fixtures\[0\].*밖/)
    expect(checkFloorplanResponse({ ...empty(), dimensions: [dimension({ end: { x: 1200, y: 900 } })] }, IMAGE)).toEqual([])
  })

  it('항목 수·글자 수·치수 값 한도를 넘으면 형식에서 거절한다', () => {
    const wall = { start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, thickness: 1, confidence: 1 }
    const tooMany = { ...empty(), walls: Array.from({ length: RECOGNITION_LIMITS.walls + 1 }, () => wall) }
    expect(floorplanRequestSpec.parse(tooMany, IMAGE).ok).toBe(false)
    expect(floorplanRequestSpec.parse({ ...empty(), walls: [wall] }, IMAGE).ok).toBe(true)
    const longText = { ...empty(), dimensions: [dimension({ text: 'a'.repeat(RECOGNITION_LIMITS.text + 1) })] }
    expect(floorplanRequestSpec.parse(longText, IMAGE).ok).toBe(false)
    const huge = { ...empty(), dimensions: [dimension({ valueMm: RECOGNITION_LIMITS.maxDimensionMm + 1 })] }
    expect(floorplanRequestSpec.parse(huge, IMAGE).ok).toBe(false)
    const badConfidence = { ...empty(), walls: [{ ...wall, confidence: 1.5 }] }
    expect(floorplanRequestSpec.parse(badConfidence, IMAGE).ok).toBe(false)
    expect(floorplanRequestSpec.parse({ ...empty(), extra: 1 }, IMAGE).ok).toBe(false)
  })
})

describe('ai 패키지와의 연결', () => {
  it('명세로 만든 요청을 ai 실행 함수가 보내고, 범위를 벗어난 응답은 성공으로 돌려주지 않는다', async () => {
    const good = recording('clean').response
    const outside = { ...good, rooms: [{ text: '거실', at: { x: 5000, y: 10 }, type: 'living', confidence: 1 }] }
    const transport = createFakeTransport([fakeMessage({ body: outside }), fakeMessage({ body: good })])
    const runner = createAiRunner({ transport, prices: DEFAULT_PRICE_TABLE })
    const request: AiRequest<FloorplanResponse> = {
      feature: floorplanRequestSpec.feature,
      system: floorplanRequestSpec.system,
      text: floorplanRequestSpec.buildUser({ image: IMAGE }),
      images: [{ mediaType: 'image/png', data: pngBytes(IMAGE.width, IMAGE.height) }],
      schema: floorplanRequestSpec.schema,
      check: floorplanRequestSpec.check,
      maxOutputTokens: floorplanRequestSpec.maxOutputTokens,
    }
    const result = await runner.run(request, { model: 'claude-sonnet-5-5' })
    // 범위 밖 응답은 형식 불일치로 한 번 다시 요청한다(M4-2 기준 2).
    expect(result.ok).toBe(true)
    expect(transport.sent).toHaveLength(2)
    if (result.ok) expect(result.value).toEqual(good)
  })
})

describe('가짜 인식기', () => {
  it('기록한 응답을 검사해 돌려준다', async () => {
    const { response, image } = recording('occluded')
    const recognizer = createFakeRecognizer(response, { image })
    const result = await recognizer.recognize({ imageId: 'plan', image: IMAGE })
    expect(result).toEqual({ response, image, version: FLOORPLAN_RESPONSE_VERSION })
    expect(recognizer.calls).toHaveLength(1)
  })

  it('형식이 틀린 기록은 INVALID_RESPONSE 오류다', async () => {
    const recognizer = createFakeRecognizer({ ...empty(), rooms: [{ text: '거실', at: { x: 9999, y: 0 }, type: 'living', confidence: 1 }] })
    await expect(recognizer.recognize({ imageId: 'plan', image: IMAGE })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('취소하면 ABORTED 오류다', async () => {
    const recognizer = createFakeRecognizer(empty(), { delayMs: 10_000 })
    const controller = new AbortController()
    const pending = recognizer.recognize({ imageId: 'plan', image: IMAGE, signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' })
  })
})
