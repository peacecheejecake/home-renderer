import { describe, expect, it } from 'vitest'
import { createItem, type FurnitureItem } from '../model.ts'
import { isLibraryError, type LibraryErrorCode, type LibraryStore } from '../store.ts'
import { applyUpdate } from '../update.ts'

/**
 * 라이브러리 저장소 구현이 지켜야 할 시험. 브라우저 구현, 메모리 구현, M3의 서버 구현이 같은 시험을 통과한다.
 *
 * create는 시험마다 비어 있는 새 저장소를 돌려준다. reopen이 있으면 같은 저장소를 새로 연 것(새 탭, 새 연결)을 돌려준다.
 */
export interface ContractSetup {
  create(): Promise<LibraryStore> | LibraryStore
  reopen?(store: LibraryStore): Promise<LibraryStore> | LibraryStore
}

const code = async (promise: Promise<unknown>): Promise<LibraryErrorCode | 'OK' | 'OTHER'> =>
  promise.then(() => 'OK' as const, (error: unknown) => (isLibraryError(error) ? error.code : 'OTHER'))

/** 이름, 치수, 옵션, 규칙, 사진, 출처가 모두 든 가구 */
export function sampleItem(id = 'desk-1'): FurnitureItem {
  const base = createItem({ id, name: '아일랜드 식탁', category: 'table', sizing: 'stretch' })
  return applyUpdate(base, {
    size: { width: { mm: 1800 }, depth: { mm: 750 }, height: { mm: 900, estimated: true } },
    options: [
      { id: 'w', name: '너비', type: 'dimension', axis: 'width', values: [1200, 1400, 1600, 1800, 2000] },
      { id: 'top', name: '상판', type: 'choice', values: [{ id: 'wood', name: '원목', color: '#a0522d' }, { id: 'ceramic', name: '세라믹' }] },
    ],
    rules: [{ id: 'r1', type: 'set', axis: 'height', value: 890, when: [{ option: 'top', values: ['ceramic'] }] }],
    references: [{ name: '상판 두께', mm: 25 }],
    addPhotos: [{ imageId: 'img-1', width: 800, height: 600 }],
    primaryPhoto: 'img-1',
    link: 'https://example.com/table',
    note: '한글 비고',
  }, { source: 'ai', confidence: 0.7 }).item
}

