import { useState } from 'react'
import { plainText } from '../state/names.ts'
import type { HomeSession, SaveState } from '../state/session.ts'
import { DialogGuard } from './DialogGuard.tsx'
import { Modal } from './Modal.tsx'
import { notifyError } from './toasts.tsx'

/** 저장하지 못하는 동안 계속 보이는 안내. 충돌은 사용자가 고를 때까지 저장을 멈춘다. */
export function SaveNotice({ session, save, onExport, onReload, onMoved, onLeave }: {
  session: HomeSession
  save: SaveState
  onExport(): Promise<void>
  onReload(): Promise<void>
  onMoved(id: string): void
  onLeave(): void
}) {
  const [later, setLater] = useState(false)
  const [busy, setBusy] = useState(false)
  if (save.type !== 'conflict' && later) setLater(false)
  if (save.type === 'failed') {
    const agents = [...new Set(session.unstoredAgentChanges.map((c) => plainText(c.undoneBy ?? c.agent)))]
    return (
      <div className="notice" role="alert">
        <p><b>저장하지 못했습니다.</b> {save.message} 편집한 내용은 이 창에 남아 있습니다.{agents.length > 0 && <> 에이전트 <bdi>{agents.join(', ')}</bdi>이(가) 바꾼 것도 아직 저장되지 않았습니다.</>}</p>
        <div>
          <button type="button" onClick={() => void session.flush()}>다시 저장</button>
          <button type="button" onClick={() => void onExport()}>백업 파일로 내보내기</button>
        </div>
      </div>
    )
  }
  if (save.type !== 'conflict') return null

  const choose = async (work: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await work()
    } catch (error) {
      notifyError(error)
    } finally {
      setBusy(false)
    }
  }
  const copy = () => choose(async () => {
    await session.keepAsCopy()
    onMoved(session.getSnapshot().id)
  })
  const deleted = save.other === 'deleted'
  const title = deleted ? '다른 탭에서 이 집을 지웠습니다' : '다른 탭에서 이 집을 고쳤습니다'
  return (
    <>
      <div className="notice" role="alert">
        <p><b>{title}.</b> 어느 쪽을 남길지 고를 때까지 저장하지 않습니다.</p>
        <div><button type="button" onClick={() => setLater(false)}>고르기</button></div>
      </div>
      {!later && (
        <DialogGuard current={later} onClose={() => setLater(true)}><Modal title={title} onClose={() => setLater(true)}>
          <p>이 창에서 편집한 내용은 아직 저장되지 않았고 그대로 남아 있습니다. 어떻게 할까요?</p>
          <div className="stack">
            {deleted ? (
              <>
                <button type="button" className="main" disabled={busy} onClick={() => void choose(() => session.overwrite())}>
                  <b>이 창의 내용으로 다시 만들기</b><span>지워진 집을 지금 화면의 내용으로 되살립니다.</span>
                </button>
                <button type="button" disabled={busy} onClick={() => void choose(async () => { session.discard(); onLeave() })}>
                  <b>지운 대로 두기</b><span>이 창의 편집을 버리고 목록으로 갑니다.</span>
                </button>
              </>
            ) : (
              <>
                <button type="button" className="main" disabled={busy} onClick={() => void copy()}>
                  <b>둘 다 남기기</b><span>이 창의 내용을 새 집으로 저장합니다. 다른 탭의 집은 그대로 둡니다.</span>
                </button>
                <button type="button" disabled={busy} onClick={() => void choose(() => session.overwrite())}>
                  <b>이 창의 내용으로 바꾸기</b><span>다른 탭에서 고친 내용은 사라집니다.</span>
                </button>
                <button type="button" disabled={busy} onClick={() => void choose(onReload)}>
                  <b>다른 탭의 내용 불러오기</b><span>이 창에서 저장하지 못한 편집은 사라집니다.</span>
                </button>
              </>
            )}
            <button type="button" className="quiet" onClick={() => setLater(true)}>나중에 고르고 계속 편집</button>
          </div>
        </Modal></DialogGuard>
      )}
    </>
  )
}
