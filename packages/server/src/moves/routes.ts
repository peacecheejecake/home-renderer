import { NewerSceneError, findStoredSceneProblem, parseScene, sceneImages, type Scene } from '@home-renderer/scene-core'
import { MAIN_BRANCH } from '@home-renderer/history/core'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { transaction } from '../db/sqlite.ts'
import type { HistoryService } from '../history/service.ts'
import { BIG_BODY_SLOTS, BIG_BODY_TIMING, BodySlots, readBody, type BodyTiming } from '../http/io.ts'
import { HttpError, type Reply, type RequestContext, type Route } from '../http/router.ts'
import type { ImageService } from '../images/service.ts'
import type { DiskGate } from '../ops/disk.ts'
import type { RoomManager } from '../rooms/manager.ts'
import type { AppDeps } from '../routes/deps.ts'
import { spaceName } from '../routes/spaces.ts'
import { newId } from '../tokens.ts'

/**
 * 집 옮기기(M3-13, 계획 2.6). 앱이 이 기기의 집을 서버 공간으로 옮기는 순서:
 * 1. POST /api/moves {requestId, name}: 공간을 만든다. 같은 요청 id면 같은 공간을 돌려준다.
 * 2. POST /api/spaces/:spaceId/images: 장면이 쓰는 이미지를 올린다(M3-6 경로 그대로).
 * 3. POST /api/spaces/:spaceId/move/scene?requestId=… {scene}: 첫 장면을 넣는다. 끝내기 전에는 다시 보내 바꿀 수 있다.
 *    장면이 가리키는 이미지가 모두 이 공간에 있어야 받는다. requestId를 쿼리로 받아 큰 본문을 읽기 전에 이 사람의
 *    끝나지 않은 옮기기인지 본다. 본문에 requestId를 함께 적으면 쿼리와 같아야 한다.
 * 4. POST /api/spaces/:spaceId/move/finish {requestId, sceneToken}: 첫 커밋을 만들고 끝낸다. 다시 보내도 같은 결과다.
 * 앱은 3과 4 사이에 이 기기의 집이 그대로인지 확인하고, 바뀌었으면 3을 다시 한다(M3-13 기준 3).
 */
export const MOVE_LIMITS = {
  /** 첫 장면 요청 본문의 최대 크기(byte). 실시간 메시지 한도(4MB)보다 넉넉하다. 장면 크기는 STORED_SCENE_LIMITS가 막는다. */
  sceneBytes: 16 * 1024 * 1024,
} as const

/** 첫 커밋의 메시지 */
export const MOVE_COMMIT_MESSAGE = '이 기기에서 옮김'

const requestId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/)
const startInput = z.strictObject({ requestId, name: spaceName })
const finishInput = z.strictObject({ requestId, sceneToken: z.string().regex(/^[0-9a-f]{64}$/) })
const sceneInput = z.strictObject({ requestId: requestId.optional(), scene: z.unknown() })

export type MoveState = 'pending' | 'done'

export interface MoveRecord {
  requestId: string
  spaceId: string
  state: MoveState
  /** 끝낸 옮기기의 첫 커밋. 바뀐 것이 없어 커밋을 만들지 않았으면 null */
  commitId: string | null
  createdAt: number
  finishedAt: number | null
}

interface Row {
  request_id: string; space_id: string; state: MoveState; scene_token: string | null; commit_id: string | null
  created_at: number; finished_at: number | null
}

const toRecord = (row: Row): MoveRecord => ({
  requestId: row.request_id, spaceId: row.space_id, state: row.state, commitId: row.commit_id,
  createdAt: row.created_at, finishedAt: row.finished_at,
})

