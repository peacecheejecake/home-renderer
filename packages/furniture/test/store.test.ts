import { PlatformError } from '@home-renderer/platform'
import { createMemoryPlatform, createWebPlatform } from '@home-renderer/platform/web'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LIBRARY_FORMAT, createMemoryLibraryStore, documentLibraryStore, isLibraryError, type DocumentStoreLike,
} from '../src/index.ts'
import { libraryStoreContract, sampleItem } from '../src/testing/library-store-contract.ts'

beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()))
afterEach(() => vi.unstubAllGlobals())

libraryStoreContract('메모리', { create: () => createMemoryLibraryStore() })

libraryStoreContract('platform 메모리 문서 위', { create: () => documentLibraryStore(createMemoryPlatform().documents) })

// 브라우저 구현: platform의 IndexedDB 문서 저장소를 넣는다. 다시 열기는 새 탭과 같다.
let opened = 0
libraryStoreContract('IndexedDB(platform 문서 저장소)', {
  create: () => documentLibraryStore(createWebPlatform(`library-${++opened}`).documents),
  reopen: () => documentLibraryStore(createWebPlatform(`library-${opened}`).documents),
})

describe('문서 저장소 위의 라이브러리', () => {
  it('집 문서와 섞이지 않는다', async () => {
    const { documents } = createWebPlatform('mixed')
    await documents.save('home:1', { title: '집' }, null)
    const store = documentLibraryStore(documents)
    await store.save(sampleItem('home:1'), null)
    expect((await store.list()).map((i) => i.id)).toEqual(['home:1'])
    expect((await documents.load('home:1'))?.data).toEqual({ title: '집' })
    expect((await documents.list()).map((d) => d.name).sort()).toEqual(['furniture:home:1', 'home:1'])
  })

  it('손상된 문서와 더 새로운 형식을 구분한다', async () => {
    const { documents } = createWebPlatform('damaged')
    const store = documentLibraryStore(documents)
    const item = sampleItem()
    await documents.save('furniture:broken', { format: LIBRARY_FORMAT, item: { ...item, name: '' } }, null)
    await documents.save('furniture:other-id', { format: LIBRARY_FORMAT, item }, null)
    await documents.save('furniture:no-format', { item: { ...item, id: 'no-format' } }, null)
    await documents.save('furniture:newer', { format: LIBRARY_FORMAT + 1, item: { whatever: true } }, null)
    const codeOf = (id: string) => store.load(id).then(() => 'OK', (e: unknown) => (isLibraryError(e) ? e.code : 'OTHER'))
    expect(await codeOf('broken')).toBe('DAMAGED')
    expect(await codeOf('other-id')).toBe('DAMAGED')
    expect(await codeOf('no-format')).toBe('DAMAGED')
    expect(await codeOf('newer')).toBe('NEWER_FORMAT')
  })

  it('충돌이 아닌 저장소 오류는 바꾸지 않고 그대로 던진다', async () => {
    const full = new PlatformError('STORAGE_FULL', '가득 참')
    const documents: DocumentStoreLike = {
      load: () => Promise.reject(full), save: () => Promise.reject(full), list: () => Promise.reject(full), delete: () => Promise.reject(full),
    }
    const store = documentLibraryStore(documents)
    await expect(store.save(sampleItem(), null)).rejects.toBe(full)
    await expect(store.load('a')).rejects.toBe(full)
    await expect(store.list()).rejects.toBe(full)
    await expect(store.delete('a')).rejects.toBe(full)
  })

  it('platform의 충돌은 LibraryError(CONFLICT)가 되고 원인이 남는다', async () => {
    const store = documentLibraryStore(createMemoryPlatform().documents)
    await store.save(sampleItem(), null)
    const error = await store.save(sampleItem(), null).catch((e: unknown) => e)
    expect(isLibraryError(error, 'CONFLICT')).toBe(true)
    expect((error as Error).cause).toBeInstanceOf(PlatformError)
  })
})
