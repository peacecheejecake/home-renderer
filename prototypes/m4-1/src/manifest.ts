import { readFileSync } from 'node:fs'
import { isAbsolute, join, normalize, relative } from 'node:path'
import { furnitureCategories, z } from './product.ts'

/**
 * 실측 시험의 사례 목록(cases.json). 자료(samples/)와 정답, 기록은 저장소 밖에 둔다.
 * 파일 경로는 모두 samples 폴더 기준 상대 경로다. 밖으로 나가는 경로(..)는 받지 않는다.
 */

const rel = z.string().min(1).refine((p) => !isAbsolute(p) && !normalize(p).startsWith('..'), 'samples 폴더 안의 상대 경로만 쓴다')
const box = z.strictObject({ x: z.int().min(0), y: z.int().min(0), width: z.int().positive(), height: z.int().positive() })
const model = z.string().min(1)

/** 평면도 방식(계획 M4-1 3번). full: 전체 한 장, tiles: 전체와 겹쳐 자른 조각, refine: 화소 다듬기, tiles+refine: 둘 다 */
export const FLOORPLAN_METHODS = ['full', 'tiles', 'refine', 'tiles+refine'] as const
export type FloorplanMethod = (typeof FLOORPLAN_METHODS)[number]

const floorplanCase = z.strictObject({
  id: z.string().min(1),
  feature: z.literal('FLOORPLAN'),
  image: rel,
  /** 평면도 보정(FP-1)에서 자르는 영역. 편집 도구 모음 등을 뺀다. 없으면 전체 */
  crop: box.optional(),
  methods: z.array(z.enum(FLOORPLAN_METHODS)).min(1).default(['full']),
  tiles: z.strictObject({
    cols: z.int().min(1).max(4), rows: z.int().min(1).max(4),
    overlap: z.number().min(0).max(0.45),
    /** 조각을 이만큼 키워 보낸다. 모델 한도를 넘으면 prepareImage가 한도까지 줄인다 */
    zoom: z.number().min(1).max(4),
  }).default({ cols: 2, rows: 2, overlap: 0.15, zoom: 2 }),
  truth: rel.optional(),
})

const photoCase = z.strictObject({
  id: z.string().min(1),
  feature: z.literal('PHOTO'),
  image: rel,
  /** 같은 방의 사진은 같은 room으로 묶어 여러 장 합친 색(PH-5)도 잰다 */
  room: z.string().min(1).optional(),
  truth: rel.optional(),
})

const screenshotCase = z.strictObject({
  id: z.string().min(1),
  feature: z.literal('SCREENSHOT'),
  /** 한 요청으로 보낼 스크린샷(보낸 순서). 자를 영역은 crops에 같은 순서로. 없거나 null이면 앱의 기본 자르기(상태 표시줄)다 */
  images: z.array(rel).min(1).max(6),
  crops: z.array(box.nullable()).optional(),
  truth: rel.optional(),
})

const partsCase = z.strictObject({
  id: z.string().min(1),
  feature: z.literal('PARTS'),
  image: rel,
  crop: box.optional(),
  /** 확정 치수(정답 가구). 없는 축은 null이고 모델이 짐작한다 */
  item: z.strictObject({
    category: z.enum(furnitureCategories),
    sizing: z.enum(['fixed', 'module']).default('fixed'),
    width: z.int().positive().nullable(),
    depth: z.int().positive().nullable(),
    height: z.int().positive().nullable(),
  }),
})

export const caseSchema = z.discriminatedUnion('feature', [floorplanCase, photoCase, screenshotCase, partsCase])
export type EvalCase = z.infer<typeof caseSchema>
export type FloorplanCase = z.infer<typeof floorplanCase>
export type PhotoCase = z.infer<typeof photoCase>
export type ScreenshotCase = z.infer<typeof screenshotCase>
export type PartsCase = z.infer<typeof partsCase>

export const manifestSchema = z.strictObject({
  version: z.literal(1),
  /** 비교할 모델. 앞의 것이 기본 모델이다 */
  models: z.array(model).min(1).default(['claude-sonnet-5-5', 'claude-opus-5-5']),
  /** 기능별로 모델을 줄일 때(예: 스크린샷은 기본 모델만). 없으면 models 전체 */
  featureModels: z.record(z.string(), z.array(model).min(1)).default({}),
  /** 월 상한 후보를 낼 때 쓰는 한 달 사용 어림(기능별 호출 수) */
  monthlyUsage: z.record(z.string(), z.int().min(0)).default({ FLOORPLAN: 2, PHOTO: 10, SCREENSHOT: 10, PARTS: 10 }),
  cases: z.array(caseSchema),
}).refine((m) => new Set(m.cases.map((c) => c.id)).size === m.cases.length, '사례 id가 겹친다')
export type Manifest = z.infer<typeof manifestSchema>

export interface Workspace {
  /** samples 폴더(자료) */
  readonly samples: string
  /** 사례 목록, 정답, 계획, 기록을 두는 폴더 */
  readonly dir: string
}

export function readManifest(ws: Workspace): Manifest {
  return manifestSchema.parse(JSON.parse(readFileSync(join(ws.dir, 'cases.json'), 'utf8')))
}

/** samples 기준 상대 경로를 실제 경로로. 밖으로 나가면 던진다 */
export function samplePath(ws: Workspace, path: string): string {
  const full = join(ws.samples, path)
  const r = relative(ws.samples, full)
  if (r.startsWith('..') || isAbsolute(r)) throw new Error(`samples 밖의 경로다: ${path}`)
  return full
}

export const modelsFor = (m: Manifest, feature: string): readonly string[] => m.featureModels[feature] ?? m.models
