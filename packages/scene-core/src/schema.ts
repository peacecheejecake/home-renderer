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
export const SCHEMA_VERSION = 2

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

/** 가구 사본에 들어가는 글의 길이, 옵션 수, 부품 수의 한도 */
export const FURNITURE_LIMITS = {
  /** 이름, 옵션 이름과 값, 부품 이름의 글자 수 */
  text: 100,
  options: 20,
  /** 부품 목록에 적힌 부품의 수. 반복 묶음 자체와 그 안의 부품도 하나씩 센다. */
  parts: 64,
  /** 반복 묶음의 개수 */
  repeat: 20,
  /** 반복을 펼친 뒤의 부품 수 */
  solids: 400,
} as const

const text = z.string().max(FURNITURE_LIMITS.text)

/**
 * 부품의 한 면의 위치. 전체 치수(반복 묶음 안에서는 한 칸의 길이) × ratio + mm다.
 * 다리를 { ratio: 0, mm: 30 }부터 { ratio: 0, mm: 80 }까지로 적으면 너비가 바뀌어도 두께가 그대로다.
 */
export const partEdgeSchema = z.strictObject({
  ratio: z.number().min(0).max(1).overwrite(noNegativeZero),
  mm,
})
const partSpan = z.tuple([partEdgeSchema, partEdgeSchema])

/**
 * 직육면체나 세운 원기둥 하나. x, y, z는 각 축에서 차지하는 구간의 두 면이다.
 * 축은 앞면을 보고 섰을 때 x가 왼쪽에서 오른쪽(회전 0에서 평면의 +x), y가 뒷면에서 앞면(+y), z가 바닥에서 위다.
 * 원기둥은 x, y 구간에 내접한다(구간이 정사각형이 아니면 타원기둥).
 */
const solidFields = {
  x: partSpan,
  y: partSpan,
  z: partSpan,
  /** 없으면 사본의 색 */
  color: color.optional(),
  /** 상판, 다리처럼 사람이 알아볼 이름 */
  name: text.optional(),
}
export const solidPartSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('box'), ...solidFields }),
  z.strictObject({ type: z.literal('cylinder'), ...solidFields }),
])

/**
 * 모듈 반복. axis 방향의 전체 길이를 count칸으로 나누고 칸마다 parts를 놓는다.
 * 안의 부품은 axis 방향으로는 한 칸의 길이를, 다른 방향으로는 전체 치수를 기준으로 적는다. 반복 안에 반복은 넣지 않는다.
 */
export const repeatPartSchema = z.strictObject({
  type: z.literal('repeat'),
  axis: z.enum(['x', 'y']),
  count: z.int().min(1).max(FURNITURE_LIMITS.repeat),
  parts: z.array(solidPartSchema).min(1).max(FURNITURE_LIMITS.parts),
})

export const partSchema = z.discriminatedUnion('type', [...solidPartSchema.options, repeatPartSchema])

export const partsSchema = z.array(partSchema).min(1).max(FURNITURE_LIMITS.parts).check((ctx) => {
  const listed = ctx.value.reduce((n, p) => n + (p.type === 'repeat' ? 1 + p.parts.length : 1), 0)
  const solids = ctx.value.reduce((n, p) => n + (p.type === 'repeat' ? p.count * p.parts.length : 1), 0)
  if (listed > FURNITURE_LIMITS.parts) {
    ctx.issues.push({ code: 'custom', input: ctx.value, message: `부품이 너무 많습니다(한도 ${FURNITURE_LIMITS.parts})` })
  }
  if (solids > FURNITURE_LIMITS.solids) {
    ctx.issues.push({ code: 'custom', input: ctx.value, message: `반복을 펼친 부품이 너무 많습니다(한도 ${FURNITURE_LIMITS.solids})` })
  }
})

export const furnitureCategories = [
  'sofa', 'chair', 'table', 'desk', 'bed', 'bookshelf', 'drawers', 'cabinet', 'appliance', 'rug', 'other',
] as const

/**
 * 놓은 가구의 확정된 모습. 라이브러리의 가구는 고칠 수 있지만 이것은 바뀌지 않는다.
 * 같은 id로 다른 내용을 넣거나 고치는 명령은 거절한다. 내용이 바뀌면 새 id의 사본을 만든다.
 * 장면만 있으면 가구를 그릴 수 있도록 모양에 필요한 것을 모두 담는다. 상품 링크, 가격, 비고는 공유할 때 새지 않게 넣지 않는다.
 * 사람이 정한 값의 모음이라 필드별 출처는 없다. 추정한 치수는 estimated로 알린다.
 */
