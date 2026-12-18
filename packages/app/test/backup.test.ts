import 'fake-indexeddb/auto'
import { createWebPlatform } from '@home-renderer/platform/web'
import { addEntity, applyChanges, furnitureVersionId, placeFurniture, updateEntity, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { beforeEach, describe, expect, it } from 'vitest'
import { BACKUP_LIMITS, crc32, createBackup, readBackup, restoreBackup } from '../src/state/backup.ts'
import { FORMAT, listHomes, toDocument } from '../src/state/homes.ts'
import { readImageHeader } from '../src/state/image-header.ts'
import { LocalHomeSession } from '../src/state/session.ts'

/** 머리말만 맞는 PNG. 그림을 푸는 일은 decode가 맡으므로 여기서는 필요 없다. */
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
let scene: Scene
beforeEach(async () => {
  platform = createWebPlatform(`backup-${number++}`)
  const plan = await platform.assets.put(png(800, 600, 1))
  const photo = await platform.assets.put(png(400, 300, 2))
  scene = applyChanges(homeScene, updateEntity(homeScene, 'levels', 'level-1', {
    underlay: { imageId: plan, width: 800, height: 600, position: { x: 0, y: 0 }, mmPerPixel: 10 },
  }))
  scene = applyChanges(scene, addEntity(scene, 'photos', { id: 'p', roomId: 'room-living', imageId: photo, width: 400, height: 300 }))
})
const backup = async (s = scene) => (await createBackup({ title: '우리 집', scene: s }, platform.assets.get)).file

/** 머리말을 고쳐 다시 만든다. CRC도 맞춰 검사가 CRC에만 기대지 않는지 본다. */
async function tamper(file: Blob, edit: (header: any) => unknown, images?: BlobPart[]): Promise<Blob> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const length = new DataView(bytes.buffer).getUint32(8, true)
  const header = JSON.parse(new TextDecoder().decode(bytes.slice(16, 16 + length)))
  const next = new TextEncoder().encode(JSON.stringify(edit(header) ?? header))
  const preamble = bytes.slice(0, 16)
  const view = new DataView(preamble.buffer)
  view.setUint32(8, next.length, true)
  view.setUint32(12, crc32(next), true)
  return new Blob([preamble, next, ...images ?? [bytes.slice(16 + length)]])
}

