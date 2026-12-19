import { FURNITURE_LIMITS, partsSchema, type Part, type PartEdge, type Size, type SolidPart } from '@home-renderer/scene-core'
import { FurnitureError, axes, axisNames, type Axis, type FurnitureItem } from '../model.ts'
import { cleanLine } from '../product-page.ts'
import { modulesApplied, solidCount } from '../shapes.ts'
import type { LibrarySuggestionDraft } from '../suggestions.ts'
import { applyUpdate } from '../update.ts'
import { COMBINATION_BUDGET } from '../variants.ts'
import type { PartsResponse, PartsSolid } from './response.ts'
import { itemSizes, optionAxes, type ShapeSize } from './sizes.ts'

/**
 * 부품 제안을 항목에 맞춰 보고 양식 제안 초안으로 만든다(M4-11 기준 2, 4).
 *
 * 부품은 항목이 가질 수 있는 모든 크기(itemSizes, 너비 최소·최대 포함)에서 펼쳐 본다. 한 크기에서라도 부품이 뒤집히거나
 * (1mm보다 얇아짐) 바깥 상자를 벗어나면 그 부품 제안 전체를 버리고 기본 모양을 그대로 둔다. scene-core의 partSolids는
 * 이런 부품을 잘라 내거나 빼고 그리므로 오류는 없지만, 크기를 바꿀 때 모양이 몰래 달라지기 때문이다.
 */

/** 뒤집힘으로 보는 두께. scene-core partSolids가 빼는 기준과 같다 */
const MIN_THICKNESS = 1
/** 범위 밖으로 보지 않는 오차(mm). 비율 계산의 반올림 차이다 */
const TOLERANCE = 0.5

const span = (s: PartsSolid['x']): [PartEdge, PartEdge] => [{ ratio: s.from.ratio, mm: s.from.mm }, { ratio: s.to.ratio, mm: s.to.mm }]

function solid(s: PartsSolid): SolidPart {
  const name = cleanLine(s.name)
  return {
    type: s.type, x: span(s.x), y: span(s.y), z: span(s.z),
    ...(s.color !== null && { color: s.color.toLowerCase() }),
    ...(name !== undefined && { name }),
  }
}

/**
 * 응답을 scene-core 부품 목록으로. 모듈 방식이면 module을 x축 반복 묶음 하나(개수 1, 사본을 만들 때 모듈 개수로 바뀐다)로 감싼다.
 * 이름은 cleanLine으로 길이를 자르고 숨은·방향 문자를 지운다(이미지 속 글이 이름으로 올 수 있다).
 */
export function responseParts(value: PartsResponse, module: boolean): Part[] {
  const parts: Part[] = value.parts.map(solid)
  if (module && value.module.length > 0) parts.push({ type: 'repeat', axis: 'x', count: 1, parts: value.module.map(solid) })
  return parts
}

export interface PartsFitProblem {
  /** 부품 위치. 반복 묶음 안이면 [묶음, 안의 부품]. 부품 하나의 문제가 아니면 빈 목록 */
  readonly part: readonly number[]
  readonly name?: string
  /**
   * - outside: 가구 바깥 상자를 벗어난다
   * - flipped: 뒤집히거나 1mm보다 얇아진다
   * - too-many: 펼친 부품 수가 사본 한도를 넘는다
   * - invalid: scene-core 부품 형식이 아니다
   * - no-size: 치수가 없어 맞춰 볼 수 없다
   * - unchecked: 치수에 영향을 주는 옵션의 조합이 너무 많아 모든 크기에서 맞춰 볼 수 없다
   */
  readonly kind: 'flipped' | 'outside' | 'too-many' | 'invalid' | 'no-size' | 'unchecked'
  readonly axis?: Axis
  /** 문제가 난 크기 */
  readonly at?: ShapeSize
  readonly message: string
}

const partAxes: Record<Axis, 'x' | 'y' | 'z'> = { width: 'x', depth: 'y', height: 'z' }
const mmText = (n: number) => `${n.toLocaleString('ko-KR')}mm`