export function libraryStoreContract(name: string, setup: ContractSetup): void {
  describe(`${name}: 라이브러리 저장소 공통 시험`, () => {
    it('새로 저장한 가구를 그대로 읽는다', async () => {
      const store = await setup.create()
      const item = sampleItem()
      const info = await store.save(item, null)
      expect(info.id).toBe(item.id)
      expect(typeof info.revision).toBe('string')
      expect(Number.isFinite(info.updatedAt)).toBe(true)
      const loaded = await store.load(item.id)
      expect(loaded?.item).toEqual(item)
      expect(loaded?.revision).toBe(info.revision)
      expect(loaded?.updatedAt).toBe(info.updatedAt)
    })

    it('없는 가구는 undefined이고, 빈 저장소의 목록은 비어 있다', async () => {
      const store = await setup.create()
      expect(await store.load('nope')).toBeUndefined()
      expect(await store.list()).toEqual([])
    })

    it('목록에 저장한 가구가 모두 있고 revision이 읽은 값과 같다', async () => {
      const store = await setup.create()
      const ids = ['a', 'b', '한글 id', 'x:y/z']
      const infos = await Promise.all(ids.map((id) => store.save(sampleItem(id), null)))
      const listed = await store.list()
      expect(listed.map((i) => i.id).sort()).toEqual([...ids].sort())
      for (const info of infos) {
        expect(listed.find((i) => i.id === info.id)?.revision).toBe(info.revision)
        expect((await store.load(info.id))?.item.id).toBe(info.id)
      }
    })

    it('저장할 때마다 revision이 바뀌고, 바탕 revision으로 이어 저장한다', async () => {
      const store = await setup.create()
      const first = await store.save(sampleItem(), null)
      const changed = applyUpdate(sampleItem(), { name: '바뀐 이름' }).item
      const second = await store.save(changed, first.revision)
      expect(second.revision).not.toBe(first.revision)
      expect((await store.load(changed.id))?.item.name).toBe('바뀐 이름')
      const same = await store.save(changed, second.revision)
      expect(same.revision).not.toBe(second.revision)
    })

    it('바탕이 낡았으면 CONFLICT이고 저장된 내용이 그대로다', async () => {
      const store = await setup.create()
      const first = await store.save(sampleItem(), null)
      await store.save(applyUpdate(sampleItem(), { name: '다른 탭' }).item, first.revision)
      expect(await code(store.save(applyUpdate(sampleItem(), { name: '이 탭' }).item, first.revision))).toBe('CONFLICT')
      expect((await store.load('desk-1'))?.item.name).toBe('다른 탭')
    })

    it('이미 있는 가구를 새 가구(null)로 저장하면 CONFLICT다', async () => {
      const store = await setup.create()
      await store.save(sampleItem(), null)
      expect(await code(store.save(applyUpdate(sampleItem(), { name: '덮어쓰기' }).item, null))).toBe('CONFLICT')
      expect((await store.load('desk-1'))?.item.name).toBe('아일랜드 식탁')
    })

    it('지워진 가구를 이전 revision으로 저장하면 CONFLICT이고 되살아나지 않는다', async () => {
      const store = await setup.create()
      const first = await store.save(sampleItem(), null)
      await store.delete('desk-1')
      expect(await code(store.save(sampleItem(), first.revision))).toBe('CONFLICT')
      expect(await store.load('desk-1')).toBeUndefined()
    })

    it('없는 revision을 바탕으로 새 가구를 저장하면 CONFLICT다', async () => {
      const store = await setup.create()
      expect(await code(store.save(sampleItem(), 'made-up'))).toBe('CONFLICT')
      expect(await store.load('desk-1')).toBeUndefined()
    })

    it('지우면 목록과 읽기에서 사라지고, 없는 가구를 지워도 성공한다', async () => {
      const store = await setup.create()
      await store.save(sampleItem('a'), null)
      await store.save(sampleItem('b'), null)
      await store.delete('a')
      await store.delete('none')
      expect(await store.load('a')).toBeUndefined()
      expect((await store.list()).map((i) => i.id)).toEqual(['b'])
      expect((await store.save(sampleItem('a'), null)).id).toBe('a')
    })

    it('형식에 맞지 않는 가구는 INVALID이고 아무것도 저장하지 않는다', async () => {
      const store = await setup.create()
      const bad = [
        { ...sampleItem(), name: '' },
        { ...sampleItem(), size: { width: { mm: 12.5, source: 'user', estimated: false } } },
        { ...sampleItem(), link: 'javascript:alert(1)' },
        { ...sampleItem(), extra: 1 },
      ]
      for (const item of bad) expect(await code(store.save(item as FurnitureItem, null))).toBe('INVALID')
      expect(await store.list()).toEqual([])
    })

    it('부른 시점의 내용을 저장하고, 읽은 값을 고쳐도 저장된 내용이 바뀌지 않는다', async () => {
      const store = await setup.create()
      const item = sampleItem()
      const saving = store.save(item, null)
      item.name = '저장 뒤에 바꿈'
      item.options.splice(0)
      await saving
      const loaded = (await store.load('desk-1'))!
      expect(loaded.item.name).toBe('아일랜드 식탁')
      expect(loaded.item.options).toHaveLength(2)
      loaded.item.rules.splice(0)
      expect((await store.load('desk-1'))!.item.rules).toHaveLength(1)
    })

    it('같은 연결에서 같은 base로 겹쳐 저장해도 성공한 것 중 하나의 내용이 남는다', async () => {
      // 겹친 저장의 성패는 정하지 않았다(LibraryStore.save). 저장된 내용이 섞이거나 사라지지 않는지만 본다.
      const store = await setup.create()
      const first = await store.save(sampleItem(), null)
      const names = ['가', '나', '다']
      const results = await Promise.allSettled(names.map((name) => store.save(applyUpdate(sampleItem(), { name }).item, first.revision)))
      const succeeded = names.filter((_, i) => results[i]!.status === 'fulfilled')
      expect(succeeded.length).toBeGreaterThan(0)
      for (const r of results) if (r.status === 'rejected') expect(isLibraryError(r.reason, 'CONFLICT')).toBe(true)
      const loaded = (await store.load('desk-1'))!
      expect(succeeded).toContain(loaded.item.name)
      const winner = results[names.indexOf(loaded.item.name)]!
      expect(winner.status === 'fulfilled' && winner.value.revision).toBe(loaded.revision)
    })

    it('다른 연결이 같은 base로 동시에 저장하면 정확히 하나만 성공하고 그 내용이 남는다', async () => {
      if (!setup.reopen) return
      const store = await setup.create()
      const first = await store.save(sampleItem(), null)
      const stores = [store, await setup.reopen(store), await setup.reopen(store)]
      const names = ['가', '나', '다']
      const results = await Promise.allSettled(stores.map((s, i) => s.save(applyUpdate(sampleItem(), { name: names[i]! }).item, first.revision)))
      const succeeded = results.flatMap((r, i) => (r.status === 'fulfilled' ? [names[i]!] : []))
      expect(succeeded).toHaveLength(1)
      for (const r of results) if (r.status === 'rejected') expect(isLibraryError(r.reason, 'CONFLICT')).toBe(true)
      expect((await store.load('desk-1'))?.item.name).toBe(succeeded[0])
    })

    it('다시 열어도 같은 내용과 revision이고, 다른 연결의 저장과 충돌을 알린다', async () => {
      if (!setup.reopen) return
      const store = await setup.create()
      const first = await store.save(sampleItem(), null)
      const other = await setup.reopen(store)
      expect(await other.load('desk-1')).toEqual(await store.load('desk-1'))
      await other.save(applyUpdate(sampleItem(), { name: '다른 탭' }).item, first.revision)
      expect(await code(store.save(sampleItem(), first.revision))).toBe('CONFLICT')
      expect((await store.load('desk-1'))?.item.name).toBe('다른 탭')
    })
  })
}
