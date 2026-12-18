import type { Memo, MemoStore } from '@home-renderer/memo/core'
import { PlatformError, type AssetStore, type DocumentStore } from '@home-renderer/platform'
import { createId, parseScene, sceneImages, type Scene } from '@home-renderer/scene-core'
import { UserError } from '../errors.ts'
import { documentName, parseHome } from '../homes.ts'
import { replaceImages } from '../scene-images.ts'
import { ServerError, isServerError, type ServerApi, type ServerUser } from './api.ts'
import { withoutMetadata } from './clean-image.ts'

/**
 * 이 기기의 집을 서버로 옮긴다(M3-13, 계획 2.6). 순서: 이미지 정리와 전송, 공간과 첫 장면, 메모, 끝내기(첫 커밋), 서버 내용 대조.
 * - 끝날 때까지 이 기기의 집은 그대로다. 옮긴 뒤에도 지우지 않는다(기준 5).
 * - 진행은 이 기기의 문서('move:<집 id>:<사용자 id>')에 요청 id로 남긴다. 끊기거나 새로 고친 뒤 다시 부르면 같은 요청으로
 *   이어 가므로 서버에 집이 둘 생기지 않는다(기준 2). 이미지는 서버에 이미 있는 것을 건너뛴다.
 * - 저장된 내용을 기준으로 옮긴다. 장면을 보내기 직전과 끝내기 직전에 저장된 집이 그대로인지 보고, 바뀌었으면 처음부터
 *   다시 맞춘다(기준 3). 서버는 끝내기 전까지 첫 장면을 바꿔 넣을 수 있다.
 * - 없거나 서버가 받지 않는 이미지는 무엇인지 돌려주고 멈춘다. 사용자가 빼고 옮기기로 하면 drop에 넣어 다시 부른다(기준 4).
 * - 메타데이터가 있는 옛 사진은 빼고 다시 저장해 새 id로 바꾸고, 보내는 장면의 참조를 모두 새 id로 고친다.
 *   이 기기의 집 문서는 고치지 않는다. 옮긴 뒤로는 둘을 맞추지 않는다.
 */

/** 옮기기 진행을 적는 이 기기의 문서 */
export const MOVE_PREFIX = 'move:'
export const moveDocumentName = (homeId: string, userId: string) => `${MOVE_PREFIX}${homeId}:${userId}`
export const isMoveDocument = (name: string) => name.startsWith(MOVE_PREFIX)

export interface MoveRecord {
  format: 1
  /** 서버에 보내는 요청 id. 같은 집, 같은 사람이면 끝날 때까지 같다. */
  requestId: string
  spaceId: string | null
  state: 'started' | 'done'
  /** 끝낸 시각(epoch ms) */
  movedAt?: number
  /** 빼고 옮긴 이미지(이 기기의 id) */
  dropped?: string[]
}

function parseRecord(data: unknown): MoveRecord | null {
  const r = (data ?? {}) as Partial<MoveRecord>
  if (r.format !== 1 || typeof r.requestId !== 'string' || (r.state !== 'started' && r.state !== 'done')) return null
  if (r.spaceId !== null && typeof r.spaceId !== 'string') return null
  return r as MoveRecord
}

/** 이 사람이 옮겼거나 옮기던 이 기기의 집들. 열쇠는 집 id */
export async function listMoveRecords(documents: DocumentStore, userId: string): Promise<Map<string, MoveRecord>> {
  const suffix = `:${userId}`
  const result = new Map<string, MoveRecord>()
  for (const { name } of await documents.list()) {
    if (!isMoveDocument(name) || !name.endsWith(suffix)) continue
    const record = parseRecord((await documents.load(name))?.data)
    if (record) result.set(name.slice(MOVE_PREFIX.length, -suffix.length), record)
  }
  return result
}

/** 서버로 옮길 수 없는 이미지 */
export interface ImageProblem {
  /** 이 기기의 이미지 id */
  imageId: string
  /** missing: 이 기기에 없다. rejected: 서버가 받지 않는다(code는 서버의 이유). deleted: 서버 공간에서 소유자가 완전히 지운 사진이다 */
  reason: 'missing' | 'rejected' | 'deleted'
  code?: string
  /** 이 이미지를 쓰는 곳 */
  uses: ImageUse[]
}
export type ImageUse = 'underlay' | 'photo' | 'furniture'