function sizeText(at: ShapeSize): string {
  return `${mmText(at.size.width)} × ${mmText(at.size.depth)} × ${mmText(at.size.height)}${at.modules !== undefined ? `(모듈 ${at.modules}개)` : ''}`
}

/** 부품 하나의 첫 문제. lengthOf는 그 크기에서 축의 기준 길이(반복 묶음 안이면 한 칸)다 */
function solidProblem(p: SolidPart, index: readonly number[], sizes: readonly ShapeSize[], lengthOf: (at: ShapeSize, axis: Axis) => number): PartsFitProblem | null {
  for (const at of sizes) {
    for (const axis of axes) {
      const length = lengthOf(at, axis)
      const [a, b] = p[partAxes[axis]]
      const low = a.ratio * length + a.mm
      const high = b.ratio * length + b.mm
      const kind = low < -TOLERANCE || high > length + TOLERANCE ? 'outside' : high - low < MIN_THICKNESS ? 'flipped' : null
      if (!kind) continue
      const label = p.name ? `‘${p.name}’` : `부품 ${index.map((i) => i + 1).join('-')}`
      const where = `${axisNames[axis]} 방향, 크기 ${sizeText(at)}`
      return {
        part: index, ...(p.name !== undefined && { name: p.name }), axis, kind, at,
        message: kind === 'outside' ? `${label}이(가) 가구 밖으로 나갑니다(${where})` : `${label}이(가) 뒤집히거나 1mm보다 얇아집니다(${where})`,
      }
    }
  }
  return null
}

/**
 * 부품이 크기들에서 맞는지. 부품마다 처음 난 문제 하나만 알린다. 비면 맞는다.
 * 반복 묶음 안의 부품은 반복 방향으로 한 칸(전체 / 개수)을 기준으로 본다. 모듈 방식이면 개수는 그 크기의 모듈 개수다.
 * 펼친 부품 수가 사본 한도를 넘는 크기도 알린다.
 */
export function checkPartsFit(parts: readonly Part[], sizes: readonly ShapeSize[]): PartsFitProblem[] {
  const problems: PartsFitProblem[] = []
  parts.forEach((part, i) => {
    if (part.type !== 'repeat') {
      const problem = solidProblem(part, [i], sizes, (at, axis) => at.size[axis])
      if (problem) problems.push(problem)
      return
    }
    const along: Axis = part.axis === 'x' ? 'width' : 'depth'
    // 모듈 방식이면 사본을 만들 때 x축 반복의 개수가 모듈 개수로 바뀐다(modulesApplied).
    const count = (at: ShapeSize) => (part.axis === 'x' && at.modules !== undefined ? at.modules : part.count)
    part.parts.forEach((inner, j) => {
      const problem = solidProblem(inner, [i, j], sizes, (at, axis) => (axis === along ? at.size[axis] / count(at) : at.size[axis]))
      if (problem) problems.push(problem)
    })
  })
  for (const at of sizes) {
    const count = solidCount(at.modules !== undefined ? modulesApplied(parts, at.modules) : parts)
    if (count > FURNITURE_LIMITS.solids) {
      problems.push({ part: [], kind: 'too-many', at, message: `펼친 부품이 ${count}개라 한도(${FURNITURE_LIMITS.solids})를 넘습니다(크기 ${sizeText(at)})` })
      break
    }
  }
  return problems
}

export interface PartsPlan {
  /** 양식 제안 초안: 맞는 부품(parts)과 사진으로 짐작한 치수(size.*, estimated). createLibrarySuggestions로 묶는다 */
  readonly drafts: LibrarySuggestionDraft[]
  /** 응답을 옮긴 부품. 맞지 않아 버렸어도 화면이 무엇을 버렸는지 보이도록 둔다 */
  readonly parts: Part[]
  /** 맞지 않은 까닭. 있으면 drafts에 부품이 없다(기본 모양 유지) */
  readonly rejected: readonly PartsFitProblem[]
  /** 펼쳐 본 크기(짐작한 치수를 넣은 항목 기준). 너비 최소·최대를 화면에 보일 때 쓴다 */
  readonly sizes: readonly ShapeSize[]
  /** 짐작한 치수를 넣은 항목. 미리보기의 바탕이다 */
  readonly item: FurnitureItem
}

