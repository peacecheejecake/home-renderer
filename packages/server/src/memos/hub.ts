/**
 * 메모가 바뀌었음을 같은 프로세스 안에 알리는 곳. 서버 저장소가 쓴 뒤 알리고, 실시간 경로와 서버 쪽 구독(M3-16)이 받는다.
 * 내용은 보내지 않고 바뀐 메모의 id만 보낸다. 받는 쪽은 자기 권한으로 다시 읽는다.
 */
export type MemoChangeListener = (spaceId: string, ids: readonly string[]) => void

export class MemoHub {
  readonly #all = new Set<MemoChangeListener>()
  readonly #bySpace = new Map<string, Set<MemoChangeListener>>()

  /** 모든 공간의 변경 */
  listen(listener: MemoChangeListener): () => void {
    const entry: MemoChangeListener = (spaceId, ids) => listener(spaceId, ids)
    this.#all.add(entry)
    return () => this.#all.delete(entry)
  }

  /** 공간 하나의 변경 */
  listenSpace(spaceId: string, listener: (ids: readonly string[]) => void): () => void {
    let set = this.#bySpace.get(spaceId)
    if (!set) this.#bySpace.set(spaceId, (set = new Set()))
    const entry: MemoChangeListener = (_spaceId, ids) => listener(ids)
    set.add(entry)
    return () => {
      set.delete(entry)
      if (set.size === 0 && this.#bySpace.get(spaceId) === set) this.#bySpace.delete(spaceId)
    }
  }

  publish(spaceId: string, ids: readonly string[]): void {
    if (ids.length === 0) return
    const frozen = Object.freeze([...ids])
    // 받는 쪽의 오류가 쓰기 결과나 다른 받는 쪽에 번지지 않게 한다.
    for (const listener of [...this.#all, ...(this.#bySpace.get(spaceId) ?? [])]) {
      try {
        listener(spaceId, frozen)
      } catch {
        // 알림은 최선을 다할 뿐이다. 받지 못한 쪽은 다시 연결할 때 전부 다시 읽는다.
      }
    }
  }
}
