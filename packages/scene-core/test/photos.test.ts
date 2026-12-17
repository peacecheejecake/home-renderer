import { describe, expect, it } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import {
  addEntity, applyChanges, emptyScene, invertChanges, parseScene, removeEntity, validateScene, type Scene,
} from '../src/index.ts'

const photo = { roomId: 'room-living', imageId: 'image-1', width: 400, height: 300 }
const withPhoto = (): Scene => applyChanges(homeScene, addEntity(homeScene, 'photos', { id: 'photo-1', ...photo }))

describe('방 사진', () => {
  it('사진 자리가 없는 이전 장면도 사진이 없는 장면으로 열린다', () => {
    const { photos: _, ...old } = homeScene
    expect(parseScene(old)).toEqual(homeScene)
    expect(parseScene(old).photos).toEqual({})
  })

  it('사진이 있는 장면은 JSON을 거쳐도 그대로다', () => {
    const scene = withPhoto()
    expect(parseScene(JSON.parse(JSON.stringify(scene)))).toEqual(scene)
  })

  it('없는 방에는 붙일 수 없고, 잘못된 값은 거절한다', () => {
    expect(() => addEntity(homeScene, 'photos', { ...photo, roomId: 'none' })).toThrow('none')
    expect(() => addEntity(homeScene, 'photos', { ...photo, width: 0 })).toThrow()
    const broken = JSON.parse(JSON.stringify(withPhoto())) as { photos: Record<string, unknown> }
    broken.photos['photo-1'] = { ...photo, id: 'photo-1', url: 'https://example.com' }
    expect(() => parseScene(broken)).toThrow()
    const hidden = JSON.parse('{"photos":{"__proto__":{}}}') as object
    expect(() => parseScene({ ...emptyScene(), ...hidden })).toThrow()
  })

  it('방을 지우면 사진도 지워지고, 되돌리면 함께 돌아온다', () => {
    const scene = withPhoto()
    const changes = removeEntity(scene, 'rooms', 'room-living')
    const removed = applyChanges(scene, changes)
    expect(removed.photos).toEqual({})
    expect(applyChanges(removed, invertChanges(scene, changes))).toEqual(scene)
  })

  it('방이 없어진 사진은 문제로 알린다', () => {
    const scene = applyChanges(withPhoto(), [{ type: 'remove', kind: 'rooms', id: 'room-living' }])
    expect(validateScene(scene)).toContainEqual(
      { code: 'MISSING_REFERENCE', severity: 'error', targets: [{ kind: 'photos', id: 'photo-1' }] })
  })
})
