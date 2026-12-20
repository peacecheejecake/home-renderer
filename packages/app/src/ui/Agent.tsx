import type { ElementRef } from '@home-renderer/scene-core'
import { createContext, useContext } from 'react'
import type { AgentLinkSwitch, AgentStatus } from '../state/agent.ts'
import type { HomeSession, SessionSnapshot } from '../state/session.ts'
import { useStore } from '../state/store.ts'
import { DialogGuard } from './DialogGuard.tsx'
import { Icon } from './icons.tsx'
import { LazyPart, lazyPart } from './LazyPart.tsx'
import { Menu } from './Menu.tsx'
import { Modal } from './Modal.tsx'

/** 이 컴퓨터의 에이전트 연결. 웹뷰 앱 빌드에는 없다(null). */
export const AgentLink = createContext<AgentLinkSwitch | null>(null)
export const useAgentLink = () => useContext(AgentLink)

const Settings = lazyPart(() => import('./AgentSettings.tsx'))
const Changes = lazyPart(() => import('./AgentChanges.tsx'))

/** 한눈에 볼 짧은 상태. 할 일이 있으면 needs로 눈에 띄게 한다. */
export function statusText(status: AgentStatus): { text: string; needs: boolean } {
  switch (status.type) {
    case 'off': return { text: '꺼짐', needs: false }
    case 'starting': case 'connecting': return { text: '연결하는 중', needs: false }
    case 'elsewhere': return { text: '다른 탭에서 연결 중', needs: false }
    case 'unloaded': return { text: '불러오지 못함', needs: true }
    case 'unreachable': return { text: '연결 프로그램이 꺼져 있음', needs: true }
    case 'pairing': return { text: '코드 입력 필요', needs: true }
    case 'replaced': return { text: '다른 창이 이어받음', needs: true }
    case 'connected': return { text: '켜짐', needs: false }
  }
}

/** 설정 창. 첫 화면과 편집 화면 어디서나 같은 것을 띄운다. */
export function AgentDialog() {
  const link = useAgentLink()
  return link && <LinkDialog link={link} />
}

function LinkDialog({ link }: { link: AgentLinkSwitch }) {
  const open = useStore(link.dialog)
  const close = () => link.dialog.set(false)
  return (
    <DialogGuard current={open} onClose={close}>
      {open && (
        <Modal title="에이전트 연결" className="agent-dialog" onClose={close}>
          <LazyPart what="에이전트 연결" close={{ label: '닫기', run: close }} waiting="불러오는 중입니다…"><Settings link={link} onClose={close} /></LazyPart>
        </Modal>
      )}
    </DialogGuard>
  )
}

/** 편집 화면 위쪽의 버튼. 연결을 켰거나 에이전트가 이 집을 바꾼 적이 있을 때만 보인다. */
export function AgentMenu({ session, snapshot, onShow, readOnly = false }: {
  session: HomeSession
  snapshot: SessionSnapshot
  /** 바뀐 요소를 고르고 화면에 보여준다. */
  onShow(target: ElementRef): void
  /** 비교 중이라 되돌리기와 이름 되돌리기를 막는다. */
  readOnly?: boolean
}) {
  const link = useAgentLink()
  return link && <LinkMenu link={link} session={session} snapshot={snapshot} onShow={onShow} readOnly={readOnly} />
}

function LinkMenu({ link, session, snapshot, onShow, readOnly }: {
  link: AgentLinkSwitch
  session: HomeSession
  snapshot: SessionSnapshot
  onShow(target: ElementRef): void
  readOnly: boolean
}) {
  const status = useStore(link.status)
  if (status.type === 'off' && snapshot.agentLog.length === 0) return null
  const { text, needs } = statusText(status)
  return (
    <Menu label={`에이전트: ${text}`} className="agent" button={<span data-state={needs ? 'needs' : status.type}><Icon name="agent" size={20} /><i /></span>}>
      {(close) => (
        <LazyPart what="에이전트가 바꾼 내용" waiting="불러오는 중입니다…">
          <Changes session={session} snapshot={snapshot} status={text} needs={needs} readOnly={readOnly}
            onShow={(target) => { close(); onShow(target) }} onSettings={() => { close(); link.dialog.set(true) }} />
        </LazyPart>
      )}
    </Menu>
  )
}

/** 첫 화면의 한 줄 안내. 켜져 있을 때만 보인다. */
export function AgentLine() {
  const link = useAgentLink()
  return link && <LinkLine link={link} />
}

function LinkLine({ link }: { link: AgentLinkSwitch }) {
  const status = useStore(link.status)
  if (status.type === 'off') return null
  const { text, needs } = statusText(status)
  return (
    <section className="agent-line" data-needs={needs || undefined} aria-label="에이전트 연결">
      <p role="status"><b>에이전트 연결: {text}.</b> {status.type === 'connected' && '에이전트가 이 브라우저의 집을 보거나 고칠 수 있습니다.'}</p>
      <button type="button" onClick={() => link.dialog.set(true)}>연결 설정</button>
    </section>
  )
}
