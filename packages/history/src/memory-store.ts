import { createId } from '@home-renderer/scene-core'
import { findMergeBases } from './merge-history.ts'
import {
  COMMIT_KINDS, HISTORY_LIMITS, HistoryError, MAIN_BRANCH, branchNameProblem, type AppendInput, type AppendResult,
  type Branch, type Commit, type CommitPage, type CreateBranchInput, type HistoryStore,
} from './model.ts'

export interface MemoryHistoryStoreOptions {
  /** 커밋과 브랜치의 시각. 시험에서 바꾼다 */
  now?: () => number
  /** 커밋과 브랜치의 id */
  createId?: () => string
}

type Request = { type: 'append'; result: AppendResult } | { type: 'branch'; branch: Branch }

/**
 * 메모리에 두는 이력 저장소. 이 기기에만 두는 집에는 이력이 없으므로(M3 결정) 시험, 데모, 서버 구현의 기준으로 쓴다.
 * 모든 메서드가 await 없이 한 번에 끝나므로 서로 끼어들지 않는다.
 */
export function createMemoryHistoryStore(options: MemoryHistoryStoreOptions = {}): HistoryStore {
  const now = options.now ?? Date.now
  const newId = options.createId ?? createId
  const branches = new Map<string, Branch>([[MAIN_BRANCH, {
    id: MAIN_BRANCH, name: MAIN_BRANCH, head: null, base: null, createdAt: now(), createdBy: null,
  }]])
  const commits = new Map<string, { commit: Commit; scene: unknown }>()
  const requests = new Map<string, Request>()

  // 밖으로 내보낸 값을 고쳐도 저장된 것이 바뀌지 않도록 늘 사본을 준다.
  const copy = structuredClone

  function freshId(): string {
    let id = newId()
    while (commits.has(id) || branches.has(id)) id = newId()
    return id
  }

  return {
    async listBranches() {
      return copy([...branches.values()])
    },

    async getBranch(id) {
      const branch = branches.get(id)
      return branch && copy(branch)
    },

    async createBranch(input: CreateBranchInput) {
      const earlier = requests.get(input.requestId)
      if (earlier) {
        if (earlier.type !== 'branch') throw new HistoryError('INVALID', '이미 다른 요청에 쓴 requestId입니다')
        return copy(earlier.branch)
      }
      const problem = branchNameProblem(input.name)
      if (problem) throw new HistoryError('INVALID', problem)
      const duplicate = branchNameProblem(input.name, [...branches.values()])
      if (duplicate) throw new HistoryError('DUPLICATE', duplicate)
      if (!commits.has(input.from)) throw new HistoryError('NOT_FOUND', '커밋이 없습니다')
      const branch: Branch = {
        id: freshId(), name: input.name.trim(), head: input.from, base: input.from,
        createdAt: now(), createdBy: copy(input.createdBy),
      }
      branches.set(branch.id, branch)
      requests.set(input.requestId, { type: 'branch', branch })
      return copy(branch)
    },

    async deleteBranch(id) {
      if (id === MAIN_BRANCH) throw new HistoryError('INVALID', 'main은 지울 수 없습니다')
      if (!branches.delete(id)) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
    },

    async getCommit(id) {
      const entry = commits.get(id)
      return entry && copy(entry.commit)
    },

    async listCommits(from, limit) {
      const size = Math.min(HISTORY_LIMITS.page, Math.max(1, Math.floor(limit) || 1))
      const page: Commit[] = []
      let id: string | undefined = from
      while (id !== undefined && page.length < size) {
        const entry = commits.get(id)
        if (!entry) break
        page.push(entry.commit)
        id = entry.commit.parents[0]
      }
      const next = id !== undefined && commits.has(id) ? id : null
      return copy({ commits: page, next } satisfies CommitPage)
    },

    async readScene(commitId) {
      const entry = commits.get(commitId)
      if (!entry) throw new HistoryError('NOT_FOUND', '커밋이 없습니다')
      return copy(entry.scene)
    },

    async append(input: AppendInput) {
      const earlier = requests.get(input.requestId)
      if (earlier) {
        if (earlier.type !== 'append') throw new HistoryError('INVALID', '이미 다른 요청에 쓴 requestId입니다')
        return copy(earlier.result)
      }
      const branch = branches.get(input.branchId)
      if (!branch) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
      if (branch.head !== input.expectedHead) throw new HistoryError('CONFLICT', '그사이 다른 커밋이 생겼습니다')
      if (input.commits.length === 0) throw new HistoryError('INVALID', '커밋할 내용이 없습니다')
      input.commits.forEach((item, i) => {
        if (!COMMIT_KINDS.includes(item.kind)) throw new HistoryError('INVALID', `모르는 커밋 종류입니다: ${item.kind}`)
        if (!item.message.trim()) throw new HistoryError('INVALID', '메시지가 비었습니다')
        if ([...item.message].length > HISTORY_LIMITS.message) throw new HistoryError('INVALID', '메시지가 너무 깁니다')
        if (item.source && !commits.has(item.source.commitId)) throw new HistoryError('INVALID', '가져온 커밋이 없습니다')
        if ((item.kind === 'merge') !== (item.mergeParent !== undefined)) throw new HistoryError('INVALID', '병합 커밋에만 병합한 커밋이 있습니다')
        if (item.mergeParent !== undefined) {
          if (!commits.has(item.mergeParent)) throw new HistoryError('INVALID', '병합한 커밋이 없습니다')
          if (i === 0 && branch.head === null) throw new HistoryError('INVALID', '첫 커밋은 병합 커밋이 될 수 없습니다')
          if (i === 0 && item.mergeParent === branch.head) throw new HistoryError('INVALID', '자기 자신을 병합할 수 없습니다')
        }
      })

      // 검사를 모두 마친 뒤에 쓰므로 중간에 실패해 절반만 남는 일이 없다.
      const created: Commit[] = []
      let parent = branch.head
      const time = now()
      for (const item of input.commits) {
        const commit: Commit = {
          id: freshId(),
          parents: parent === null ? [] : item.mergeParent !== undefined ? [parent, item.mergeParent] : [parent],
          author: copy(item.author),
          coAuthors: copy(item.coAuthors),
          message: item.message,
          createdAt: time,
          kind: item.kind,
          ...(item.source && { source: copy(item.source) }),
        }
        commits.set(commit.id, { commit, scene: copy(item.scene) })
        created.push(commit)
        parent = commit.id
      }
      branch.head = parent
      const result: AppendResult = { branch: copy(branch), commits: created }
      requests.set(input.requestId, { type: 'append', result: copy(result) })
      return copy(result)
    },

    async recall(requestId) {
      const earlier = requests.get(requestId)
      return earlier?.type === 'append' ? copy(earlier.result) : undefined
    },

    async mergeBases(a, b) {
      return findMergeBases({ getCommit: async (id) => commits.get(id)?.commit }, a, b)
    },
  }
}
