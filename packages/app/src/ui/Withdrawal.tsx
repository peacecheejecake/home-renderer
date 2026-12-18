import { useEffect, useEffectEvent, useState } from 'react'
import type { ServerRole, WithdrawalNotice, WithdrawalPreview } from '../state/server/api.ts'
import { serverMessage } from '../state/server/server-library.ts'
import { Modal } from './Modal.tsx'
import type { ServerSide } from './Server.tsx'
import { notify } from './toasts.tsx'

const ROLE: Record<ServerRole, string> = { owner: '소유자', writer: '쓰기', reader: '읽기' }
const dayFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'long' })

/**
 * 탈퇴 창(A안, 2026-12-18 사용자 확정). 혼자 소유한 공간과 함께 유예 뒤에 지운다는 것을 먼저 보이고 확인받는다.
 * 유예 안에 다시 로그인하면 탈퇴와 삭제가 모두 취소된다. 이 기기에 저장된 집은 건드리지 않는다.
 */
export function WithdrawalDialog({ server, onClose }: { server: ServerSide; onClose(): void }) {
  const [preview, setPreview] = useState<WithdrawalPreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    server.api.withdrawal().then(({ preview }) => setPreview(preview), (error: unknown) => setProblem(serverMessage(error)))
  }, [server])

  const withdraw = async () => {
    setBusy(true)
    try {
      const { purgeAfter } = await server.api.withdraw()
      onClose()
      notify(`탈퇴했습니다. ${dayFormat.format(purgeAfter)}에 계정과 혼자 소유한 집을 지웁니다. 그 전에 다시 로그인하면 탈퇴가 취소됩니다.`)
      // 서버가 세션 쿠키를 지웠다. 화면의 로그인 상태도 맞춘다.
      void server.account.refresh()
    } catch (error) {
      notify(serverMessage(error), { error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="탈퇴" className="panel withdrawal" onClose={onClose} actions={(
      <>
        <button type="button" autoFocus onClick={onClose}>취소</button>
        <button type="button" className="danger" disabled={!preview || !agreed || busy} onClick={() => void withdraw()}>{busy ? '탈퇴하는 중…' : '탈퇴하기'}</button>
      </>
    )}>
      {problem && <p role="alert">탈퇴하면 생길 일을 확인하지 못했습니다. {problem}</p>}
      {!preview && !problem && <p role="status">확인하는 중…</p>}
      {preview && (
        <>
          <p>탈퇴하면 바로 로그아웃되고 이 계정으로 서버의 집을 열 수 없습니다. <b>{dayFormat.format(preview.purgeAfter)}</b>에 계정과 아래의 집을 완전히 지웁니다. 그 전에 다시 로그인하면 탈퇴와 삭제가 모두 취소됩니다.</p>
          <section aria-labelledby="withdraw-deleting">
            <h3 id="withdraw-deleting">지워질 집 {preview.deleting.length}개</h3>
            {preview.deleting.length === 0 ? <p className="hint">혼자 소유한 집이 없습니다.</p> : (
              <ul className="withdraw-list">
                {preview.deleting.map((s) => (
                  <li key={s.id}><b>{s.name}</b>{s.memberCount > 0 ? ` · 함께 쓰는 ${s.memberCount}명도 이 집을 잃습니다` : ''}</li>
                ))}
              </ul>
            )}
            {preview.deleting.some((s) => s.memberCount > 0) && <p className="hint">함께 쓰는 사람에게 집을 남기려면 탈퇴하기 전에 공유 창에서 그 사람을 소유자로 바꾸세요.</p>}
          </section>
          {preview.trashed.length > 0 && (
            <section aria-labelledby="withdraw-trashed">
              <h3 id="withdraw-trashed">이미 지운 집 {preview.trashed.length}개</h3>
              <ul className="withdraw-list">
                {preview.trashed.map((s) => <li key={s.id}><b>{s.name}</b> · 늦어도 탈퇴가 끝날 때 함께 지웁니다</li>)}
              </ul>
            </section>
          )}
          {preview.leaving.length > 0 && (
            <section aria-labelledby="withdraw-leaving">
              <h3 id="withdraw-leaving">구성원에서만 빠지는 집 {preview.leaving.length}개</h3>
              <ul className="withdraw-list">
                {preview.leaving.map((s) => <li key={s.id}><b>{s.name}</b> · {ROLE[s.role]} · 집은 다른 소유자에게 남습니다</li>)}
              </ul>
            </section>
          )}
          <ul className="withdraw-list">
            <li>서버의 가구 라이브러리 {preview.libraryItems}개도 탈퇴가 끝날 때 지웁니다.</li>
            <li>에이전트 토큰 {preview.agentTokens}개는 바로 쓸 수 없게 됩니다.</li>
            <li>이 기기에 저장된 집과 메모는 그대로 남습니다.</li>
          </ul>
          <label className="withdraw-agree"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> 위 내용을 확인했습니다</label>
        </>
      )}
    </Modal>
  )
}

/**
 * 유예 안에 다시 로그인해 탈퇴가 취소되었다는 안내. 확인하면 서버에서 지운다. 안내가 없으면 아무것도 보이지 않는다.
 */
export function WithdrawalCancelled({ server, userId, onRestored }: { server: ServerSide; userId: string; onRestored(): void }) {
  const [notice, setNotice] = useState<WithdrawalNotice | null>(null)
  const load = useEffectEvent(async () => {
    const { notice } = await server.api.withdrawal().catch(() => ({ notice: null }))
    setNotice(notice)
    if (notice) onRestored()
  })
  useEffect(() => { void load() }, [userId])
  if (!notice) return null
  return (
    <div className="notice in-app" role="status">
      <p>
        <b>탈퇴가 취소되었습니다.</b> 유예 기간 안에 다시 로그인해 계정을 되살렸습니다.
        {notice.restored.length > 0 && ` 되살린 집: ${notice.restored.map((s) => s.name).join(', ')}.`}
      </p>
      <div>
        <button type="button" onClick={async () => {
          await server.api.dismissWithdrawalNotice().catch(() => {})
          setNotice(null)
        }}>확인</button>
      </div>
    </div>
  )
}
