import type { Platform } from '@home-renderer/platform'
import { useEffect, useEffectEvent, useState } from 'react'
import { requestPersistence } from './browser.ts'
import { commitInput, discardHome, openHome, type Desk, type OpenHome } from './state/desk.ts'
import { errorMessage } from './state/errors.ts'
import type { Home } from './state/homes.ts'
import { ImageUrls } from './state/images.ts'
import { localMemoStore, memoryMemoStore } from './state/local-memos.ts'
import { memoJump } from './state/memos.ts'
import { pageRoute, routeId, routeKey, routeOf, serverRoute, serverRouteOf, viewRouteOf, type PageRoute } from './state/route.ts'
import { takeShareToken } from './state/share-entry.ts'
import { openServerHome, ReaderOnlyError } from './state/server/open-server.ts'
import { ServerLibrary } from './state/server/server-library.ts'
import { LocalHomeSession, type HomeSession } from './state/session.ts'
import { useStore } from './state/store.ts'
import { AgentDialog } from './ui/Agent.tsx'
import { Editor } from './ui/Editor.tsx'
import { DialogGuard } from './ui/DialogGuard.tsx'
import { Guard } from './ui/Guard.tsx'
import { MemosPage } from './ui/Memos.tsx'
import { Modal } from './ui/Modal.tsx'
import { ReadView } from './ui/ReadView.tsx'
import { JoinScreen, ShareEntryScreen, shareProblem, type ShareEntry } from './ui/ShareEntry.tsx'
import { Start } from './ui/Start.tsx'
import { Notices, notify, notifyError } from './ui/toasts.tsx'
import type { ServerSide } from './ui/Server.tsx'

/** 열린 집의 열쇠. 주소의 열쇠(routeKey)와 같으면 그 집이 열려 있다. */
const homeKey = (session: HomeSession) =>
  session.live ? `server:${session.live.spaceId}/${session.live.branchId}` : `home:${session.getSnapshot().id}`
/** 열린 집의 주소 */
const routeOfSession = (session: HomeSession) =>
  session.live ? serverRouteOf(session.live.spaceId, session.live.branchId) : routeOf(session.getSnapshot().id)