export const furnitureVersionSchema = z.strictObject({
  id,
  provenance: z.undefined().optional(),
  /** 라이브러리의 원래 가구. 라이브러리에서 지워졌거나 다른 사람의 것일 수 있다. */
  furnitureId: id,
  /** 고른 옵션까지 담은 표시 이름 */
  name: text,
  category: z.enum(furnitureCategories),
  /** 고른 옵션. 순서는 화면에 보일 순서다. */
  options: z.array(z.strictObject({ name: text, value: text })).max(FURNITURE_LIMITS.options)
    .refine((options) => new Set(options.map((o) => o.name)).size === options.length, '옵션 이름이 겹칩니다'),
  size: sizeSchema,
  /** 사진만 보고 추정한 치수인지 */
  estimated: z.strictObject({ width: z.boolean(), depth: z.boolean(), height: z.boolean() }),
  /** 대표 색. 부품에 색이 없으면 이 색으로 그린다. */
  color: color.optional(),
  /** 없으면 크기만 한 상자로 그린다. */
  parts: partsSchema.optional(),
  /** 대표 상품 사진 하나. 이미지 자체는 장면에 넣지 않는다. */
  image: z.strictObject({ imageId: id, width: z.int().positive(), height: z.int().positive() }).optional(),
  /** 바닥에 놓는지 벽에 거는지 */
  mount: z.enum(['floor', 'wall']),
  /** 깔개는 다른 가구, 문과 충돌로 보지 않는다. */
  rug: z.boolean(),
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
  furnitureVersions: furnitureVersionSchema,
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
  /** 놓은 가구의 사본. 추가만 하고 고치지 않는다. 쓰지 않게 된 것은 pruneFurnitureVersions로 정리한다. */
  furnitureVersions: z.record(id, furnitureVersionSchema),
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
export type PartEdge = z.infer<typeof partEdgeSchema>
export type SolidPart = z.infer<typeof solidPartSchema>
export type RepeatPart = z.infer<typeof repeatPartSchema>
export type Part = z.infer<typeof partSchema>
export type FurnitureCategory = (typeof furnitureCategories)[number]
export type FurnitureVersion = z.infer<typeof furnitureVersionSchema>
export type Scene = z.infer<typeof sceneSchema>
export type Provenance = z.infer<typeof provenance>

export type Kind = keyof typeof entitySchemas
export type EntityOf<K extends Kind> = Scene[K][string]
export const kinds = Object.keys(entitySchemas) as Kind[]

export function emptyScene(): Scene {
  return {
    schemaVersion: SCHEMA_VERSION,
    levels: {}, walls: {}, openings: {}, dividers: {}, rooms: {}, fixtures: {}, placements: {}, photos: {},
    furnitureVersions: {},
  }
}

/** 'constructor' 같은 id가 객체의 기본 속성을 가리키지 않도록 직접 가진 값만 찾는다. */
export function findEntity<K extends Kind>(scene: Scene, kind: K, id: string): EntityOf<K> | undefined {
  const table = scene[kind] as Record<string, EntityOf<K>>
  return Object.hasOwn(table, id) ? table[id] : undefined
}

/** 이 앱보다 새로운 버전의 앱이 만든 장면이다. 손상된 장면과 구분해 알린다. */
export class NewerSceneError extends Error {
  readonly version: number
  constructor(version: number) {
    super(`더 새로운 버전(${version})의 장면입니다`)
    this.name = 'NewerSceneError'
    this.version = version
  }
}

/**
 * 이전 버전의 장면을 지금 버전의 모양으로 바꾼다. 검사는 하지 않으며 모르는 값은 그대로 돌려준다.
 * 커밋과 백업은 고칠 수 없으므로 읽을 때마다 바꾼다. 더 새로운 버전이면 NewerSceneError를 던진다.
 * - 1 → 2: 가구 사본(furnitureVersions)이 생겼다. 이전 장면의 가구 배치는 사본이 없어 상자로 그리고 validateScene이 알린다.
 */
export function migrateScene(input: unknown): unknown {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return input
  const { schemaVersion } = input as { schemaVersion?: unknown }
  if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion)) return input
  if (schemaVersion > SCHEMA_VERSION) throw new NewerSceneError(schemaVersion)
  let scene = input as Record<string, unknown>
  if (scene.schemaVersion === 1) {
    if (Object.hasOwn(scene, 'furnitureVersions')) return input
    scene = { ...scene, schemaVersion: 2, furnitureVersions: {} }
  }
  return scene
}

/**
 * 외부에서 받은 JSON을 검사한다. 이전 버전이면 지금 버전으로 바꾼다.
 * 형식이 맞지 않으면 예외를 던지고, 더 새로운 버전이면 NewerSceneError를 던진다.
 */
export function parseScene(input: unknown): Scene {
  const migrated = migrateScene(input)
  const scene = sceneSchema.parse(migrated)
  input = migrated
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
