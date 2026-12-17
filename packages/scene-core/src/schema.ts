import { z } from 'zod'

/**
 * 좌표계: 평면도 기준 x는 오른쪽, y는 아래쪽. 높이는 바닥에서 위로 잰다.
 * 길이는 mm 정수, 각도는 도(degree)이며 화면에서 시계 방향이 양수다.
 */
export const SCHEMA_VERSION = 1

const mm = z.int()
const length = z.int().positive()
const height = z.int().nonnegative()
const id = z.string().min(1)
const color = z.string().regex(/^#[0-9a-f]{6}$/i)
const degrees = z.number().min(0).lt(360)

export const pointSchema = z.strictObject({ x: mm, y: mm })
export const positionSchema = z.strictObject({ x: mm, y: mm, elevation: height })
export const sizeSchema = z.strictObject({ width: length, depth: length, height: length })

/** 필드별 출처. 기록이 없는 필드는 사용자가 정한 값이다. */
const provenance = z.record(
  z.string(),
  z.strictObject({
    source: z.enum(['document', 'ai']),
    confidence: z.number().min(0).max(1).optional(),
  }),
)
const base = { id, provenance: provenance.optional() }
const onLevel = { ...base, levelId: id }

export const levelSchema = z.strictObject({
  ...base,
  name: z.string(),
  elevation: mm,
  ceilingHeight: length,
})

/** start와 end는 벽 중심선의 양 끝이다. height가 없으면 층의 천장고를 따른다. */
export const wallSchema = z.strictObject({
  ...onLevel,
  start: pointSchema,
  end: pointSchema,
  thickness: length,
  height: length.optional(),
})

/** 문 열림. side는 벽의 start에서 end를 바라볼 때의 방향이다. */
export const swingSchema = z.strictObject({
  hinge: z.enum(['start', 'end']),
  side: z.enum(['left', 'right']),
})

/** offset은 벽의 start에서 개구부가 시작되는 곳까지의 거리다. */
export const openingSchema = z.strictObject({
  ...base,
  wallId: id,
  kind: z.enum(['door', 'sliding-door', 'window', 'passage']),
  offset: height,
  width: length,
  height: length,
  sillHeight: height,
  swing: swingSchema.optional(),
})

/** 벽 없이 방을 나누는 가상 경계선 */
export const dividerSchema = z.strictObject({
  ...onLevel,
  start: pointSchema,
  end: pointSchema,
})

export const roomTypes = [
  'living', 'bedroom', 'kitchen', 'bathroom', 'balcony', 'entrance',
  'utility', 'dressing', 'study', 'shaft', 'other',
] as const

/** 방의 영역은 저장하지 않는다. anchor를 포함하는 닫힌 영역을 벽에서 계산한다. */
export const roomSchema = z.strictObject({
  ...onLevel,
  name: z.string(),
  type: z.enum(roomTypes),
  anchor: pointSchema,
  floorColor: color.optional(),
  wallColor: color.optional(),
  ceilingColor: color.optional(),
})

/** position은 바닥면 중심. 회전이 0이면 width는 x축, depth는 y축이고 앞면은 +y를 본다. */
const body = {
  ...onLevel,
  name: z.string(),
  position: positionSchema,
  rotation: degrees,
  size: sizeSchema,
}

/** 싱크대, 위생기구처럼 집에 고정된 설비 */
export const fixtureSchema = z.strictObject({
  ...body,
  kind: z.enum([
    'kitchen-counter', 'tall-cabinet', 'toilet', 'washbasin', 'bathtub',
    'shower-partition', 'built-in-storage', 'other',
  ]),
})

/** 가구 변형의 특정 버전 또는 빈 공간. 변형 버전은 불변이라 size를 함께 저장해도 어긋나지 않는다. */
export const placementSchema = z.strictObject({
  ...body,
  item: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('furniture'), variantVersionId: id }),
    z.strictObject({ type: z.literal('void') }),
  ]),
})

export const entitySchemas = {
  levels: levelSchema,
  walls: wallSchema,
  openings: openingSchema,
  dividers: dividerSchema,
  rooms: roomSchema,
  fixtures: fixtureSchema,
  placements: placementSchema,
} as const

export const sceneSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  levels: z.record(id, levelSchema),
  walls: z.record(id, wallSchema),
  openings: z.record(id, openingSchema),
  dividers: z.record(id, dividerSchema),
  rooms: z.record(id, roomSchema),
  fixtures: z.record(id, fixtureSchema),
  placements: z.record(id, placementSchema),
})

export type Point = z.infer<typeof pointSchema>
export type Size = z.infer<typeof sizeSchema>
export type Level = z.infer<typeof levelSchema>
export type Wall = z.infer<typeof wallSchema>
export type Opening = z.infer<typeof openingSchema>
export type Divider = z.infer<typeof dividerSchema>
export type Room = z.infer<typeof roomSchema>
export type Fixture = z.infer<typeof fixtureSchema>
export type Placement = z.infer<typeof placementSchema>
export type Scene = z.infer<typeof sceneSchema>
export type Provenance = z.infer<typeof provenance>

export type Kind = keyof typeof entitySchemas
export type EntityOf<K extends Kind> = Scene[K][string]
export const kinds = Object.keys(entitySchemas) as Kind[]

export function emptyScene(): Scene {
  return {
    schemaVersion: SCHEMA_VERSION,
    levels: {}, walls: {}, openings: {}, dividers: {}, rooms: {}, fixtures: {}, placements: {},
  }
}

/** 외부에서 받은 JSON을 검사한다. 형식이 맞지 않으면 예외를 던진다. */
export function parseScene(input: unknown): Scene {
  const scene = sceneSchema.parse(input)
  for (const kind of kinds) {
    for (const [key, entity] of Object.entries(scene[kind])) {
      if (key !== entity.id) throw new Error(`${kind}.${key}: 키와 id(${entity.id})가 다릅니다`)
    }
  }
  return scene
}
