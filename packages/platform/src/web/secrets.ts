import { PlatformError, type SecretStore } from '../index.ts'

/** 키를 다른 저장 항목과 섞이지 않게 묶는 접두어 */
const PREFIX = 'home-renderer.secret.'

/**
 * 시험용 비밀값 저장소. 이 탭의 Web Storage(기본 sessionStorage)에 둔다. 페이지의 스크립트가 읽을 수 있고 기기의 안전한
 * 저장소가 아니므로, 웹뷰 앱 빌드를 일반 브라우저에서 시험할 때만 쓴다. 웹 빌드는 쿠키로 로그인하므로 이것을 부르지 않는다.
 */
export function createWebSecretStore(storage: () => Storage = () => sessionStorage): SecretStore {
  const run = <T>(f: (s: Storage) => T): T => {
    try {
      return f(storage())
    } catch (cause) {
      throw new PlatformError('STORAGE_FAILED', '비밀값을 저장하지 못했습니다.', { cause })
    }
  }
  return {
    get: async (key) => run((s) => s.getItem(PREFIX + key)),
    set: async (key, value) => run((s) => s.setItem(PREFIX + key, value)),
    delete: async (key) => run((s) => s.removeItem(PREFIX + key)),
  }
}

/** 메모리에만 두는 비밀값 저장소. 새로 고치면 사라진다. */
export function createMemorySecretStore(): SecretStore {
  const values = new Map<string, string>()
  return {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => { values.set(key, value) },
    delete: async (key) => { values.delete(key) },
  }
}
