import {
  COMMIT_KINDS, HISTORY_LIMITS, HistoryError, MAIN_BRANCH, branchNameProblem,
  type AppendInput, type AppendResult, type Author, type Branch, type Commit, type CommitKind, type CommitPage,
  type CreateBranchInput, type HistoryStore,
} from '@home-renderer/history/core'
import { createId } from '@home-renderer/scene-core'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../db/sqlite.ts'

/**
 * history의 HistoryStore를 공간 하나에 묶은 SQLite 구현(표는 0030-history, 병합 커밋은 0090-merge).
 * 브랜치 id('main')와 커밋 id는 공간마다 따로 보므로 공간마다 이 객체를 만든다(createHistoryStores).
 *
 * `tx`의 함수는 트랜잭션을 열지 않는다. 되돌리기는 작업본 교체(실시간 방의 reset)와 같은 트랜잭션에서
 * 커밋을 붙여야 하므로(M3-10 기준 4), 이미 열린 트랜잭션 안에서 그 함수들을 부른다.
 */
export interface SpaceHistoryStore extends HistoryStore {
  readonly spaceId: string
  /** 이미 열린 트랜잭션 안에서만 부른다. */
  readonly tx: {
    append(input: AppendInput): AppendResult
    /**
     * 되돌리기의 자동 커밋 브랜치를 만든다. 이름이 겹치면 뒤에 번호를 붙인다.
     * 그 되돌리기의 requestId에 묶어 두어, 다시 보낸 요청에도 같은 브랜치를 돌려준다(autoBranchOf).
     */
    createAutoBranch(input: Omit<CreateBranchInput, 'requestId'>, revertRequestId: string): Branch
    clearEditors(branchId: string): void
    /**
     * 브랜치의 이력 행과 실시간 방의 작업본(room_branches와 거기 딸린 요소·기록)을 함께 지운다.
     * 따로 지우다 멈추면 이력에 없는 브랜치의 작업본이 남아 계속 편집할 수 있게 된다.
     */
    deleteBranchAndWorkingCopy(branchId: string): void
  }
  /** 되돌리기(requestId)가 만든 자동 커밋 브랜치 id */
  autoBranchOf(revertRequestId: string): string | undefined
  /** 공간이 있고 휴지통에 들지 않았는지 */
  spaceActive(): boolean
  /** 트랜잭션 없이 바로 읽는다(방의 차례 안에서 쓴다). */
  branchNow(id: string): Branch | undefined
  /** 저장된 장면 원본. 없으면 undefined */
  sceneNow(commitId: string): unknown
  /** 지난 커밋 뒤 장면을 실제로 바꾼 사람(history_editors). 처음 바꾼 순서 */
  editorsNow(branchId: string): Author[]
  /** 이 공간의 모든 커밋이 가리키는 이미지 id(이미지 정리) */
  imageIds(): string[]
}

export interface HistoryStores {
  forSpace(spaceId: string): SpaceHistoryStore
}

export interface HistoryStoreOptions {
  now?: () => number
  createId?: () => string
}

interface BranchRow {
  branch_id: string; name: string; head: string | null; base: string | null
  created_at: number; created_by: string | null; created_by_agent: string | null
}
interface CommitRow {
  commit_id: string; parents: string; parent: string | null; author_id: string; author_agent: string | null
  co_authors: string; message: string; kind: string; source_commit: string | null; source_branch: string | null; created_at: number
}
/** 저장하는 작성자. 이름은 두지 않는다(탈퇴하면 지워져야 한다). */
interface StoredAuthor { userId: string; agent?: string }

const nameKey = (name: string) => name.trim().toLocaleLowerCase()
const stored = (author: Author): StoredAuthor => ({ userId: author.userId, ...(author.agent !== undefined && { agent: author.agent }) })

