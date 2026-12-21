import { readFileSync } from 'node:fs'
import { encodeImage, sha256, tileBoxes, type Box, type SourceImage } from './images.ts'
import { modelsFor, samplePath, type EvalCase, type FloorplanMethod, type Manifest, type Workspace } from './manifest.ts'
import {
  SERVER_AI_FEATURES, countImageTokens, readImageInfo, createAiRunner, createItem, applyUpdate, imageLimitsFor, partsRequestOptions, prepareImage,
  toOutputFormat, type AiRequest, type AnyAiFeature, type FurnitureItem, type PreparedImage, type PriceTable, type SentImage,
} from './product.ts'

/**
 * 사례 하나를 실제로 보낼 요청들로 바꾼다. 서버 AI 작업(service.ts)과 같은 순서다:
 * 모델 한도로 이미지를 줄이고(prepareImage), 기능 명세의 지시문(prompt)·스키마·검사·최대 출력으로 요청을 만든다.
 * 최대 비용도 서버의 예상 비용과 같은 식(입력은 바이트 수로 넉넉히, 출력은 한도까지, 형식 재요청 포함)으로 낸다.
 */

/** 서버 service.ts의 INPUT_OVERHEAD_TOKENS와 같은 값(예상 비용을 같은 식으로 내려고) */
const INPUT_OVERHEAD_TOKENS = 1500

export interface PlannedCall {
  /** 요청 해시. 같은 요청은 한 번만 부른다(방식이 달라도 전체 한 장 호출은 같다) */
  readonly key: string
  readonly caseId: string
  readonly feature: string
  readonly model: string
  /** full, tile-0 등 */
  readonly part: string
  /** 보낼 이미지(파일 이름, 자른 영역, 원래 크기, 보낼 크기) */
  readonly images: readonly { readonly name: string; readonly original: { width: number; height: number }; readonly sent: { width: number; height: number } }[]
  readonly inputTokensUpper: number
  readonly maxOutputTokens: number
  /** 이 호출(형식 재요청 1회 포함)의 최대 비용, 마이크로달러 */
  readonly maxMicroUsd: number
}

/** 실행과 채점에 쓰는, 바이트까지 갖춘 호출 */
export interface BuiltCall extends PlannedCall {
  readonly spec: AnyAiFeature
  readonly options: unknown
  readonly request: AiRequest<unknown>
  /** 응답 좌표를 원래(자른) 이미지로 되돌릴 때 */
  readonly sentImages: readonly SentImage[]
  /** 조각이면 원래 이미지에서의 자리와 확대 배율 */
  readonly tile?: { readonly box: Box; readonly zoom: number }
}

const preparedCache = new Map<string, Promise<PreparedImage>>()
/** 같은 이미지·같은 한도면 다시 줄이지 않는다(한 프로세스 안) */
function prepareCached(s: SourceImage, limits: { maxEdge: number; maxTokens: number }): Promise<PreparedImage> {
  const key = `${s.hash}:${limits.maxEdge}:${limits.maxTokens}`
  let hit = preparedCache.get(key)
  if (!hit) {
    hit = prepareImage(s.bytes, 'image/png', s.size, limits)
    preparedCache.set(key, hit)
    hit.catch(() => preparedCache.delete(key))
  }
  return hit
}

export function featureSpec(name: string): AnyAiFeature {
  const spec = SERVER_AI_FEATURES.find((f) => f.name === name)
  if (!spec) throw new Error(`서버에 없는 기능이다: ${name}`)
  return spec
}

/** 부품 사례의 가구 항목(확정 치수를 사용자 값으로 넣은 것) */
export function partsItem(c: Extract<EvalCase, { feature: 'PARTS' }>): FurnitureItem {
  const item = createItem({ id: c.id, name: c.id, category: c.item.category as never, sizing: c.item.sizing })
  const size: Record<string, { mm: number; estimated: false }> = {}
  for (const axis of ['width', 'depth', 'height'] as const) {
    const mm = c.item[axis]
    if (mm !== null) size[axis] = { mm, estimated: false }
  }
  return Object.keys(size).length > 0 ? applyUpdate(item, { size } as never).item : item
}

function readSample(ws: Workspace, path: string): Uint8Array {
  return new Uint8Array(readFileSync(samplePath(ws, path)))
}

/** 사례의 원래(자른) 이미지들. 평면도·사진·부품은 한 장, 스크린샷은 여러 장 */
export async function caseImages(ws: Workspace, c: EvalCase): Promise<SourceImage[]> {
  switch (c.feature) {
    case 'FLOORPLAN':
    case 'PARTS':
      return [await encodeImage(c.image, readSample(ws, c.image), c.crop)]
    case 'PHOTO':
      return [await encodeImage(c.image, readSample(ws, c.image))]
    case 'SCREENSHOT':
      return Promise.all(c.images.map((p, i) => {
        const file = readSample(ws, p)
        return encodeImage(p, file, c.crops?.[i] ?? defaultScreenshotCrop(p, file))
      }))
  }
}

/**
 * 앱 app/src/state/ai/screenshot.ts의 statusBarHeight와 같은 어림(세로 화면은 너비의 16%, 그 밖은 높이의 4%).
 * 그 파일은 브라우저 API를 함께 가져와 Node 형식 검사가 되지 않으므로 식만 옮겼다. 앱 식이 바뀌면 같이 고친다.
 */
const statusBarHeight = ({ width, height }: { width: number; height: number }) => Math.round(height > width * 1.3 ? width * 0.16 : height * 0.04)

