import { COLLAB_LIMITS, replaceCause, touchedKeys, type Confirm, type LogEntry, type Reject, type ReplaceCause, type RoomState, type RoomStore } from '@home-renderer/collab'
import { emptyScene, findEntity, kinds, sceneImages, type Change, type EntityOf, type Kind, type Scene } from '@home-renderer/scene-core'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../db/sqlite.ts'

/**
 * collab의 RoomStore를 공간 하나에 묶은 SQLite 구현(표는 0020-rooms).
 * RoomStore는 branchId만 받는데 브랜치 id는 공간마다 겹치므로 공간마다 이 객체를 따로 만든다(createRoomStores).
 * 모든 쓰기는 한 트랜잭션이며, 확인(seq, epoch)과 쓰기 사이에 다른 연결이 끼지 못한다.
 */
export interface SpaceRoomStore extends RoomStore {
  readonly spaceId: string
  /**
   * 확정을 저장한다(RoomStore.confirm). within은 같은 트랜잭션 안에서 확정을 모두 쓴 뒤에 부른다(병합 커밋, M5-6).
   * 던지면 확정도 남지 않는다.
   */
  confirm(branchId: string, input: Parameters<RoomStore['confirm']>[1], within?: () => void): Promise<void>
  /** fn을 한 트랜잭션으로 부른다. 확정 없이 이력만 쓸 때(바뀐 것이 없는 병합) 방의 차례 안에서 쓴다. */
  transact<T>(fn: () => T): Promise<T>
  /**
   * 작업본을 처음 만든다(seq 0, epoch 1). 이미 있으면 아무것도 바꾸지 않고 false.
   * 동시에 여러 번 불러도 하나만 만들어진다.
   */
  create(branchId: string, scene: Scene): Promise<boolean>
  /**
   * 클라이언트 id를 사용자에게 묶는다. 처음 보는 id면 그 사용자의 것으로 기록하고 true,
   * 이미 다른 사용자의 id면 false다. 작업본이 없으면 던진다.
   */
  claimClient(branchId: string, clientId: string, userId: string): Promise<boolean>
  /**
   * seq 뒤의 확정(변경 기록의 confirm만, before는 읽지 않는다). 이을 수 없거나(since와 같은 조건),
   * 그 기록이 maxCount개나 maxBytes(글자 수)를 넘으면 읽지 않고 null이다. 다시 연결한 탭이 서버를 붙잡지 않게 하기 위해서다.
   */
  confirmsSince(branchId: string, epoch: number, seq: number, max: { count: number; bytes: number }): Promise<Confirm[] | null>
  /** 남은 변경 기록의 크기(글자 수) 합이 maxBytes 안이 되도록 오래된 것부터 지운다. 마지막 하나는 남긴다. */
  trimToBytes(branchId: string, maxBytes: number): Promise<void>
  /**
   * 이 공간의 모든 브랜치 작업본과 변경 기록(확정의 변경과 묶음 전 값)이 가리키는 이미지 id(이미지 정리, M3-6).
   * 기록은 되돌리기로 이미지가 다시 들어올 수 있으므로 함께 센다. 중복은 없앤다.
   */
  imageIds(): Promise<string[]>
  /** 작업본과 그 기록을 모두 지운다(브랜치 삭제, M3-10). 없으면 false */
  drop(branchId: string): Promise<boolean>
  /**
   * 작업본을 통째로 바꾼다(RoomStore.reset). autoCommitBranch는 이 되돌리기가 만든 자동 커밋 브랜치이며,
   * 이전 세대로 다시 연결한 탭에 welcome.autoCommitBranch로 알린다.
   * within은 같은 트랜잭션 안에서 먼저 부른다(이력 커밋, M3-10). 던지면 아무것도 바뀌지 않는다.
   * within이 돌려준 autoCommitBranch가 있으면 state의 것 대신 쓴다. cause는 교체의 원인이며 welcome.cause로 알린다(없으면 원인 모름).
   */
  reset(branchId: string, state: { scene: Scene; seq: number; epoch: number; autoCommitBranch?: string; cause?: ReplaceCause }, within?: () => { autoCommitBranch?: string } | void): Promise<void>
  /**
   * 변경 기록의 범위(기록이 빠짐없는 시작 floor, 이 seq 뒤부터)와 끝(seq), 마지막 되돌리기의 자동 커밋 브랜치와 마지막 교체의 원인.
   * 작업본이 없으면 null
   */
  logRange(branchId: string): Promise<{ floor: number; seq: number; count: number; autoCommitBranch: string | null; cause: ReplaceCause | null } | null>
}