export function App({ desk, server, createMemory }: { desk: Desk; server: ServerSide; createMemory(): Platform }) {
  const workspace = useStore(desk.workspace)
  const { platform, temporary } = workspace
  const open = useStore(desk)
  const [state, setState] = useState<'ready' | 'loading' | { problem: string }>(routeKey() === null ? 'ready' : 'loading')
  const { serial } = desk
  const [leaving, setLeaving] = useState<'unsaved' | 'busy' | null>(null)
  /** 집을 열지 않는 화면(보기, 모든 메모, 링크로 들어오기) */
  const [page, setPage] = useState<PageRoute | null>(null)
  /** 공유 주소로 연 링크의 처리 */
  const [share, setShare] = useState<ShareEntry | null>(null)
  const memoStore = temporary ? memoryMemoStore() : localMemoStore()

  const show = (next: OpenHome | null) => {
    desk.show(next)
    setState('ready')
  }

  const follow = useEffectEvent(async () => {
    const mine = ++desk.turn
    const key = routeKey()
    // 메모 목록에서 누른 이동은 그 집을 여는 주소에서만 쓴다. 다른 곳으로 가면 버린다(열지 못한 집을 나중에 열 때 옛 위치로 가지 않게).
    if (memoJump.get() && memoJump.get()!.key !== key) memoJump.set(null)
    const now = desk.get()
    // 보기·메모·들어오기 화면에서 첫 화면으로 돌아올 때도(열린 집이 없어 아래에서 바로 끝난다) 페이지를 바꿔야 한다.
    setPage(pageRoute())
    if ((now && homeKey(now.session) === key) || (!now && key === null)) {
      if (!now) setState('ready')
      return
    }
    if (now) {
      commitInput()
      const saved = await now.session.flush()
      if (mine !== desk.turn) return
      if (!saved || now.session.busy) {
        history.pushState(null, '', routeOfSession(now.session))
        setLeaving(saved ? 'busy' : 'unsaved')
        return
      }
    }
    const nextPage = pageRoute()
    if (key === null || nextPage) return show(null)
    setState('loading')
    const remote = serverRoute()
    if (remote) return void openRemote(remote.spaceId, remote.branchId, mine)
    const id = routeId()!
    try {
      const next = await openHome(platform, id, desk.tab)
      if (mine !== desk.turn) return void (next && discardHome(next))
      if (next) show(next)
      else setState({ problem: '이 브라우저에 없는 집입니다. 지웠거나 다른 기기에서 만든 집일 수 있습니다.' })
    } catch (error) {
      if (mine === desk.turn) setState({ problem: errorMessage(error) })
    }
  })
  /** 서버 집을 연다(M3-14). 이 기기의 집과 같은 편집 화면이며, 가구는 서버 라이브러리를 쓴다. */
  const openRemote = async (spaceId: string, branchId: string, mine: number) => {
    if (!server.live) return setState({ problem: '이 브라우저에서는 서버의 집을 열 수 없습니다.' })
    try {
      const session = await openServerHome({ api: server.api, ...server.live, cancelled: () => mine !== desk.turn }, spaceId, branchId)
      if (mine !== desk.turn) return void session.dispose()
      const library = new ServerLibrary(server.api, platform.files, (name, message) => notify(`${name}: ${message}`, { error: true }))
      show({ session, images: session.live.images, tool: 'select', library: library.forHome() })
    } catch (error) {
      if (mine !== desk.turn) return
      // 읽기 권한이면 편집 화면 대신 마지막 커밋을 보는 화면으로 바꾼다. 뒤로 가기가 다시 여기로 오지 않게 바꿔 넣는다.
      memoJump.set(null)
      if (error instanceof ReaderOnlyError) return location.replace(viewRouteOf(spaceId))
      setState({ problem: errorMessage(error) })
    }
  }
  /**
   * 공유 주소(#share=<토큰>)를 연다(M3-11, M3-15). 토큰은 주소에서 지우고 서버에 본문으로만 보낸다.
   * 읽기 링크는 보기 화면, 로그인한 사람의 쓰기 링크는 그 집의 편집 화면, 로그인 전이면 로그인 안내로 간다.
   */
  const openShare = async (token: string) => {
    setShare({ phase: 'opening' })
    try {
      const opened = await server.api.openShare(token)
      if (opened.kind === 'read') {
        setShare(null)
        location.hash = viewRouteOf(opened.spaceId)
      } else if (!opened.signedIn) {
        setShare({ phase: 'signIn', token })
      } else {
        notify(`‘${opened.name}’ 집에 들어왔습니다.`)
        setShare(null)
        void server.account.refresh()
        location.hash = opened.role === 'reader' ? viewRouteOf(opened.spaceId) : serverRouteOf(opened.spaceId)
      }
    } catch (error) {
      setShare({ phase: 'failed', message: shareProblem(error) })
    }
  }
  useEffect(() => {
    const token = takeShareToken()
    const onHash = () => void follow()
    onHash()
    if (token) void openShare(token)
    // 창을 닫거나 새로 고쳐서 지난번에 정리하지 못한 이미지를 지운다.
    desk.clean()
    const onChange = () => {
      // 공유 주소를 다시 열면(같은 탭에 다른 링크를 붙여 넣는 등) 그 링크를 처리한다.
      const again = takeShareToken()
      if (again) void openShare(again)
      else setShare(null)
      onHash()
    }
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])

  const create = (home: Home, images = new ImageUrls(platform.assets), tool: OpenHome['tool'] = 'select') => {
    // 이미 집이 열렸으면 먼저 누른 것만 따른다.
    if (desk.get()) return void images.close().then(desk.clean)
    desk.turn += 1
    const session = LocalHomeSession.create(platform.documents, home)
    show({ session, images, tool })
    location.hash = routeOf(session.getSnapshot().id)
    if (!temporary) requestPersistence()
  }
  /** 다른 탭에서 저장한 내용으로 다시 연다. 지금 편집은 버린다. */
  const reload = async () => {
    const { id } = desk.get()!.session.getSnapshot()
    const mine = ++desk.turn
    const next = await openHome(platform, id, desk.tab)
    if (mine !== desk.turn) return void (next && discardHome(next))
    if (next) show(next)
    else leave()
  }
  const leave = () => {
    desk.turn += 1
    setLeaving(null)
    show(null)
    location.hash = routeOf(null)
  }
  const exportHome = async () => {
    try {
      const missing = await desk.backup()
      notify(missing > 0 ? `백업 파일을 만들었습니다. 저장소에서 찾지 못한 이미지 ${missing}장은 빠졌습니다.` : '백업 파일을 만들었습니다.', { error: missing > 0 })
    } catch (error) {
      notifyError(error)
    }
  }

  return (
    <>
      {/* 열린 집과 떠나기 전 물음은 이 컴포넌트와 Desk가 쥐고, 그리는 일은 모두 Guard 안에서 한다. 화면이 잘못되어도 집은 남는다. */}
      <Guard key={serial} what={open ? '편집 화면' : '첫 화면'}
        {...((open || page) && { close: { label: '내 집 목록으로', run: () => { location.hash = routeOf(null) } } })}>
        {open ? (
          <Editor key={serial} home={open} workspace={workspace} files={platform.files} temporary={temporary} onExport={exportHome} onReload={reload}
            server={server} memos={memoStore}
            onLeave={() => { location.hash = routeOf(null) }}
            onMoved={(id) => { if (desk.get()?.session.getSnapshot().id === id) history.replaceState(null, '', routeOf(id)) }}
            onSignIn={() => server.account.signIn(location)}
            onOpenBranch={(spaceId, branchId) => { location.hash = serverRouteOf(spaceId, branchId) }} />
        ) : share ? <ShareEntryScreen entry={share} server={server} onLeave={() => { setShare(null); location.hash = routeOf(null) }} />
          : page && state === 'ready' ? (
            page.type === 'view' ? <ReadView key={page.spaceId} api={server.api} spaceId={page.spaceId} onLeave={() => { location.hash = routeOf(null) }} />
              : page.type === 'memos' ? <MemosPage server={server} documents={platform.documents} localStore={memoStore} onLeave={() => { location.hash = routeOf(null) }} />
              : <JoinScreen server={server} onLeave={() => { location.hash = routeOf(null) }} />
          ) : state === 'loading' ? <p className="part-message" role="status">{serverRoute() ? '서버의 집을 여는 중입니다. 연결되면 바로 보입니다…' : '집을 여는 중입니다…'}</p>
          : state !== 'ready' ? (
            <div className="part-message" role="alert">
              <p>{state.problem}</p>
              <button type="button" className="main" onClick={() => { location.hash = routeOf(null) }}>내 집 목록으로</button>
            </div>
          ) : <Start key={String(temporary)} desk={desk} server={server} onWorkWithoutSaving={() => desk.workWithoutSaving(createMemory())} onCreate={create} onOpen={(id) => { location.hash = routeOf(id) }} />}
      </Guard>
      <DialogGuard current={leaving} onClose={() => setLeaving(null)}>
        {leaving === 'busy' && open && (
          <Modal title="아직 올리는 중입니다" onClose={() => setLeaving(null)} actions={(
            <>
              <button type="button" className="danger" onClick={async () => {
                // 묻는 사이에 끝난 것은 저장하고 나간다.
                if (await open.session.flush()) leave()
                else setLeaving('unsaved')
              }}>그만두고 나가기</button>
              <button type="button" className="main" autoFocus onClick={() => setLeaving(null)}>계속 편집</button>
            </>
          )}>
            <p>지금 나가면 아직 올리지 못한 사진이나 평면도는 이 집에 붙지 않습니다.</p>
          </Modal>
        )}
        {leaving === 'unsaved' && open && (
          <Modal title="아직 저장하지 못한 내용이 있습니다" onClose={() => setLeaving(null)} actions={(
            <>
              <button type="button" className="danger" onClick={leave}>저장하지 않고 나가기</button>
              {!open.session.live && <button type="button" onClick={() => void exportHome()}>백업 파일로 내보내기</button>}
              <button type="button" onClick={async () => { if (await open.session.flush()) leave() }}>다시 저장하고 나가기</button>
              <button type="button" className="main" autoFocus onClick={() => setLeaving(null)}>계속 편집</button>
            </>
          )}>
            <LeaveReason session={open.session} />
          </Modal>
        )}
      </DialogGuard>
      <AgentDialog />
      <Notices />
    </>
  )
}

function LeaveReason({ session }: { session: HomeSession }) {
  const { save, live } = session.getSnapshot()
  if (live) return <p>보내지 못한 변경을 이 브라우저에 저장하지 못했습니다. 지금 나가면 그 변경이 사라질 수 있습니다.</p>
  return (
    <p>
      {save.type === 'failed' ? `${save.message} ` : save.type === 'conflict' ? '다른 탭에서 이 집이 바뀌어 저장을 멈췄습니다. ' : ''}
      지금 나가면 저장하지 못한 편집이 사라집니다.
    </p>
  )
}
