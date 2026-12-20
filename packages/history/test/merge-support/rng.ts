/** 재현할 수 있는 난수(mulberry32). 실패한 시드를 다시 돌리면 같은 순서로 같은 일이 일어난다. */
export function makeRng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]): T | undefined => (items.length === 0 ? undefined : items[Math.floor(next() * items.length)]),
  }
}
export type Rng = ReturnType<typeof makeRng>

/**
 * scene-core의 createId는 crypto.getRandomValues를 쓴다. 무작위 시험을 재현하려면 이것도 시드에서 나와야 한다.
 * 시험 프로세스 안에서만 바꾼다.
 */
export function seedIds(rng: Rng) {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { getRandomValues: (array: Uint8Array) => { for (let i = 0; i < array.length; i++) array[i] = rng.int(0, 255); return array } },
  })
}