export interface RoomStores {
  forSpace(spaceId: string): SpaceRoomStore
}

/** 저장소가 seq, epoch 확인에 실패했다. 같은 브랜치를 다른 방(다른 프로세스)이 쓰고 있다는 뜻이다. */
export class RoomConflictError extends Error {
  override name = 'RoomConflictError'
}

/** 이미지 정리가 한 번에 읽는 작업본 요소 행 수와 변경 기록 행 수. 그 뒤 이벤트 루프에 양보한다. */
const IMAGE_SCAN_ROWS = 2000
const IMAGE_SCAN_LOG_ROWS = 50
const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve))

interface BranchRow { seq: number; epoch: number; log_floor: number; head: string; auto_commit_branch: string | null; reset_cause: string | null }
interface ClientRow { client_id: string; user_id: string; last_op_no: number; rejects: string }

/** 장면에서 요소 표를 뺀 나머지(schemaVersion 등). 변경(Change)은 요소만 바꾸므로 만들 때와 reset 때만 쓴다. */
function headOf(scene: Scene): string {
  const head: Record<string, unknown> = { ...scene }
  for (const kind of kinds) delete head[kind]
  return JSON.stringify(head)
}

export function createRoomStores(db: DatabaseSync, options: { now?: () => number } = {}): RoomStores {
  const now = options.now ?? Date.now
  const q = {
    branch: db.prepare('SELECT seq, epoch, log_floor, head, auto_commit_branch, reset_cause FROM room_branches WHERE space_id = ? AND branch_id = ?'),
    insertBranch: db.prepare(`INSERT INTO room_branches (space_id, branch_id, seq, epoch, log_floor, head, updated_at)
      VALUES (?, ?, 0, 1, 0, ?, ?) ON CONFLICT DO NOTHING`),
    advance: db.prepare('UPDATE room_branches SET seq = ?, updated_at = ? WHERE space_id = ? AND branch_id = ?'),
    resetBranch: db.prepare(`UPDATE room_branches SET seq = ?, epoch = ?, log_floor = ?, head = ?, auto_commit_branch = ?, reset_cause = ?, updated_at = ?
      WHERE space_id = ? AND branch_id = ?`),
    setFloor: db.prepare('UPDATE room_branches SET log_floor = MAX(log_floor, ?) WHERE space_id = ? AND branch_id = ?'),
    deleteBranch: db.prepare('DELETE FROM room_branches WHERE space_id = ? AND branch_id = ?'),

    entities: db.prepare('SELECT kind, id, data FROM room_entities WHERE space_id = ? AND branch_id = ?'),
    // 이미지 정리는 공간의 모든 행을 읽는다. 한 번에 다 읽으면 큰 기록(64MB)에서 수백 ms 동안 모든 방이 멈추므로
    // 열쇠 순서로 조금씩 읽고 그 사이 양보한다(imageIds).
    spaceEntitiesChunk: db.prepare(`SELECT branch_id, kind, id, data FROM room_entities WHERE space_id = ? AND (branch_id, kind, id) > (?, ?, ?)
      ORDER BY branch_id, kind, id LIMIT ?`),
    spaceLogChunk: db.prepare(`SELECT branch_id, seq, confirm, before FROM room_log WHERE space_id = ? AND (branch_id, seq) > (?, ?)
      ORDER BY branch_id, seq LIMIT ?`),
    upsertEntity: db.prepare(`INSERT INTO room_entities (space_id, branch_id, kind, id, data) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (space_id, branch_id, kind, id) DO UPDATE SET data = excluded.data`),
    deleteEntity: db.prepare('DELETE FROM room_entities WHERE space_id = ? AND branch_id = ? AND kind = ? AND id = ?'),
    deleteEntities: db.prepare('DELETE FROM room_entities WHERE space_id = ? AND branch_id = ?'),

    insertLog: db.prepare(`INSERT INTO room_log (space_id, branch_id, seq, epoch, client_id, user_id, at, confirm, before, bytes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    sinceSize: db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes FROM room_log
      WHERE space_id = ? AND branch_id = ? AND seq > ?`),
    confirmsSince: db.prepare('SELECT confirm FROM room_log WHERE space_id = ? AND branch_id = ? AND seq > ? ORDER BY seq'),
    bytesCutoff: db.prepare(`SELECT seq FROM (
        SELECT seq, SUM(bytes) OVER (ORDER BY seq DESC) AS acc FROM room_log WHERE space_id = ? AND branch_id = ?
      ) WHERE acc > ? ORDER BY seq DESC LIMIT 1`),
    since: db.prepare(`SELECT epoch, at, confirm, before FROM room_log WHERE space_id = ? AND branch_id = ? AND seq > ?
      ORDER BY seq`),
    logCount: db.prepare('SELECT COUNT(*) AS n FROM room_log WHERE space_id = ? AND branch_id = ?'),
    trim: db.prepare('DELETE FROM room_log WHERE space_id = ? AND branch_id = ? AND seq <= ?'),
    clearLog: db.prepare('DELETE FROM room_log WHERE space_id = ? AND branch_id = ?'),

    clients: db.prepare('SELECT client_id, user_id, last_op_no, rejects FROM room_clients WHERE space_id = ? AND branch_id = ?'),
    client: db.prepare('SELECT client_id, user_id, last_op_no, rejects FROM room_clients WHERE space_id = ? AND branch_id = ? AND client_id = ?'),
    insertClient: db.prepare(`INSERT INTO room_clients (space_id, branch_id, client_id, user_id, last_op_no, rejects, updated_at)
      VALUES (?, ?, ?, ?, 0, '[]', ?) ON CONFLICT DO NOTHING`),
    setLastOpNo: db.prepare(`UPDATE room_clients SET last_op_no = MAX(last_op_no, ?), updated_at = ?
      WHERE space_id = ? AND branch_id = ? AND client_id = ?`),
    setRejects: db.prepare(`UPDATE room_clients SET last_op_no = MAX(last_op_no, ?), rejects = ?, updated_at = ?
      WHERE space_id = ? AND branch_id = ? AND client_id = ?`),
    clearRejects: db.prepare(`UPDATE room_clients SET rejects = '[]' WHERE space_id = ? AND branch_id = ?`),
  }

  function forSpace(spaceId: string): SpaceRoomStore {
    const branch = (branchId: string) => q.branch.get(spaceId, branchId) as BranchRow | undefined
    const mustBranch = (branchId: string) => {
      const row = branch(branchId)
      if (!row) throw new RoomConflictError(`작업본이 없다: ${branchId}`)
      return row
    }
    const writeEntities = (branchId: string, scene: Scene, keys: readonly { kind: Kind; id: string }[]) => {
      for (const { kind, id } of keys) {
        const entity = findEntity(scene, kind, id)
        if (entity) q.upsertEntity.run(spaceId, branchId, kind, id, JSON.stringify(entity))
        else q.deleteEntity.run(spaceId, branchId, kind, id)
      }
    }
    const allKeys = (scene: Scene) => kinds.flatMap((kind) => Object.keys(scene[kind]).map((id) => ({ kind, id })))

    const self: SpaceRoomStore = {
      spaceId,

      async load(branchId) {
        const row = branch(branchId)
        if (!row) return null
        // DB는 이 서버만 쓰고 쓸 때 검사한 요소만 넣으므로 읽을 때 다시 스키마로 검사하지 않는다(큰 집에서 수십 ms).
        const scene = { ...emptyScene(), ...JSON.parse(row.head) } as Scene
        for (const r of q.entities.all(spaceId, branchId) as { kind: Kind; id: string; data: string }[]) {
          (scene[r.kind] as Record<string, EntityOf<Kind>>)[r.id] = JSON.parse(r.data) as EntityOf<Kind>
        }
        const lastOpNo: Record<string, number> = {}
        for (const c of q.clients.all(spaceId, branchId) as unknown as ClientRow[]) lastOpNo[c.client_id] = c.last_op_no
        const state: RoomState = { scene, seq: row.seq, epoch: row.epoch, lastOpNo }
        return state
      },

      async create(branchId, scene) {
        return transaction(db, () => {
          const result = q.insertBranch.run(spaceId, branchId, headOf(scene), now())
          if (result.changes === 0) return false
          writeEntities(branchId, scene, allKeys(scene))
          return true
        })
      },

      async confirm(branchId, { scene, entry }, within) {
        const { confirm } = entry
        transaction(db, () => {
          const row = mustBranch(branchId)
          if (confirm.seq !== row.seq + 1 || entry.epoch !== row.epoch) {
            throw new RoomConflictError(`확정 번호가 맞지 않는다(저장 ${row.epoch}/${row.seq}, 확정 ${entry.epoch}/${confirm.seq})`)
          }
          writeEntities(branchId, scene, touchedKeys(confirm.changes))
          const confirmJson = JSON.stringify(confirm)
          const beforeJson = JSON.stringify(entry.before)
          q.insertLog.run(spaceId, branchId, confirm.seq, entry.epoch, confirm.clientId, confirm.userId, entry.at,
            confirmJson, beforeJson, confirmJson.length + beforeJson.length)
          q.advance.run(confirm.seq, now(), spaceId, branchId)
          // 서버 안의 묶음(opNo 0)은 탭이 아니므로 클라이언트 기록을 두지 않는다.
          if (confirm.opNo > 0) {
            q.insertClient.run(spaceId, branchId, confirm.clientId, confirm.userId, now())
            q.setLastOpNo.run(confirm.opNo, now(), spaceId, branchId, confirm.clientId)
          }
          within?.()
        })
      },

      async transact(fn) {
        return transaction(db, fn)
      },

      async reject(branchId, epoch, reject) {
        transaction(db, () => {
          const row = mustBranch(branchId)
          if (row.epoch !== epoch) throw new RoomConflictError(`세대가 맞지 않는다(저장 ${row.epoch}, 거절 ${epoch})`)
          const client = q.client.get(spaceId, branchId, reject.clientId) as ClientRow | undefined
          if (!client) throw new Error('클라이언트 기록 없이 거절을 저장할 수 없다(claimClient 먼저)')
          const rejects = [...JSON.parse(client.rejects) as Reject[], reject].slice(-COLLAB_LIMITS.recentRejects)
          q.setRejects.run(reject.opNo, JSON.stringify(rejects), now(), spaceId, branchId, reject.clientId)
        })
      },

      async since(branchId, epoch, seq) {
        const row = branch(branchId)
        if (!row || row.epoch !== epoch || seq < row.log_floor || seq > row.seq) return null
        const rows = q.since.all(spaceId, branchId, seq) as { epoch: number; at: number; confirm: string; before: string }[]
        const entries: LogEntry[] = rows.map((r) => ({
          epoch: r.epoch, at: r.at, confirm: JSON.parse(r.confirm), before: JSON.parse(r.before),
        }))
        return entries
      },

      async confirmsSince(branchId, epoch, seq, max) {
        const row = branch(branchId)
        if (!row || row.epoch !== epoch || seq < row.log_floor || seq > row.seq) return null
        const size = q.sinceSize.get(spaceId, branchId, seq) as { n: number; bytes: number }
        if (size.n > max.count || size.bytes > max.bytes) return null
        return (q.confirmsSince.all(spaceId, branchId, seq) as { confirm: string }[]).map((r) => JSON.parse(r.confirm) as Confirm)
      },

      async trimToBytes(branchId, maxBytes) {
        const cutoff = q.bytesCutoff.get(spaceId, branchId, maxBytes) as { seq: number } | undefined
        if (!cutoff) return
        const row = mustBranch(branchId)
        // 마지막 확정 하나는 남긴다. 이어 받을 기록이 하나도 없으면 모든 재연결이 장면 전체를 받게 된다.
        const before = Math.min(cutoff.seq, row.seq - 1)
        if (before > row.log_floor) await self.trim(branchId, before)
      },

      async rejects(branchId, clientId) {
        const client = q.client.get(spaceId, branchId, clientId) as ClientRow | undefined
        return client ? JSON.parse(client.rejects) as Reject[] : []
      },

      async trim(branchId, before) {
        transaction(db, () => {
          const row = mustBranch(branchId)
          const upTo = Math.min(before, row.seq)
          q.trim.run(spaceId, branchId, upTo)
          q.setFloor.run(upTo, spaceId, branchId)
        })
      },

      async reset(branchId, state, within) {
        transaction(db, () => {
          const row = mustBranch(branchId)
          if (state.epoch <= row.epoch) throw new RoomConflictError(`새 세대(${state.epoch})가 저장된 세대(${row.epoch})보다 커야 한다`)
          const extra = within?.()
          if (extra?.autoCommitBranch !== undefined) state = { ...state, autoCommitBranch: extra.autoCommitBranch }
          q.deleteEntities.run(spaceId, branchId)
          writeEntities(branchId, state.scene, allKeys(state.scene))
          q.clearLog.run(spaceId, branchId)
          q.clearRejects.run(spaceId, branchId)
          q.resetBranch.run(state.seq, state.epoch, state.seq, headOf(state.scene), state.autoCommitBranch ?? null, state.cause ?? null, now(), spaceId, branchId)
        })
      },

      async claimClient(branchId, clientId, userId) {
        return transaction(db, () => {
          mustBranch(branchId)
          q.insertClient.run(spaceId, branchId, clientId, userId, now())
          const client = q.client.get(spaceId, branchId, clientId) as ClientRow | undefined
          return client?.user_id === userId
        })
      },

      async imageIds() {
        const ids = new Set<string>()
        const add = (refs: readonly { imageId: string }[]) => { for (const ref of refs) ids.add(ref.imageId) }
        let at = { branch: '', kind: '', id: '' }
        for (;;) {
          const rows = q.spaceEntitiesChunk.all(spaceId, at.branch, at.kind, at.id, IMAGE_SCAN_ROWS) as { branch_id: string; kind: Kind; id: string; data: string }[]
          for (const row of rows) {
            const entity = JSON.parse(row.data) as EntityOf<Kind>
            add(sceneImages([{ type: 'put', kind: row.kind, entity } as Change]))
          }
          if (rows.length < IMAGE_SCAN_ROWS) break
          const last = rows.at(-1)!
          at = { branch: last.branch_id, kind: last.kind, id: last.id }
          await yieldToLoop()
        }
        let log = { branch: '', seq: -1 }
        for (;;) {
          // 기록 한 행은 클 수 있어(묶음 하나 수 MB) 행 수를 작게 잡는다.
          const rows = q.spaceLogChunk.all(spaceId, log.branch, log.seq, IMAGE_SCAN_LOG_ROWS) as { branch_id: string; seq: number; confirm: string; before: string }[]
          for (const row of rows) {
            add(sceneImages((JSON.parse(row.confirm) as Confirm).changes as Change[]))
            add(sceneImages({ ...emptyScene(), ...(JSON.parse(row.before) as Partial<Scene>) }))
          }
          if (rows.length < IMAGE_SCAN_LOG_ROWS) break
          const last = rows.at(-1)!
          log = { branch: last.branch_id, seq: last.seq }
          await yieldToLoop()
        }
        return [...ids]
      },

      async drop(branchId) {
        return q.deleteBranch.run(spaceId, branchId).changes > 0
      },

      async logRange(branchId) {
        const row = branch(branchId)
        if (!row) return null
        const { n } = q.logCount.get(spaceId, branchId) as { n: number }
        return { floor: row.log_floor, seq: row.seq, count: n, autoCommitBranch: row.auto_commit_branch, cause: replaceCause(row.reset_cause) ?? null }
      },
    }
    return self
  }

  return { forSpace }
}
