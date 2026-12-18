import 'fake-indexeddb/auto'
import { applyUpdate, createItem, itemFromVersion, makeVersion, type FurnitureItem, type LibraryPhoto } from '@home-renderer/furniture'
import { PlatformError } from '@home-renderer/platform'
import { createWebPlatform } from '@home-renderer/platform/web'
import {
  addEntity, applyChanges, emptyScene, findEntity, invertChanges, placeFurniture, validateScene, type FurnitureVersion, type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { beforeEach, describe, expect, it } from 'vitest'
import { Cleanup } from '../src/state/cleanup.ts'
import { crc32 } from '../src/state/container.ts'
import { readImageHeader } from '../src/state/image-header.ts'
import { Library } from '../src/state/library.ts'
import { applyImport, createLibraryFile, prepareImport, readLibraryFile } from '../src/state/library-file.ts'
import {
  libraryStatus, mountElevation, newConflicts, placementsUsing, replaceAll, selectionOf,
} from '../src/state/library-sync.ts'

/** 머리말만 맞는 PNG. 그림을 푸는 일은 decode가 맡는다. */
function png(width: number, height: number, fill = 0): Blob {
  const bytes = new Uint8Array(64).fill(fill)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return new Blob([bytes], { type: 'image/png' })
}
const decode = async (blob: Blob) => readImageHeader(new Uint8Array(await blob.arrayBuffer()))!

let number = 0
let platform: ReturnType<typeof createWebPlatform>
let library: Library
beforeEach(() => {
  platform = createWebPlatform(`library-${number++}`)
  library = new Library(platform.documents, false)
})

const edit = (item: FurnitureItem, update: Parameters<typeof applyUpdate>[1]) => applyUpdate(item, update).item

/** 너비 두 가지와 색 두 가지인 소파 */
function sofa(photo?: LibraryPhoto): FurnitureItem {
  return edit(createItem({ id: 'sofa', name: '카이 소파', category: 'sofa' }), {
    size: { depth: { mm: 980 }, height: { mm: 800 } },
    options: [
      { id: 'w', name: '너비', type: 'dimension', axis: 'width', values: [1890, 2190] },
      { id: 'c', name: '색상', type: 'choice', values: [{ id: 'white', name: '화이트', color: '#f5f5f0' }, { id: 'gray', name: '그레이', color: '#808080' }] },
    ],
    ...(photo && { addPhotos: [photo], primaryPhoto: photo.imageId }),
  })
}
const photoOf = async (fill: number, width = 40, height = 30): Promise<LibraryPhoto> =>
  ({ imageId: await platform.assets.put(png(width, height, fill)), width, height })

describe('라이브러리 저장소', () => {
  it('집과 같은 저장소에 두고, 집 목록에는 나오지 않는다', async () => {
    await library.store.save(sofa(), null)
    expect((await platform.documents.list()).map((d) => d.name)).toEqual(['furniture:sofa'])
    expect((await library.store.load('sofa'))!.item.name).toBe('카이 소파')
  })

  it('저장소의 오류는 집과 같은 한국어 문구로 바꾸고, 충돌은 그대로 둔다', async () => {
    const failing = new Library({
      ...platform.documents,
      save: () => Promise.reject(new PlatformError('STORAGE_FAILED', 'raw')),
    }, false)
    await expect(failing.store.save(sofa(), null)).rejects.toMatchObject({ name: 'UserError', message: expect.stringContaining('저장 공간') })
    await library.store.save(sofa(), null)
    await expect(library.store.save(sofa(), null)).rejects.toMatchObject({ name: 'LibraryError', code: 'CONFLICT' })
  })

  it('다른 탭에서 바꾸면 알린다', async () => {
    const shared = `library-shared-${number}`
    const a = new Library(createWebPlatform(shared).documents, true)
    const b = new Library(createWebPlatform(shared).documents, true)
    const told = new Promise<void>((resolve) => b.changes.subscribe(resolve))
    await a.store.save(sofa(), null)
    await told
    expect(b.changes.get()).toBe(1)
    // 저장한 탭 자신은 저장한 화면이 changed()로 알린다.
    expect(a.changes.get()).toBe(0)
    a.close()
    b.close()
  })
})

describe('사진 정리와 라이브러리', () => {
  it('라이브러리의 사진은 지우지 않고, 가구를 지우면 지운다', async () => {
    const photo = await photoOf(1)
    await library.store.save(sofa(photo), null)
    const cleanup = new Cleanup(platform)
    await cleanup.run()
    expect(cleanup.get()?.state).toBe('done')
    expect(await platform.assets.get(photo.imageId)).toBeDefined()
    await library.store.delete('sofa')
    await cleanup.run()
    expect(await platform.assets.get(photo.imageId)).toBeUndefined()
  })

  it('읽을 수 없는 가구가 있으면 아무것도 지우지 않는다', async () => {
    const photo = await photoOf(2)
    await platform.documents.save('furniture:bad', { format: 1, item: { id: 'bad' } }, null)
    const cleanup = new Cleanup(platform)
    await cleanup.run()
    expect(cleanup.get()?.state).toBe('damaged')
    expect(await platform.assets.get(photo.imageId)).toBeDefined()
  })
})

describe('라이브러리 파일', () => {
  const items = async () => {
    const photo = await photoOf(3)
    const crop = await photoOf(4, 20, 10)
    const first = edit(sofa(photo), { addPhotos: [crop] })
    const second = edit(createItem({ id: 'table', name: '식탁', category: 'table' }), { size: { width: { mm: 1600 }, depth: { mm: 800 }, height: { mm: 720 } } })
    return [first, second]
  }

  it('사진까지 내보내고 빈 브라우저에서 불러온다. 사진 id는 그 저장소의 것으로 바뀐다', async () => {
    const list = await items()
    const { file, missing } = await createLibraryFile(list, platform.assets.get)
    expect(missing).toBe(0)
    const other = createWebPlatform(`library-other-${number}`)
    const otherLibrary = new Library(other.documents, false)
    const plan = await prepareImport(other.assets, otherLibrary.store, await readLibraryFile(file, decode))
    expect(plan.clashes).toEqual([])
    const result = await applyImport(otherLibrary.store, plan, new Map())
    await plan.release()
    expect(result.added).toBe(2)
    const loaded = (await otherLibrary.store.load('sofa'))!.item
    expect(loaded.name).toBe('카이 소파')
    expect(loaded.photos).toHaveLength(2)
    for (const p of loaded.photos) expect(await other.assets.get(p.imageId)).toBeDefined()
    expect(loaded.primaryPhoto).toBe(loaded.photos[0]!.imageId)
    // 정리해도 불러온 사진은 남는다.
    await new Cleanup(other).run()
    for (const p of loaded.photos) expect(await other.assets.get(p.imageId)).toBeDefined()
  })

  it('같은 가구가 있으면 덮어쓰지 않고 고르게 한다. 내용이 같으면 넘어간다', async () => {
    const list = await items()
    const { file } = await createLibraryFile(list, platform.assets.get)
    await library.store.save(edit(list[0]!, { name: '내가 고친 소파' }), null)
    await library.store.save(list[1]!, null)
    const read = await readLibraryFile(file, decode)

    const keep = await prepareImport(platform.assets, library.store, read)
    expect(keep.same).toBe(1)
    expect(keep.clashes.map((c) => c.mine.item.name)).toEqual(['내가 고친 소파'])
    // 고르지 않으면 지금 것을 둔다.
    expect(await applyImport(library.store, keep, new Map())).toMatchObject({ kept: 1, added: 0, replaced: 0 })
    expect((await library.store.load('sofa'))!.item.name).toBe('내가 고친 소파')
    await keep.release()

    const both = await prepareImport(platform.assets, library.store, read)
    expect(await applyImport(library.store, both, new Map([['sofa', 'both']]))).toMatchObject({ added: 1 })
    expect((await library.store.list()).length).toBe(3)
    await both.release()

    const theirs = await prepareImport(platform.assets, library.store, read)
    expect(await applyImport(library.store, theirs, new Map([['sofa', 'theirs']]))).toMatchObject({ replaced: 1 })
    expect((await library.store.load('sofa'))!.item.name).toBe('카이 소파')
    await theirs.release()
  })

  it('고른 뒤 그사이 바뀐 가구는 바꾸지 않고 알린다', async () => {
    const list = await items()
    const { file } = await createLibraryFile(list, platform.assets.get)
    await library.store.save(edit(list[0]!, { name: '내 소파' }), null)
    const plan = await prepareImport(platform.assets, library.store, await readLibraryFile(file, decode))
    const stored = (await library.store.load('sofa'))!
    await library.store.save(edit(stored.item, { name: '다른 탭' }), stored.revision)
    const result = await applyImport(library.store, plan, new Map([['sofa', 'theirs']]))
    expect(result.conflicts).toEqual(['카이 소파'])
    expect((await library.store.load('sofa'))!.item.name).toBe('다른 탭')
    await plan.release()
  })

  it('찾지 못한 사진은 빼고 내보낸다', async () => {
    const list = await items()
    const { file, missing } = await createLibraryFile(list, (id) => (id === list[0]!.primaryPhoto ? Promise.resolve(undefined) : platform.assets.get(id)))
    expect(missing).toBe(1)
    const read = await readLibraryFile(file, decode)
    expect(read.items[0]!.photos).toHaveLength(1)
    expect(read.items[0]!.primaryPhoto).toBeUndefined()
  })

  /** 머리말을 고쳐 다시 만든다. */
  async function tamper(file: Blob, change: (header: any) => void, tail?: BlobPart[]): Promise<Blob> {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const length = new DataView(bytes.buffer).getUint32(8, true)
    const header = JSON.parse(new TextDecoder().decode(bytes.slice(16, 16 + length)))
    change(header)
    const next = new TextEncoder().encode(JSON.stringify(header))
    const preamble = bytes.slice(0, 16)
    new DataView(preamble.buffer).setUint32(8, next.length, true)
    new DataView(preamble.buffer).setUint32(12, crc32(next), true)
    return new Blob([preamble, next, ...tail ?? [bytes.slice(16 + length)]])
  }

  it.each<[string, (header: any) => void]>([
    ['형식에 맞지 않는 가구', (h) => { h.items[1].size = 'x' }],
    ['id가 겹치는 가구', (h) => { h.items[1].id = 'sofa' }],
    ['크기가 다르게 적힌 사진', (h) => { h.items[0].photos[0].width = 41 }],
    ['가구가 쓰지 않는 사진', (h) => { h.items[0].photos = h.items[0].photos.slice(1); delete h.items[0].primaryPhoto }],
    ['더 새로운 형식', (h) => { h.format = 99 }],
  ])('%s은(는) 저장소를 건드리지 않고 거절한다', async (_, change) => {
    const { file } = await createLibraryFile(await items(), platform.assets.get)
    const before = await platform.documents.list()
    await expect(readLibraryFile(await tamper(file, change), decode)).rejects.toMatchObject({ name: 'UserError' })
    expect(await platform.documents.list()).toEqual(before)
  })

  it('백업 파일을 라이브러리 파일로 열면 거절한다', async () => {
    await expect(readLibraryFile(new Blob(['HOMEBKP1........']), decode)).rejects.toThrow('라이브러리 파일이 아닙니다')
  })
})

describe('놓인 가구와 라이브러리', () => {
  const L = 'level-1'
  const place = (scene: Scene, version: FurnitureVersion, id: string, x: number) =>
    applyChanges(scene, placeFurniture(scene, version, { id, levelId: L, position: { x, y: 1200, elevation: 0 }, rotation: 0 }))

  it('사본에서 고른 조합을 되찾는다', () => {
    const item = sofa()
    const version = makeVersion(item, { w: 2190, c: 'gray' })
    expect(selectionOf(item, version)).toEqual({ w: 2190, c: 'gray' })
    // 옵션 이름이 바뀌면 맞출 수 없다.
    expect(selectionOf(edit(item, { options: item.options.map((o) => ({ ...o, name: `${o.name}!` })) }), version)).toBeNull()
  })

  it('범위 옵션의 값도 되찾는다', () => {
    const item = edit(createItem({ id: 'desk', name: '책상', category: 'desk', sizing: 'stretch' }), {
      size: { depth: { mm: 700 }, height: { mm: 720 } },
      options: [{ id: 'w', name: '너비', type: 'range', axis: 'width', min: 800, max: 2000, step: 100 }],
    })
    expect(selectionOf(item, makeVersion(item, { w: 1400 }))).toEqual({ w: 1400 })
  })

  it('라이브러리를 고치면 바뀜으로, 내 라이브러리에 없으면 알리지 않는다', () => {
    const item = sofa()
    const version = makeVersion(item, { w: 1890 })
    expect(libraryStatus(new Map([['sofa', item]]), version)).toEqual({ type: 'same' })
    expect(libraryStatus(new Map(), version)).toEqual({ type: 'not-mine' })
    const deeper = edit(item, { size: { depth: { mm: 1000 } } })
    const status = libraryStatus(new Map([['sofa', deeper]]), version)
    expect(status.type).toBe('changed')
    expect(status.type === 'changed' && status.next.size).toEqual({ width: 1890, depth: 1000, height: 800 })
    const fewer = edit(item, { options: item.options.slice(0, 1) })
    expect(libraryStatus(new Map([['sofa', fewer]]), version)).toEqual({ type: 'unmatched' })
  })

  it('내 라이브러리에 없는 사본을 같은 가구 id로 넣으면 그 뒤로 이어진다', () => {
    const version = makeVersion(sofa(), { w: 2190, c: 'gray' })
    expect(libraryStatus(new Map(), version)).toEqual({ type: 'not-mine' })
    const added = itemFromVersion(version, version.furnitureId)
    expect(libraryStatus(new Map([[added.id, added]]), version)).toEqual({ type: 'same' })
  })

  it('같은 가구 전부 갱신은 한 번에 되돌리고, 놓인 자리와 id는 그대로다', () => {
    const item = sofa()
    const version = makeVersion(item, {})
    let scene = place(homeScene, version, 'a', 1500)
    scene = place(scene, version, 'b', 3000)
    expect(placementsUsing(scene, version.id).map((p) => p.id)).toEqual(['a', 'b'])
    const next = makeVersion(edit(item, { size: { depth: { mm: 900 } } }), {})
    const changes = replaceAll(scene, ['a', 'b'], next)
    const after = applyChanges(scene, changes)
    for (const id of ['a', 'b']) {
      const p = findEntity(after, 'placements', id)!
      expect(p.item).toEqual({ type: 'furniture', variantVersionId: next.id })
      expect(p.size.depth).toBe(900)
    }
    const undone = applyChanges(after, invertChanges(scene, changes))
    expect(undone.placements).toEqual(scene.placements)
  })

  it('90도 돌려 넣으면 회전이 더해진다', () => {
    const version = makeVersion(sofa(), {})
    const scene = place(homeScene, version, 'a', 1500)
    const after = applyChanges(scene, replaceAll(scene, ['a'], version, 90))
    expect(findEntity(after, 'placements', 'a')!.rotation).toBe(90)
  })

  it('벽에 붙은 빈 공간에 돌려 넣어도 벽에 붙은 면은 벽에 붙은 채 빈 공간 안에 든다', () => {
    const blank = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', { id: L, name: '1층', elevation: 0, ceilingHeight: 2300 }))
    let scene = applyChanges(blank, addEntity(blank, 'walls', {
      id: 'w', levelId: L, start: { x: 0, y: 0 }, end: { x: 5000, y: 0 }, thickness: 100,
    }))
    scene = applyChanges(scene, addEntity(scene, 'placements', {
      id: 'v', levelId: L, name: '빈 공간', item: { type: 'void' }, size: { width: 1000, depth: 2000, height: 2000 },
      position: { x: 2000, y: 1050, elevation: 0 }, rotation: 0,
    }))
    const deep = makeVersion(edit(createItem({ id: 'long', name: '긴 장', category: 'cabinet' }), {
      size: { width: { mm: 1900 }, depth: { mm: 900 }, height: { mm: 400 } },
    }), {})
    const after = applyChanges(scene, replaceAll(scene, ['v'], deep, 90))
    const placed = findEntity(after, 'placements', 'v')!
    expect(placed.rotation).toBe(90)
    // 돌린 뒤 윤곽은 y로 1900이다. 벽 면(y 50)에서 시작해 빈 공간(y 50~2050) 안에 든다.
    expect(placed.position.y - 950).toBe(50)
    expect(placed.position.x).toBe(2000)
    expect(validateScene(after).filter((i) => i.code === 'FURNITURE_IN_WALL')).toEqual([])
  })

  it('갱신으로 새로 부딪힌 곳을 센다', () => {
    const small = makeVersion(edit(sofa(), { size: { depth: { mm: 300 } } }), {})
    let scene = place(homeScene, small, 'a', 1500)
    scene = place(scene, small, 'b', 1500 + 2200)
    expect(newConflicts(scene, scene, ['a'])).toBe(0)
    const wide = makeVersion(edit(sofa(), { options: [{ id: 'w', name: '너비', type: 'dimension', axis: 'width', values: [4000] }] }), {})
    const after = applyChanges(scene, replaceAll(scene, ['a'], wide))
    expect(newConflicts(scene, after, ['a'])).toBeGreaterThan(0)
  })

  it('벽걸이 가구는 가운데를 눈높이 언저리에 두고 천장을 넘지 않는다', () => {
    const shelf = { mount: 'wall' as const, size: { width: 800, depth: 250, height: 400 } }
    expect(mountElevation(shelf, 2300)).toBe(1200)
    expect(mountElevation({ ...shelf, size: { ...shelf.size, height: 2000 } }, 2300)).toBe(300)
    expect(mountElevation({ ...shelf, size: { ...shelf.size, height: 3000 } }, 2300)).toBe(0)
    expect(mountElevation({ ...shelf, mount: 'floor' }, 2300)).toBe(0)
  })
})
