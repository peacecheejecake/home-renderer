import { z } from 'zod'
import { memoPlaceSchema, memoSchema, memoTargetSchema, sameMemo, type Memo, type MemoPlace, type NewMemo } from './model.ts'
import { MemoError, type MemoPatch } from './store.ts'

/**
 * 저장 구현이 함께 쓰는 검사와 계산. 저장소는 읽고 이 함수의 결과를 쓰기만 하므로 구현마다 규칙이 달라지지 않는다.
 * 서버 구현(M3-12)도 이것을 쓴다.
 */

export function parseMemo(input: unknown): Memo {
  const parsed = memoSchema.safeParse(input)
  if (!parsed.success) throw new MemoError('INVALID', `메모 형식이 맞지 않습니다: ${z.prettifyError(parsed.error)}`)
  return parsed.data
}

export function buildMemo(input: NewMemo, now: number): Memo {
  // 정의되지 않은 필드를 걸러 내도록 아는 필드만 옮긴다.
  return parseMemo({
    id: input.id, homeId: input.homeId, target: input.target, place: input.place, text: input.text,
    done: false, author: input.author ?? null, origin: input.origin ?? null, createdAt: now, updatedAt: now,
  })
}

/** 저장된 것이 없으면 새 메모를, 같은 요청을 다시 보낸 것이면 저장된 메모를 돌려준다. write는 써야 하는지다. */
export function createResult(stored: Memo | undefined, input: NewMemo, now: number): { memo: Memo; write: boolean } {
  const memo = buildMemo(input, now)
  if (!stored) return { memo, write: true }
  // 다시 보낸 요청이 늦게 도착하면 그사이 고친 본문이나 위치와 다를 수 있다. 작성자 이름과 작성 당시 커밋도
  // 그사이 바뀔 수 있다. id는 쓰는 쪽이 무작위로 만들므로 같은 집, 같은 작성자의 같은 id면 같은 요청으로 본다.
  if (stored.homeId === memo.homeId && stored.author?.id === memo.author?.id) return { memo: stored, write: false }
  throw new MemoError('DUPLICATE', '같은 id의 다른 메모가 있습니다')
}

export function updateResult(
  stored: Memo | undefined, id: string, patch: MemoPatch, expect: { text?: string } | undefined, now: number,
): Memo {
  const memo = found(stored, id)
  if (expect?.text !== undefined && memo.text !== expect.text) {
    throw new MemoError('CONFLICT', '그사이 다른 곳에서 이 메모를 고쳤습니다', { current: memo })
  }
  const next: Memo = { ...memo }
  if (patch.text !== undefined) next.text = patch.text
  if (patch.target !== undefined) next.target = memoTargetSchema.parse(patch.target)
  if (patch.place !== undefined) next.place = patch.place
  if (patch.target !== undefined && patch.place === undefined) next.place = null
  if (sameMemo(next, memo)) return memo
  return parseMemo({ ...next, updatedAt: Math.max(now, memo.updatedAt) })
}

export function doneResult(stored: Memo | undefined, id: string, done: boolean, now: number): Memo {
  const memo = found(stored, id)
  if (memo.done === done) return memo
  return { ...memo, done, updatedAt: Math.max(now, memo.updatedAt) }
}

export function placeResult(stored: Memo | undefined, id: string, place: MemoPlace | null): Memo {
  const memo = found(stored, id)
  const parsed = place === null ? null : parsePlace(place)
  if (sameMemo({ ...memo, place: parsed }, memo)) return memo
  return { ...memo, place: parsed }
}

/** 가져온 메모 하나. 같은 것이 있으면 null(건너뜀) */
export function restoreResult(stored: Memo | undefined, input: Memo): Memo | null {
  const memo = parseMemo(input)
  if (!stored) return memo
  if (sameMemo(stored, memo)) return null
  throw new MemoError('DUPLICATE', `같은 id의 다른 메모가 있습니다: ${memo.id}`)
}

function parsePlace(place: MemoPlace): MemoPlace {
  const parsed = memoPlaceSchema.safeParse(place)
  if (!parsed.success) throw new MemoError('INVALID', `위치 형식이 맞지 않습니다: ${z.prettifyError(parsed.error)}`)
  return parsed.data
}

function found(memo: Memo | undefined, id: string): Memo {
  if (!memo) throw new MemoError('NOT_FOUND', `메모가 없습니다: ${id}`)
  return memo
}

/** 목록 순서: 만든 시각, 같으면 id */
export const byCreated = (a: Memo, b: Memo) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
