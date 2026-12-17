import { Store } from './store.ts'

/** 에이전트 연결 설정. 브라우저 전체에서 하나다. 어느 탭에서 바꾸든 연결을 맡은 탭이 바로 따른다. */
export interface AgentSettings {
  enabled: boolean
  /** 고치는 것까지 허용하는지. 아니면 보기만 한다. */
  write: boolean
  /** 연결 프로그램과 짝지은 자격 */
  credential: string | null
}

const KEY = 'home-renderer:agent'

/** 읽을 수 없으면 꺼진 것으로 본다. 사용자가 켜지 않은 연결이 열리면 안 된다. */
export function readAgentSettings(text: string | null): AgentSettings {
  try {
    const { enabled, write, credential } = JSON.parse(text ?? '{}') as Partial<AgentSettings>
    return { enabled: enabled === true, write: write !== false, credential: typeof credential === 'string' ? credential : null }
  } catch {
    return { enabled: false, write: true, credential: null }
  }
}

const load = () => {
  try { return localStorage.getItem(KEY) } catch { return null }
}
/** 저장하지 못해 이 화면에서만 쓰는 설정인지 */
let isLocal = false
export const agentSettings = new Store<AgentSettings>(readAgentSettings(load()))

export function changeAgentSettings(patch: Partial<AgentSettings>) {
  agentSettings.set({ ...agentSettings.get(), ...patch })
  try {
    localStorage.setItem(KEY, JSON.stringify(agentSettings.get()))
    isLocal = false
  } catch {
    isLocal = true
  }
}

/** 지금 저장된 설정. 다른 탭에서 껐다는 알림이 아직 오지 않았거나 오지 않아도, 에이전트의 요청마다 이것을 보고 정한다. */
export function currentAgentSettings(): AgentSettings {
  if (!isLocal) {
    const stored = readAgentSettings(load())
    if (JSON.stringify(stored) !== JSON.stringify(agentSettings.get())) agentSettings.set(stored)
  }
  return agentSettings.get()
}

/** 다른 탭에서 바꾼 설정을 따른다. */
export function watchAgentSettings() {
  window.addEventListener('storage', (event) => {
    if (event.key === KEY || event.key === null) agentSettings.set(readAgentSettings(load()))
  })
}
