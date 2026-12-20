import { describe, expect, it } from 'vitest'
import { PlatformError } from '../src/index.ts'
import { createMemorySecretStore, createWebSecretStore } from '../src/web/index.ts'

/** sessionStorage 대신 쓰는 Web Storage */
function fakeStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => { map.delete(k) },
    setItem: (k, v) => { map.set(k, String(v)) },
  }
}

describe('비밀값 저장소(M5-13)', () => {
  for (const [name, make] of [
    ['웹(시험용, sessionStorage)', () => { const storage = fakeStorage(); return createWebSecretStore(() => storage) }],
    ['메모리', () => createMemorySecretStore()],
  ] as const) {
    it(`${name}: 넣고 읽고 지운다`, async () => {
      const s = make()
      expect(await s.get('token')).toBeNull()
      await s.set('token', 'abc')
      await s.set('other', 'x')
      expect(await s.get('token')).toBe('abc')
      await s.delete('token')
      await s.delete('missing')
      expect(await s.get('token')).toBeNull()
      expect(await s.get('other')).toBe('x')
    })
  }

  it('웹 구현은 접두어를 붙여 다른 항목과 섞이지 않는다', async () => {
    const storage = fakeStorage()
    storage.setItem('token', 'page')
    const s = createWebSecretStore(() => storage)
    await s.set('token', 'secret')
    expect(storage.getItem('token')).toBe('page')
    expect(await s.get('token')).toBe('secret')
  })

  it('저장소가 막히면 STORAGE_FAILED', async () => {
    const s = createWebSecretStore(() => { throw new DOMException('막힘', 'SecurityError') })
    await expect(s.get('x')).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
    await expect(s.set('x', 'y')).rejects.toBeInstanceOf(PlatformError)
  })
})
