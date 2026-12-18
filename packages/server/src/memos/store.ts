import {
  buildMemo, byCreated, createResult, doneResult, MEMO_BACKUP_LIMIT, MemoError, parseMemo, placeResult, restoreResult,
  updateResult, type Memo, type MemoPatch, type MemoPlace, type MemoStore, type NewMemo,
} from '@home-renderer/memo/core'
import { allows, weakerRole, type Action, type Role } from '@home-renderer/sharing'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { resolveRole, type Principal } from '../access.ts'
import { transaction } from '../db/sqlite.ts'
import type { ServerStore } from '../store.ts'
import { roomBranches, type MemoBranches } from './branches.ts'
import type { MemoHub } from './hub.ts'

/**
 * 메모를 읽는 데 필요한 동작. 읽기 권한자와 읽기 링크에는 메모를 기본으로 보이지 않으므로(계획 2.5)
 * 읽기도 쓰기 권한(writeMemo)으로 판정한다. 읽기 권한자에게 보이게 하는 선택은 M3-11이 정한다.
 */
export const MEMO_READ_ACTION: Action = 'writeMemo'
/** 탈퇴한 작성자의 이름(displayNames가 null을 준 경우) */
export const DELETED_AUTHOR_NAME = '탈퇴한 사용자'
/** 로그인 제공자가 이름을 주지 않은 작성자 */
export const UNNAMED_AUTHOR_NAME = '이름 없는 사용자'
/** 공간 하나의 메모 수 한도. 백업 한도와 같아 서버 집의 메모를 언제나 백업으로 내보낼 수 있다. */
export const MEMO_SPACE_LIMIT = MEMO_BACKUP_LIMIT

/**
 * 권한 때문에 거절한 경우. code는 메모 모듈의 FORBIDDEN이고, reason으로 까닭을 나눈다.
 * - NOT_AUTHOR: 남의 메모의 본문·대상을 고치거나, 작성자도 소유자도 아니면서 지우려 했다(M3-12 기준 4)
 * - ROLE: 그 공간에서 메모를 쓸 역할이 아니다(읽기 권한자)
 */
export class MemoAccessError extends MemoError {
  readonly reason: 'NOT_AUTHOR' | 'ROLE'
  constructor(reason: 'NOT_AUTHOR' | 'ROLE', message: string) {
    super('FORBIDDEN', message)
    this.name = 'MemoAccessError'
    this.reason = reason
  }
}

/** createServerMemoStore가 돌려주는 저장소. 메모를 볼 수 있는 공간 목록을 더 준다(앱의 실시간 구독). */
export type ServerMemoStore = MemoStore & { spaces(): Promise<string[]> }

export interface ServerMemoStoreOptions {
  /** SqliteStore.db. 계정 표와 같은 DB */
  db: DatabaseSync
  /** 역할과 작성자 이름을 묻는 곳 */
  accounts: ServerStore
  /** 부르는 사람. 작성자는 늘 이 사람이며 보낸 값은 쓰지 않는다. 에이전트 토큰(M3-16)은 scope를 붙여 넘긴다. */
  principal: Principal
  hub: MemoHub
  /** 기본은 실시간 방의 작업본만 보는 roomBranches. M3-10이 커밋을 아는 구현으로 바꾼다. */
  branches?: MemoBranches
  /**
   * 부르는 사람이 그 공간에서 보고 있는 브랜치. 작성 당시 브랜치이자 위치를 계산한 브랜치가 된다. 기본 main.
   * 브랜치는 보내는 쪽만 알 수 있어 받지만, 작성자와 커밋은 서버가 정한다.
   */
  branchOf?: (spaceId: string) => string
  /**
   * id만 받는 호출에서 메모가 속한 집. 메모 id는 집마다 따로라(열쇠가 공간과 id) 부르는 사람이 볼 수 있는 두 집에
   * 같은 id가 있을 수 있다. 그때는 이것으로 고르고, 모르면 INVALID로 거절한다.
   */
  spaceOf?: (id: string) => string | undefined
  now?: () => number
}

