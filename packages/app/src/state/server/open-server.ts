import {
  createWebSocketTransport, openCollabClient, type CollabClient, type PendingStore, type TabCoordinator, type Transport,
} from '@home-renderer/collab'
import { UserError } from '../errors.ts'
import { isServerError, OfflineError, type ServerApi, type ServerSpace } from './api.ts'
import { ServerHomeSession } from './live-session.ts'
import { isOwnMerge, latestMerge } from './merge.ts'
import { READER_TEXT } from './live-text.ts'
import { ServerImages } from './server-images.ts'
import { OUTDATED } from './outdated.ts'

/** 서버가 권한 없음으로 연결을 닫을 때의 코드(server/src/live.ts CLOSE_FORBIDDEN) */
export const CLOSE_FORBIDDEN = 4403
/** 서버에 닿지 않아 장면을 받지 못할 때 기다리는 최대 시간 */
const OPEN_TIMEOUT_MS = 30_000

/** 방 하나를 가리키는 collab의 문자열. 저장소와 탭 조율이 이것으로 방을 나눈다. */
export const roomOf = (spaceId: string, branchId: string) => `${spaceId}/${branchId}`

/** 실시간 편집 주소(같은 출처). 로그인 정보는 쿠키로 간다. */
export function liveUrl(location: Pick<Location, 'protocol' | 'host'>, spaceId: string, branchId: string): string {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
  return `${scheme}://${location.host}/api/spaces/${encodeURIComponent(spaceId)}/branches/${encodeURIComponent(branchId)}/live`
}

/**
 * 서버의 WebSocket. 서버는 권한 없음을 closed(FORBIDDEN) 메시지와 닫기 코드 4403으로 함께 알린다.
 * 메시지를 받기 전에 연결이 닫히면(닫히는 중에 보낸 메시지를 잃은 경우) 코드만 남으므로 같은 메시지로 바꿔 전한다.
 */
export function liveTransport(url: string, inner: Transport = createWebSocketTransport(url)): Transport {
  return (handlers) => {
    let closedSeen = false
    return inner({
      open: handlers.open,
      message: (message) => {
        if (message.type === 'closed') closedSeen = true
        handlers.message(message)
      },
      close: (info) => {
        if (info.code === CLOSE_FORBIDDEN && !closedSeen) handlers.message({ type: 'closed', reason: 'FORBIDDEN' })
        handlers.close(info)
      },
    })
  }
}

/** 서버 집을 여는 데 쓰는 것. 저장소와 탭 조율은 탭마다 하나를 나눠 쓴다. */
export interface LiveDeps {
  api: ServerApi
  store: PendingStore
  tabs: TabCoordinator
  /** 방의 연결을 만든다. 기본은 liveTransport(liveUrl(location, ...)) */
  transport?: (spaceId: string, branchId: string) => Transport
  /** 기다리기를 그만둘지 묻는다(사용자가 다른 화면으로 갔다). */
  cancelled?: () => boolean
  openTimeoutMs?: number
}

/**
 * 방 하나에 연결하고 장면을 받을 때까지 기다린다. 이 브라우저에 받아 둔 장면이 있으면 끊겨 있어도 바로 끝난다.
 * 권한이 없거나 브랜치가 없거나 앱 버전이 맞지 않으면 닫고 UserError를 던진다.
 */
export async function connectRoom(deps: LiveDeps, spaceId: string, branchId: string): Promise<CollabClient> {
  const transport = deps.transport?.(spaceId, branchId) ?? liveTransport(liveUrl(location, spaceId, branchId))
  const client = await openCollabClient({ room: roomOf(spaceId, branchId), transport, store: deps.store, tabs: deps.tabs })
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(new UserError('서버에 닿지 않아 집을 열지 못했습니다. 연결을 확인한 뒤 다시 열어 주세요.')), deps.openTimeoutMs ?? OPEN_TIMEOUT_MS)
      const poll = setInterval(() => { if (deps.cancelled?.()) finish(new UserError('열기를 그만두었습니다.')) }, 200)
      const finish = (error?: Error) => {
        clearTimeout(timer)
        clearInterval(poll)
        stop()
        if (error) reject(error)
        else resolve()
      }
      const check = () => {
        const { ready, status } = client.state
        if (status === 'forbidden') {
          void forgetSpaceScenes(deps.store, spaceId)
          finish(new UserError('이 집을 열 권한이 없습니다. 소유자가 내보냈거나, 읽기 권한만 있거나, 지워진 집일 수 있습니다.'))
        } else if (status === 'branch-gone') finish(new UserError('이 브랜치는 지워졌습니다.'))
        else if (status === 'outdated') finish(new UserError(OUTDATED.open))
        else if (ready) finish()
      }
      const stop = client.on(check)
      check()
    })
  } catch (error) {
    await client.close()
    throw error
  }
  return client
}

/**
 * 이 기기에 둔 그 공간의 장면 사본(모든 브랜치)을 지운다. 볼 권한이 없어진 집을 이 기기에 남기지 않는다.
 * 보내지 못한 변경은 사용자가 파일로 저장하거나 버리기로 고를 때까지 남긴다.
 */
export function forgetSpaceScenes(store: PendingStore, spaceId: string): Promise<void> {
  return store.removeScenes((room) => room.startsWith(`${spaceId}/`)).catch(() => {})
}

/** 서버 집의 이름과 내 역할. 서버에 닿지 못하면 null(받아 둔 장면으로 연다). 볼 수 없는 집이면 UserError */
async function spaceInfo(deps: LiveDeps, spaceId: string): Promise<ServerSpace | null> {
  try {
    return await deps.api.space(spaceId)
  } catch (error) {
    if (error instanceof OfflineError || (isServerError(error) && error.status >= 500)) return null
    if (isServerError(error) && error.status === 401) throw new UserError('로그인이 풀렸습니다. 첫 화면에서 다시 로그인해 주세요.')
    await forgetSpaceScenes(deps.store, spaceId)
    throw new UserError('이 집을 열 권한이 없습니다. 소유자가 내보냈거나 지워진 집일 수 있습니다.', { cause: error })
  }
}

/** 읽기 권한만 있는 집. 편집 화면 대신 마지막 커밋 보기 화면(M3-15)으로 연다. */
export class ReaderOnlyError extends UserError {
  override name = 'ReaderOnlyError'
}

/** 서버 집을 편집 화면으로 연다(M3-14). 이 기기의 집과 같은 편집 화면을 쓴다. 읽기 권한이면 ReaderOnlyError */
export async function openServerHome(deps: LiveDeps, spaceId: string, branchId: string): Promise<ServerHomeSession> {
  const info = await spaceInfo(deps, spaceId)
  if (info?.role === 'reader') throw new ReaderOnlyError(READER_TEXT)
  const client = await connectRoom(deps, spaceId, branchId)
  const images = new ServerImages(deps.api, spaceId)
  return new ServerHomeSession({
    client, spaceId, branchId, title: info?.name ?? '서버의 집', role: info?.role ?? null, images,
    openBranch: (other) => connectRoom({ ...deps, cancelled: () => false }, spaceId, other),
    attach: (ids) => deps.api.attachImages(spaceId, ids),
    forgetScenes: () => forgetSpaceScenes(deps.store, spaceId),
    renameSpace: (name) => deps.api.renameSpace(spaceId, name),
    latestMerge: () => latestMerge(deps.api, spaceId, branchId),
    mergingHere: () => isOwnMerge(spaceId, branchId),
    checkSignedIn: async () => {
      try {
        return (await deps.api.session()) !== null
      } catch {
        return null
      }
    },
  })
}