/** 앱의 기본 자르기: 상태 표시줄 높이만큼 위쪽을 잘라 낸다(M4-10 기준 1). 사용자가 더 가린 줄은 crops로 준다 */
function defaultScreenshotCrop(name: string, file: Uint8Array): Box {
  const info = readImageInfo(file)
  if (!info) throw new Error(`${name}: PNG나 JPEG가 아니다`)
  const top = Math.min(statusBarHeight(info), info.height - 1)
  return { x: 0, y: top, width: info.width, height: info.height - top }
}

function caseOptions(c: EvalCase): unknown {
  return c.feature === 'PARTS' ? partsRequestOptions(partsItem(c)) : {}
}

export function requestKey(model: string, request: AiRequest<unknown>): string {
  return sha256(JSON.stringify({
    model,
    system: request.system,
    text: request.text,
    images: request.images.map((i) => ({ mediaType: i.mediaType, hash: sha256(i.data) })),
    schema: toOutputFormat(request.schema).schema,
    maxOutputTokens: request.maxOutputTokens,
    effort: request.effort ?? null,
    cacheSystem: request.cacheSystem ?? false,
  }))
}

/** 호출 하나. 사례·모델·부분과 원래 이미지로 요청과 최대 비용을 만든다(직접 만든 도면 기록 도구도 쓴다) */
export async function buildOne(
  c: EvalCase, model: string, part: string, sources: readonly SourceImage[], prices: PriceTable, tile?: { box: Box; zoom: number },
): Promise<BuiltCall> {
  const spec = featureSpec(c.feature)
  const options = spec.options.parse(caseOptions(c))
  const limits = imageLimitsFor(model)
  const prepared: PreparedImage[] = []
  for (const s of sources) prepared.push(await prepareCached(s, limits))
  const prompt = spec.prompt(options, { images: prepared.map((p) => p.sent) })
  const request: AiRequest<unknown> = {
    feature: spec.name,
    system: prompt.system,
    text: prompt.text,
    images: prepared.map((p) => p.input),
    schema: spec.schema,
    ...(spec.check ? { check: (value: unknown, context) => spec.check!(value, { ...context, options }) } : {}),
    maxOutputTokens: spec.maxOutputTokens,
    ...(spec.effort ? { effort: spec.effort } : {}),
    ...(spec.cacheSystem ? { cacheSystem: true } : {}),
  }
  const format = toOutputFormat(spec.schema)
  const bytes = (t: string) => Buffer.byteLength(t, 'utf8')
  let inputTokensUpper = INPUT_OVERHEAD_TOKENS + bytes(prompt.system) + bytes(prompt.text) + bytes(JSON.stringify(format.schema))
  for (const p of prepared) inputTokensUpper += countImageTokens(p.sent.width, p.sent.height) + 10
  // 최대 비용은 실행 함수의 식을 그대로 쓴다(형식 불일치 재요청 포함).
  const runner = createAiRunner({ transport: null, prices })
  const maxMicroUsd = runner.maxRunCostMicroUsd({ model, inputTokens: inputTokensUpper, maxOutputTokens: spec.maxOutputTokens, cacheSystem: spec.cacheSystem ?? false })
  return {
    key: requestKey(model, request), caseId: c.id, feature: c.feature, model, part,
    images: sources.map((s, i) => ({ name: s.name, original: s.size, sent: prepared[i]!.sent })),
    inputTokensUpper, maxOutputTokens: spec.maxOutputTokens, maxMicroUsd,
    spec, options, request,
    sentImages: prepared.map((p, i) => ({ hash: sources[i]!.hash, original: p.original, sent: p.sent, scale: p.scale })),
    ...(tile ? { tile } : {}),
  }
}

/** 방식이 부르는 부분: full은 늘, tiles를 쓰는 방식이면 조각도 */
export const needsTiles = (methods: readonly FloorplanMethod[]) => methods.some((m) => m.startsWith('tiles'))

/** 사례 하나, 모델 하나의 호출들 */
export async function buildCaseCalls(ws: Workspace, c: EvalCase, model: string, prices: PriceTable): Promise<BuiltCall[]> {
  const sources = await caseImages(ws, c)
  const calls = [await buildOne(c, model, 'full', sources, prices)]
  if (c.feature === 'FLOORPLAN' && needsTiles(c.methods)) {
    const full = sources[0]!
    const file = readSample(ws, c.image)
    const origin = c.crop ?? { x: 0, y: 0 }
    for (const [i, b] of tileBoxes(full.size, c.tiles.cols, c.tiles.rows, c.tiles.overlap).entries()) {
      const tile = await encodeImage(c.image, file, { x: origin.x + b.x, y: origin.y + b.y, width: b.width, height: b.height }, c.tiles.zoom)
      calls.push(await buildOne(c, model, `tile-${i}`, [tile], prices, { box: b, zoom: c.tiles.zoom }))
    }
  }
  return calls
}

/** 사례 목록 전체의 호출(모델별). 같은 요청은 하나로 합친다 */
export async function buildAllCalls(ws: Workspace, manifest: Manifest, prices: PriceTable): Promise<BuiltCall[]> {
  const out = new Map<string, BuiltCall>()
  for (const c of manifest.cases) {
    for (const model of modelsFor(manifest, c.feature)) {
      for (const call of await buildCaseCalls(ws, c, model, prices)) if (!out.has(call.key)) out.set(call.key, call)
    }
  }
  return [...out.values()]
}
