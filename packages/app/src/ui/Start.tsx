import type { Platform } from '@home-renderer/platform'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { applyChanges } from '@home-renderer/scene-core'
import { useEffect, useEffectEvent, useRef, useState, type MouseEvent } from 'react'
import { decodeImage } from '../browser.ts'
import { restoreBackup } from '../state/backup.ts'
import type { OpenHome } from '../state/desk.ts'
import { errorMessage, isConflict } from '../state/errors.ts'
import { placeUnderlay } from '../state/guide.ts'
import { MAX_TITLE, blankScene, documentName, listHomes, renameHome, uniqueTitle, type Home, type HomeSummary } from '../state/homes.ts'
import { ImageUrls } from '../state/images.ts'
import { Store } from '../state/store.ts'
import { DialogGuard } from './DialogGuard.tsx'
import { LicensesDialog } from './Licenses.tsx'
import { Modal } from './Modal.tsx'
import { UploadDialog, pickPlan } from './UploadDialog.tsx'
import { notify, notifyError } from './toasts.tsx'

function formatTime(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000)
  if (minutes < 1) return '방금'
  if (minutes < 60) return `${minutes}분 전`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}시간 전`
  return new Date(time).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' })
}

/** 목록에 없는 동안 끝난 일(백업 불러오기)도 새로 뜬 목록에 나타나게 한다. */
const changes = new Store(0)

/** 두 번 누르기로 보는 간격(ms) */
const DOUBLE_PRESS = 700

type Dialog = { type: 'rename' | 'delete'; home: HomeSummary } | { type: 'upload'; file: File } | { type: 'licenses' } | null

export function Start({ platform, onCreate, onOpen }: {
  platform: Platform
  onCreate(home: Home, images?: ImageUrls, tool?: OpenHome['tool']): void
  onOpen(id: string): void
}) {
  const [homes, setHomes] = useState<HomeSummary[] | null>(null)
  /** 목록을 읽지 못했다. 집이 없는 것처럼 보이면 안 된다. */
  const [problem, setProblem] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [restoring, setRestoring] = useState(false)
  const { documents, assets, files } = platform

  const reload = () => listHomes(documents).then((list) => {
    setHomes(list)
    setProblem(null)
  }, (error: unknown) => setProblem(errorMessage(error)))
  const refresh = useEffectEvent(reload)
  /** 이 화면이 아직 떠 있는지. 떠난 뒤에 끝난 일이 보고 있는 화면을 바꾸면 안 된다. */
  const here = useRef(false)
  useEffect(() => {
    here.current = true
    document.title = '우리 집 3D'
    void refresh()
    // 다른 탭에서 만들거나 지운 집을 반영한다.
    const onFocus = () => void refresh()
    window.addEventListener('focus', onFocus)
    const unsubscribe = changes.subscribe(onFocus)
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
        images.close()
        return
      }
      const scene = blankScene()
      const levelId = Object.keys(scene.levels)[0]!
      const placed = applyChanges(scene, placeUnderlay(scene, levelId, { imageId, width: image.width, height: image.height }))
      onCreate({ title: uniqueTitle('우리 집', titles), scene: placed }, images, 'scale')
    } catch (error) {
      images.close()
      notifyError(error)
    }
  }
  const restore = async () => {
    try {
      // 이 확장자를 모르는 휴대폰에서는 종류를 정하면 파일이 흐리게 나와 고를 수 없다.
      const [file] = await settled(files.pick({ accept: [] }))
      if (!file) return
      setRestoring(true)
      const id = await restoreBackup(platform, file, titles, decodeImage)
      changes.set(changes.get() + 1)
      notify(here.current ? '백업 파일을 새 집으로 불러왔습니다.' : '백업 파일을 새 집으로 불러왔습니다. 내 집 목록에서 열 수 있습니다.')
      if (here.current) onOpen(id)
    } catch (error) {
      notifyError(error)
    } finally {
      setRestoring(false)
    }
  }

  const [latest, ...others] = homes ?? []
  return (
    <main className="start">
      <header>
        <h1>우리 집 3D</h1>
        <p>평면도를 따라 그리면 우리 집을 3D로 걸어 볼 수 있습니다.</p>
      </header>

      {problem && (
        <section className="start-problem" role="alert">
          <p><b>저장된 집의 목록을 읽지 못했습니다.</b> {problem}</p>
          <button type="button" onClick={() => void reload()}>다시 읽기</button>
        </section>
      )}

      {latest && (
        <section aria-labelledby="mine">
          <h2 id="mine">이어서 하기</h2>
          <ul className="homes">
            {[latest, ...others].map((item, index) => (
              <li key={item.id} data-latest={index === 0 || undefined}>
                <button type="button" className="home-open" disabled={!item.home} onClick={() => onOpen(item.id)}>
                  <b>{item.home?.title ?? '열 수 없는 집'}</b>
                  <span>{item.home ? `방 ${item.home.rooms}개 · ` : '저장된 내용이 손상되었습니다 · '}{formatTime(item.updatedAt)} 저장</span>
                </button>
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

      <footer>
        <p>만든 집과 사진은 이 기기의 브라우저에만 저장되고 밖으로 보내지 않습니다. 다른 기기로 옮기거나 보관하려면 편집 화면의 메뉴에서 백업 파일로 내보내세요.</p>
        <div>
          <button type="button" disabled={restoring || !homes} onClick={once(() => void restore())}>{restoring ? '불러오는 중…' : '백업 파일 불러오기'}</button>
          <button type="button" className="quiet" onClick={() => setDialog({ type: 'licenses' })}>오픈소스 라이선스</button>
        </div>
      </footer>

      <DialogGuard current={dialog} onClose={() => setDialog(null)}>
        {dialog?.type === 'upload' && <UploadDialog file={dialog.file} onDone={startFromPlan} onCancel={() => setDialog(null)} />}
        {dialog?.type === 'licenses' && <LicensesDialog onClose={() => setDialog(null)} />}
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
                await reload()
              }}>지우기</button>
            </>
          )}>
            <p>지운 집은 되돌릴 수 없습니다. 필요하면 먼저 집을 열어 백업 파일로 내보내세요.</p>
            <p className="hint">올린 이미지 파일은 브라우저 저장소에 남습니다. 완전히 지우려면 브라우저 설정에서 이 사이트의 데이터를 지우세요.</p>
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