export type MoveStep = 'prepare' | 'images' | 'scene' | 'memos' | 'finish' | 'verify'
export interface MoveProgress { step: MoveStep; done?: number; total?: number }

export type MoveOutcome =
  /** skippedMemos: 서버가 건너뛴 메모 수(옮기는 사람이 쓰지 않은 메모. 남의 이름으로 넣지 않는다, M3-12) */
  | { status: 'done'; spaceId: string; dropped: string[]; skippedMemos: number }
  | { status: 'needsDecision'; problems: ImageProblem[] }

/** 메모 옮기기. 서버 메모 저장소(M3-12)는 주입한다. */
export interface MemoMove {
  local: MemoStore
  server(spaceId: string): MemoStore
}

export interface MoveDeps {
  documents: DocumentStore
  assets: AssetStore
  api: ServerApi
  user: Pick<ServerUser, 'id'>
  memos?: MemoMove | undefined
  newRequestId?: () => string
}

export interface MoveOptions {
  /** 사용자가 빼고 옮기기로 한 이미지(이 기기의 id) */
  drop?: ReadonlySet<string>
  /**
   * 지금까지의 기록을 버리고 서버에 새 집으로 옮긴다. 이미 옮긴 집을 다시 옮기거나(서버 집을 지웠거나 그 뒤 이 기기에서 고침),
   * 서버의 집이 이 기기의 집과 달라 MoveMismatchError가 났을 때 사용자가 고른다. 앞서 만든 서버 집은 그대로 둔다.
   */
  fresh?: boolean
  onProgress?(progress: MoveProgress): void
}

/**
 * 서버에서 옮기기는 끝났는데 서버의 집이 이 기기의 집과 다르다(대조 실패). 완료로 적지 않는다.
 * 끝낸 뒤 이 기기에 적기 전에 끊기고 그사이 이 기기에서 고친 경우 등이다. 사용자는 fresh로 새로 옮길 수 있다.
 */
export class MoveMismatchError extends UserError {
  override name = 'MoveMismatchError'
}

/** 저장된 집이 계속 바뀌면 이만큼 다시 맞춘 뒤 멈춘다. */
const MAX_ROUNDS = 5

/** 이 탭에서 옮기고 있는 집. 다른 탭은 기록의 수정 번호(CONFLICT)로 막힌다. */
const running = new Set<string>()

