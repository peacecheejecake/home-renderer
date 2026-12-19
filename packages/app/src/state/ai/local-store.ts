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
