import { Store } from './store.ts'

/** 사용자별 화면 설정. 집에 저장하지 않으므로 백업에도 들어가지 않는다. */
export interface Settings {
  snap: boolean
  underlayOpacity: number
  guide: boolean
  /** 3D에서 걸어 본 적이 있는지. 처음 안내의 마지막 단계다. */
  walked: boolean
}

const KEY = 'home-renderer:settings'
const DEFAULTS: Settings = { snap: true, underlayOpacity: 0.5, guide: true, walked: false }

export function readSettings(text: string | null): Settings {
  try {
    const { snap, underlayOpacity: o, guide, walked } = { ...DEFAULTS, ...JSON.parse(text ?? '{}') as Partial<Settings> }
    return {
      snap: snap !== false, guide: guide !== false, walked: walked === true,
      underlayOpacity: typeof o === 'number' && o >= 0 && o <= 1 ? o : DEFAULTS.underlayOpacity,
    }
  } catch {
    return DEFAULTS
  }
}

// 저장소가 막힌 브라우저에서는 localStorage를 읽기만 해도 예외가 난다. 설정은 잃어도 되므로 기본값으로 쓴다.
const load = () => {
  try { return localStorage.getItem(KEY) } catch { return null }
}
export const settings = new Store<Settings>(readSettings(load()))

export function changeSettings(patch: Partial<Settings>) {
  settings.set({ ...settings.get(), ...patch })
  try { localStorage.setItem(KEY, JSON.stringify(settings.get())) } catch { /* 이번에만 적용한다. */ }
}