const newRequestId = () => `move-${createId().replaceAll(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 64)

export async function moveHome(deps: MoveDeps, homeId: string, options: MoveOptions = {}): Promise<MoveOutcome> {
  const recordName = moveDocumentName(homeId, deps.user.id)
  // 같은 탭에서 두 번 부르면 둘 다 기록이 없다고 보고 서버 집을 둘 만든다.
  if (running.has(recordName)) throw new UserError('이미 이 집을 옮기고 있습니다. 끝날 때까지 기다려 주세요.')
  running.add(recordName)
  try {
    return await moveOnce(deps, homeId, recordName, options)
  } finally {
    running.delete(recordName)
  }
}

async function moveOnce(deps: MoveDeps, homeId: string, recordName: string, options: MoveOptions): Promise<MoveOutcome> {
  const { documents, assets, api } = deps
  const progress = options.onProgress ?? (() => {})
  const drop = options.drop ?? new Set<string>()
  // 옮기는 동안 원래 이미지와 다시 저장한 이미지가 정리되지 않게 쥔다.
  const hold = assets.hold()
  const stored = await documents.load(recordName)
  let record = parseRecord(stored?.data)
  let recordRevision = stored?.revision ?? null
  const saveRecord = async (next: MoveRecord) => {
    try {
      recordRevision = (await documents.save(recordName, next, recordRevision)).revision
      record = next
    } catch (error) {
      if (error instanceof PlatformError && error.code === 'CONFLICT') throw new UserError('다른 탭에서 이 집을 옮기고 있습니다. 그 탭에서 끝날 때까지 기다려 주세요.', { cause: error })
      throw error
    }
  }
  const startRecord = () => saveRecord({ format: 1, requestId: (deps.newRequestId ?? newRequestId)(), spaceId: null, state: 'started' })

  try {
    if (options.fresh) await startRecord()
    // 끝낸 옮기기를 다시 부르면 서버를 묻지 않고 그 결과를 준다. 화면은 옮긴 집에 '다시 옮기기'(fresh)만 보인다.
    if (record?.state === 'done' && record.spaceId) return { status: 'done', spaceId: record.spaceId, dropped: record.dropped ?? [], skippedMemos: 0 }
    for (let round = 0; round < MAX_ROUNDS; round++) {
      progress({ step: 'prepare' })
      const saved = await documents.load(documentName(homeId))
      if (!saved) throw new UserError('이미 지워진 집입니다.')
      const home = parseHome(saved.data)
      const prepared = await prepareImages(assets, hold, home.scene, drop)
      if (prepared.problems.length > 0) return { status: 'needsDecision', problems: prepared.problems }
      const scene = prepared.scene
      const memoList = deps.memos ? await deps.memos.local.list({ homeId }) : []
      // 서버는 옮기는 사람이 쓰지 않은 메모를 받지 않는다(M3-12). 작성자가 없는 것(이 기기의 메모)은 옮기는 사람의 것이 된다.
      const mine = memoList.filter((m) => m.author === null || m.author.id === deps.user.id)
      const skippedMemos = memoList.length - mine.length

      if (!record) await startRecord()
      let move
      try {
        move = await api.startMove(record!.requestId, home.title)
      } catch (error) {
        // 옮기던 공간을 사용자가 서버에서 지웠다. 다시 옮기기를 누른 것이므로 새 요청으로 시작한다.
        if (!isServerError(error, 'GONE')) throw error
        await startRecord()
        move = await api.startMove(record!.requestId, home.title)
      }
      const spaceId = move.spaceId
      if (record!.spaceId !== spaceId) await saveRecord({ ...record!, spaceId })
      /** 서버 내용을 대조하고(계획 2.6) 맞을 때만 완료로 적는다. */
      const verifyAndFinish = async (commitId: string | null): Promise<MoveOutcome> => {
        progress({ step: 'verify' })
        await verify(api, deps.memos, spaceId, commitId, scene, mine)
        const dropped = [...prepared.dropped]
        await saveRecord({ ...record!, spaceId, state: 'done', movedAt: Date.now(), ...(dropped.length > 0 && { dropped }) })
        return { status: 'done', spaceId, dropped, skippedMemos }
      }
      // 서버에서는 끝났는데 이 기기에 적기 전에 끊겼다. 대조해 맞으면 끝낸다.
      if (move.state === 'done') return await verifyAndFinish(move.commitId)

      const rejected = await uploadImages(api, assets, spaceId, prepared, progress)
      if (rejected.length > 0) return { status: 'needsDecision', problems: rejected }

      if (!await unchanged(documents, homeId, saved.revision)) continue
      progress({ step: 'scene' })
      let token: string
      try {
        token = await api.putMoveScene(spaceId, record!.requestId, scene)
      } catch (error) {
        // 올린 이미지가 그사이 정리되었다(드물다). 다시 맞춘다.
        if (isServerError(error, 'MISSING_IMAGES')) continue
        throw readableError(error)
      }

      if (deps.memos) {
        progress({ step: 'memos' })
        await syncMemos(deps.memos, spaceId, mine)
      }

      // 끝내기 직전에 집과 메모가 그대로인지 본다. 바뀌었으면 처음부터 다시 맞춘다(기준 3).
      if (!await unchanged(documents, homeId, saved.revision)) continue
      if (deps.memos && !sameValue(memoContents(await deps.memos.local.list({ homeId })), memoContents(memoList))) continue
      progress({ step: 'finish' })
      let finished
      try {
        finished = await api.finishMove(spaceId, record!.requestId, token)
      } catch (error) {
        if (isServerError(error, 'SCENE_CHANGED')) continue
        throw error
      }
      return await verifyAndFinish(finished.commitId)
    }
    throw new UserError('옮기는 동안 이 집이 계속 바뀌었습니다. 다른 탭에서 편집을 멈춘 뒤 다시 옮겨 주세요. 지금까지 한 것은 이어서 합니다.')
  } finally {
    await hold.release().catch(() => {})
  }
}

/** 서버의 첫 커밋 장면과 메모가 보낸 것과 같은지 본다. 다르면 MoveMismatchError */
async function verify(api: ServerApi, memos: MemoMove | undefined, spaceId: string, commitId: string | null, scene: Scene, mine: readonly Memo[]) {
  const mismatch = () => new MoveMismatchError('서버에 저장된 집이 이 기기의 집과 다릅니다. 이 기기의 집은 그대로 있습니다. 새 서버 집으로 다시 옮길 수 있습니다.')
  if (!commitId) throw mismatch()
  const { scene: onServer } = await api.commit(spaceId, commitId)
  let parsed: Scene
  try {
    parsed = parseScene(onServer)
  } catch {
    throw mismatch()
  }
  if (!sameValue(parsed, scene)) throw mismatch()
  if (!memos) return
  const there = new Map((await memos.server(spaceId).list({ homeId: spaceId })).map((m) => [m.id, m]))
  if (mine.some((m) => !there.has(m.id) || !sameValue(memoContent(there.get(m.id)!), memoContent(m)))) throw mismatch()
}

async function unchanged(documents: DocumentStore, homeId: string, revision: string): Promise<boolean> {
  return (await documents.load(documentName(homeId)))?.revision === revision
}

interface Prepared {
  scene: Scene
  problems: ImageProblem[]
  /** 서버로 보낼 이미지: 새 id와 이 기기의 원래 id */
  uploads: { id: string; original: string }[]
  dropped: Set<string>
  uses: Map<string, ImageUse[]>
}

/** 장면의 이미지를 모으고, 메타데이터가 있는 것은 빼서 새 id로 저장한다. 보낼 장면은 새 id를 가리킨다. */
async function prepareImages(assets: AssetStore, hold: ReturnType<AssetStore['hold']>, scene: Scene, drop: ReadonlySet<string>): Promise<Prepared> {
  const uses = imageUses(scene)
  await hold.add(uses.keys())
  const rename = new Map<string, string | null>()
  const problems: ImageProblem[] = []
  const uploads: Prepared['uploads'] = []
  const dropped = new Set<string>()
  for (const [id, where] of uses) {
    if (drop.has(id)) {
      rename.set(id, null)
      dropped.add(id)
      continue
    }
    const blob = await assets.get(id)
    if (!blob) {
      problems.push({ imageId: id, reason: 'missing', uses: where })
      continue
    }
    const clean = await withoutMetadata(blob)
    const next = clean === blob ? id : await assets.put(clean, hold)
    rename.set(id, next)
    uploads.push({ id: next, original: id })
  }
  const changed = [...rename].some(([from, to]) => from !== to)
  return { scene: changed ? replaceImages(scene, (id) => (rename.has(id) ? rename.get(id)! : id)) : scene, problems, uploads, dropped, uses }
}

function imageUses(scene: Scene): Map<string, ImageUse[]> {
  const uses = new Map<string, ImageUse[]>()
  const add = (id: string, use: ImageUse) => {
    const list = uses.get(id) ?? []
    if (!list.includes(use)) list.push(use)
    uses.set(id, list)
  }
  for (const level of Object.values(scene.levels)) if (level.underlay) add(level.underlay.imageId, 'underlay')
  for (const photo of Object.values(scene.photos)) add(photo.imageId, 'photo')
  for (const version of Object.values(scene.furnitureVersions)) if (version.image) add(version.image.imageId, 'furniture')
  // 위에서 빠진 종류가 생기면 장면 전체 목록(sceneImages)이 잡는다.
  for (const { imageId } of sceneImages(scene)) if (!uses.has(imageId)) add(imageId, 'photo')
  return uses
}

/** 서버 공간에 없는 이미지만 올린다. 서버가 받지 않는 것은 모아 돌려주고, 끊김이나 서버 오류는 던진다. */
async function uploadImages(api: ServerApi, assets: AssetStore, spaceId: string, prepared: Prepared, progress: (p: MoveProgress) => void): Promise<ImageProblem[]> {
  const ids = [...new Set(prepared.uploads.map((u) => u.id))]
  progress({ step: 'images', done: 0, total: ids.length })
  const status = ids.length > 0 ? await api.imageUrls(spaceId, ids) : {}
  const problems: ImageProblem[] = []
  let done = 0
  for (const { id, original } of prepared.uploads) {
    const uses = prepared.uses.get(original) ?? []
    const state = status[id]?.status
    if (state === 'deleted') problems.push({ imageId: original, reason: 'deleted', uses })
    else if (state !== 'ok') {
      const blob = await assets.get(id)
      if (!blob) {
        problems.push({ imageId: original, reason: 'missing', uses })
      } else {
        try {
          await api.uploadImage(spaceId, blob, id.split(':')[0])
        } catch (error) {
          if (!(error instanceof ServerError) || error.status >= 500 || error.status === 429 || error.status === 401) throw readableError(error)
          problems.push({ imageId: original, reason: error.code === 'PHOTO_DELETED' ? 'deleted' : 'rejected', code: error.code, uses })
        }
      }
    }
    done += 1
    progress({ step: 'images', done, total: ids.length })
  }
  return problems
}

/** 메모에서 옮겨야 하는 내용. 작성자, 시각, 작성 당시 브랜치는 서버가 정한다. */
const memoContent = (m: Memo) => ({ id: m.id, text: m.text, target: m.target, place: m.place, done: m.done })
const memoContents = (list: readonly Memo[]) => list.map(memoContent).sort((a, b) => (a.id < b.id ? -1 : 1))

/**
 * 서버 공간의 메모를 이 기기의 메모(mine)와 같게 맞춘다. 없는 것은 넣고, 내용이 다른 것은 고치고, 이 기기에 없는 것은 지운다.
 * 끝내기 전의 서버 집은 옮기는 사람만 쓰므로 서버 쪽 메모는 모두 앞선 시도가 넣은 것이다. 그래서 끊긴 뒤 이 기기에서
 * 메모를 고치거나 지워도 이어서 옮길 수 있다(같은 id의 다른 내용을 restore하면 DUPLICATE가 된다).
 */
async function syncMemos(memos: MemoMove, spaceId: string, mine: readonly Memo[]): Promise<void> {
  const server = memos.server(spaceId)
  const there = new Map((await server.list({ homeId: spaceId })).map((m) => [m.id, m]))
  const fresh = mine.filter((m) => !there.has(m.id))
  if (fresh.length > 0) await server.restore(fresh.map((memo) => ({ ...memo, homeId: spaceId })))
  for (const memo of mine) {
    const current = there.get(memo.id)
    if (!current) continue
    if (current.text !== memo.text || !sameValue(current.target, memo.target)) {
      await server.update(memo.id, { text: memo.text, target: memo.target, place: memo.place })
    } else if (!sameValue(current.place, memo.place)) {
      await server.setPlace(memo.id, memo.place)
    }
    if (current.done !== memo.done) await server.setDone(memo.id, memo.done)
  }
  const ids = new Set(mine.map((m) => m.id))
  for (const id of there.keys()) if (!ids.has(id)) await server.remove(id)
}

/** 사람이 읽을 수 있는 오류로 바꾼다. 끊김과 서버 오류는 이어서 할 수 있다고 알린다. */
function readableError(error: unknown): unknown {
  if (error instanceof ServerError && error.status === 401) return new UserError('로그인이 풀렸습니다. 다시 로그인한 뒤 이어서 옮겨 주세요.', { cause: error })
  if (error instanceof ServerError && error.code === 'DISK_FULL') return new UserError('서버 저장 공간이 부족해 지금은 옮길 수 없습니다. 이 기기의 집은 그대로 있으니 나중에 이어서 옮겨 주세요.', { cause: error })
  if (error instanceof ServerError && error.code === 'TOO_BIG') return new UserError('서버에 두기에는 너무 큰 집입니다. 벽이나 요소의 수를 줄인 뒤 옮겨 주세요.', { cause: error })
  if (error instanceof ServerError && (error.code === 'INVALID_SCENE' || error.code === 'NEWER')) return new UserError('서버가 이 집의 내용을 받지 않았습니다.', { cause: error })
  return error
}

/** 키 순서와 undefined 필드를 보지 않고 값이 같은지 */
export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]))
  }
  return value
}
