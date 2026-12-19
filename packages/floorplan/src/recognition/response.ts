import { z } from 'zod'

/**
 * 평면도 인식 응답 형식(계획 M4 2.6의 2번). Claude는 보낸 이미지의 픽셀 좌표로 대략 짚기만 하고,
 * 축척·보정·가려진 치수 계산은 코드가 한다.
 *
 * 구조화 출력 제한 때문에 선택 필드(optional)를 쓰지 않고 null로 비운다. min·max 같은 제약은
 * 보낼 때 빠지지만 받은 뒤 이 스키마로 다시 검사하므로 지켜진다. 판 번호는 형식이 바뀔 때 올린다.
 * M4-1 실측 전에 정한 형식이라 실측 결과에 따라 바뀔 수 있다.
 */
export const FLOORPLAN_RESPONSE_VERSION = 1

/** 응답 항목 수와 글자 수의 한도. 넘으면 응답 전체를 받지 않는다. */
export const RECOGNITION_LIMITS = {
  dimensions: 200,
  walls: 400,
  openings: 200,
  rooms: 80,
  fixtures: 200,
  /** 읽은 글자와 id의 글자 수 */
  text: 100,
  /** 치수 값의 상한(mm). 집 한 층의 치수로는 이보다 클 수 없다. */
  maxDimensionMm: 100_000,
} as const

const text = z.string().max(RECOGNITION_LIMITS.text)
const confidence = z.number().min(0).max(1).describe('0~1. 잘 보이고 확실하면 1에 가깝다')
const pixel = z.number().min(0).describe('보낸 이미지의 픽셀 좌표. 왼쪽 위가 (0, 0)')
const point = z.strictObject({ x: pixel, y: pixel })

const dimensionSchema = z.strictObject({
  id: text.min(1).describe('응답 안에서 겹치지 않는 이름'),
  text: text.describe('읽은 글자 그대로. 가려져 읽지 못했으면 빈 문자열'),
  valueMm: z.number().positive().max(RECOGNITION_LIMITS.maxDimensionMm).nullable()
    .describe('치수 값(mm). 가려지거나 읽지 못했으면 null'),
  start: point.describe('한쪽 치수 보조선이 치수선과 만나는 점'),
  end: point.describe('다른 쪽 치수 보조선이 치수선과 만나는 점'),
  chain: text.nullable().describe('같은 줄에 이어진 치수들의 묶음 이름. 홀로 있으면 null'),
  role: z.enum(['total', 'part']).describe('묶음의 전체 치수면 total, 나머지는 part'),
  confidence,
})

const wallSchema = z.strictObject({
  start: point.describe('벽 중심선의 한쪽 끝'),
  end: point.describe('벽 중심선의 다른 끝'),
  thickness: z.number().positive().describe('벽 두께(픽셀)'),
  confidence,
})

const openingSchema = z.strictObject({
  kind: z.enum(['door', 'sliding-door', 'window', 'passage']),
  center: point.describe('문·창 가운데. 벽 위의 점'),
  width: z.number().positive().describe('벽을 따라 잰 폭(픽셀)'),
  hinge: point.nullable().describe('여닫이문의 경첩 쪽 끝. 여닫이문이 아니거나 모르면 null'),
  opensToward: point.nullable().describe('여닫이문이 열리는 쪽 방 안의 한 점. 여닫이문이 아니거나 모르면 null'),
  confidence,
})

/** 방 종류. 장면의 roomTypes와 같다. 사전에 없는 이름일 때만 쓴다. */
const roomTypeSchema = z.enum([
  'living', 'bedroom', 'kitchen', 'bathroom', 'balcony', 'entrance', 'utility', 'dressing', 'study', 'shaft', 'other',
])

const roomSchema = z.strictObject({
  text: text.min(1).describe('읽은 방 이름 글자 그대로'),
  at: point.describe('글자의 가운데'),
  type: roomTypeSchema.describe('글자로 짐작한 방 종류'),
  confidence,
})

