import { createMemoryMemoStore, type Memo } from '@home-renderer/memo/core'
import { faceContains, interiorPoint, roomRegions, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { combinedMemoStore, memoPermissions, memoTargetOf, selectionOfTarget, sceneResolver, sharedMemoStore, viewpointToward } from '../src/state/memos.ts'
import { memoExtensions, restoreMemoExtensions } from '../src/state/local-memos.ts'
import { JOIN_ROUTE, MEMOS_ROUTE, pageRoute, routeKey, viewRouteOf } from '../src/state/route.ts'
import { inAppBrowser, takeShareToken } from '../src/state/share-entry.ts'
import { commitBlockedReason, commitMine, groupBranches, isAutoBranch } from '../src/state/server/history.ts'
import type { CommitWorkResult } from '../src/state/server/api.ts'
import { UserError } from '../src/state/errors.ts'

const branch = (id: string, name: string, base: string | null, createdAt = 1) => ({
  id, name, head: base, base, createdAt, createdBy: null,
})

describe('이력 화면의 도움 함수', () => {
  it('되돌리기 전 자동 브랜치는 숨기지 않고 따로 묶으며 새것이 앞이다', () => {
    const list = [
      branch('main', 'main', null),
      branch('b1', '되돌리기 전 abcdef1', 'abcdef1234', 10),
      branch('b2', '실험', 'c2'),
      branch('b3', '되돌리기 전 1234567', '1234567890', 20),
      // 이름만 비슷하고 base와 맞지 않으면 사람이 만든 브랜치다.
      branch('b4', '되돌리기 전 zzzzzzz', 'abcdef1234'),
    ]
    expect(isAutoBranch(list[1]!)).toBe(true)
    expect(isAutoBranch(list[4]!)).toBe(false)
    const { made, auto } = groupBranches(list)
    expect(made.map((b) => b.id)).toEqual(['main', 'b2', 'b4'])
    expect(auto.map((b) => b.id)).toEqual(['b3', 'b1'])
  })

  it('끊긴 상태에서는 이유와 함께 커밋을 막는다', () => {
    expect(commitBlockedReason({ status: 'online', canEdit: true })).toBeNull()
    expect(commitBlockedReason({ status: 'offline', canEdit: true })).toMatch(/연결되어 있지 않아/)
    expect(commitBlockedReason({ status: 'branch-gone', canEdit: false })).toMatch(/브랜치가 지워져/)
    expect(commitBlockedReason({ status: 'outdated', canEdit: false })).toMatch(/새 버전/)
    expect(commitBlockedReason({ status: 'online', canEdit: false })).not.toBeNull()
  })

  /** 상태를 바꿔 가며 알리는 가짜 연결 */
  function fakeClient(state: { status: 'online' | 'offline'; canEdit: boolean; pending: number; seq: number; epoch: number }) {
    const listeners = new Set<(event: never) => void>()
    return {
      get state() { return state as never },
      on: (listener: (event: never) => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      change(next: Partial<typeof state>) {
        Object.assign(state, next)
        for (const l of [...listeners]) l({ type: 'status' } as never)
      },
    }
  }
  const created = (seq: number, epoch: number): CommitWorkResult => ({
    status: 'created', commit: { id: 'c1' } as never, branch: branch('main', 'main', 'c1') as never, seq, epoch,
  })

  it('보낸 편집이 확정된 뒤에 커밋하고, 응답의 seq·epoch로 내 편집이 들었는지 확인한다', async () => {
    const client = fakeClient({ status: 'online', canEdit: true, pending: 2, seq: 5, epoch: 1 })
    const calls: string[] = []
    const api = { commitWork: async () => { calls.push('commit'); return created(7, 1) } }
    const done = commitMine(client, api, { spaceId: 's', branchId: 'main' }, '거실 정리', 'r1')
    await Promise.resolve()
    expect(calls).toEqual([])
    client.change({ pending: 0, seq: 7 })
    await expect(done).resolves.toMatchObject({ status: 'created', missed: false })
    expect(calls).toEqual(['commit'])

    // 그사이 되돌리기로 세대가 바뀌었거나 서버가 내 번호보다 앞에서 커밋했으면 알린다.
    const other = fakeClient({ status: 'online', canEdit: true, pending: 0, seq: 9, epoch: 1 })
    await expect(commitMine(other, { commitWork: async () => created(9, 2) }, { spaceId: 's', branchId: 'main' }, 'm', 'r2'))
      .resolves.toMatchObject({ missed: true })
    await expect(commitMine(other, { commitWork: async () => created(8, 1) }, { spaceId: 's', branchId: 'main' }, 'm', 'r3'))
      .resolves.toMatchObject({ missed: true })
  })

  it('기다리는 동안 끊기거나 너무 오래 걸리면 커밋하지 않는다', async () => {
    const api = { commitWork: async () => { throw new Error('부르면 안 된다') } }
    const client = fakeClient({ status: 'online', canEdit: true, pending: 1, seq: 1, epoch: 1 })
    const done = commitMine(client, api, { spaceId: 's', branchId: 'main' }, 'm', 'r')
    client.change({ status: 'offline' })
    await expect(done).rejects.toBeInstanceOf(UserError)
    const slow = fakeClient({ status: 'online', canEdit: true, pending: 1, seq: 1, epoch: 1 })
    await expect(commitMine(slow, api, { spaceId: 's', branchId: 'main' }, 'm', 'r', 20)).rejects.toThrow(/확인하지 않아/)
    await expect(commitMine(fakeClient({ status: 'offline', canEdit: true, pending: 0, seq: 1, epoch: 1 }), api, { spaceId: 's', branchId: 'main' }, 'm', 'r'))
      .rejects.toThrow(/연결되어 있지 않아/)
  })
})

describe('주소', () => {
  it('보기, 모든 메모, 링크로 들어오기 화면은 집을 열지 않는 주소다', () => {
    expect(pageRoute(viewRouteOf('공간 1'))).toEqual({ type: 'view', spaceId: '공간 1' })
    expect(pageRoute(MEMOS_ROUTE)).toEqual({ type: 'memos' })
    expect(pageRoute(JOIN_ROUTE)).toEqual({ type: 'join' })
    expect(pageRoute('#/home/x')).toBeNull()
    expect(pageRoute('#/view/%E0%A4%A')).toBeNull()
    expect(routeKey(MEMOS_ROUTE)).toBe('page:#/memos')
  })

  it('공유 주소의 토큰을 꺼내고 주소에서 지운다', () => {
    const token = 'a'.repeat(43)
    let replaced: string | null = null
    expect(takeShareToken({ hash: `#share=${token}`, pathname: '/app/', search: '?x=1' }, (url) => { replaced = url })).toBe(token)
    expect(replaced).toBe('/app/?x=1#/')
    replaced = null
    expect(takeShareToken({ hash: '#/home/1', pathname: '/', search: '' }, (url) => { replaced = url })).toBeNull()
    expect(replaced).toBeNull()
  })

  it('메신저 안의 브라우저를 알아보고 기본 브라우저로 여는 주소를 만든다', () => {
    const kakao = inAppBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 KAKAOTALK 10.8.0')
    expect(kakao?.name).toBe('카카오톡')
    expect(kakao?.openExternal?.('https://a.example/#share=t')).toBe(`kakaotalk://web/openExternal?url=${encodeURIComponent('https://a.example/#share=t')}`)
    const line = inAppBrowser('Mozilla/5.0 (Linux; Android 14) Line/14.0.0')
    expect(line?.openExternal?.('https://a.example/?a=1#share=t')).toBe('https://a.example/?a=1&openExternalBrowser=1#share=t')
    expect(inAppBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15')).toBeNull()
    expect(inAppBrowser('Mozilla/5.0 (iPhone) Instagram 300.0')?.openExternal).toBeNull()
  })
})

const memo = (over: Partial<Memo>): Memo => ({
  id: 'm1', homeId: 'h1', target: { kind: 'home' }, place: null, text: '메모', done: false,
  author: null, origin: null, createdAt: 1, updatedAt: 1, ...over,
} as Memo)

describe('메모', () => {
  it('서버 집에서 남의 메모는 고치기를 감추고, 지우기는 작성자와 소유자만, 완료는 쓰기 권한자 모두다', () => {
    const mine = memo({ author: { id: 'u1', name: '나' } })
    const theirs = memo({ author: { id: 'u2', name: '남' } })
    expect(memoPermissions('u1', 'writer')(mine)).toEqual({ edit: true, remove: true, done: true })
    expect(memoPermissions('u1', 'writer')(theirs)).toEqual({ edit: false, remove: false, done: true })
    expect(memoPermissions('u1', 'owner')(theirs)).toEqual({ edit: false, remove: true, done: true })
    expect(memoPermissions('u1', 'reader')(mine)).toEqual({ edit: false, remove: false, done: false })
    expect(memoPermissions(null, null)(memo({}))).toEqual({ edit: true, remove: true, done: true })
  })

  it('선택과 메모 대상을 서로 바꾼다', () => {
    expect(memoTargetOf({ kind: 'placements', id: 'p' })).toEqual({ kind: 'placement', id: 'p' })
    expect(memoTargetOf({ kind: 'openings', id: 'o' })).toEqual({ kind: 'home' })
    expect(memoTargetOf(null)).toEqual({ kind: 'home' })
    expect(selectionOfTarget({ kind: 'wall', id: 'w' })).toEqual({ kind: 'walls', id: 'w' })
    expect(selectionOfTarget({ kind: 'home' })).toBeNull()
  })

  it('지금 브랜치의 장면에 없는 대상은 대상 없음이고, 다른 집의 메모는 모른다', () => {
    const room = Object.values(homeScene.rooms)[0]!
    const resolve = sceneResolver('h1', homeScene)
    expect(resolve('h1', { kind: 'room', id: room.id })).toMatchObject({ status: 'found' })
    expect(resolve('h1', { kind: 'room', id: '다른 브랜치에만 있는 방' })).toEqual({ status: 'missing' })
    expect(resolve('h2', { kind: 'room', id: room.id })).toBeUndefined()
  })

  it('3D 시점은 그 점이 든 방 안에서 그 점을 바라본다', () => {
    const scene: Scene = homeScene
    const levelId = Object.values(scene.levels)[0]!.id
    const face = [...roomRegions(scene, levelId).regions.values()].find((f) => f !== null)!
    const inside = interiorPoint(face)!
    // 방 안의 다른 점(벽 쪽으로 조금)을 보게 한다.
    const point = { x: inside.x + 200, y: inside.y }
    const view = viewpointToward(scene, levelId, point)
    expect(view.levelId).toBe(levelId)
    expect(faceContains(face, view.position)).toBe(true)
    if (view.position.x !== point.x || view.position.y !== point.y) {
      // 위쪽(-y)이 0도, 시계 방향. 오른쪽(+x)을 보면 90도다.
      const expected = ((Math.atan2(point.x - view.position.x, -(point.y - view.position.y)) * 180) / Math.PI + 360) % 360
      expect(view.heading).toBeCloseTo(expected)
    }
    // 방 밖의 점이면 그 점에 선다.
    const outside = viewpointToward(scene, levelId, { x: -1_000_000, y: -1_000_000 })
    expect(outside.position).toEqual({ x: -1_000_000, y: -1_000_000 })
  })

  it('여러 집의 메모를 한 목록으로 보고, 바꾸는 요청은 그 메모의 저장소로 보낸다', async () => {
    const local = createMemoryMemoStore()
    const remote = createMemoryMemoStore()
    const broken = { ...createMemoryMemoStore(), list: async () => { throw new Error('끊김') } }
    await local.create({ id: 'a', homeId: 'h1', target: { kind: 'home' }, place: null, text: '이 기기', author: null, origin: null })
    await remote.create({ id: 'b', homeId: 's1', target: { kind: 'home' }, place: null, text: '서버', author: { id: 'u', name: '나' }, origin: null })
    const store = combinedMemoStore([
      { homeIds: null, store: local },
      { homeIds: () => ['s1'], store: remote },
      { homeIds: () => ['s2'], store: broken },
    ])
    expect((await store.list()).map((m) => m.text)).toEqual(['이 기기', '서버'])
    expect(store.problems()).toEqual(['s2'])
    await store.setDone('b', true)
    expect((await remote.get('b'))?.done).toBe(true)
    expect((await local.get('b'))).toBeUndefined()
    await store.create({ id: 'c', homeId: 's1', target: { kind: 'home' }, place: null, text: '새것', author: { id: 'u', name: '나' }, origin: null })
    expect(await remote.get('c')).toBeDefined()
  })

  it('읽기 링크의 메모는 작성자 이름만 받고 바꿀 수 없다', async () => {
    const store = sharedMemoStore(async () => [{ ...memo({ id: 'x' }), author: { name: '앤' } }, { broken: true }])
    const list = await store.list()
    expect(list).toHaveLength(1)
    expect(list[0]!.author).toEqual({ id: 'name:앤', name: '앤' })
    await expect(store.setDone('x', true)).rejects.toThrow(/읽기 링크/)
  })

  it('집 백업에 메모를 넣고, 불러올 때 새 id로 새 집에 넣는다. 메모 없는 이전 백업도 열린다', async () => {
    const store = createMemoryMemoStore()
    expect(await memoExtensions(store, 'h1')).toEqual({})
    await store.create({ id: 'a', homeId: 'h1', target: { kind: 'home' }, place: null, text: '하나', author: null, origin: null })
    const extensions = await memoExtensions(store, 'h1')
    expect(await restoreMemoExtensions(store, 'h2', extensions)).toBe(1)
    const copied = await store.list({ homeId: 'h2' })
    expect(copied.map((m) => m.text)).toEqual(['하나'])
    expect(copied[0]!.id).not.toBe('a')
    expect(await restoreMemoExtensions(store, 'h3', {})).toBe(0)
  })
})

describe('에이전트 묶음', () => {
  it('알려진 MCP 클라이언트 이름은 읽기 쉬운 이름으로 보이고 모르는 이름은 그대로다', async () => {
    const { agentName } = await import('../src/ui/ServerAgents.tsx')
    expect(agentName('claude-code')).toBe('Claude Code')
    expect(agentName('codex-mcp-client')).toBe('Codex')
    expect(agentName('my-agent')).toBe('my-agent')
  })
})
