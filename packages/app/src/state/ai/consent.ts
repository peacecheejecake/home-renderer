import { readLocal, writeLocal } from './local-store.ts'

/**
 * 기능마다 처음 보낼 때 받는 전송 동의(계획 2.11, M4-5 기준 3). 사용자가 다시 안내를 보고 싶으면 동의를 거둘 수 있다.
 * 값은 동의한 시각이다.
 */
const KEY = 'home-renderer:ai-consent'

export const hasConsent = (feature: string) => typeof readLocal<Record<string, number>>(KEY, {})[feature] === 'number'

export function setConsent(feature: string, given: boolean) {
  const all = { ...readLocal<Record<string, number>>(KEY, {}) }
  if (given) all[feature] = Date.now()
  else delete all[feature]
  writeLocal(KEY, all)
}
