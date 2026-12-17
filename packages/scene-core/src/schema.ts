import { z } from 'zod'

/**
 * 좌표계: 평면도 기준 x는 오른쪽, y는 아래쪽. 높이는 바닥에서 위로 잰다.
 * 길이는 mm 정수, 각도는 도(degree)이며 화면에서 시계 방향이 양수다.
 *
 * y가 위인 오른손 좌표계의 3D 공간(Three.js 등)으로는 다음과 같이 옮긴다. 1단위를 1m로 두는 것을 권한다.
 *   X = x / 1000,  Y = (층의 elevation + 바닥에서의 높이) / 1000,  Z = y / 1000
 * - 평면도의 위쪽이 -Z가 된다. 위에서 내려다본 모습이 평면도와 같고 좌우가 뒤집히지 않는다.
 * - Y축의 양의 회전은 위에서 볼 때 반시계 방향이므로, 평면의 회전 r도는 rotation.y = -r * π / 180이다.
 * - 평면에서 signedArea가 양수인 다각형은 위에서 볼 때 시계 방향이라, 그 순서 그대로 면을 만들면
 *   아래를 본다. 위를 보는 면은 순서를 뒤집어 만든다.
 */
export const SCHEMA_VERSION = 1

/** -0은 JSON을 거치면 0이 되어 같은 장면이 달라 보이므로 저장하지 않는다. */
const noNegativeZero = (n: number) => n + 0
/** 좌표와 길이의 상한(10km). 이보다 훨씬 큰 값은 영역 계산이 정확하지 않고 실패할 수도 있다. */
const LIMIT = 10_000_000
const mm = z.int().min(-LIMIT).max(LIMIT).overwrite(noNegativeZero)
const length = z.int().positive().max(LIMIT)
const height = z.int().nonnegative().max(LIMIT).overwrite(noNegativeZero)
// '__proto__'는 객체의 키로 저장할 수 없다.
const id = z.string().min(1).refine((s) => s !== '__proto__', '쓸 수 없는 id입니다')
const color = z.string().regex(/^#[0-9a-f]{6}$/i)
const degrees = z.number().min(0).lt(360).overwrite(noNegativeZero)

export const pointSchema = z.strictObject({ x: mm, y: mm })
export const positionSchema = z.strictObject({ x: mm, y: mm, elevation: height })
export const sizeSchema = z.strictObject({ width: length, depth: length, height: length })

/**
 * 필드별 출처. 값이 있는데 기록이 없으면 사용자가 정한 값이다.
 * 'user'는 사용자가 일부러 비운 필드에만 남긴다.
 */
const provenance = z
  .record(
    z.string(),
    z.strictObject({
      source: z.enum(['user', 'document', 'ai']),
      confidence: z.number().min(0).max(1).optional(),
    }),
  )
  .refine((p) => Object.keys(p).length > 0, '빈 출처 기록은 저장하지 않습니다')
const base = { id, provenance: provenance.optional() }
const onLevel = { ...base, levelId: id }

/**
 * 평면도 배경. 자르기·회전·원근 보정은 이미지에 이미 반영되어 있어 회전 값이 없다.
 * 이미지, 위치, 축척은 함께 있어야 뜻이 있으므로 한 값으로 묶는다. 투명도는 사용자별 화면 설정이라 장면에 없다.
 * 픽셀 좌표와는 underlayToPlan, planToUnderlay로 변환한다.
 */
export const underlaySchema = z.strictObject({
  /** 보정이 끝난 이미지의 id. 이미지 자체는 장면에 넣지 않는다. */
  imageId: id,
  /** 이미지의 픽셀 크기 */
  width: z.int().positive(),
  height: z.int().positive(),
  /** 이미지 왼쪽 위 모서리의 평면 좌표 */
  position: pointSchema,
  /** 픽셀 하나의 실제 길이. 비율이므로 정수가 아니다. */
  mmPerPixel: z.number().min(0.001).max(10_000),
})

export const levelSchema = z.strictObject({
  ...base,
  name: z.string(),
  elevation: mm,
  ceilingHeight: length,
  underlay: underlaySchema.optional(),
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

/**
 * position의 x, y는 개구부 중심의 평면 좌표다. 벽 위의 위치는 이 점을 중심선에 투영해 구하므로
 * 벽 끝을 옮겨도 고칠 필요가 없고, 벽이 옆으로 이동하면 중심선에서 떨어져 있을 수 있다.
 * 반드시 openingSpan으로 읽는다. 동시 편집에서 섞이지 않도록 wallId와 한 값으로 묶는다.
 */
export const openingSchema = z.strictObject({
  ...base,
  position: z.strictObject({ wallId: id, x: mm, y: mm }),
  kind: z.enum(['door', 'sliding-door', 'window', 'passage']),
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

/**
 * 방에 붙인 공간 사진. 여러 사람이 같은 방에 동시에 붙여도 서로 지우지 않도록 방의 필드가 아니라 요소로 둔다.
 * 이미지 자체는 장면에 넣지 않고 id로 가리킨다.
 */
export const photoSchema = z.strictObject({
  ...base,
  roomId: id,
  imageId: id,
  /** 이미지의 픽셀 크기 */
  width: z.int().positive(),
  height: z.int().positive(),
})

export const entitySchemas = {
  levels: levelSchema,
  walls: wallSchema,
  openings: openingSchema,
  dividers: dividerSchema,
  rooms: roomSchema,
  fixtures: fixtureSchema,
  placements: placementSchema,
  photos: photoSchema,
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
  /** 나중에 더한 자리다. 이 필드가 없는 이전 장면은 사진이 없는 것으로 읽는다. */
  photos: z.record(id, photoSchema).default(() => ({})),
})

export type Point = z.infer<typeof pointSchema>
export type Size = z.infer<typeof sizeSchema>
export type Underlay = z.infer<typeof underlaySchema>
export type Level = z.infer<typeof levelSchema>
export type Wall = z.infer<typeof wallSchema>
export type Opening = z.infer<typeof openingSchema>
export type Divider = z.infer<typeof dividerSchema>
export type Room = z.infer<typeof roomSchema>
export type Fixture = z.infer<typeof fixtureSchema>
export type Placement = z.infer<typeof placementSchema>
export type Photo = z.infer<typeof photoSchema>
export type Scene = z.infer<typeof sceneSchema>
export type Provenance = z.infer<typeof provenance>

export type Kind = keyof typeof entitySchemas
export type EntityOf<K extends Kind> = Scene[K][string]
export const kinds = Object.keys(entitySchemas) as Kind[]

export function emptyScene(): Scene {
  return {
    schemaVersion: SCHEMA_VERSION,
    levels: {}, walls: {}, openings: {}, dividers: {}, rooms: {}, fixtures: {}, placements: {}, photos: {},
  }
}

/** 'constructor' 같은 id가 객체의 기본 속성을 가리키지 않도록 직접 가진 값만 찾는다. */
export function findEntity<K extends Kind>(scene: Scene, kind: K, id: string): EntityOf<K> | undefined {
  const table = scene[kind] as Record<string, EntityOf<K>>
  return Object.hasOwn(table, id) ? table[id] : undefined
}

/** 외부에서 받은 JSON을 검사한다. 형식이 맞지 않으면 예외를 던진다. */
export function parseScene(input: unknown): Scene {
  const scene = sceneSchema.parse(input)
  const seen = new Set<string>()
  for (const kind of kinds) {
    // zod는 '__proto__' 키를 조용히 버린다.
    const table = (input as Partial<Scene>)[kind]
    if (table && Object.hasOwn(table, '__proto__')) throw new Error(`${kind}: 쓸 수 없는 id입니다`)
    for (const [key, entity] of Object.entries(scene[kind])) {
      if (key !== entity.id) throw new Error(`${kind}.${key}: 키와 id(${entity.id})가 다릅니다`)
      if (seen.has(key)) throw new Error(`id ${key}가 여러 요소에 쓰였습니다`)
      seen.add(key)
    }
  }
  return scene
}
