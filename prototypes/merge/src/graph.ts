import type { Commit, CommitPage, HistoryStore, Scene } from './sc.ts'

/**
 * 부모가 둘인 커밋을 담는 작은 이력 저장소. history의 저장소는 아직 병합 커밋을 만들지 못하므로(M5-3의 일)
 * 시제품은 HistoryStore의 읽기 메서드 모양만 따른다. listCommits는 첫 부모를 따라간다.
 */
export interface Graph extends Pick<HistoryStore, 'getCommit' | 'listCommits'> {
  commit(parents: string[], scene: Scene, message?: string): string
  scene(id: string): Scene
}

export function createGraph(): Graph {
  const commits = new Map<string, { commit: Commit; scene: Scene }>()
  let clock = 0
  return {
    commit(parents, scene, message = '커밋') {
      const id = `c${++clock}`
      const author = { userId: 'u', name: '사용자' }
      commits.set(id, {
        commit: { id, parents, author, coAuthors: [], message, createdAt: clock, kind: 'commit' },
        scene,
      })
      return id
    },
    scene: (id) => commits.get(id)!.scene,
    async getCommit(id) { return commits.get(id)?.commit },
    async listCommits(from, limit): Promise<CommitPage> {
      const page: Commit[] = []
      let id: string | undefined = from
      while (id !== undefined && page.length < limit) {
        const entry = commits.get(id)
        if (!entry) break
        page.push(entry.commit)
        id = entry.commit.parents[0]
      }
      return { commits: page, next: id !== undefined && commits.has(id) ? id : null }
    },
  }
}

/** from에서 부모를 모두 따라 닿는 커밋(자신 포함) */
async function ancestors(store: Pick<HistoryStore, 'getCommit'>, from: string): Promise<Map<string, Commit>> {
  const seen = new Map<string, Commit>()
  const todo = [from]
  while (todo.length) {
    const id = todo.pop()!
    if (seen.has(id)) continue
    const commit = await store.getCommit(id)
    if (!commit) continue
    seen.set(id, commit)
    todo.push(...commit.parents)
  }
  return seen
}

export interface MergeBaseResult {
  /** 가장 가까운 공통 조상 후보 전부. 둘 이상이면 엇갈린 병합이다. */
  candidates: string[]
  /** 쓸 조상. 후보 중 가장 최근(createdAt, 같으면 id) 하나. 공통 조상이 없으면 null */
  chosen: string | null
}

/**
 * 가장 가까운 공통 조상(계획 2.3). 공통 조상 중 다른 공통 조상의 조상이 아닌 것이 후보다.
 * 첫 부모와 두 번째 부모를 모두 따라간다.
 */
export async function mergeBase(store: Pick<HistoryStore, 'getCommit'>, a: string, b: string): Promise<MergeBaseResult> {
  const [x, y] = [await ancestors(store, a), await ancestors(store, b)]
  const common = [...x.values()].filter((c) => y.has(c.id))
  const shadowed = new Set<string>()
  for (const c of common) {
    for (const [id] of await ancestors(store, c.id)) if (id !== c.id) shadowed.add(id)
  }
  const candidates = common.filter((c) => !shadowed.has(c.id))
    .sort((p, q) => q.createdAt - p.createdAt || (p.id < q.id ? 1 : -1))
  return { candidates: candidates.map((c) => c.id), chosen: candidates[0]?.id ?? null }
}
