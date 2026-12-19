import type { LogEntry } from '../state/library-log.ts'
import { localMemoStore } from '../state/local-memos.ts'
import { LocalHomeSession } from '../state/session.ts'
import { agentSettings, changeAgentSettings, currentAgentSettings } from '../state/agent-settings.ts'
import type { AgentStatus, RunningAgent } from '../state/agent.ts'
import type { Desk } from '../state/desk.ts'
import { routeOf } from '../state/route.ts'
import type { Store } from '../state/store.ts'
import { LINK_LOCK, getLocks } from '../state/tabs.ts'
import { plainText } from '../state/names.ts'
import { notify } from '../ui/toasts.tsx'
import { watchActivity } from './activity.ts'
import { AppConnection, answer, type AgentEvent } from './connection.ts'
import { openAgentLink, type AgentLink } from './link-module.ts'

/** 새로 고침 직후에는 앞 화면의 잠금이 풀리기까지 잠깐 걸린다. 그동안 다른 탭이 맡았다고 알리지 않는다. */
const GRACE = 500
/** 다른 탭에서 바꾼 설정이 이 탭에서도 읽히기까지 걸리는 시간 */
const SETTLE = 300
const silence = () => new Promise<never>(() => {})

/**
 * 연결을 맡고, 에이전트가 보낸 도구 호출을 이 탭에서 실행한다.
 * 연결은 브라우저 전체에서 하나다. LINK_LOCK을 쥔 탭이 맡고, 나머지는 줄을 서서 그 탭이 닫히면 이어받는다.
 */
export function runAgent(desk: Desk, status: Store<AgentStatus>): RunningAgent {
  const activity = watchActivity(desk.workspace.get().platform.lifecycle)
  let stopped = false
  let link: { link: AgentLink; close(): void } | null = null
  let queue = new AbortController()
  let giveBack = () => {}

  const open = () => {
    let live = true
    const connection = new AppConnection({
      documents: desk.workspace.get().platform.documents,
      tab: desk.tab,
      // 이 기기에 둔 집만 이 연결로 고친다. 다른 구현(서버의 집)은 서버의 연결이 맡는다.
      open: () => {
        const session = desk.get()?.session
        return session instanceof LocalHomeSession ? session : null
      },
      activity,
      canWrite: () => currentAgentSettings().write,
      onDone: (event) => { if (live) announce(desk, event) },
      library: desk.workspace.get().library,
      assets: desk.workspace.get().platform.assets,
      onLibrary: (entry) => { if (live) announceLibrary(entry) },
      memos: localMemoStore(),
    })
    const opened = openAgentLink({
      credential: agentSettings.get().credential,
      write: currentAgentSettings().write,
      onCredential: (credential) => { if (live) changeAgentSettings({ credential }) },
      onState: (state) => { if (live) status.set(state) },
      // 껐거나 떠난 화면은 답하지 않는다. 한 일이 저장됐다면 이어받은 쪽이 같은 요청을 보고 그 결과로 답한다.
      handle: async (call) => {
        if (!live || !currentAgentSettings().enabled) return silence()
        const reply = await answer(connection, call)
        return live ? reply : silence()
      },
    })
    // 연결 프로그램은 쓰기를 허용한 앱에만 사진 파일을 읽어 보낸다. 설정이 바뀌면 바로 알린다.
    const unwatch = agentSettings.subscribe(() => { if (live) opened.setWrite?.(currentAgentSettings().write) })
    link = {
      link: opened,
      close() {
        live = false
        unwatch()
        connection.close()
        opened.close()
      },
    }
  }
  const close = () => {
    link?.close()
    link = null
  }

  const acquire = (steal: boolean) => {
    queue.abort()
    queue = new AbortController()
    const { signal } = queue
    const waiting = setTimeout(() => { if (!stopped && !signal.aborted) status.set({ type: 'elsewhere' }) }, GRACE)
    let granted = false
    getLocks()!.request(LINK_LOCK, steal ? { steal } : { signal }, async () => {
      clearTimeout(waiting)
      if (stopped || signal.aborted) return
      granted = true
      open()
      await new Promise<void>((resolve) => { giveBack = resolve })
    }).catch(() => {
      clearTimeout(waiting)
      // 줄에서 스스로 빠진 것이 아니면 다른 탭이 가져갔다. 그 탭이 닫히면 다시 맡도록 줄을 선다.
      if (stopped || !granted) return
      close()
      status.set({ type: 'elsewhere' })
      // 다른 탭이 연결을 끄면서 가져갔다면 바뀐 설정이 이 탭에 조금 늦게 온다. 잠시 뒤에 보고 정한다.
      setTimeout(() => { if (!stopped && currentAgentSettings().enabled && !link && queue.signal === signal) acquire(false) }, SETTLE)
    })
  }
  acquire(false)

  return {
    pair: (code) => link?.link.pair(code),
    takeOver: () => {
      if (!link) return acquire(true)
      close()
      open()
    },
    stop: () => {
      stopped = true
      queue.abort()
      close()
      giveBack()
      activity.stop()
    },
  }
}

const libraryActions: Record<LogEntry['action'], string> = { registered: '등록했습니다', updated: '고쳤습니다', photo: '사진을 더했습니다' }

/** 에이전트가 라이브러리를 바꾼 것을 알린다. 되돌리기는 가구 창의 '에이전트가 바꾼 가구'에서 한다. */
function announceLibrary(entry: LogEntry) {
  notify(`${plainText(entry.agent)}: 가구 라이브러리의 ‘${plainText(entry.name)}’을(를) ${libraryActions[entry.action]}. 가구 창의 ‘에이전트가 바꾼 가구’에서 직전 내용으로 되돌릴 수 있습니다.`)
}

/** 에이전트가 바꾼 것을 알린다. 열지 않은 집이면 바로 열어 볼 수 있게 한다. */
function announce(desk: Desk, { change, homeId, title, session, undone, saved }: AgentEvent) {
  desk.listed.set(desk.listed.get() + 1)
  const [agent, label, home] = [plainText(change.agent), plainText(change.label), plainText(title)]
  if (!session) {
    const what = change.type === 'created' ? `새 집 ‘${home}’을(를) 만들었습니다.`
      : change.type === 'renamed' ? `집의 이름을 ‘${home}’(으)로 바꿨습니다.`
      : undone ? `‘${home}’에서 되돌렸습니다: ${label}` : `‘${home}’을(를) 고쳤습니다: ${label}`
    return notify(`${agent}: ${what}`, { action: { label: '열기', run: () => { location.hash = routeOf(homeId) } } })
  }
  const rest = saved ? '' : ' 아직 저장하지 못했습니다.'
  if (change.type === 'renamed') return notify(`${agent}: 집의 이름을 ‘${home}’(으)로 바꿨습니다.${rest}`)
  if (undone) return notify(`${agent}: 되돌렸습니다: ${label}${rest && `.${rest}`}`)
  notify(`${agent}: ${label}${rest && `.${rest}`}`, {
    action: {
      label: '되돌리기',
      run: () => {
        if (session.closed) notify('이미 나온 집이라 되돌리지 못했습니다. 집을 열고 에이전트가 바꾼 내용에서 되돌려 주세요.', { error: true })
        else if (session.getSnapshot().agentLast?.id === change.id) session.undo()
        else notify('그 뒤에 다른 편집을 했습니다. 위쪽의 실행 취소 버튼으로 차례로 되돌려 주세요.')
      },
    },
  })
}
