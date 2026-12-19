import { createHttpMemoStore } from '@home-renderer/server/memo-client'
import { MemoBoard, MemoComposer, type MemoPermissions } from '@home-renderer/memo'
import { placeUpdates, type Memo, type MemoNavigation, type MemoStore } from '@home-renderer/memo/core'
import { placeOf } from '@home-renderer/mcp'
import type { DocumentStore } from '@home-renderer/platform'
import type { Scene, Selection } from '@home-renderer/scene-core'
import { useEffect, useMemo, useState } from 'react'
import { listHomes } from '../state/homes.ts'
import { combinedMemoStore, memoJump, memoPermissions, memoTargetOf, sceneResolver } from '../state/memos.ts'
import { routeOf, serverRouteOf } from '../state/route.ts'
import type { ServerRole, ServerSpace } from '../state/server/api.ts'
import { serverMessage } from '../state/server/server-library.ts'
import { useStore } from '../state/store.ts'
import { useOpenLink } from './links.ts'
import { Modal } from './Modal.tsx'
import type { ServerSide } from './Server.tsx'

/**
 * 편집 화면의 메모 창(MM-1~4): 고른 것(없으면 집 전체)에 메모 쓰기와 이 집의 메모 목록.
 * 목록의 '위치로 이동'은 창을 닫고 그 자리로 간다. 지금 브랜치에 없는 대상은 '대상 없음'으로 보인다.
 */
export function MemoDialog({ store, homeId, title, scene, selection, permissions, canWrite, onNavigate, onClose }: {
  store: MemoStore
  homeId: string
  title: string
  scene: Scene
  selection: Selection
  permissions?: ((memo: Memo) => MemoPermissions) | undefined
  /** 새 메모를 쓸 수 있는지(서버 집의 쓰기 권한) */
  canWrite: boolean
  onNavigate(navigation: MemoNavigation): void
  onClose(): void
}) {
  const resolve = useMemo(() => sceneResolver(homeId, scene), [homeId, scene])
  const openLink = useOpenLink()
  const target = memoTargetOf(selection)
  const found = placeOf(scene, target)
  // 마지막으로 알던 위치를 지금 장면으로 적어 둔다. 대상이 나중에 없어져도 그 자리로 가고, 열지 않은 집에서도 방으로 거른다.
  useEffect(() => {
    if (!canWrite) return
    let alive = true
    store.list({ homeId }).then(async (memos) => {
      for (const { id, place } of placeUpdates(memos, resolve)) {
        if (!alive) return
        await store.setPlace(id, place).catch(() => {})
      }
    }, () => {})
    return () => { alive = false }
  }, [store, homeId, resolve, canWrite])
  return (
    <Modal title={`‘${title}’ 메모`} className="panel memos" onClose={onClose} actions={<button type="button" onClick={onClose}>닫기</button>}>
      {canWrite && (
        <MemoComposer key={JSON.stringify(target)} store={store} homeId={homeId} target={target} place={found?.place ?? null} />
      )}
      {canWrite && target.kind === 'home' && <p className="hint">평면도나 3D에서 가구, 방, 벽을 고른 뒤 메모를 열면 그것에 메모를 붙입니다.</p>}
      <MemoBoard store={store} homes={{ [homeId]: title }} homeId={homeId} resolve={resolve} onNavigate={onNavigate} onOpenLink={openLink} {...(permissions && { permissions })} />
    </Modal>
  )
}

interface MemoHome { id: string; name: string; server: ServerSpace | null }

/**
 * 모든 집의 메모(MM-3, #/memos). 이 기기의 집과 내가 쓰기 이상인 서버 집의 메모를 한 페이지에서 거른다.
 * 누르면 그 집을 열고 3D의 그 위치로 간다(M3-15 기준 3). 서버 집은 main 브랜치로 연다.
 */
export function MemosPage({ server, documents, localStore, onLeave }: {
  server: ServerSide
  documents: DocumentStore
  localStore: MemoStore
  onLeave(): void
}) {
  const account = useStore(server.account)
  const userId = account.status === 'signedIn' ? account.user.id : null
  const openLink = useOpenLink()
  const [homes, setHomes] = useState<MemoHome[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    document.title = '모든 메모 - 우리 집 3D'
    let alive = true
    ;(async () => {
      const local = await listHomes(documents).catch(() => [])
      let spaces: ServerSpace[] = []
      if (userId) {
        try {
          spaces = await server.api.spaces()
        } catch (error) {
          if (alive) setProblem(`서버 집의 메모를 읽지 못했습니다. ${serverMessage(error)}`)
        }
      }
      if (!alive) return
      setHomes([
        ...local.flatMap((h) => (h.home ? [{ id: h.id, name: h.home.title, server: null }] : [])),
        // 읽기 권한자에게는 메모가 보이지 않는다(M3-12).
        ...spaces.filter((s) => s.role !== 'reader').map((s) => ({ id: s.id, name: s.name, server: s })),
      ])
    })()
    return () => { alive = false }
  }, [documents, userId])

  const remote = homes?.filter((h) => h.server) ?? []
  const key = remote.map((h) => h.id).join(' ')
  const store = useMemo(() => {
    const parts = [
      { homeIds: null, store: localStore },
      ...remote.map((h) => ({ homeIds: () => [h.id], store: createHttpMemoStore({ spaceId: h.id, branch: () => 'main', retryFor: 5_000 }) })),
    ]
    return combinedMemoStore(parts)
  }, [localStore, key])
  const names = useMemo(() => Object.fromEntries((homes ?? []).map((h) => [h.id, h.name])), [homes])
  const roles = useMemo(() => new Map<string, ServerRole>(remote.map((h) => [h.id, h.server!.role])), [key])
  const permissions = useMemo(() => (memo: Memo) => (roles.has(memo.homeId)
    ? memoPermissions(userId, roles.get(memo.homeId)!)(memo)
    : { edit: true, remove: true, done: true }), [roles, userId])

  const navigate = (navigation: MemoNavigation) => {
    const home = homes?.find((h) => h.id === navigation.homeId)
    if (!home) return
    const key = home.server ? `server:${home.id}/main` : `home:${home.id}`
    memoJump.set({ key, navigation, at: Date.now() })
    location.hash = home.server ? serverRouteOf(home.id) : routeOf(home.id)
  }

  return (
    <main className="memos-page">
      <header>
        <button type="button" onClick={onLeave}>내 집 목록으로</button>
        <h1>모든 메모</h1>
      </header>
      {problem && <p role="alert">{problem}</p>}
      {!homes ? <p role="status">메모를 읽는 중…</p> : (
        <MemoBoard store={store} homes={names} onNavigate={navigate} permissions={permissions} onOpenLink={openLink} />
      )}
    </main>
  )
}