interface Row {
  id: string
  space_id: string
  author_id: string
  target: string
  place: string | null
  place_branch_id: string | null
  text: string
  done: number
  origin_branch_id: string | null
  origin_commit_id: string | null
  origin_epoch: number | null
  origin_seq: number | null
  created_at: number
  updated_at: number
}

interface Statements {
  byId: StatementSync
  one: StatementSync
  bySpace: StatementSync
  count: StatementSync
  insert: StatementSync
  update: StatementSync
  done: StatementSync
  place: StatementSync
  remove: StatementSync
}

const cache = new WeakMap<DatabaseSync, Statements>()

function statements(db: DatabaseSync): Statements {
  let q = cache.get(db)
  if (!q) {
    q = {
      byId: db.prepare('SELECT * FROM memos WHERE id = ?'),
      one: db.prepare('SELECT * FROM memos WHERE space_id = ? AND id = ?'),
      bySpace: db.prepare('SELECT * FROM memos WHERE space_id = ?'),
      count: db.prepare('SELECT COUNT(*) AS n FROM memos WHERE space_id = ?'),
      insert: db.prepare(`INSERT INTO memos (id, space_id, author_id, target, place, place_branch_id, text, done,
        origin_branch_id, origin_commit_id, origin_epoch, origin_seq, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      update: db.prepare(`UPDATE memos SET text = ?, target = ?, place = ?, place_branch_id = ?, updated_at = ?
        WHERE space_id = ? AND id = ?`),
      done: db.prepare('UPDATE memos SET done = ?, updated_at = ? WHERE space_id = ? AND id = ?'),
      place: db.prepare('UPDATE memos SET place = ?, place_branch_id = ? WHERE space_id = ? AND id = ?'),
      remove: db.prepare('DELETE FROM memos WHERE space_id = ? AND id = ?'),
    }
    cache.set(db, q)
  }
  return q
}

/** 저장된 행을 메모로. 이름은 읽을 때 정한다. 행은 이 파일만 쓰므로 다시 검사하지 않는다. */
function toMemo(row: Row, name: string): Memo {
  return {
    id: row.id,
    homeId: row.space_id,
    target: JSON.parse(row.target) as Memo['target'],
    place: row.place === null ? null : JSON.parse(row.place) as MemoPlace,
    text: row.text,
    done: row.done === 1,
    author: { id: row.author_id, name },
    origin: row.origin_branch_id === null ? null : { branchId: row.origin_branch_id, commitId: row.origin_commit_id },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

async function authorNames(accounts: ServerStore, ids: Iterable<string>): Promise<Map<string, string>> {
  const found = await accounts.displayNames([...new Set(ids)])
  const result = new Map<string, string>()
  for (const [id, name] of found) {
    if (name !== null) {
      result.set(id, name)
    } else {
      // displayNames는 탈퇴한 사람과 이름이 없는 사람을 모두 null로 준다.
      const user = await accounts.getUser(id)
      result.set(id, !user || user.deletedAt !== null ? DELETED_AUTHOR_NAME : UNNAMED_AUTHOR_NAME)
    }
  }
  return result
}

async function memosOfRows(accounts: ServerStore, rows: readonly Row[]): Promise<Memo[]> {
  const authors = await authorNames(accounts, rows.map((r) => r.author_id))
  return rows.map((row) => toMemo(row, authors.get(row.author_id)!)).sort(byCreated)
}

/**
 * 한 공간의 메모 모두. 권한은 부르는 쪽이 이미 확인했다(M3-11: 메모를 넣기로 고른 읽기 링크, authorize의 viewMemos).
 * 부르는 사람의 역할로 거르는 createServerMemoStore를 쓸 수 없는 경로를 위한 것이다.
 */
export function memosInSpace(db: DatabaseSync, accounts: ServerStore, spaceId: string): Promise<Memo[]> {
  return memosOfRows(accounts, statements(db).bySpace.all(spaceId) as unknown as Row[])
}

const json = (value: unknown) => (value === null ? null : JSON.stringify(value))

/** 메모 모듈의 계산 함수가 zod 오류를 그대로 던지는 경우(대상 형식)를 INVALID로 바꾼다. */
function invalidOnZod<T>(fn: () => T): T {
  try {
    return fn()
  } catch (error) {
    if (error instanceof Error && error.name === 'ZodError') {
      throw new MemoError('INVALID', `메모 형식이 맞지 않습니다: ${error.message}`, { cause: error })
    }
    throw error
  }
}

/**
 * 서버의 메모 저장소(MemoStore). 부르는 사람(principal)의 권한으로 읽고 쓴다. HTTP 경로와 서버 MCP(M3-16)가 함께 쓴다.
 *
 * 권한(M3-12 기준 4): 읽기와 쓰기, 완료 처리는 쓰기 권한자 모두, 본문·대상 고치기는 작성자, 지우기는 작성자와 소유자.
 * 볼 수 없는 공간의 메모는 없는 것과 같게 다룬다(없는 메모, 빈 목록). 공간이 있는지 드러내지 않기 위해서다.
 *
 * 메모의 열쇠는 (공간, id)다. 볼 수 없는 공간의 같은 id는 드러나지 않고 막지도 않는다. 그래서 같은 로컬 백업을 두 사람이
 * 각자 공간에 가져올 수 있다. 볼 수 있는 다른 집에 같은 id가 있으면 로컬 저장소처럼 DUPLICATE다.
 *
 * 브랜치는 부르는 쪽(branchOf)이 알리지만 그 공간에 있는 브랜치(branches.exists)만 기록한다. 없는 브랜치면 작성 당시
 * 브랜치를 비우고(origin null) 위치를 맡지 않는다.
 *
 * 위치(place)는 그것을 계산한 브랜치(place_branch_id)에서 온 것만 다시 적는다. 다른 브랜치에서 온 setPlace는 저장된 메모를
 * 그대로 돌려준다. 그 브랜치가 지워졌거나 위치를 아직 모르면 처음 적는 브랜치가 맡는다. 대상을 바꾸면 바꾼 사람의 브랜치가 맡는다.
 */
export function createServerMemoStore(options: ServerMemoStoreOptions): ServerMemoStore {
  const { db, accounts, principal, hub } = options
  const now = options.now ?? Date.now
  const branches = options.branches ?? roomBranches(db)
  const branchOf = options.branchOf ?? (() => 'main')
  const spaceOf = options.spaceOf ?? (() => undefined)
  const userId = principal.kind === 'user' ? principal.userId : null
  const q = statements(db)

  const roleIn = (spaceId: string): Promise<Role | null> => resolveRole(accounts, principal, spaceId)
  const readable = async (spaceId: string) => allows(await roleIn(spaceId), MEMO_READ_ACTION)

  /** 메모를 쓸 수 있는 공간인지. 볼 수 없는 공간은 NOT_FOUND, 읽기 권한자는 FORBIDDEN */
  async function requireWrite(spaceId: string): Promise<Role> {
    const role = await roleIn(spaceId)
    if (role === null) throw new MemoError('NOT_FOUND', `집이 없거나 볼 수 없습니다: ${spaceId}`)
    if (!allows(role, 'writeMemo')) throw new MemoAccessError('ROLE', '이 집에서 메모를 쓸 권한이 없습니다')
    return role
  }

  /** 이 id를 가진, 볼 수 있는 행들 */
  async function visibleRows(id: unknown): Promise<Row[]> {
    if (typeof id !== 'string') return []
    const rows = q.byId.all(id) as unknown as Row[]
    const visible: Row[] = []
    for (const row of rows) if (await readable(row.space_id)) visible.push(row)
    return visible
  }

  /** 볼 수 있는 메모의 행. 없으면 undefined. 볼 수 있는 두 집에 있고 집을 모르면 INVALID */
  async function visibleRow(id: unknown): Promise<Row | undefined> {
    let rows = await visibleRows(id)
    const hint = typeof id === 'string' ? spaceOf(id) : undefined
    if (hint !== undefined) rows = rows.filter((r) => r.space_id === hint)
    if (rows.length > 1) throw new MemoError('INVALID', '같은 id의 메모가 여러 집에 있습니다. 집을 함께 알려 주세요')
    return rows[0]
  }

  async function mustSee(id: unknown): Promise<Row> {
    const row = await visibleRow(id)
    if (!row) throw new MemoError('NOT_FOUND', `메모가 없습니다: ${String(id)}`)
    return row
  }

  /** 볼 수 있는 다른 집에 같은 id가 있으면 DUPLICATE. 로컬 저장소에서 id가 집을 가리지 않는 것과 맞춘다. */
  async function noVisibleTwin(id: string, spaceId: string): Promise<void> {
    if ((await visibleRows(id)).some((r) => r.space_id !== spaceId)) {
      throw new MemoError('DUPLICATE', `같은 id의 다른 메모가 있습니다: ${id}`)
    }
  }

  const memosOf = (rows: readonly Row[]) => memosOfRows(accounts, rows)

  const one = (spaceId: string, id: string) => q.one.get(spaceId, id) as Row | undefined

  /** 쓴 뒤 다시 읽어 돌려준다. 이름은 읽을 때 정하므로 쓴 값과 같은 모양이다. */
  async function reread(spaceId: string, id: string): Promise<Memo> {
    const row = one(spaceId, id)
    if (!row) throw new MemoError('NOT_FOUND', `메모가 없습니다: ${id}`)
    return (await memosOf([row]))[0]!
  }

  /** 트랜잭션 안에서 다시 읽은 행. 권한을 확인하는 사이(await)에 지워졌으면 없는 메모다. */
  function current(row: Row): Row {
    const now = one(row.space_id, row.id)
    if (!now) throw new MemoError('NOT_FOUND', `메모가 없습니다: ${row.id}`)
    return now
  }

  /** CONFLICT의 current에 이름을 채워 다시 던진다. */
  async function withNamedConflict<T>(spaceId: string, fn: () => T): Promise<T> {
    try {
      return fn()
    } catch (error) {
      if (error instanceof MemoError && error.code === 'CONFLICT' && error.current) {
        const row = one(spaceId, error.current.id)
        const [memo] = row ? await memosOf([row]) : []
        throw new MemoError('CONFLICT', error.message, memo ? { current: memo } : {})
      }
      throw error
    }
  }

  function signedIn(): string {
    if (userId === null) throw new MemoError('FORBIDDEN', '로그인해야 메모를 쓸 수 있습니다')
    return userId
  }

  /** 부르는 사람이 보고 있는 브랜치. 그 공간에 없는 브랜치면 null */
  function liveBranch(spaceId: string): string | null {
    const branchId = branchOf(spaceId)
    return branches.exists(spaceId, branchId) ? branchId : null
  }

  /** 볼 수 있는 공간 id. 목록과 실시간 구독(앱)이 쓴다. */
  async function readableSpaces(): Promise<string[]> {
    if (principal.kind !== 'user') return []
    const spaces = await accounts.listSpaces(principal.userId)
    return spaces
      .filter((s) => allows(principal.scope === undefined ? s.role : weakerRole(s.role, principal.scope), MEMO_READ_ACTION))
      .map((s) => s.id)
  }

  const store: ServerMemoStore = {
    spaces: readableSpaces,

    async list(query) {
      const homeId = query?.homeId
      const spaces = homeId === undefined ? await readableSpaces() : (await readable(homeId)) ? [homeId] : []
      return memosOf(spaces.flatMap((s) => q.bySpace.all(s) as unknown as Row[]))
    },

    async get(id) {
      const row = await visibleRow(id)
      return row && (await memosOf([row]))[0]
    },

    async create(input) {
      const author = { id: signedIn(), name: '' }
      // 형식부터 본다. 권한을 묻기 전에 걸러도 드러나는 것이 없다.
      const fresh: NewMemo = {
        id: input.id, homeId: input.homeId, target: input.target, place: input.place, text: input.text, author, origin: null,
      }
      const built = buildMemo(fresh, now())
      await requireWrite(built.homeId)
      await noVisibleTwin(built.id, built.homeId)
      const branchId = liveBranch(built.homeId)
      const wrote = transaction(db, () => {
        const stored = one(built.homeId, built.id)
        // 다시 보낸 요청이면(같은 집, 같은 작성자) 그사이 고친 것을 되돌리지 않고 저장된 것을 돌려준다.
        const { memo, write } = createResult(stored && toMemo(stored, ''), fresh, now())
        if (!write) return false
        if ((q.count.get(memo.homeId) as { n: number }).n >= MEMO_SPACE_LIMIT) {
          throw new MemoError('INVALID', `한 집의 메모는 ${MEMO_SPACE_LIMIT}개까지입니다`)
        }
        const origin = branchId === null ? null : branches.origin(memo.homeId, branchId)
        q.insert.run(memo.id, memo.homeId, memo.author!.id, JSON.stringify(memo.target), json(memo.place), branchId, memo.text, 0,
          branchId, origin?.commitId ?? null, origin?.epoch ?? null, origin?.seq ?? null, memo.createdAt, memo.updatedAt)
        return true
      })
      if (wrote) hub.publish(built.homeId, [built.id])
      return reread(built.homeId, built.id)
    },

    async update(id, patch, expect) {
      const me = signedIn()
      const row = await mustSee(id)
      if (row.author_id !== me) throw new MemoAccessError('NOT_AUTHOR', '남이 쓴 메모의 내용은 고칠 수 없습니다')
      const branchId = liveBranch(row.space_id)
      const p = (patch ?? {}) as MemoPatch
      const wrote = await withNamedConflict(row.space_id, () => transaction(db, () => {
        // 기대 본문은 권한을 확인한 뒤 트랜잭션 안에서 다시 읽은 값과 비교한다. 그사이 끼어든 고치기를 덮어쓰지 않기 위해서다.
        const cur = current(row)
        const old = toMemo(cur, '')
        const next = invalidOnZod(() => updateResult(old, row.id, p, expect, now()))
        if (next === old) return false
        // 대상이나 위치를 새로 준 사람의 브랜치가 위치를 맡는다.
        const placeBranch = p.target !== undefined || p.place !== undefined ? branchId : cur.place_branch_id
        q.update.run(next.text, JSON.stringify(next.target), json(next.place), placeBranch, next.updatedAt, row.space_id, row.id)
        return true
      }))
      if (wrote) hub.publish(row.space_id, [row.id])
      return reread(row.space_id, row.id)
    },

    async setDone(id, done) {
      const row = await mustSee(id)
      if (typeof done !== 'boolean') throw new MemoError('INVALID', '완료 여부는 참이나 거짓입니다')
      const wrote = transaction(db, () => {
        const old = toMemo(current(row), '')
        const next = doneResult(old, row.id, done, now())
        if (next === old) return false
        q.done.run(next.done ? 1 : 0, next.updatedAt, row.space_id, row.id)
        return true
      })
      if (wrote) hub.publish(row.space_id, [row.id])
      return reread(row.space_id, row.id)
    },

    async setPlace(id, place) {
      const row = await mustSee(id)
      const branchId = liveBranch(row.space_id)
      const wrote = transaction(db, () => {
        const cur = current(row)
        const old = toMemo(cur, '')
        const next = invalidOnZod(() => placeResult(old, row.id, place))
        // 없는 브랜치에서 계산한 위치는 적지 않는다.
        if (branchId === null) return false
        const owner = cur.place_branch_id
        // 위치를 맡은 브랜치가 따로 살아 있으면 다른 브랜치의 계산으로 덮어쓰지 않는다.
        if (cur.place !== null && owner !== null && owner !== branchId && branches.exists(cur.space_id, owner)) return false
        if (next === old && owner === branchId) return false
        q.place.run(json(next.place), branchId, row.space_id, row.id)
        return next !== old
      })
      if (wrote) hub.publish(row.space_id, [row.id])
      return reread(row.space_id, row.id)
    },

    async remove(id) {
      const me = signedIn()
      const row = await visibleRow(id)
      if (!row) return
      if (row.author_id !== me && (await roleIn(row.space_id)) !== 'owner') {
        throw new MemoAccessError('NOT_AUTHOR', '남이 쓴 메모는 작성자와 소유자만 지울 수 있습니다')
      }
      const removed = transaction(db, () => q.remove.run(row.space_id, row.id).changes > 0)
      if (removed) hub.publish(row.space_id, [row.id])
    },

    async restore(input) {
      const me = signedIn()
      if (!Array.isArray(input)) throw new MemoError('INVALID', '가져올 메모 목록이 아닙니다')
      const at = now()
      const skipped: string[] = []
      const items: Memo[] = []
      for (const raw of input as unknown[]) {
        const memo = parseMemo(raw)
        // 남이 쓴 메모는 건너뛰고 알린다. 남의 이름으로 넣으면 그 사람이 쓴 것처럼 보이고 그 사람만 고칠 수 있게 된다.
        // 작성자가 없는 것(이 기기에만 있던 집)은 가져오는 사람의 것이 된다.
        if (memo.author !== null && memo.author.id !== me) {
          skipped.push(memo.id)
          continue
        }
        // 그 공간에 있는 브랜치만 받는다. 커밋은 표시용이라 형식만 보고, 그 공간의 커밋인지는 확인하지 않는다.
        const origin = memo.origin && branches.exists(memo.homeId, memo.origin.branchId) ? memo.origin : null
        // 미래 시각은 지금으로 맞춘다. 목록 끝에 늘 붙어 있거나 고친 시각이 거꾸로 가지 않게 하기 위해서다.
        items.push({
          ...memo, author: { id: me, name: '' }, origin,
          createdAt: Math.min(memo.createdAt, at), updatedAt: Math.min(memo.updatedAt, at),
        })
      }
      const spaces = [...new Set(items.map((m) => m.homeId))]
      for (const spaceId of spaces) await requireWrite(spaceId)
      for (const item of items) await noVisibleTwin(item.id, item.homeId)
      const added = transaction(db, () => {
        const seen = new Map<string, Memo>()
        const fresh: Memo[] = []
        const key = (m: { homeId: string; id: string }) => JSON.stringify([m.homeId, m.id])
        for (const item of items) {
          const row = one(item.homeId, item.id)
          const memo = restoreResult(seen.get(key(item)) ?? (row && toMemo(row, '')), item)
          if (memo) {
            fresh.push(memo)
            seen.set(key(memo), memo)
          }
        }
        for (const spaceId of spaces) {
          const n = (q.count.get(spaceId) as { n: number }).n + fresh.filter((m) => m.homeId === spaceId).length
          if (n > MEMO_SPACE_LIMIT) throw new MemoError('INVALID', `한 집의 메모는 ${MEMO_SPACE_LIMIT}개까지입니다`)
        }
        for (const m of fresh) {
          // 가져온 위치를 어느 브랜치에서 계산했는지 모르므로 처음 다시 적는 브랜치가 맡는다.
          q.insert.run(m.id, m.homeId, me, JSON.stringify(m.target), json(m.place), null, m.text, m.done ? 1 : 0,
            m.origin?.branchId ?? null, m.origin?.commitId ?? null, null, null, m.createdAt, m.updatedAt)
        }
        return fresh
      })
      for (const spaceId of spaces) hub.publish(spaceId, added.filter((m) => m.homeId === spaceId).map((m) => m.id))
      return { skipped }
    },

    subscribe(listener) {
      let open = true
      const stop = hub.listen((spaceId, ids) => {
        // 권한을 잃은 공간의 알림은 넘기지 않는다.
        readable(spaceId).then((ok) => { if (open && ok) listener([...ids]) }, () => {})
      })
      return () => {
        open = false
        stop()
      }
    },
  }
  return store
}
