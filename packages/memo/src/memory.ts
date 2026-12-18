import type { Memo } from './model.ts'
import { byCreated, createResult, doneResult, placeResult, restoreResult, updateResult } from './ops.ts'
import type { MemoStore } from './store.ts'

export interface MemoStoreOptions {
  /** 시험에서 시각을 정할 때 쓴다. 기본은 Date.now */
  now?: () => number
}

/** 메모리에만 두는 저장소. 시험과 데모, 저장소를 쓸 수 없는 환경의 대안이다. */
export function createMemoryMemoStore(options: MemoStoreOptions = {}): MemoStore {
  const now = options.now ?? Date.now
  const memos = new Map<string, Memo>()
  const listeners = new Set<(ids: string[]) => void>()
  // 저장소마다 호출이 끝난 뒤에 알리도록 미룬다. 브라우저 구현과 같은 순서다.
  const notify = (ids: string[]) => queueMicrotask(() => listeners.forEach((l) => l(ids)))
  const save = (memo: Memo, changed: boolean) => {
    if (changed) {
      memos.set(memo.id, structuredClone(memo))
      notify([memo.id])
    }
    return structuredClone(memo)
  }

  return {
    async list(query) {
      const all = [...memos.values()].filter((m) => query?.homeId === undefined || m.homeId === query.homeId)
      return structuredClone(all.sort(byCreated))
    },
    async get(id) {
      const memo = memos.get(id)
      return memo && structuredClone(memo)
    },
    async create(input) {
      const { memo, write } = createResult(memos.get(input.id), input, now())
      return save(memo, write)
    },
    async update(id, patch, expect) {
      const old = memos.get(id)
      const memo = updateResult(old, id, patch, expect, now())
      return save(memo, memo !== old)
    },
    async setDone(id, done) {
      const old = memos.get(id)
      const memo = doneResult(old, id, done, now())
      return save(memo, memo !== old)
    },
    async setPlace(id, place) {
      const old = memos.get(id)
      const memo = placeResult(old, id, place)
      return save(memo, memo !== old)
    },
    async remove(id) {
      if (memos.delete(id)) notify([id])
    },
    async restore(input) {
      const added: Memo[] = []
      const seen = new Map<string, Memo>()
      for (const item of input) {
        const memo = restoreResult(memos.get(item.id) ?? seen.get(item.id), item)
        if (memo) {
          added.push(memo)
          seen.set(memo.id, memo)
        }
      }
      for (const memo of added) memos.set(memo.id, structuredClone(memo))
      if (added.length) notify(added.map((m) => m.id))
      return { skipped: [] }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