/** 도면에서 알아볼 설비 기호 */
export const FIXTURE_SYMBOLS = [
  'toilet', 'washbasin', 'bathtub', 'shower', 'kitchen-sink', 'kitchen-counter', 'tall-cabinet', 'built-in-storage', 'other',
] as const
export type FixtureSymbol = (typeof FIXTURE_SYMBOLS)[number]

const fixtureSchema = z.strictObject({
  kind: z.enum(FIXTURE_SYMBOLS),
  box: z.strictObject({ x: pixel, y: pixel, width: z.number().positive(), height: z.number().positive() })
    .describe('기호를 감싸는 축에 나란한 상자(픽셀). x, y는 왼쪽 위'),
  confidence,
})

export const floorplanResponseSchema = z.strictObject({
  dimensions: z.array(dimensionSchema).max(RECOGNITION_LIMITS.dimensions),
  walls: z.array(wallSchema).max(RECOGNITION_LIMITS.walls),
  openings: z.array(openingSchema).max(RECOGNITION_LIMITS.openings),
  rooms: z.array(roomSchema).max(RECOGNITION_LIMITS.rooms),
  fixtures: z.array(fixtureSchema).max(RECOGNITION_LIMITS.fixtures),
})

export type FloorplanResponse = z.infer<typeof floorplanResponseSchema>
export type DimensionReading = FloorplanResponse['dimensions'][number]
export type WallReading = FloorplanResponse['walls'][number]
export type OpeningReading = FloorplanResponse['openings'][number]
export type RoomReading = FloorplanResponse['rooms'][number]
export type FixtureReading = FloorplanResponse['fixtures'][number]

export interface ImageSize {
  readonly width: number
  readonly height: number
}

/**
 * 스키마로 알 수 없는 값의 범위를 검사한다(계획 2.2, 5.1). 문제 목록을 돌려주고, 비면 통과다.
 * - 좌표가 이미지 밖이다
 * - 길이(두께, 폭, 상자)가 이미지의 긴 변보다 크다
 * - 길이가 0인 벽이나 치수
 * - 치수 id가 겹친다
 */
export function checkFloorplanResponse(value: FloorplanResponse, image: ImageSize): string[] {
  const problems: string[] = []
  const longest = Math.max(image.width, image.height)
  const inside = (p: { x: number; y: number }, where: string) => {
    if (!(p.x >= 0 && p.x <= image.width && p.y >= 0 && p.y <= image.height)) {
      problems.push(`${where}: 좌표 (${p.x}, ${p.y})가 이미지(${image.width}×${image.height}) 밖이다`)
    }
  }
  const length = (n: number, where: string) => {
    if (!(n > 0 && n <= longest)) problems.push(`${where}: 길이 ${n}가 범위(0~${longest} 픽셀)를 벗어난다`)
  }
  const ids = new Set<string>()
  value.dimensions.forEach((d, i) => {
    const where = `dimensions[${i}]`
    inside(d.start, where)
    inside(d.end, where)
    if (d.start.x === d.end.x && d.start.y === d.end.y) problems.push(`${where}: 양 끝이 같다`)
    if (ids.has(d.id)) problems.push(`${where}: id ${d.id}가 겹친다`)
    ids.add(d.id)
  })
  value.walls.forEach((w, i) => {
    const where = `walls[${i}]`
    inside(w.start, where)
    inside(w.end, where)
    length(w.thickness, where)
    if (w.start.x === w.end.x && w.start.y === w.end.y) problems.push(`${where}: 양 끝이 같다`)
  })
  value.openings.forEach((o, i) => {
    const where = `openings[${i}]`
    inside(o.center, where)
    if (o.hinge) inside(o.hinge, where)
    if (o.opensToward) inside(o.opensToward, where)
    length(o.width, where)
  })
  value.rooms.forEach((r, i) => inside(r.at, `rooms[${i}]`))
  value.fixtures.forEach((f, i) => {
    const where = `fixtures[${i}]`
    inside(f.box, where)
    inside({ x: f.box.x + f.box.width, y: f.box.y + f.box.height }, where)
  })
  return problems
}