describe('백업', () => {
  it('CRC-32는 표준 값과 같다', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
  })

  it('이미지까지 파일 하나로 내보내고, 빈 저장소에서 새 집으로 연다', async () => {
    const file = await backup()
    const other = createWebPlatform(`backup-other-${number}`)
    const id = await restoreBackup(other, file, ['우리 집'], decode)
    const { title, scene: restored } = (await LocalHomeSession.open(other.documents, id))!.getSnapshot()
    expect(title).toBe('우리 집 2')
    expect(restored).toEqual(scene)
    const image = await other.assets.get(restored.photos.p!.imageId)
    expect(new Uint8Array(await image!.arrayBuffer())).toEqual(new Uint8Array(await png(400, 300, 2).arrayBuffer()))
  })

  it('형식은 맞고 벽 두께만 달라진 손상도 CRC로 찾아낸다', async () => {
    const file = await backup()
    const thicker = await tamper(file, (h) => { h.scene.walls['wall-top'].thickness = 210 })
    // 고친 내용에 맞는 CRC가 있으면 열리는 파일이다. 다른 검사가 대신 걸러 주지 않는다.
    expect((await readBackup(thicker, decode)).scene.walls['wall-top']!.thickness).toBe(210)
    const damaged = new Blob([thicker.slice(0, 12), file.slice(12, 16), thicker.slice(16)])
    await expect(readBackup(damaged, decode)).rejects.toMatchObject({ name: 'UserError' })
  })

  it('한 줄 위에 겹친 벽이 수백 개면 화면을 오래 멈추므로 열지 않는다', async () => {
    const file = await tamper(await backup(), (h) => {
      for (let i = 0; i < 100; i++) h.scene.walls[`w${i}`] = { id: `w${i}`, levelId: 'level-1', start: { x: i, y: 90_000 }, end: { x: 100_000 + i, y: 90_000 }, thickness: 100 }
    })
    await expect(readBackup(file, decode)).rejects.toThrow('집이 너무 커서')
  })

  it('파일에 적힌 이미지 id를 그대로 쓰지 않는다', async () => {
    const file = await tamper(await backup(), (h) => {
      const old = h.images[0].id
      return JSON.parse(JSON.stringify(h).replaceAll(old, 'evil:text/html'))
    })
    const id = await restoreBackup(platform, file, [], decode)
    const restored = (await LocalHomeSession.open(platform.documents, id))!.getSnapshot().scene
    expect(restored.levels['level-1']!.underlay!.imageId).toBe(scene.levels['level-1']!.underlay!.imageId)
  })

  it('저장소에 없는 이미지는 빼고 내보내며 몇 장인지 알린다', async () => {
    const result = await createBackup({ title: '집', scene }, async (id) =>
      id === scene.photos.p!.imageId ? undefined : platform.assets.get(id))
    expect(result.missing).toBe(1)
    expect((await readBackup(result.file, decode)).scene.photos).toEqual({})
  })

  it('가구 사본의 대표 사진도 백업에 들어가고, 되살릴 때 바뀐 id를 따르며, 없는 사진은 사본에서 빠진다', async () => {
    const photo = await platform.assets.put(png(64, 48, 3))
    const content = {
      furnitureId: 'chair', name: '의자', category: 'chair' as const, options: [], size: { width: 450, depth: 500, height: 800 },
      estimated: { width: false, depth: false, height: false }, mount: 'floor' as const, rug: false,
      image: { imageId: photo, width: 64, height: 48 },
    }
    const version = { id: furnitureVersionId(content), ...content }
    const withChair = applyChanges(scene, placeFurniture(scene, version, { id: 'c', levelId: 'level-1', position: { x: 1500, y: 1500, elevation: 0 }, rotation: 0 }))
    const other = createWebPlatform(`backup-chair-${number}`)
    const id = await restoreBackup(other, await backup(withChair), [], decode)
    const restored = (await LocalHomeSession.open(other.documents, id))!.getSnapshot().scene
    expect(restored).toEqual(withChair)
    expect(await other.assets.get(restored.furnitureVersions[version.id]!.image!.imageId)).toBeDefined()

    const renamed = await tamper(await backup(withChair), (h) => JSON.parse(JSON.stringify(h).replaceAll(photo, 'other-id')))
    const again = (await LocalHomeSession.open(platform.documents, await restoreBackup(platform, renamed, [], decode)))!.getSnapshot().scene
    expect(again.furnitureVersions[version.id]!.image!.imageId).toBe(photo)

    const result = await createBackup({ title: '집', scene: withChair }, async (imageId) => (imageId === photo ? undefined : platform.assets.get(imageId)))
    expect(result.missing).toBe(1)
    const read = await readBackup(result.file, decode)
    expect(read.scene.furnitureVersions[version.id]!.image).toBeUndefined()
    expect(read.scene.placements.c).toEqual(withChair.placements.c)
  })

  const chairOf = (imageId: string) => {
    const content = {
      furnitureId: 'chair', name: '의자', category: 'chair' as const, options: [], size: { width: 450, depth: 500, height: 800 },
      estimated: { width: false, depth: false, height: false }, mount: 'floor' as const, rug: false,
      image: { imageId, width: 64, height: 48 },
    }
    return { id: furnitureVersionId(content), ...content }
  }

  it('어느 배치도 쓰지 않는 사본과 그 사진은 넣지 않는다', async () => {
    const photo = await platform.assets.put(png(64, 48, 4))
    const version = chairOf(photo)
    const placed = applyChanges(scene, placeFurniture(scene, version, { id: 'c', levelId: 'level-1', position: { x: 1500, y: 1500, elevation: 0 }, rotation: 0 }))
    const removed = applyChanges(placed, [{ type: 'remove', kind: 'placements', id: 'c' }])
    expect(removed.furnitureVersions[version.id]).toBeDefined()
    const read = await readBackup(await backup(removed), decode)
    expect(read.scene.furnitureVersions).toEqual({})
    expect(read.images.size).toBe(2)
  })

  it('M1에서 만든 백업(형식 1, 장면 스키마 1)도 연다', async () => {
    const file = await tamper(await backup(), (h) => {
      h.format = 1
      h.scene.schemaVersion = 1
      delete h.scene.furnitureVersions
    })
    const read = await readBackup(file, decode)
    expect(read.scene).toEqual(scene)
    expect(read.extensions).toEqual({})
  })

  it('더 새로운 형식의 백업은 손상이 아니라 새 버전이라고 알린다', async () => {
    await expect(readBackup(await tamper(await backup(), (h) => { h.format = FORMAT + 1 }), decode)).rejects.toThrow('새로운 버전')
  })

  it('확장 자리의 내용을 그대로 돌려주고, 되살릴 때 새 집의 id와 함께 넘긴다', async () => {
    const extensions = { memos: [{ id: 'm1', text: '여기 소파' }], future: { x: 1 } }
    const { file } = await createBackup({ title: '집', scene }, platform.assets.get, extensions)
    expect((await readBackup(file, decode)).extensions).toEqual(extensions)
    const other = createWebPlatform(`backup-ext-${number}`)
    const got: unknown[] = []
    const id = await restoreBackup(other, file, [], decode, async (homeId, ext) => { got.push(homeId, ext) })
    expect(got).toEqual([id, extensions])
    await expect(readBackup(await tamper(file, (h) => { h.extensions = [1] }), decode)).rejects.toMatchObject({ name: 'UserError' })
  })

  const bad: [string, (file: Blob) => Blob | Promise<Blob>][] = [
    ['빈 파일', () => new Blob([])],
    ['다른 파일', () => new Blob(['{"hello":1}'.repeat(10)])],
    ['중간에 잘린 파일', (f) => f.slice(0, f.size - 10)],
    ['머리말에서 잘린 파일', (f) => f.slice(0, 100)],
    ['뒤에 다른 내용이 붙은 파일', (f) => new Blob([f, 'x'])],
    ['한 바이트가 바뀐 이미지', async (f) => {
      const bytes = new Uint8Array(await f.arrayBuffer())
      bytes[bytes.length - 1]! ^= 1
      return new Blob([bytes])
    }],
    ['장면 형식이 틀린 파일', (f) => tamper(f, (h) => { h.scene.walls['wall-top'].thickness = -5 })],
    ['모르는 필드가 있는 장면', (f) => tamper(f, (h) => { h.scene.script = 'x' })],
    ['없는 벽을 가리키는 문', (f) => tamper(f, (h) => { delete h.scene.walls['wall-left'] })],
    ['층이 없는 장면', (f) => tamper(f, (h) => { h.scene.levels = {}; h.images = [] }, [])],
    ['이미지가 빠진 파일', (f) => tamper(f, (h) => { h.images = [] }, [])],
    ['이미지 목록이 없는 파일', (f) => tamper(f, (h) => { delete h.images })],
    ['이미지 크기가 음수인 파일', (f) => tamper(f, (h) => { h.images[0].size = -1 })],
    ['장면의 크기와 다른 이미지', (f) => tamper(f, (h) => { h.scene.photos.p.width = 401 })],
    ['HTML을 이미지라고 적은 파일', async (f) => {
      const html = new Blob(['<script>alert(1)</script>'])
      return tamper(f, (h) => {
        h.scene.photos = {}
        h.images = [{ ...h.images[0], type: 'text/html', size: html.size }]
      }, [html])
    }],
    ['풀면 거대해지는 이미지', async (f) => {
      const bomb = png(30000, 30000)
      const crc = crc32(new Uint8Array(await bomb.arrayBuffer()))
      return tamper(f, (h) => {
        h.scene.photos = {}
        Object.assign(h.scene.levels['level-1'].underlay, { width: 30000, height: 30000 })
        h.images = [{ ...h.images[0], size: bomb.size, crc }]
      }, [bomb])
    }],
    ['요소가 너무 많은 파일', (f) => tamper(f, (h) => {
      for (let i = 0; i <= BACKUP_LIMITS.entities; i++) h.scene.walls[`x${i}`] = {}
    })],
    ['벽이 수없이 엇갈리는 파일', (f) => tamper(f, (h) => {
      for (let i = 0; i < 20; i++) {
        const line = { levelId: 'level-1', thickness: 100 }
        h.scene.walls[`h${i}`] = { id: `h${i}`, ...line, start: { x: 0, y: 9000 + i * 100 }, end: { x: 9000, y: 9000 + i * 100 } }
        h.scene.walls[`v${i}`] = { id: `v${i}`, ...line, start: { x: 100 + i * 100, y: 8000 }, end: { x: 100 + i * 100, y: 20000 } }
      }
    })],
    ['이름이 지나치게 긴 파일', (f) => tamper(f, (h) => { h.scene.rooms['room-living'].name = 'ㄱ'.repeat(1000) })],
  ]
  it.each(bad)('%s은(는) 있던 집을 건드리지 않고 거절한다', async (_, make) => {
    await platform.documents.save('home:old', toDocument({ title: '있던 집', scene: homeScene }), null)
    const before = await platform.documents.load('home:old')
    await expect(restoreBackup(platform, await make(await backup()), [], decode)).rejects.toMatchObject({ name: 'UserError' })
    expect(await platform.documents.load('home:old')).toEqual(before)
    expect(await listHomes(platform.documents)).toHaveLength(1)
  })

  it('풀 수 없는 이미지는 거절한다', async () => {
    await expect(readBackup(await backup(), () => Promise.reject(new Error('x')))).rejects.toThrow('손상')
  })
})
