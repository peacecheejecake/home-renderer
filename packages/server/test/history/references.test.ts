import type { Confirm } from '@home-renderer/collab'
import type { Scene } from '@home-renderer/scene-core'
import { describe, expect, it } from 'vitest'
import { createRoomStores } from '../../src/rooms/store.ts'
import { createSqliteStore } from '../../src/sqlite-store.ts'
import { smallScene } from '../rooms/helpers.ts'

const photo = (id: string, imageId: string) => ({ id, roomId: 'r1', imageId, width: 10, height: 10 })

describe('이미지 참조를 나눠 읽기(M3-7에서 넘긴 일)', () => {
  it('작업본 요소와 변경 기록이 한 번에 읽는 양보다 많아도 빠짐없이 돌려준다', async () => {
    const store = createSqliteStore(':memory:')
    store.db.prepare("INSERT INTO spaces (id, name, created_by, created_at) VALUES ('s1', '집', NULL, 1), ('s2', '남의 집', NULL, 1)").run()
    const stores = createRoomStores(store.db)
    const s1 = stores.forSpace('s1')
    const big: Scene = { ...smallScene(), photos: {} }
    for (let i = 0; i < 2500; i++) big.photos[`p${i}`] = photo(`p${i}`, `entity-${i}`)
    await s1.create('main', big)
    await s1.create('other', smallScene())
    for (const branch of ['main', 'other']) {
      for (let seq = 1; seq <= 120; seq++) {
        const confirm: Confirm = {
          type: 'confirm', seq, clientId: 'c', opNo: seq, batchId: `b${seq}`, userId: 'u', actor: { type: 'user' }, kind: 'edit', label: '',
          changes: [{ type: 'put', kind: 'photos', entity: photo(`n${seq}`, `log-${branch}-${seq}`) }], notes: [], conflicts: [],
        }
        const before = { photos: { [`old${seq}`]: photo(`old${seq}`, `before-${branch}-${seq}`) } } as unknown as Scene
        await s1.confirm(branch, { scene: big, entry: { epoch: 1, confirm, before, at: 1 } })
      }
    }
    // 다른 공간의 것은 섞이지 않는다.
    await stores.forSpace('s2').create('main', { ...smallScene(), photos: { x: photo('x', 'foreign') } })
    const ids = new Set(await s1.imageIds())
    const expected = [
      ...Array.from({ length: 2500 }, (_, i) => `entity-${i}`),
      ...['main', 'other'].flatMap((b) => Array.from({ length: 120 }, (_, i) => [`log-${b}-${i + 1}`, `before-${b}-${i + 1}`]).flat()),
    ]
    expect(ids.size).toBe(expected.length)
    for (const id of expected) expect(ids.has(id), id).toBe(true)
    expect(ids.has('foreign')).toBe(false)
    await store.close()
  })
})
