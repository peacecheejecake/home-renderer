/**
 * 이 브라우저에 두는 AI 화면 기록(작업을 어느 집에서 시작했는지, 전송 동의, 제안 묶음).
 * 집에 저장하지 않으므로 백업에 들어가지 않는다. 저장소가 막힌 브라우저에서는 이번 창의 메모리에만 둔다.
 */
const memory = new Map<string, string>()

export function readLocal<T>(key: string, fallback: T): T {
  let text: string | null | undefined
  try {
    text = localStorage.getItem(key)
  } catch {
    text = memory.get(key)
  }
  text ??= memory.get(key)
  if (text == null) return fallback
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

/** 저장하지 못하면(가득 참 등) 메모리에만 둔다. */
export function writeLocal(key: string, value: unknown) {
  const text = JSON.stringify(value)
  memory.set(key, text)
  try {
    localStorage.setItem(key, text)
    memory.delete(key)
  } catch { /* 이번 창에서만 쓴다. */ }
}

export function removeLocal(key: string) {
  memory.delete(key)
  try { localStorage.removeItem(key) } catch { /* 없으면 그만이다. */ }
}

/**
 * 집에 딸린 AI 화면 기록(제안, 전송 동의)을 나누는 범위. 서버 집은 로그인한 사람마다 나눈다. 같은 브라우저를 다른 사람이
 * 쓰면 앞 사람의 제안과 동의를 보거나 쓰지 않게 하기 위해서다. 이 기기의 집은 기기에 있는 집이라 기기 하나로 둔다.
 * 서버 집인데 로그인하지 않았으면 null이고, 그때는 아무것도 읽거나 쓰지 않는다.
 */
export function aiScope(home: { kind: 'server' } | { kind: 'local' }, userId: string | null): string | null {
  if (home.kind === 'local') return 'device'
  return userId === null ? null : `user:${userId}`
}

/** 사람마다 나누기 전의 열쇠. 배포 전이라 누구 것인지 모르는 값은 버린다. */
const UNSCOPED = ['home-renderer:ai-jobs', 'home-renderer:ai-deferred', 'home-renderer:ai-consent', 'home-renderer:ai-suggestions']

export function dropUnscoped() {
  for (const key of UNSCOPED) removeLocal(key)
}