async function parse<T>(ctx: RequestContext, schema: z.ZodType<T>, limit?: number, timing?: BodyTiming): Promise<T> {
  let value: unknown
  if (limit === undefined) {
    value = await ctx.json()
  } else {
    // 첫 장면은 기본 본문 한도(16KB)보다 크므로 따로 읽는다.
    if ((ctx.req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/json') {
      throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE')
    }
    const body = await readBody(ctx.req, limit, timing)
    try {
      value = JSON.parse(body.toString('utf8'))
    } catch {
      throw new HttpError(400, 'MALFORMED')
    }
  }
  const result = schema.safeParse(value)
  if (!result.success) throw new HttpError(400, 'INVALID')
  return result.data
}

export interface MoveRouteOptions {
  db: DatabaseSync
  /**
   * 큰 본문(첫 장면)을 동시에 받는 수. 메모 가져오기와 같은 것을 넘겨 서버 전체로 묶는다.
   * 기본은 이 경로만의 BIG_BODY_SLOTS 크기다.
   */
  slots?: BodySlots
  /** 첫 장면 본문을 받는 시간 제한. 기본 BIG_BODY_TIMING */
  bodyTiming?: BodyTiming
  rooms: RoomManager
  history: HistoryService
  /** 장면이 가리키는 이미지가 공간에 있는지 본다. */
  images: Pick<ImageService, 'status'>
  /** 디스크가 부족하면 첫 장면을 받지 않는다(M3-17 기준 4). 없으면 늘 받는다. */
  disk?: DiskGate
}

/** 한 옮기기의 장면 넣기와 끝내기는 하나씩 한다. */
class KeyedLock {
  readonly #tails = new Map<string, Promise<unknown>>()
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const result = (this.#tails.get(key) ?? Promise.resolve()).then(fn, fn)
    const tail = result.catch(() => {})
    this.#tails.set(key, tail)
    void tail.then(() => { if (this.#tails.get(key) === tail) this.#tails.delete(key) })
    return result
  }
}

/** 첫 장면을 검사한다. 맞지 않으면 응답을 돌려준다. */
function checkScene(raw: unknown, spaceId: string, images: Pick<ImageService, 'status'>): { scene: Scene } | { reply: Reply } {
  let scene: Scene
  try {
    scene = parseScene(raw)
  } catch (error) {
    if (error instanceof NewerSceneError) return { reply: { status: 422, json: { error: 'NEWER' } } }
    return { reply: { status: 422, json: { error: 'INVALID_SCENE' } } }
  }
  if (Object.keys(scene.levels).length === 0) return { reply: { status: 422, json: { error: 'INVALID_SCENE' } } }
  const problem = findStoredSceneProblem(scene)
  if (problem) return { reply: { status: 422, json: { error: 'TOO_BIG', problem } } }
  // 장면이 가리키는 이미지는 모두 이 공간에 올라와 있어야 한다. 없는 것은 앱이 올린 뒤 다시 보낸다.
  const missing = [...new Set(sceneImages(scene).map(({ imageId }) => imageId))].filter((id) => images.status(spaceId, id) !== 'ok')
  if (missing.length > 0) return { reply: { status: 409, json: { error: 'MISSING_IMAGES', ids: missing.slice(0, 500) } } }
  return { scene }
}

/** 집 옮기기 경로(M3-13). createServerApp의 routes에 더한다. */
export function moveRoutes(options: MoveRouteOptions): (deps: AppDeps) => Route[] {
  const { db, rooms, history, images } = options
  const slots = options.slots ?? new BodySlots(BIG_BODY_SLOTS.perUser, BIG_BODY_SLOTS.total)
  const lock = new KeyedLock()
  const q = {
    get: db.prepare('SELECT * FROM space_moves WHERE user_id = ? AND request_id = ?'),
    // 휴지통에 든 공간은 없는 공간과 같게 보인다(M3-10).
    visible: db.prepare(`SELECT m.* FROM space_moves m WHERE m.user_id = ?
      AND NOT EXISTS (SELECT 1 FROM space_trash t WHERE t.space_id = m.space_id) ORDER BY m.created_at, m.request_id`),
    trashed: db.prepare('SELECT 1 FROM space_trash WHERE space_id = ?'),
    insertSpace: db.prepare('INSERT INTO spaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)'),
    insertMember: db.prepare(`INSERT INTO members (space_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`),
    insert: db.prepare(`INSERT INTO space_moves (user_id, request_id, space_id, state, created_at) VALUES (?, ?, ?, 'pending', ?)`),
    token: db.prepare('UPDATE space_moves SET scene_token = ? WHERE user_id = ? AND request_id = ?'),
    finish: db.prepare(`UPDATE space_moves SET state = 'done', commit_id = ?, finished_at = ? WHERE user_id = ? AND request_id = ?`),
  }
  const row = (userId: string, id: string) => q.get.get(userId, id) as Row | undefined
  const gone = (spaceId: string) => q.trashed.get(spaceId) !== undefined

  /** 볼 수 있는 공간이지만 이 사람이 이 요청으로 옮기는 공간이 아니다. 권한 판정(404)과 구분한다. */
  const notMoving: Reply = { status: 409, json: { error: 'NOT_MOVING' } }
  /** 경로의 공간이 이 사람의 이 옮기기인지 */
  const owned = (ctx: RequestContext, id: string): Row | null => {
    const found = row(ctx.user!.id, id)
    return found && found.space_id === ctx.params.spaceId ? found : null
  }

  /** 첫 장면을 읽어 넣는다. 부르는 쪽이 이 사람의 끝나지 않은 옮기기인지 먼저 보고 자리를 잡는다. */
  const putScene = async (ctx: RequestContext, id: string): Promise<Reply> => {
    const input = await parse(ctx, sceneInput, MOVE_LIMITS.sceneBytes, options.bodyTiming ?? BIG_BODY_TIMING)
    if (input.requestId !== undefined && input.requestId !== id) throw new HttpError(400, 'INVALID')
    const spaceId = ctx.params.spaceId!
    return lock.run(`${ctx.user!.id}\n${id}`, async (): Promise<Reply> => {
      const found = owned(ctx, id)
      if (!found) return notMoving
      if (found.state === 'done') return { status: 409, json: { error: 'DONE' } }
      const checked = checkScene(input.scene, spaceId, images)
      if ('reply' in checked) return checked.reply
      const { scene } = checked
      const token = createHash('sha256').update(JSON.stringify(scene)).digest('hex')
      if (!await rooms.createWorkingCopy(spaceId, MAIN_BRANCH, scene)) {
        // 앞서 넣은 장면이 있다(이 기기의 집이 그사이 바뀌어 다시 보낸 경우). 방의 차례 안에서 통째로 바꾼다.
        // 옮기는 사람이 기다리지 않고 다시 보내는 요청이라 예고하지 않는다. 그사이 연 탭의 대기 편집은 원인 move로 알린다.
        const room = await rooms.open(spaceId, MAIN_BRANCH)
        if (!room) return { status: 404, json: { error: 'NOT_FOUND' } }
        await room.replace('move', () => ({ scene, write: () => ({ result: undefined }) }))
      }
      q.token.run(token, ctx.user!.id, id)
      return { status: 200, json: { sceneToken: token } }
    })
  }

  return (deps) => [
    {
      method: 'GET', path: '/api/moves', access: { kind: 'signedIn' },
      handler(ctx) {
        const rows = q.visible.all(ctx.user!.id) as unknown as Row[]
        return { status: 200, json: { moves: rows.map(toRecord) } }
      },
    },
    {
      method: 'POST', path: '/api/moves', access: { kind: 'signedIn' },
      async handler(ctx) {
        const { requestId: id, name } = await parse(ctx, startInput)
        const userId = ctx.user!.id
        // 확인과 만들기를 한 트랜잭션으로 묶어 같은 요청이 동시에 와도 공간은 하나다.
        const result = transaction(db, () => {
          const found = row(userId, id)
          if (found) return { created: false, row: found }
          const spaceId = newId()
          const t = deps.now()
          q.insertSpace.run(spaceId, name, userId, t)
          q.insertMember.run(spaceId, userId, t)
          q.insert.run(userId, id, spaceId, t)
          return { created: true, row: row(userId, id)! }
        })
        // 사용자가 옮기던 공간을 지웠다. 같은 요청으로 이어 가지 않고 앱이 새로 시작할지 묻는다.
        if (!result.created && gone(result.row.space_id)) return { status: 410, json: { error: 'GONE' } }
        return { status: result.created ? 201 : 200, json: toRecord(result.row) }
      },
    },
    {
      method: 'POST', path: '/api/spaces/:spaceId/move/scene', access: { kind: 'space', action: 'edit' },
      async handler(ctx) {
        // 큰 본문을 읽기 전에 이 사람이 이 공간으로 옮기는 중인지 보고, 동시에 받는 수의 자리를 잡는다.
        const id = requestId.safeParse(ctx.url.searchParams.get('requestId'))
        if (!id.success) throw new HttpError(400, 'INVALID')
        const early = owned(ctx, id.data)
        if (!early) return notMoving
        if (early.state === 'done') return { status: 409, json: { error: 'DONE' } }
        if (options.disk && !options.disk.allowsUploads()) return { status: 507, json: { error: 'DISK_FULL' } }
        // 읽은 본문과 장면은 처리가 끝날 때까지 메모리에 있으므로 자리도 끝까지 잡는다.
        const release = slots.acquire(ctx.user!.id)
        if (!release) return { status: 429, json: { error: 'BUSY' } }
        try {
          return await putScene(ctx, id.data)
        } finally {
          release()
        }
      },
    },
    {
      method: 'POST', path: '/api/spaces/:spaceId/move/finish', access: { kind: 'space', action: 'edit' },
      async handler(ctx) {
        const input = await parse(ctx, finishInput)
        const spaceId = ctx.params.spaceId!
        const user = ctx.user!
        return lock.run(`${user.id}\n${input.requestId}`, async (): Promise<Reply> => {
          const found = owned(ctx, input.requestId)
          if (!found) return notMoving
          if (found.state === 'done') return { status: 200, json: toRecord(found) }
          // 앱이 확인한 장면이 아니면(다른 탭이 그사이 다른 장면을 보냈으면) 끝내지 않는다.
          if (found.scene_token !== input.sceneToken) return { status: 409, json: { error: 'SCENE_CHANGED' } }
          const result = await history.commit(spaceId, MAIN_BRANCH, {
            message: MOVE_COMMIT_MESSAGE, requestId: `move-${input.requestId}`, author: { userId: user.id, name: user.name },
          })
          const commitId = result.status === 'created' ? result.commit.id : null
          q.finish.run(commitId, deps.now(), user.id, input.requestId)
          return { status: 200, json: toRecord(row(user.id, input.requestId)!) }
        })
      },
    },
  ]
}
