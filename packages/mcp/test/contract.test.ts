import { describe, expect, it } from 'vitest'
import { MemoryConnection } from '../src/index.ts'
import { normalize, scriptedRun, toolContract } from './contract.ts'

toolContract('메모리 연결', async () => {
  const connection = new MemoryConnection()
  return {
    connection,
    // 같은 집을 보는 읽기 전용 연결. 메모리 연결은 하나라 읽기 전용 표시만 다른 겉을 씌운다.
    readOnly: new Proxy(connection, {
      get(target, key) {
        if (key === 'readOnly') return true
        const value = Reflect.get(target, key)
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          const was = target.readOnly
          target.readOnly = true
          try { return value.apply(target, args) } finally { target.readOnly = was }
        }
      },
    }),
    addHome: async (name, scene) => connection.add(name, scene),
    scene: async (id) => connection.state(id).scene,
    editAsUser: async (id, make) => connection.editAsUser(id, make),
    addMemo: async (homeId, memo) => { connection.addMemo({ ...memo, homeId, place: null }) },
  }
})

describe('대본', () => {
  it('정해진 순서의 결과가 늘 같다', async () => {
    const a = normalize(await scriptedRun(new MemoryConnection()))
    const b = normalize(await scriptedRun(new MemoryConnection()))
    expect(a).toEqual(b)
    expect(a.map((s: { body: { isError: boolean } }) => s.body.isError)).toEqual([false, false, false, false, false, true, false, false, false, false, false, false])
  })
})