/**
 * 지금 항목과 응답으로 제안 초안을 만든다.
 * - 짐작한 치수(estimates)는 항목에 그 치수가 없고 옵션이 정하지도 않을 때만 { mm, estimated: true }로 낸다(FN-4의 '추정'). 사용자가 일부러 비운 치수에는 내지 않는다.
 * - 부품은 짐작한 치수까지 넣은 항목의 모든 크기에서 맞을 때만 낸다. 크기를 하나도 못 구하면(치수가 비어 짐작도 없음) 버린다.
 * 출처는 모두 'ai'이고 신뢰도는 응답의 confidence다.
 */
export function partsPlan(item: FurnitureItem, value: PartsResponse): PartsPlan {
  const confidence = value.confidence
  const drafts: LibrarySuggestionDraft[] = []
  let shaped = item
  // 옵션이 모든 조합에서 정하는 축은 기본 치수가 비어도 쓰이지 않으므로 짐작을 넣지 않는다.
  const byOptions = optionAxes(item)
  for (const axis of axes) {
    const mm = value.estimates[axis]
    if (mm === null || item.size[axis] !== undefined || byOptions.includes(axis) || item.provenance?.[`size.${axis}`]?.source === 'user') continue
    drafts.push({ field: `size.${axis}`, value: { mm, estimated: true }, source: 'ai', confidence })
    try {
      shaped = applyUpdate(shaped, { size: { [axis]: { mm, estimated: true } } }, { source: 'ai', confidence }).item
    } catch (error) {
      if (!(error instanceof FurnitureError)) throw error
    }
  }
  const parts = responseParts(value, item.sizing === 'module')
  const { sizes, truncated } = itemSizes(shaped)
  let rejected: PartsFitProblem[]
  const parsed = partsSchema.safeParse(parts)
  if (!parsed.success) {
    rejected = [{ part: [], kind: 'invalid', message: `부품 형식이 맞지 않습니다: ${parsed.error.issues[0]?.message ?? ''}` }]
  } else if (truncated) {
    // 본 조합 밖에 너비 최소·최대가 있을 수 있다. 맞는지 모르는 부품은 넣지 않는다.
    rejected = [{ part: [], kind: 'unchecked', message: `치수를 바꾸는 옵션의 조합이 ${COMBINATION_BUDGET.toLocaleString('ko-KR')}가지를 넘어 모든 크기에서 맞춰 볼 수 없습니다` }]
  } else if (sizes.length === 0) {
    const missing = axes.filter((a) => shaped.size[a] === undefined && !byOptions.includes(a)).map((a) => axisNames[a])
    rejected = [{
      part: [], kind: 'no-size',
      message: missing.length > 0 ? `${missing.join(', ')}가 없어 부품을 맞춰 볼 수 없습니다` : '놓을 수 있는 크기가 없어 부품을 맞춰 볼 수 없습니다',
    }]
  } else {
    rejected = checkPartsFit(parts, sizes)
  }
  if (rejected.length === 0) drafts.unshift({ field: 'parts', value: parts, source: 'ai', confidence })
  return { drafts, parts, rejected, sizes, item: shaped }
}

/** 크기들의 너비 최소·최대 */
export function widthBounds(sizes: readonly ShapeSize[]): { min: Size; max: Size } | null {
  if (sizes.length === 0) return null
  let min = sizes[0]!.size
  let max = min
  for (const { size } of sizes) {
    if (size.width < min.width) min = size
    if (size.width > max.width) max = size
  }
  return { min, max }
}
