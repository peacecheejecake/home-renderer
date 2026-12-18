import 'fake-indexeddb/auto'
import type { Platform } from '@home-renderer/platform'
import { createMemoryPlatform, createWebPlatform } from '@home-renderer/platform/web'
import { addEntity, applyChanges, entitySchemas, updateEntity, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { beforeEach, describe, expect, it } from 'vitest'
import { createBackup, restoreBackup } from '../src/state/backup.ts'
import { Cleanup } from '../src/state/cleanup.ts'
import { Desk, openHome } from '../src/state/desk.ts'
import { FORMAT, documentName, toDocument } from '../src/state/homes.ts'
import { ImageUrls } from '../src/state/images.ts'
import { sceneImages } from '../src/state/scene-images.ts'
import { LocalHomeSession } from '../src/state/session.ts'

let number = 0
let name: string
/** 부를 때마다 다른 탭이다. */
const tab = () => createWebPlatform(name)
let platform: Platform
let desk: Desk
beforeEach(() => {
  name = `app-cleanup-${number++}`
  platform = tab()
  desk = new Desk(platform)
})

const image = (text: string) => new Blob([text], { type: 'image/png' })
const withPhoto = (scene: Scene, imageId: string, id = 'p'): Scene =>
  applyChanges(scene, addEntity(scene, 'photos', { id, roomId: 'room-living', imageId, width: 4, height: 3 }))
const withPlan = (scene: Scene, imageId: string): Scene => applyChanges(scene, updateEntity(scene, 'levels', 'level-1', {
  underlay: { imageId, width: 8, height: 6, position: { x: 0, y: 0 }, mmPerPixel: 10 },
}))
const store = (id: string, scene: Scene, to = platform) => to.documents.save(documentName(id), toDocument({ title: id, scene }), null)
const exists = async (id: string) => await platform.assets.get(id) !== undefined
const clean = async (to = platform) => {
  const cleanup = new Cleanup(to)
  await cleanup.run()
  return cleanup.get()
}
const enter = async (id: string, to = desk) => {
  const home = (await openHome(to.workspace.get().platform, id))!
  to.show(home)
  return home.session
}
const removePhoto = (session: LocalHomeSession) => session.edit([{ type: 'remove', kind: 'photos', id: 'p' }], '사진 지우기')

describe('장면이 쓰는 이미지', () => {
  it('장면의 형식에서 이미지를 가리키는 자리를 모두 센다', () => {
    // 이미지 자리를 더하고 sceneImages를 고치지 않으면 그 이미지가 지워진다. 자리가 늘면 이 시험이 실패한다.
    const found: string[] = []
    const visit = (schema: unknown, path: string) => {
      const { def } = schema as { def: { shape?: object; innerType?: unknown; options?: unknown[]; valueType?: unknown; element?: unknown } }
      for (const [key, value] of Object.entries(def.shape ?? {})) {
        if (/image|asset/i.test(key)) found.push(`${path}.${key}`)
        visit(value, `${path}.${key}`)
      }
      for (const inner of [def.innerType, def.valueType, def.element, ...def.options ?? []]) if (inner) visit(inner, path)
    }
    for (const [kind, schema] of Object.entries(entitySchemas)) visit(schema, kind)
    expect(found.sort()).toEqual(['furnitureVersions.image', 'furnitureVersions.image.imageId', 'levels.underlay.imageId', 'photos.imageId'])
    const version = {
      id: 'fv', furnitureId: 'f', name: '의자', category: 'chair', options: [], size: { width: 400, depth: 400, height: 800 },
      estimated: { width: false, depth: false, height: false }, mount: 'floor', rug: false,
      image: { imageId: 'c', width: 8, height: 6 },
    } as const
    const scene = withPlan(withPhoto(homeScene, 'a'), 'b')
    const withVersion = applyChanges(scene, addEntity(scene, 'furnitureVersions', { ...version, options: [] }))
    expect(sceneImages(withVersion).map((i) => i.imageId).sort()).toEqual(['a', 'b', 'c'])
  })
})

describe('정리하는 때', () => {
  it('사진을 지워도 집에 있는 동안에는 되돌릴 수 있게 남고, 나오면 지워진다', async () => {
    const photo = await platform.assets.put(image('p'))
    await store('a', withPhoto(homeScene, photo))
    const session = await enter('a')
    removePhoto(session)
    await session.flush()
    expect((await clean())!.state).toBe('held')
    session.undo()
    await session.flush()
    expect(await exists(photo)).toBe(true)
    session.redo()
    await session.flush()
    desk.show(null)
    await expect.poll(() => exists(photo)).toBe(false)
  })

  it('같은 이미지를 다른 집이 쓰면 남고, 그 집까지 지우면 지워진다', async () => {
    const [photo, plan] = [await platform.assets.put(image('p')), await platform.assets.put(image('q'))]
    await store('a', withPlan(withPhoto(homeScene, photo), plan))
    await store('b', withPhoto(homeScene, photo))
    await platform.documents.delete(documentName('a'))
    expect(await clean()).toEqual({ count: 1, bytes: 1, state: 'done' })
    expect([await exists(photo), await exists(plan)]).toEqual([true, false])
    await platform.documents.delete(documentName('b'))
    expect(await clean()).toEqual({ count: 0, bytes: 0, state: 'done' })
  })

  it('나갈 때 시작해 둔 저장이 늦게 끝나도 그 집이 쓰는 이미지는 남는다', async () => {
    await store('a', homeScene)
    const { save } = platform.documents
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    platform.documents.save = async (...args) => { await gate; return save(...args) }
    const session = await enter('a')
    const photo = await desk.get()!.images.add(image('p'))
    session.edit(addEntity(session.getSnapshot().scene, 'photos', { id: 'p', roomId: 'room-living', imageId: photo, width: 4, height: 3 }), '사진')
    void session.flush()
    desk.show(null)
    expect((await clean(tab()))!.state).toBe('held')
    release()
    await expect.poll(async () => (await clean(tab()))!.state).toBe('done')
    expect(await exists(photo)).toBe(true)
  })

  it('올리는 중에 나가면 올리던 이미지는 끝난 뒤 지워진다', async () => {
    await store('a', homeScene)
    const session = await enter('a')
    const { images } = desk.get()!
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    let stored = ''
    const work = session.hold(async () => {
      stored = await images.add(image('late'))
      await gate
    })
    await expect.poll(() => stored).not.toBe('')
    desk.show(null)
    expect((await clean(tab()))!.state).toBe('held')
    release()
    await work
    await expect.poll(() => exists(stored)).toBe(false)
    await expect(images.add(image('later'))).rejects.toThrow('이미 나온 집')
  })

  it('실패하면 집은 그대로고 다음에 다시 정리한다', async () => {
    await store('a', homeScene)
    await platform.assets.put(image('x'))
    const { removeUnused } = platform.assets
    platform.assets.removeUnused = () => Promise.reject(new Error('x'))
    expect(await clean()).toMatchObject({ count: 1, state: 'failed' })
    platform.assets.removeUnused = removeUnused
    expect(await clean()).toMatchObject({ count: 0, state: 'done' })
    expect(await platform.documents.list()).toHaveLength(1)
  })
})

describe('알 수 없는 문서', () => {
  const bad: [string, string, unknown][] = [
    ['형식이 틀린 집', 'home:bad', { format: 1, title: '깨짐', scene: {} }],
    ['더 새로운 형식의 집', 'home:new', { ...toDocument({ title: '집', scene: homeScene }), format: FORMAT + 1 }],
    ['집이 아닌 문서', 'furniture:1', {}],
  ]
  it.each(bad)('%s이(가) 있으면 지우지 않고, 없어지면 지운다', async (_, document, data) => {
    const photo = await platform.assets.put(image('p'))
    await platform.documents.save(document, data, null)
    expect(await clean()).toEqual({ count: 1, bytes: 1, state: 'damaged' })
    expect(await exists(photo)).toBe(true)
    await platform.documents.delete(document)
    expect(await clean()).toMatchObject({ count: 0, state: 'done' })
  })
})

describe('다른 탭', () => {
  it('다른 탭이 연 집을 지워도 그 탭이 되살릴 수 있게 남고, 그 탭이 나가면 지워진다', async () => {
    const photo = await platform.assets.put(image('p'))
    await store('a', withPhoto(homeScene, photo))
    const other = new Desk(tab())
    const session = await enter('a', other)
    await platform.documents.delete(documentName('a'))
    expect((await clean())!.state).toBe('held')
    session.rename('고친 이름')
    expect(await session.flush()).toBe(false)
    expect(await session.overwrite()).toBe(true)
    expect((await clean())!.state).toBe('done')
    expect(await exists(photo)).toBe(true)
    await platform.documents.delete(documentName('a'))
    other.show(null)
    await expect.poll(() => exists(photo)).toBe(false)
  })

  it('집을 읽은 뒤 쥐기 전에 다른 탭이 사진을 빼고 정리하면, 바뀐 집으로 다시 연다', async () => {
    const photo = await platform.assets.put(image('p'))
    const { revision } = await store('a', withPhoto(homeScene, photo))
    const other = tab()
    const { load } = platform.documents
    let first = true
    platform.documents.load = async (document) => {
      const stored = await load(document)
      if (first) {
        first = false
        await other.documents.save(documentName('a'), toDocument({ title: 'a', scene: homeScene }), revision)
        await clean(other)
      }
      return stored
    }
    const home = (await openHome(platform, 'a'))!
    expect(await exists(photo)).toBe(false)
    expect(home.session.getSnapshot().scene.photos).toEqual({})
    await home.images.close()
  })

  it('없거나 열 수 없는 집을 열려다 만 것은 이미지를 쥐고 있지 않다', async () => {
    expect(await openHome(platform, 'none')).toBeNull()
    await platform.documents.save('home:bad', {}, null)
    await expect(openHome(platform, 'bad')).rejects.toThrow('손상')
  })
})

describe('아직 장면에 연결되지 않은 이미지', () => {
  it('새 집에 올린 평면도는 집을 저장하기 전에도 남고, 그만두면 지워진다', async () => {
    const images = new ImageUrls(platform.assets)
    const plan = await images.add(image('plan'))
    expect((await clean(tab()))!.state).toBe('held')
    await images.close()
    expect((await clean(tab()))!.state).toBe('done')
    expect(await exists(plan)).toBe(false)
  })

  it('백업을 불러오는 동안 정리가 끼어들어도 이미지가 남고, 저장에 실패하면 지워진다', async () => {
    const png = new Uint8Array(64)
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4, 0, 0, 0, 3])
    const source = createMemoryPlatform()
    const photo = await source.assets.put(new Blob([png], { type: 'image/png' }))
    const { file } = await createBackup({ title: '집', scene: withPhoto(homeScene, photo) }, source.assets.get)
    const decode = async () => ({ width: 4, height: 3 })
    const { save } = platform.documents
    platform.documents.save = async (...args) => {
      expect((await clean(tab()))!.state).toBe('held')
      return save(...args)
    }
    await restoreBackup(platform, file, [], decode)
    expect(await clean()).toMatchObject({ count: 1, state: 'done' })
    for (const { name: restored } of await platform.documents.list()) await platform.documents.delete(restored)
    platform.documents.save = () => Promise.reject(new Error('x'))
    await expect(restoreBackup(platform, file, [], decode)).rejects.toThrow()
    expect(await clean()).toMatchObject({ count: 0, state: 'done' })
  })
})
