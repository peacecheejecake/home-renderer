import { createId, type Point } from '@home-renderer/scene-core'
import { z } from 'zod'

/**
 * 메모는 장면 밖의 자료다. 장면, 커밋, 장면의 실행 취소에 들어가지 않는다(요구사항 4.8의 확정 사항).
 * 장면의 요소는 id로만 가리키므로, 대상이 지워지거나 다른 브랜치에 없어도 메모는 남는다.
 */

export const MEMO_LIMITS = {
  /** 본문의 글자 수(UTF-16 단위) */
  text: 4000,
  /** id, 이름 같은 짧은 글의 글자 수 */
  name: 200,
  /** 위치에 적는 방의 수. 벽 하나가 닿는 방은 보통 둘이다. */
  rooms: 20,
}

const LIMIT = 10_000_000
const id = z.string().min(1).max(MEMO_LIMITS.name).refine((s) => s !== '__proto__', '쓸 수 없는 id입니다')
const name = z.string().max(MEMO_LIMITS.name)
const mm = z.int().min(-LIMIT).max(LIMIT).overwrite((n) => n + 0)
const point = z.strictObject({ x: mm, y: mm })
const time = z.int().nonnegative()

/**
 * 메모를 붙이는 대상. 가구와 빈 공간은 모두 배치(`placement`)다. 가구 교체는 배치 id를 유지하므로 메모가 따라간다.
 * 좌표는 층과 평면 좌표(mm)로 정한다. 집 전체는 대상이 없는 메모다.
 */
export const memoTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('home') }),
  z.strictObject({ kind: z.literal('placement'), id }),
  z.strictObject({ kind: z.literal('room'), id }),
  z.strictObject({ kind: z.literal('wall'), id }),
  z.strictObject({ kind: z.literal('point'), levelId: id, point }),
])

/**
 * 마지막으로 알던 대상의 위치. 대상이 없어졌을 때 이동할 곳이고, 열지 않은 집의 메모를 방으로 거를 때 쓴다.
 * 장면에서 계산한 값을 적어 두는 것이라 장면과 어긋날 수 있다. 장면이 열려 있으면 그때 계산한 값을 쓴다.
 */
export const memoPlaceSchema = z.strictObject({
  levelId: id,
  /** 이동할 평면 좌표. 배치는 바닥면 중심, 방은 기준점, 벽은 중심선의 가운데 */
  point,
  /** 이 위치가 속한 방. 규칙은 `MemoResolver`의 설명에 있다. */
  rooms: z.array(z.strictObject({ id, name })).max(MEMO_LIMITS.rooms),
  /** 목록에 보일 대상 이름. 예: 가구 이름, 방 이름 */
  label: name,
  /** 배치가 빈 공간이면 true. 대상 종류로 거를 때 가구와 나눈다. */
  void: z.boolean().optional(),
})

export const memoAuthorSchema = z.strictObject({ id, name })

export const memoSchema = z.strictObject({
  id,
  /** 메모가 속한 집. 집의 id가 무엇인지는 메모 모듈이 알지 않는다. */
  homeId: id,
  target: memoTargetSchema,
  /** 집 전체 메모이거나 아직 위치를 모르면 null */
  place: memoPlaceSchema.nullable(),
  text: z.string().max(MEMO_LIMITS.text).refine((s) => s.trim() !== '', '내용이 비었습니다'),
  done: z.boolean(),
  /** 이 기기에만 있는 집에는 작성자가 없다. 서버가 기록한다(M3-12). */
  author: memoAuthorSchema.nullable(),
  /** 작성 당시의 브랜치와 커밋. 이 기기에만 있는 집에는 없다. */
  origin: z.strictObject({ branchId: id, commitId: id.nullable() }).nullable(),
  createdAt: time,
  /** 마지막으로 내용, 대상, 완료 여부를 바꾼 시각. 위치를 다시 적은 것은 넣지 않는다. */
  updatedAt: time,
})

export type MemoTarget = z.infer<typeof memoTargetSchema>
export type MemoTargetKind = MemoTarget['kind']
export type MemoPlace = z.infer<typeof memoPlaceSchema>
export type MemoAuthor = z.infer<typeof memoAuthorSchema>
export type Memo = z.infer<typeof memoSchema>

/** 새 메모. id는 쓰는 쪽에서 만든다. 끊긴 뒤 다시 보내도 한 번만 저장하기 위해서다. */
export interface NewMemo {
  id: string
  homeId: string
  target: MemoTarget
  place: MemoPlace | null
  text: string
  author?: MemoAuthor | null
  origin?: Memo['origin']
}

/** 메모 id. 장면 요소와 같은 방식으로 만든다. */
export const newMemoId = (): string => createId()

/** 같은 대상인지. 좌표는 값으로 비교한다. */
export function sameTarget(a: MemoTarget, b: MemoTarget): boolean {
  if (a.kind === 'home' || b.kind === 'home') return a.kind === b.kind
  if (a.kind === 'point' || b.kind === 'point') {
    return a.kind === 'point' && b.kind === 'point' && a.levelId === b.levelId && samePoint(a.point, b.point)
  }
  return a.kind === b.kind && a.id === b.id
}

const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y

/** 두 값의 내용이 같은지. 키 순서와 undefined 필드는 보지 않는다. */
export function sameMemo(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => [k, canonical(v)]),
    )
  }
  return value
}
