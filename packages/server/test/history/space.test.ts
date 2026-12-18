import type { Commit } from '@home-renderer/history/core'
import { afterEach, describe, expect, it } from 'vitest'
import { combineReferences } from '../../src/images/service.ts'
import { SPACE_IMAGE_LIMITS } from '../../src/images/format.ts'
import { loadHistoryConfig } from '../../src/history/config.ts'
import { png } from '../image-fixtures.ts'
import { LiveClient, LEVEL } from '../rooms/helpers.ts'
import { startHistory, type HistoryHarness } from './helpers.ts'

let t: HistoryHarness
afterEach(async () => {
  await t?.close()
})

const DAY = 24 * 60 * 60 * 1000

describe('공간 삭제와 유예(M3-10 기준 7)', () => {
  it('커밋을 고치거나 지우는 경로가 없다', async () => {
    t = await startHistory()
    const routes = t.h.app.routes.map((r) => `${r.method} ${r.path}`)
    expect(routes.filter((r) => r.includes('/commits') && !r.startsWith('GET ') && !r.endsWith('/branches/:branchId/commits'))).toEqual([])
    expect(routes.filter((r) => /^(PATCH|DELETE) .*commits/.test(r))).toEqual([])
  })

  it('소유자가 지우면 모두에게 없는 공간이 되고, 유예 안에는 복구할 수 있다', async () => {
    t = await startHistory({ graceMs: 30 * DAY })
    const { f } = t
    const commit = (await t.commit(f.owner, '처음')).data.commit as Commit
    const client = await LiveClient.open(f.writer, t.live())
    await client.hello()

    expect((await f.writer.request('DELETE', t.api())).status).toBe(403)
    const res = await f.owner.request('DELETE', t.api())
    expect(res).toMatchObject({ status: 200, data: { purgeAfter: t.h.clock.now + 30 * DAY } })
    expect(await client.closed()).toBe(4403)
    // 메모리에 방이 열린 채 남지 않는다.
    expect(await t.manager.existing(f.spaceId, 'main')).toBeNull()
    expect(t.manager.roomCount).toBe(0)
    for (const b of [f.owner, f.writer, f.reader]) {
      expect((await b.get(t.api())).status).toBe(404)
      expect((await b.get(t.api(`/commits/${commit.id}`))).status).toBe(404)
      expect((await b.get('/api/spaces')).data.spaces).toEqual([])
    }
    // 휴지통은 소유자만 본다.
    expect((await f.owner.get('/api/trash')).data.spaces).toEqual([{ id: f.spaceId, name: '우리 집', deletedAt: t.h.clock.now, purgeAfter: t.h.clock.now + 30 * DAY }])
    expect((await f.writer.get('/api/trash')).data.spaces).toEqual([])
    expect((await f.writer.request('POST', `/api/trash/${f.spaceId}/restore`)).status).toBe(404)
    expect((await f.anonymous.request('POST', `/api/trash/${f.spaceId}/restore`)).status).toBe(401)

    t.h.clock.now += 29 * DAY
    await f.owner.login('owner')
    await f.writer.login('writer')
    expect(t.trash.purgeExpired()).toEqual([])
    expect((await f.owner.request('POST', `/api/trash/${f.spaceId}/restore`)).status).toBe(204)
    expect((await f.writer.get(t.api(`/commits/${commit.id}`))).status).toBe(200)
    expect((await f.owner.get('/api/trash')).data.spaces).toEqual([])
    const again = await LiveClient.open(f.writer, t.live())
    expect((await again.hello()).type).toBe('welcome')
    again.socket.close()
  })

  it('유예가 지나면 복구할 수 없고 정리 작업이 커밋까지 모두 지운다. 다른 공간은 그대로다', async () => {
    t = await startHistory({ graceMs: 30 * DAY })
    const { f } = t
    await t.commit(f.owner, '처음')
    const other = await f.owner.request('POST', '/api/spaces', { json: { name: '다른 집' } })
    const otherCommit = await t.commit(f.owner, '다른 집 처음', { spaceId: other.data.id })
    await f.owner.request('DELETE', t.api())
    t.h.clock.now += 30 * DAY
    // 세션도 만료되었을 수 있어 다시 로그인한다.
    await f.owner.login('owner')
    expect((await f.owner.request('POST', `/api/trash/${f.spaceId}/restore`)).status).toBe(404)
    expect(t.trash.purgeExpired()).toEqual([f.spaceId])
    const db = t.h.store.db
    for (const table of ['history_commits', 'history_commit_images', 'history_branches', 'history_requests', 'room_branches', 'members', 'space_trash']) {
      expect((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE space_id = ?`).get(f.spaceId) as { n: number }).n, table).toBe(0)
    }
    expect((db.prepare('SELECT COUNT(*) AS n FROM spaces WHERE id = ?').get(f.spaceId) as { n: number }).n).toBe(0)
    expect(otherCommit.status).toBe(201)
    expect((await f.owner.get(t.api(`/commits/${otherCommit.data.commit.id}`, other.data.id))).status).toBe(200)
  })

  it('설정: 유예 날 수와 예고 시간', () => {
    expect(loadHistoryConfig({})).toEqual({ spaceGraceMs: 30 * DAY, noticeMs: 3000 })
    expect(loadHistoryConfig({ HOME_RENDERER_SPACE_GRACE_DAYS: '7', HOME_RENDERER_REVERT_NOTICE_MS: '0' })).toEqual({ spaceGraceMs: 7 * DAY, noticeMs: 0 })
    expect(() => loadHistoryConfig({ HOME_RENDERER_SPACE_GRACE_DAYS: '0' })).toThrow()
    expect(() => loadHistoryConfig({ HOME_RENDERER_SPACE_GRACE_DAYS: 'x' })).toThrow()
  })
})

describe('커밋의 이미지와 정리(M3-6 기준 5와 이음)', () => {
  it('커밋에만 남은 사진은 지우지 않는다', async () => {
    t = await startHistory()
    const { f } = t
    const { hash } = await t.h.storage.images.upload({ kind: 'space', spaceId: f.spaceId }, png({ seed: 7 }), SPACE_IMAGE_LIMITS)
    const client = await LiveClient.open(f.writer, t.live())
    await client.hello()
    const room = (await t.manager.open(f.spaceId, 'main'))!
    const roomId = 'room-1'
    const add = client.submit([
      { type: 'put', kind: 'rooms', entity: { id: roomId, levelId: LEVEL, name: '거실', type: 'living', anchor: { x: 500, y: 500 } } },
    ])
    expect((await client.result(add.opNo)).type).toBe('confirm')
    const imageId = `${hash}:image/png`
    const photo = client.submit([{ type: 'put', kind: 'photos', entity: { id: 'ph-1', roomId, imageId, width: 10, height: 10 } }])
    expect((await client.result(photo.opNo)).type).toBe('confirm')
    await t.commit(f.owner, '사진')
    const remove = client.submit([{ type: 'remove', kind: 'photos', id: 'ph-1' }])
    expect((await client.result(remove.opNo)).type).toBe('confirm')
    client.socket.close()
    await room.close()
    // 변경 기록도 지워 작업본과 기록에는 사진이 없게 한다.
    await t.manager.stores.forSpace(f.spaceId).trim('main', room.view.seq)
    expect(await t.manager.imageReferences.space!(f.spaceId)).not.toContain(imageId)

    t.h.clock.now += 2 * DAY
    const refs = combineReferences(t.manager.imageReferences, t.history.imageReferences)
    const kept = await t.h.storage.images.cleanup(refs, { graceMs: DAY })
    expect(kept.deleted).toEqual([])
    // 커밋 참조를 빼면 지워진다(시험이 실제로 커밋 참조를 보는지 확인).
    const gone = await t.h.storage.images.cleanup(t.manager.imageReferences, { graceMs: DAY })
    expect(gone.deleted).toEqual([hash])
  })
})
