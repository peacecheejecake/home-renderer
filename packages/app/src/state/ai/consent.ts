import { readLocal, writeLocal } from './local-store.ts'

/**
 * 기능마다 처음 보낼 때 받는 전송 동의(계획 2.11, M4-5 기준 3). 사용자가 다시 안내를 보고 싶으면 동의를 거둘 수 있다.
 * 값은 동의한 시각이다. scope(aiScope)마다 따로 둔다: 서버 집은 로그인한 사람마다, 이 기기의 집은 기기 하나.
 * scope가 null(서버 집인데 로그인 안 함)이면 동의가 없는 것으로 보고 남기지도 않는다.
 */
const KEY = 'home-renderer:ai-consent'
const keyOf = (scope: string) => `${KEY}:${scope}`

export const hasConsent = (feature: string, scope: string | null) =>
  scope !== null && typeof readLocal<Record<string, number>>(keyOf(scope), {})[feature] === 'number'

export function setConsent(feature: string, given: boolean, scope: string | null) {
  if (scope === null) return
  const all = { ...readLocal<Record<string, number>>(keyOf(scope), {}) }
  if (given) all[feature] = Date.now()
  else delete all[feature]
  writeLocal(keyOf(scope), all)
}
