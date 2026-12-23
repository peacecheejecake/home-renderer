import { PlatformError, type SecretStore } from '../index.ts'
import type { SecureStorePlugin } from './deps.ts'

/** 기기의 안전한 저장소(앱 껍데기의 SecureStore 플러그인: iOS Keychain, Android Keystore로 암호화). */
export function createNativeSecretStore(plugin: SecureStorePlugin): SecretStore {
  const run = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f()
    } catch (cause) {
      throw new PlatformError('STORAGE_FAILED', '비밀값을 저장하지 못했습니다.', { cause })
    }
  }
  return {
    get: (key) => run(async () => (await plugin.get({ key })).value ?? null),
    set: (key, value) => run(() => plugin.set({ key, value })),
    delete: (key) => run(() => plugin.delete({ key })),
  }
}