/**
 * 장면 JSON 안의 모든 imageId 문자열. 스키마 버전과 관계없이 빠짐없이 찾으려고 요소 종류를 보지 않고 훑는다.
 * scene-core의 sceneImages(필드 imageId, underlay·image 안의 imageId)보다 넓으므로 정리에서 빠지는 이미지가 없다.
 */
export function imageIdsIn(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) imageIdsIn(item, into)
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      if (key === 'imageId' && typeof child === 'string') into.add(child)
      else imageIdsIn(child, into)
    }
  }
  return into
}

export function createHistoryStores(db: DatabaseSync, options: HistoryStoreOptions = {}): HistoryStores {
  const now = options.now ?? Date.now
  const newId = options.createId ?? createId
  const q = {
    space: db.prepare('SELECT created_at FROM spaces WHERE id = ?'),
    branches: db.prepare(`SELECT branch_id, name, head, base, created_at, created_by, created_by_agent FROM history_branches
      WHERE space_id = ? ORDER BY created_at, branch_id`),
    branch: db.prepare(`SELECT branch_id, name, head, base, created_at, created_by, created_by_agent FROM history_branches
      WHERE space_id = ? AND branch_id = ?`),
    branchByKey: db.prepare('SELECT branch_id FROM history_branches WHERE space_id = ? AND name_key = ?'),
    insertBranch: db.prepare(`INSERT INTO history_branches (space_id, branch_id, name, name_key, head, base, created_at, created_by, created_by_agent)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    insertMain: db.prepare(`INSERT INTO history_branches (space_id, branch_id, name, name_key, head, base, created_at, created_by, created_by_agent)
      VALUES (?, '${MAIN_BRANCH}', '${MAIN_BRANCH}', '${MAIN_BRANCH}', NULL, NULL, ?, NULL, NULL) ON CONFLICT DO NOTHING`),
    setHead: db.prepare('UPDATE history_branches SET head = ? WHERE space_id = ? AND branch_id = ?'),
    deleteBranch: db.prepare('DELETE FROM history_branches WHERE space_id = ? AND branch_id = ?'),

    commit: db.prepare(`SELECT commit_id, parents, parent, author_id, author_agent, co_authors, message, kind, source_commit, source_branch, created_at
      FROM history_commits WHERE space_id = ? AND commit_id = ?`),
    exists: db.prepare('SELECT 1 AS x FROM history_commits WHERE space_id = ? AND commit_id = ?'),
    scene: db.prepare('SELECT scene FROM history_commits WHERE space_id = ? AND commit_id = ?'),
    insertCommit: db.prepare(`INSERT INTO history_commits (space_id, commit_id, parents, parent, merge_parent, author_id, author_agent,
      co_authors, message, kind, source_commit, source_branch, created_at, scene) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    // 가장 가까운 공통 조상(계획 2.3). 두 커밋의 조상(첫 부모와 병합한 부모를 모두 따라)의 교집합에서, 다른 공통 조상의
    // 조상인 것을 뺀다. 공통 조상의 조상은 모두 공통 조상이므로 공통 조상의 부모에서 한 번만 걸으면 된다.
    mergeBases: db.prepare(`WITH RECURSIVE
      xa(id) AS (
        SELECT :a
        UNION SELECT c.parent FROM history_commits c JOIN xa ON c.space_id = :space AND c.commit_id = xa.id WHERE c.parent IS NOT NULL
        UNION SELECT c.merge_parent FROM history_commits c JOIN xa ON c.space_id = :space AND c.commit_id = xa.id WHERE c.merge_parent IS NOT NULL
      ),
      xb(id) AS (
        SELECT :b
        UNION SELECT c.parent FROM history_commits c JOIN xb ON c.space_id = :space AND c.commit_id = xb.id WHERE c.parent IS NOT NULL
        UNION SELECT c.merge_parent FROM history_commits c JOIN xb ON c.space_id = :space AND c.commit_id = xb.id WHERE c.merge_parent IS NOT NULL
      ),
      common(id) AS (SELECT id FROM xa INTERSECT SELECT id FROM xb),
      shadow(id) AS (
        SELECT c.parent FROM history_commits c JOIN common ON c.space_id = :space AND c.commit_id = common.id WHERE c.parent IS NOT NULL
        UNION SELECT c.merge_parent FROM history_commits c JOIN common ON c.space_id = :space AND c.commit_id = common.id WHERE c.merge_parent IS NOT NULL
        UNION SELECT c.parent FROM history_commits c JOIN shadow ON c.space_id = :space AND c.commit_id = shadow.id WHERE c.parent IS NOT NULL
        UNION SELECT c.merge_parent FROM history_commits c JOIN shadow ON c.space_id = :space AND c.commit_id = shadow.id WHERE c.merge_parent IS NOT NULL
      )
      SELECT c.commit_id AS id FROM common JOIN history_commits c ON c.space_id = :space AND c.commit_id = common.id
      WHERE common.id NOT IN (SELECT id FROM shadow)
      ORDER BY c.created_at DESC, c.commit_id DESC`),
    insertImage: db.prepare('INSERT INTO history_commit_images (space_id, image_id, commit_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'),
    images: db.prepare('SELECT DISTINCT image_id FROM history_commit_images WHERE space_id = ?'),

    request: db.prepare('SELECT type, result FROM history_requests WHERE space_id = ? AND request_id = ?'),
    insertRequest: db.prepare('INSERT INTO history_requests (space_id, request_id, type, result, created_at) VALUES (?, ?, ?, ?, ?)'),

    editors: db.prepare('SELECT user_id, agent FROM history_editors WHERE space_id = ? AND branch_id = ? ORDER BY first_at, rowid'),
    clearEditors: db.prepare('DELETE FROM history_editors WHERE space_id = ? AND branch_id = ?'),
    dropWorkingCopy: db.prepare('DELETE FROM room_branches WHERE space_id = ? AND branch_id = ?'),
    active: db.prepare('SELECT 1 AS x FROM spaces s WHERE s.id = ? AND NOT EXISTS (SELECT 1 FROM space_trash t WHERE t.space_id = s.id)'),

    user: db.prepare('SELECT name, deleted_at FROM users WHERE id = ?'),
  }

  /** 이름은 지금 users에서 읽는다. 탈퇴했거나 모르는 사용자는 null("탈퇴한 사용자")이다. */
  function nameOf(userId: string, cache: Map<string, string | null>): string | null {
    if (cache.has(userId)) return cache.get(userId)!
    const row = q.user.get(userId) as { name: string | null; deleted_at: number | null } | undefined
    const name = row && row.deleted_at === null ? row.name : null
    cache.set(userId, name)
    return name
  }
  const named = (a: StoredAuthor, cache: Map<string, string | null>): Author =>
    ({ userId: a.userId, name: nameOf(a.userId, cache), ...(a.agent !== undefined && { agent: a.agent }) })

  function forSpace(spaceId: string): SpaceHistoryStore {
    const toBranch = (row: BranchRow, cache = new Map<string, string | null>()): Branch => ({
      id: row.branch_id, name: row.name, head: row.head, base: row.base, createdAt: row.created_at,
      createdBy: row.created_by === null ? null
        : named({ userId: row.created_by, ...(row.created_by_agent !== null && { agent: row.created_by_agent }) }, cache),
    })
    const toCommit = (row: CommitRow, cache = new Map<string, string | null>()): Commit => ({
      id: row.commit_id,
      parents: JSON.parse(row.parents) as string[],
      author: named({ userId: row.author_id, ...(row.author_agent !== null && { agent: row.author_agent }) }, cache),
      coAuthors: (JSON.parse(row.co_authors) as StoredAuthor[]).map((a) => named(a, cache)),
      message: row.message,
      createdAt: row.created_at,
      kind: row.kind as CommitKind,
      ...(row.source_commit !== null && { source: { commitId: row.source_commit, branchId: row.source_branch ?? '' } }),
    })

    /** main은 처음 쓸 때 행을 만든다. 그 전에는 공간을 만든 시각의 커밋 없는 main으로 보인다. */
    function virtualMain(): Branch | undefined {
      const space = q.space.get(spaceId) as { created_at: number } | undefined
      if (!space) return undefined
      return { id: MAIN_BRANCH, name: MAIN_BRANCH, head: null, base: null, createdAt: space.created_at, createdBy: null }
    }
    function ensureMain() {
      const space = q.space.get(spaceId) as { created_at: number } | undefined
      if (!space) throw new HistoryError('NOT_FOUND', '공간이 없습니다')
      q.insertMain.run(spaceId, space.created_at)
    }
    function branchNow(id: string): Branch | undefined {
      const row = q.branch.get(spaceId, id) as BranchRow | undefined
      if (row) return toBranch(row)
      return id === MAIN_BRANCH ? virtualMain() : undefined
    }
    function listBranchesNow(): Branch[] {
      const cache = new Map<string, string | null>()
      const rows = (q.branches.all(spaceId) as unknown as BranchRow[]).map((row) => toBranch(row, cache))
      if (!rows.some((b) => b.id === MAIN_BRANCH)) {
        const main = virtualMain()
        if (main) rows.unshift(main)
      }
      // main을 늘 맨 앞에 둔다.
      return [...rows.filter((b) => b.id === MAIN_BRANCH), ...rows.filter((b) => b.id !== MAIN_BRANCH)]
    }
    function freshId(): string {
      let id = newId()
      while (q.exists.get(spaceId, id) || q.branch.get(spaceId, id) || id === MAIN_BRANCH) id = newId()
      return id
    }
    /** 결과에 사람 이름을 지금 값으로 채운다(저장한 결과에는 이름이 없다). */
    function withNames(result: AppendResult): AppendResult {
      const cache = new Map<string, string | null>()
      const fix = (a: Author) => named(stored(a), cache)
      return {
        branch: { ...result.branch, createdBy: result.branch.createdBy && fix(result.branch.createdBy) },
        commits: result.commits.map((c) => ({ ...c, author: fix(c.author), coAuthors: c.coAuthors.map(fix) })),
      }
    }
    function recallNow(requestId: string): { type: string; result: unknown } | undefined {
      const row = q.request.get(spaceId, requestId) as { type: string; result: string } | undefined
      return row && { type: row.type, result: JSON.parse(row.result) }
    }

    function appendTx(input: AppendInput): AppendResult {
      const earlier = recallNow(input.requestId)
      if (earlier) {
        if (earlier.type !== 'append') throw new HistoryError('INVALID', '이미 다른 요청에 쓴 requestId입니다')
        return withNames(earlier.result as AppendResult)
      }
      ensureMain()
      const branch = q.branch.get(spaceId, input.branchId) as BranchRow | undefined
      if (!branch) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
      if (branch.head !== input.expectedHead) throw new HistoryError('CONFLICT', '그사이 다른 커밋이 생겼습니다')
      if (input.commits.length === 0) throw new HistoryError('INVALID', '커밋할 내용이 없습니다')
      input.commits.forEach((item, i) => {
        if (!COMMIT_KINDS.includes(item.kind)) throw new HistoryError('INVALID', `모르는 커밋 종류입니다: ${item.kind}`)
        if (typeof item.message !== 'string' || !item.message.trim()) throw new HistoryError('INVALID', '메시지가 비었습니다')
        if ([...item.message].length > HISTORY_LIMITS.message) throw new HistoryError('INVALID', '메시지가 너무 깁니다')
        if (!item.author?.userId) throw new HistoryError('INVALID', '작성자가 없습니다')
        if (item.source && !q.exists.get(spaceId, item.source.commitId)) throw new HistoryError('INVALID', '가져온 커밋이 없습니다')
        if ((item.kind === 'merge') !== (item.mergeParent !== undefined)) throw new HistoryError('INVALID', '병합 커밋에만 병합한 커밋이 있습니다')
        if (item.mergeParent !== undefined) {
          if (typeof item.mergeParent !== 'string' || !q.exists.get(spaceId, item.mergeParent)) throw new HistoryError('INVALID', '병합한 커밋이 없습니다')
          if (i === 0 && branch.head === null) throw new HistoryError('INVALID', '첫 커밋은 병합 커밋이 될 수 없습니다')
          if (i === 0 && item.mergeParent === branch.head) throw new HistoryError('INVALID', '자기 자신을 병합할 수 없습니다')
        }
      })
      // 검사를 모두 마친 뒤에 쓴다. 쓰다가 던지면 부르는 쪽의 트랜잭션이 모두 되돌린다.
      const created: Commit[] = []
      let parent = branch.head
      const time = now()
      for (const item of input.commits) {
        const id = freshId()
        const mergeParent = item.mergeParent ?? null
        const parents = parent === null ? [] : mergeParent === null ? [parent] : [parent, mergeParent]
        const coAuthors = item.coAuthors.map(stored)
        const sceneJson = JSON.stringify(item.scene)
        q.insertCommit.run(spaceId, id, JSON.stringify(parents), parent, mergeParent, item.author.userId, item.author.agent ?? null,
          JSON.stringify(coAuthors), item.message, item.kind, item.source?.commitId ?? null, item.source?.branchId ?? null, time, sceneJson)
        for (const imageId of imageIdsIn(JSON.parse(sceneJson))) q.insertImage.run(spaceId, imageId, id)
        created.push({
          id, parents, author: { ...stored(item.author), name: null }, coAuthors: coAuthors.map((a) => ({ ...a, name: null })),
          message: item.message, createdAt: time, kind: item.kind,
          ...(item.source && { source: { commitId: item.source.commitId, branchId: item.source.branchId } }),
        })
        parent = id
      }
      q.setHead.run(parent, spaceId, input.branchId)
      const result: AppendResult = { branch: { ...toBranch(branch), head: parent }, commits: created }
      const bare: AppendResult = {
        branch: { ...result.branch, createdBy: result.branch.createdBy && { ...stored(result.branch.createdBy), name: null } },
        commits: created,
      }
      q.insertRequest.run(spaceId, input.requestId, 'append', JSON.stringify(bare), time)
      return withNames(bare)
    }

    function createBranchTx(input: Omit<CreateBranchInput, 'requestId'>, unique: boolean): Branch {
      ensureMain()
      const problem = branchNameProblem(input.name)
      if (problem) throw new HistoryError('INVALID', problem)
      if (!q.exists.get(spaceId, input.from)) throw new HistoryError('NOT_FOUND', '커밋이 없습니다')
      let name = input.name.trim()
      if (q.branchByKey.get(spaceId, nameKey(name))) {
        if (!unique) throw new HistoryError('DUPLICATE', '같은 이름의 브랜치가 있습니다')
        const base = [...name].slice(0, HISTORY_LIMITS.branchName - 4).join('')
        for (let i = 2; q.branchByKey.get(spaceId, nameKey(name)); i++) name = `${base} ${i}`
      }
      const id = freshId()
      const time = now()
      q.insertBranch.run(spaceId, id, name, nameKey(name), input.from, input.from, time, input.createdBy.userId, input.createdBy.agent ?? null)
      return branchNow(id)!
    }

    const self: SpaceHistoryStore = {
      spaceId,
      tx: {
        append: appendTx,
        createAutoBranch(input, revertRequestId) {
          const branch = createBranchTx(input, true)
          // 클라이언트의 requestId에는 '#'이 들어갈 수 없어 겹치지 않는다(routes.ts).
          q.insertRequest.run(spaceId, `${revertRequestId}#auto`, 'branch', JSON.stringify({ branchId: branch.id }), now())
          return branch
        },
        clearEditors: (branchId) => { q.clearEditors.run(spaceId, branchId) },
        deleteBranchAndWorkingCopy(branchId) {
          if (branchId === MAIN_BRANCH) throw new HistoryError('INVALID', 'main은 지울 수 없습니다')
          if (q.deleteBranch.run(spaceId, branchId).changes === 0) throw new HistoryError('NOT_FOUND', '브랜치가 없습니다')
          q.clearEditors.run(spaceId, branchId)
          q.dropWorkingCopy.run(spaceId, branchId)
        },
      },
      autoBranchOf(revertRequestId) {
        const earlier = recallNow(`${revertRequestId}#auto`)
        return earlier?.type === 'branch' ? (earlier.result as { branchId: string }).branchId : undefined
      },
      spaceActive: () => q.active.get(spaceId) !== undefined,
      branchNow,
      sceneNow(commitId) {
        const row = q.scene.get(spaceId, commitId) as { scene: string } | undefined
        return row ? JSON.parse(row.scene) : undefined
      },
      editorsNow(branchId) {
        const cache = new Map<string, string | null>()
        return (q.editors.all(spaceId, branchId) as { user_id: string; agent: string }[])
          .map((r) => named({ userId: r.user_id, ...(r.agent !== '' && { agent: r.agent }) }, cache))
      },
      imageIds() {
        return (q.images.all(spaceId) as { image_id: string }[]).map((r) => r.image_id)
      },

      async listBranches() {
        return listBranchesNow()
      },
      async getBranch(id) {
        return branchNow(id)
      },
      async createBranch(input) {
        return transaction(db, () => {
          const earlier = recallNow(input.requestId)
          if (earlier) {
            if (earlier.type !== 'branch') throw new HistoryError('INVALID', '이미 다른 요청에 쓴 requestId입니다')
            const id = (earlier.result as { branchId: string }).branchId
            const branch = branchNow(id)
            // 그사이 지운 브랜치면 처음 결과를 다시 줄 수 없다.
            if (!branch) throw new HistoryError('NOT_FOUND', '브랜치가 지워졌습니다')
            return branch
          }
          const branch = createBranchTx(input, false)
          q.insertRequest.run(spaceId, input.requestId, 'branch', JSON.stringify({ branchId: branch.id }), now())
          return branch
        })
      },
      async deleteBranch(id) {
        // 작업본도 함께 지운다. 이력에 없는 브랜치의 작업본이 남으면 열린 방이 계속 편집을 받는다.
        transaction(db, () => self.tx.deleteBranchAndWorkingCopy(id))
      },
      async getCommit(id) {
        const row = q.commit.get(spaceId, id) as CommitRow | undefined
        return row && toCommit(row)
      },
      async listCommits(from, limit) {
        const size = Math.min(HISTORY_LIMITS.page, Math.max(1, Math.floor(limit) || 1))
        const cache = new Map<string, string | null>()
        const commits: Commit[] = []
        let id: string | null = from
        while (id !== null && commits.length < size) {
          const row = q.commit.get(spaceId, id) as CommitRow | undefined
          if (!row) break
          commits.push(toCommit(row, cache))
          id = row.parent
        }
        const next = id !== null && q.exists.get(spaceId, id) && commits.length > 0 ? id : null
        return { commits, next } satisfies CommitPage
      },
      async readScene(commitId) {
        const scene = self.sceneNow(commitId)
        if (scene === undefined) throw new HistoryError('NOT_FOUND', '커밋이 없습니다')
        return scene
      },
      async append(input) {
        return transaction(db, () => appendTx(input))
      },
      async recall(requestId) {
        const earlier = recallNow(requestId)
        return earlier?.type === 'append' ? withNames(earlier.result as AppendResult) : undefined
      },
      async mergeBases(a, b) {
        if (!q.exists.get(spaceId, a) || !q.exists.get(spaceId, b)) throw new HistoryError('NOT_FOUND', '커밋이 없습니다')
        return (q.mergeBases.all({ space: spaceId, a, b }) as { id: string }[]).map((r) => r.id)
      },
    }
    return self
  }

  return { forSpace }
}
