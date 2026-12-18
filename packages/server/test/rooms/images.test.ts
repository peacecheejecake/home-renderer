import type { ImagePurged } from '@home-renderer/collab'
import type { WireChange } from '@home-renderer/scene-core'
import { afterEach, describe, expect, it } from 'vitest'
import { LEVEL, LiveClient, smallScene, startRooms, type RoomHarness } from './helpers.ts'

let r: RoomHarness
afterEach(async () => { await r?.close() })

const H = (n: number) => n.toString(16).padStart(64, '0')
const putRoom: WireChange = {
  type: 'put', kind: 'rooms', entity: { id: 'r1', levelId: LEVEL, name: '거실', type: 'living', anchor: { x: 1000, y: 1000 } },
}
const putPhoto = (id: string, imageId: string): WireChange => ({
  type: 'put', kind: 'photos', entity: { id, roomId: 'r1', imageId, width: 400, height: 300 },
})

describe('이미지 정리와 실시간 방(M3-6 끼울 자리)', () => {
  it('작업본, 변경 기록의 확정과 묶음 전 값에 있는 이미지를 모두 돌려주고, 열린 방이 있으면 busy다', async () => {
    const scene = smallScene()
    scene.levels[LEVEL]!.underlay = { imageId: `${H(1)}:image/png`, width: 100, height: 100, position: { x: 0, y: 0 }, mmPerPixel: 10 }
    r = await startRooms({ firstScene: () => scene, limits: { idleCloseMs: 20 } })
    const tab = await LiveClient.open(r.f.owner, r.path())
    await tab.hello()
    tab.submit([putRoom, putPhoto('p1', `${H(2)}:image/jpeg`), putPhoto('p2', H(3))])
    expect((await tab.result(1)).type).toBe('confirm')
    // p2를 지워도 기록(묶음 전 값)으로 되돌릴 수 있으므로 남는다.
    tab.submit([{ type: 'remove', kind: 'photos', id: 'p2' }])
    expect((await tab.result(2)).type).toBe('confirm')

    expect(await r.manager.imageReferences.space!(r.f.spaceId)).toBe('busy')
    // 다른 공간은 이 공간의 방과 관계없다.
    expect(await r.manager.imageReferences.space!('other-space')).toEqual([])

    tab.socket.close()
    await tab.closed()
    for (let i = 0; i < 100 && r.manager.roomCount > 0; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    expect(r.manager.roomCount).toBe(0)
    const ids = await r.manager.imageReferences.space!(r.f.spaceId)
    expect(ids === 'busy' ? ids : [...ids].sort()).toEqual([`${H(1)}:image/png`, `${H(2)}:image/jpeg`, H(3)].sort())
  })

  it('소유자가 사진을 지우면 그 공간의 방 접속자에게 imagePurged를 보낸다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    const b = await LiveClient.open(r.f.writer, r.path())
    await a.hello()
    await b.hello()
    r.manager.imagePurged('other-space', H(9))
    r.manager.imagePurged(r.f.spaceId, H(7))
    for (const tab of [a, b]) {
      const message = await tab.waitFor((m): m is ImagePurged => m.type === 'imagePurged')
      expect(message.hash).toBe(H(7))
    }
    expect([...a.messages, ...b.messages].filter((m) => m.type === 'imagePurged')).toHaveLength(2)
  })
})
