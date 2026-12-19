import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { applyChanges } from '@home-renderer/scene-core'
import { useEffect, useEffectEvent, useRef, useState, type MouseEvent } from 'react'
import { decodeImage } from '../browser.ts'
import { agentSettings } from '../state/agent-settings.ts'
import { restoreBackup } from '../state/backup.ts'
import type { ImageReport } from '../state/cleanup.ts'
import type { Desk, OpenHome } from '../state/desk.ts'
import { errorMessage, isBlocked, isConflict } from '../state/errors.ts'
import { placeUnderlay } from '../state/guide.ts'
import { MAX_TITLE, blankScene, documentName, listHomes, renameHome, uniqueTitle, type Home, type HomeSummary } from '../state/homes.ts'
import { ImageUrls } from '../state/images.ts'
import { localMemoStore, memoryMemoStore, restoreMemoExtensions } from '../state/local-memos.ts'
import { useStore } from '../state/store.ts'
import { AgentLine, useAgentLink } from './Agent.tsx'
import { DialogGuard } from './DialogGuard.tsx'
import { LicensesDialog } from './Licenses.tsx'
import { Modal } from './Modal.tsx'
import { AgentTokensDialog } from './ServerAgents.tsx'
import { formatTime } from './time.ts'
import { UploadDialog, pickPlan } from './UploadDialog.tsx'
import { MEMOS_ROUTE, serverRouteOf, viewRouteOf } from '../state/route.ts'
import { LibraryMoveDialog, MoveDialog, ServerSection, useServerHomes, type ServerSide } from './Server.tsx'
import { notify, notifyError } from './toasts.tsx'

const formatSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`

/** 쓰지 않는 이미지가 남아 있을 수 있는 까닭 */
const leftovers: Record<ImageReport['state'], string> = {
  done: '',
  held: '다른 창에서 열어 둔 집이 쓰는 이미지는 그 집에서 나온 뒤에 지웁니다.',
  damaged: '열 수 없는 집이 어떤 이미지를 쓰는지 알 수 없어, 지운 사진의 파일이 남아 있을 수 있습니다. 열 수 없는 집을 지우면 함께 정리합니다.',
  unsupported: '이 주소나 브라우저에서는 다른 창이 쓰는 이미지인지 확인할 수 없어, 지운 사진의 파일이 남아 있을 수 있습니다. 완전히 지우려면 브라우저 설정에서 이 사이트의 데이터를 지우세요.',
  failed: '쓰지 않는 이미지를 정리하지 못했습니다. 다음에 다시 정리합니다.',
}

/** 두 번 누르기로 보는 간격(ms) */
const DOUBLE_PRESS = 700

type Dialog = { type: 'rename' | 'delete' | 'move'; home: HomeSummary } | { type: 'upload'; file: File } | { type: 'licenses' } | { type: 'library' } | { type: 'tokens' } | null

export function Start({ desk, server, onWorkWithoutSaving, onCreate, onOpen }: {
  desk: Desk
  server: ServerSide
  onWorkWithoutSaving(): void
  onCreate(home: Home, images?: ImageUrls, tool?: OpenHome['tool']): void
  onOpen(id: string): void
}) {
  const [homes, setHomes] = useState<HomeSummary[] | null>(null)
  /** 목록을 읽지 못했다. 집이 없는 것처럼 보이면 안 된다. */
  const [problem, setProblem] = useState<{ text: string; blocked: boolean } | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [restoring, setRestoring] = useState(false)
  const { platform, cleanup, temporary, library } = useStore(desk.workspace)
  const { documents, assets, files } = platform
  const stored = useStore(cleanup)
  const agent = useAgentLink()
  // 연결이 없는 빌드(웹뷰 앱)에서는 켜 둔 설정이 남아 있어도 보내지 않는다.
  const agentOn = useStore(agentSettings).enabled && agent !== null
  const remote = useServerHomes(server, documents)
  // 저장하지 않는 창의 집은 옮기기 기록을 남길 수 없어 옮기지 않는다.
  const canMove = remote.account.status === 'signedIn' && !temporary

  const reload = () => listHomes(documents).then((list) => {
    setHomes(list)
    setProblem(null)
  }, (error: unknown) => setProblem({ text: errorMessage(error), blocked: isBlocked(error) }))
  const refresh = useEffectEvent(reload)
  /** 이 화면이 아직 떠 있는지. 떠난 뒤에 끝난 일이 보고 있는 화면을 바꾸면 안 된다. */
  const here = useRef(false)
  useEffect(() => {
    here.current = true
    document.title = '우리 집 3D'
    void refresh()
    // 다른 탭에서 만들거나 지운 집을 반영하고, 그 탭이 쥐고 있어 남겨 둔 이미지를 정리한다.
    const onFocus = () => {
      void refresh()
      desk.clean()
      // 다른 탭에서 로그인하거나 로그아웃했을 수 있다.
      void server.account.refresh()
    }
    window.addEventListener('focus', onFocus)
    // 목록이 떠 있지 않던 동안 시작한 일(백업 불러오기)이나 에이전트가 만들고 고친 집도 나타나게 한다.
    const unsubscribe = desk.listed.subscribe(() => void refresh())
    return () => {
      here.current = false
      window.removeEventListener('focus', onFocus)
      unsubscribe()
    }
  }, [])

  /** 두 번 누르기를 한 번으로 친다. 파일 선택은 취소를 알리지 않는 브라우저가 있어 끝날 때까지 잠글 수 없다. */
  const pressed = useRef(-Infinity)
  const once = (run: () => void) => (event: MouseEvent) => {
    if (event.timeStamp - pressed.current < DOUBLE_PRESS) return
    pressed.current = event.timeStamp
    run()
  }
  /** 파일 선택이 끝났으면 곧바로 다시 누른 것도 새로 누른 것이다. */
  const settled = <T,>(picking: Promise<T>) => picking.finally(() => { pressed.current = -Infinity })

  const titles = homes?.flatMap((h) => h.home?.title ?? []) ?? []
  const choosePlan = async () => {
    try {
      const file = await settled(pickPlan(files))
      if (file) setDialog({ type: 'upload', file })
    } catch (error) {
      notifyError(error)
    }
  }
  const startFromPlan = async (image: { blob: Blob; width: number; height: number }) => {
    const images = new ImageUrls(assets)
    try {
      const imageId = await images.add(image.blob)
      if (!here.current) {
        await images.close()
        desk.clean()
        return
      }
      const scene = blankScene()
      const levelId = Object.keys(scene.levels)[0]!
      const placed = applyChanges(scene, placeUnderlay(scene, levelId, { imageId, width: image.width, height: image.height }))
      onCreate({ title: uniqueTitle('우리 집', titles), scene: placed }, images, 'scale')
    } catch (error) {
      notifyError(error)
      await images.close()
      desk.clean()
    }
  }
  const restore = async () => {
    try {
      // 이 확장자를 모르는 휴대폰에서는 종류를 정하면 파일이 흐리게 나와 고를 수 없다.
      const [file] = await settled(files.pick({ accept: [] }))
      if (!file) return
      setRestoring(true)
      let memos = 0
      let memoProblem: string | null = null
      const id = await restoreBackup(platform, file, titles, decodeImage, async (homeId, extensions) => {
        // 메모를 읽지 못해도 집은 이미 저장했다. 집을 잃게 하지 않고 메모만 빠졌다고 알린다.
        try {
          memos = await restoreMemoExtensions(temporary ? memoryMemoStore() : localMemoStore(), homeId, extensions)
        } catch (error) {
          memoProblem = errorMessage(error)
        }
      })
      desk.listed.set(desk.listed.get() + 1)
      const withMemos = memos > 0 ? ` 메모 ${memos}개도 함께 불러왔습니다.` : ''
      notify(here.current ? `백업 파일을 새 집으로 불러왔습니다.${withMemos}` : `백업 파일을 새 집으로 불러왔습니다.${withMemos} 내 집 목록에서 열 수 있습니다.`)
      if (memoProblem) notify(`백업의 메모는 불러오지 못했습니다. ${memoProblem}`, { error: true })
      if (here.current) onOpen(id)
    } catch (error) {
      notifyError(error)
    } finally {
      setRestoring(false)
      // 불러오다 실패했으면 먼저 저장한 이미지가 남아 있다.
      desk.clean()
    }
  }

  const [latest, ...others] = homes ?? []
  return (
    <main className="start">
      <header>
        <h1>우리 집 3D</h1>
        <p>평면도를 따라 그리면 우리 집을 3D로 걸어 볼 수 있습니다.</p>
      </header>

      {temporary && (
        <section className="start-problem" role="note">
          <p><b>저장되지 않습니다.</b> 여기서 만든 집은 이 창을 닫거나 새로 고치면 사라집니다. 남기려면 집을 열어 백업 파일로 내보내세요.</p>
        </section>
      )}

      {problem && (
        <section className="start-problem" role="alert">
          {problem.blocked ? (
            <p><b>이 브라우저에는 집을 저장할 수 없습니다.</b> {problem.text} 막힌 것을 풀고 이 창을 새로 고치면 저장할 수 있습니다. 지금은 저장하지 않고 집을 만들어 백업 파일로 내보낼 수 있습니다.</p>
          ) : <p><b>저장된 집의 목록을 읽지 못했습니다.</b> {problem.text}</p>}
          <div>
            {problem.blocked && <button type="button" className="main" onClick={onWorkWithoutSaving}>저장 없이 시작</button>}
            <button type="button" onClick={() => void reload()}>다시 읽기</button>
          </div>
        </section>
      )}

      <AgentLine />

      {latest && (
        <section aria-labelledby="mine">
          <h2 id="mine">이어서 하기</h2>
          <ul className="homes">
            {[latest, ...others].map((item, index) => (
              <li key={item.id} data-latest={index === 0 || undefined}>
                <button type="button" className="home-open" disabled={!item.home} onClick={() => onOpen(item.id)}>
                  <b>{item.home?.title ?? '열 수 없는 집'}</b>
                  <span>
                    {item.home ? `방 ${item.home.rooms}개 · ` : '저장된 내용이 손상되었습니다 · '}{formatTime(item.updatedAt)} {temporary ? '고침' : '저장'}
                    {remote.records.get(item.id)?.state === 'done' ? (remote.homes && !remote.homes.some((h) => h.id === remote.records.get(item.id)?.spaceId) ? ' · 서버로 옮겼으나 서버에서 지워짐' : ' · 서버로 옮김') : remote.records.get(item.id)?.state === 'started' ? ' · 서버로 옮기다 멈춤' : ''}
                  </span>
                </button>
                {item.home && canMove && (
                  <button type="button" aria-label={`${item.home.title} 서버로 ${remote.records.get(item.id)?.state === 'done' ? '다시 ' : ''}옮기기`} onClick={() => setDialog({ type: 'move', home: item })}>
                    {remote.records.get(item.id)?.state === 'started' ? '이어서 옮기기' : remote.records.get(item.id)?.state === 'done' ? '다시 옮기기' : '서버로'}
                  </button>
                )}
                {item.home && <button type="button" aria-label={`${item.home.title} 이름 바꾸기`} onClick={() => setDialog({ type: 'rename', home: item })}>이름</button>}
                <button type="button" aria-label={`${item.home?.title ?? '열 수 없는 집'} 지우기`} onClick={() => setDialog({ type: 'delete', home: item })}>지우기</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* 목록을 읽기 전에는 저장된 집이 있는지 모른다. 처음 쓰는 화면을 보였다가 바꾸면 이어서 하려던 사람이 새 집을 만들게 된다. */}
      {!homes && !problem && <p className="start-waiting" role="status">저장된 집을 확인하는 중입니다…</p>}

      {homes && (
        <section aria-labelledby="new">
          <h2 id="new">{latest ? '새로 만들기' : '어떻게 시작할까요?'}</h2>
          <div className="choices">
            <button type="button" className="choice main" onClick={once(() => void choosePlan())}>
              <b>평면도로 시작</b>
              <span>평면도 사진이나 PDF를 깔고 따라 그립니다. 가장 쉬운 방법입니다.</span>
            </button>
            <button type="button" className="choice" onClick={once(() => onCreate({ title: uniqueTitle('우리 집', titles), scene: blankScene() }))}>
              <b>빈 집에서 시작</b>
              <span>평면도 없이 길이를 재 가며 직접 그립니다.</span>
            </button>
            <button type="button" className="choice" onClick={once(() => onCreate({ title: uniqueTitle('예시 집', titles), scene: homeScene }))}>
              <b>예시 집 둘러보기</b>
              <span>완성된 집을 열어 보고 마음대로 고쳐 봅니다.</span>
            </button>
          </div>
        </section>
      )}

      {!temporary && <ServerSection server={server} state={remote} onMoveLibrary={() => setDialog({ type: 'library' })}
        onOpen={(spaceId) => { location.hash = serverRouteOf(spaceId) }} onView={(spaceId) => { location.hash = viewRouteOf(spaceId) }}
        onAgentTokens={() => setDialog({ type: 'tokens' })} />}

      <footer>
        <p>만든 집과 사진은 {temporary ? '이 창의 메모리에만 있고' : '이 기기의 브라우저에만 저장되고'} {agentOn ? '앱이 따로 보내지 않습니다. 에이전트 연결을 켜 두었으므로 사진을 뺀 집 정보는 에이전트의 AI 서비스로 전송될 수 있습니다.' : '밖으로 보내지 않습니다.'}{!temporary && ' 로그인한 뒤 ‘서버로 옮기기’를 고른 집만 서버로 보냅니다.'} 다른 기기로 옮기거나 보관하려면 편집 화면의 메뉴에서 백업 파일로 내보내세요.</p>
        {stored && !temporary && (
          <p>
            {stored.count === 0 ? '이 기기에 저장된 이미지가 없습니다.' : `이 기기에 저장된 이미지: ${stored.count}장, ${formatSize(stored.bytes)}.`}
            {stored.count > 0 && ` ${leftovers[stored.state] || '사진이나 집을 지우고 이 목록으로 돌아오면 쓰지 않는 이미지 파일도 지웁니다.'}`}
          </p>
        )}
        <div>
          <button type="button" disabled={restoring || !homes} onClick={once(() => void restore())}>{restoring ? '불러오는 중…' : '백업 파일 불러오기'}</button>
          <button type="button" onClick={() => { location.hash = MEMOS_ROUTE }}>모든 메모</button>
          {agent && <button type="button" onClick={() => agent.dialog.set(true)}>에이전트 연결</button>}
          <button type="button" className="quiet" onClick={() => setDialog({ type: 'licenses' })}>오픈소스 라이선스</button>
        </div>
      </footer>

      <DialogGuard current={dialog} onClose={() => setDialog(null)}>
        {dialog?.type === 'upload' && <UploadDialog file={dialog.file} onDone={startFromPlan} onCancel={() => setDialog(null)} />}
        {dialog?.type === 'licenses' && <LicensesDialog onClose={() => setDialog(null)} />}
        {dialog?.type === 'tokens' && (
          <AgentTokensDialog api={server.api} onClose={() => setDialog(null)}
            homes={Object.fromEntries((remote.homes ?? []).filter((h) => h.role !== 'reader' && !h.moving).map((h) => [h.id, h.name]))} />
        )}
        {dialog?.type === 'move' && (
          <MoveDialog server={server} documents={documents} assets={assets} homeId={dialog.home.id} moved={remote.records.get(dialog.home.id)}
            onClose={() => {
              setDialog(null)
              void remote.reload()
              desk.clean()
            }}
            onDone={() => {
              setDialog(null)
              void remote.reload()
              // 옮기며 다시 저장한 이미지(메타데이터를 뺀 것)는 이 기기의 집이 쓰지 않으므로 정리한다.
              desk.clean()
            }} />
        )}
        {dialog?.type === 'library' && (
          <LibraryMoveDialog server={server} local={library.store} assets={assets} files={files} onClose={() => {
            setDialog(null)
            desk.clean()
          }} />
        )}
        {dialog?.type === 'rename' && (
          <RenameDialog title={dialog.home.home!.title} onClose={() => setDialog(null)} onRename={async (title) => {
            try {
              await renameHome(documents, dialog.home.id, title)
            } catch (error) {
              if (isConflict(error)) notify('다른 탭에서 이 집을 고치고 있어 이름을 바꾸지 못했습니다. 다시 시도해 주세요.', { error: true })
              else notifyError(error)
            }
            // 이름을 저장하는 중에 같은 집을 열면 다른 탭이 고친 것으로 보인다. 끝날 때까지 창을 둔다.
            setDialog(null)
            await reload()
          }} />
        )}
        {dialog?.type === 'delete' && (
          <Modal title={`‘${dialog.home.home?.title ?? '열 수 없는 집'}’을(를) 지울까요?`} onClose={() => setDialog(null)} actions={(
            <>
              <button type="button" autoFocus onClick={() => setDialog(null)}>취소</button>
              <button type="button" className="danger" onClick={async () => {
                await documents.delete(documentName(dialog.home.id)).catch(notifyError)
                setDialog(null)
                desk.clean()
                await reload()
              }}>지우기</button>
            </>
          )}>
            <p>지운 집은 되돌릴 수 없습니다. 필요하면 먼저 집을 열어 백업 파일로 내보내세요.</p>
            <p className="hint">
              {stored?.state === 'unsupported' ? leftovers.unsupported
                : stored?.state === 'damaged' && dialog.home.home ? leftovers.damaged
                : '이 집에서만 쓰던 사진과 평면도 파일도 이 기기에서 지웁니다. 다른 창에서 이 집을 열어 두었으면 그 창에서 나온 뒤에 지웁니다.'}
            </p>
          </Modal>
        )}
      </DialogGuard>
    </main>
  )
}

function RenameDialog({ title, onRename, onClose }: { title: string; onRename(title: string): void; onClose(): void }) {
  const [text, setText] = useState(title)
  return (
    <Modal title="집 이름 바꾸기" onClose={onClose}>
      <form onSubmit={(event) => {
        event.preventDefault()
        if (text.trim()) onRename(text)
      }}>
        <input type="text" className="wide-input" aria-label="집 이름" value={text} maxLength={MAX_TITLE} autoFocus onChange={(e) => setText(e.target.value)} />
        <div className="modal-actions">
          <button type="button" onClick={onClose}>취소</button>
          <button type="submit" className="main" disabled={!text.trim()}>바꾸기</button>
        </div>
      </form>
    </Modal>
  )
}
