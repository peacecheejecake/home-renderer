import type { LinkState } from '../agent/link-module.ts'
import { agentSettings, watchAgentSettings } from './agent-settings.ts'
import type { Desk } from './desk.ts'
import { Store } from './store.ts'
import { LINK_LOCK, getLocks, leaving } from './tabs.ts'

export type AgentStatus =
  | { type: 'off' }
  | { type: 'starting' }
  /** 다른 탭이 연결을 맡고 있다. 그 탭이 닫히면 이어받는다. */
  | { type: 'elsewhere' }
  /** 이 부분의 코드를 받지 못했다. */
  | { type: 'unloaded' }
  | LinkState

export interface RunningAgent {
  pair(code: string): void
  /** 다른 탭이나 브라우저에 있는 연결을 이 탭으로 가져온다. */
  takeOver(): void
  stop(): void
}

/**
 * 에이전트 연결을 켜고 끈다. 실제로 연결하고 집을 고치는 코드는 켰을 때만 내려받는다.
 * 꺼져 있는 동안에는 내려받지도, 연결 프로그램을 찾지도 않는다.
 */
export class AgentLinkSwitch {
  readonly status = new Store<AgentStatus>({ type: 'off' })
  /** 설정 창이 떠 있는지. 첫 화면과 편집 화면이 함께 쓴다. */
  readonly dialog = new Store(false)
  private running: RunningAgent | null = null
  /** 켤 때마다 커진다. 코드를 받는 동안 껐으면 시작하지 않는다. */
  private turn = 0
  private on = false
  private readonly desk: Desk

  constructor(desk: Desk) { this.desk = desk }

  /** 연결할 수 없는 환경이면 그 이유 */
  get obstacle(): 'temporary' | 'address' | null {
    if (this.desk.workspace.get().temporary) return 'temporary'
    return getLocks() ? null : 'address'
  }

  watch() {
    watchAgentSettings()
    agentSettings.subscribe(this.follow)
    this.desk.workspace.subscribe(this.follow)
    leaving().addEventListener('abort', this.follow, { once: true })
    this.follow()
  }

  private follow = () => {
    const isGone = leaving().aborted
    const on = agentSettings.get().enabled && !this.obstacle && !isGone
    if (on === this.on) return
    this.on = on
    const mine = ++this.turn
    this.running?.stop()
    this.running = null
    if (!on) {
      // 맡은 탭이 껐다는 것을 알아채지 못하고 있어도 연결을 놓게 한다.
      if (!isGone) getLocks()?.request(LINK_LOCK, { steal: true }, () => {}).catch(() => {})
      return this.status.set({ type: 'off' })
    }
    this.status.set({ type: 'starting' })
    import('../agent/run.ts').then(({ runAgent }) => {
      if (mine === this.turn) this.running = runAgent(this.desk, this.status)
    }, () => { if (mine === this.turn) this.status.set({ type: 'unloaded' }) })
  }

  pair = (code: string) => this.running?.pair(code)
  takeOver = () => this.running?.takeOver()
}
