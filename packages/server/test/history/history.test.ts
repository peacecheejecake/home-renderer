import type { Reset, ServerMessage, Upcoming } from '@home-renderer/collab'
import { readStoredScene, sameScene, type Commit } from '@home-renderer/history/core'
import { applyChanges, type Scene } from '@home-renderer/scene-core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Browser } from '../helpers.ts'
import { HistoryService } from '../../src/history/service.ts'
import { createHistoryStores } from '../../src/history/store.ts'
import { LiveClient, putWall, sleep, smallScene, thickness } from '../rooms/helpers.ts'
import { newRequestId, startHistory, type HistoryHarness } from './helpers.ts'

let t: HistoryHarness
afterEach(async () => {
  await t?.close()
})

/** 연결하고 hello까지 마친 탭 */
async function tab(b: Browser, branchId = 'main') {
  const client = await LiveClient.open(b, t.live(branchId))
  await client.hello()
  return client
}

async function edit(client: LiveClient, changes: Parameters<LiveClient['submit']>[0]) {
  const sent = client.submit(changes)
  const result = await client.result(sent.opNo)
  if (result.type !== 'confirm') throw new Error(`거절됨 ${JSON.stringify(result)}`)
  return result
}

const storedScene = async (commitId: string) => {
  const res = await t.f.owner.get(t.api(`/commits/${commitId}`))
  expect(res.status).toBe(200)
  const reading = readStoredScene(res.data.scene)
  if (reading.status !== 'ok') throw new Error('장면을 읽지 못했다')
  return reading.scene
}

describe('커밋(M3-10 기준 1~3)', () => {
  beforeEach(async () => {
    t = await startHistory()
  })

  it('다른 사람이 계속 편집하는 중에 커밋해도 그 번호의 장면과 정확히 같다', async () => {
    const writer = await tab(t.f.writer)
    const watcher = await tab(t.f.owner)
    let stop = false
    let n = 0
    const editing = (async () => {
      while (!stop) {
        const sent = writer.submit([thickness('w1', 100 + (++n % 50))])
        await writer.result(sent.opNo)
        // 메시지 수 제한(초당) 안에서 쉬지 않고 보낸다.
        await sleep(25)
      }
    })()
    await sleep(30)
    const results = []
    for (let i = 0; i < 5; i++) {
      results.push(await t.commit(t.f.owner, `커밋 ${i}`))
      await sleep(40)
    }
    stop = true
    await editing
    // 지켜보는 탭이 받은 확정을 처음 장면부터 그 번호까지 적용한 장면이 커밋과 같아야 한다.
    for (const res of results.filter((r) => r.status === 201)) {
      let scene: Scene = smallScene()
      for (const c of watcher.confirms()) if (c.seq <= res.data.seq) scene = applyChanges(scene, c.changes)
      expect(sameScene(await storedScene(res.data.commit.id), scene), `seq ${res.data.seq}`).toBe(true)
    }
    expect(results.filter((r) => r.status === 201).length).toBeGreaterThanOrEqual(2)
    writer.socket.close()
    watcher.socket.close()
  })

  it('같은 요청을 다시 보내도 하나만 생기고, 바뀐 것이 없으면 만들지 않는다', async () => {
    const empty = await t.commit(t.f.owner, '처음')
    // 아직 커밋이 없으면 빈 장면과 비교한다. 첫 작업본(층과 벽)은 바뀐 것이다.
    expect(empty.status).toBe(201)
    const again = await t.commit(t.f.owner, '바뀐 것 없음')
    expect(again).toMatchObject({ status: 200, data: { status: 'unchanged' } })

    const writer = await tab(t.f.writer)
    await edit(writer, [putWall('w2')])
    const requestId = newRequestId()
    const first = await t.commit(t.f.owner, '벽 추가', { requestId })
    const second = await t.commit(t.f.owner, '벽 추가', { requestId })
    expect(first.status).toBe(201)
    expect(second).toMatchObject({ status: 200, data: { status: 'created', recalled: true, commit: { id: first.data.commit.id } } })
    const branch = (await t.branches())[0]!
    expect(branch.head).toBe(first.data.commit.id)
    expect((await t.commits(branch.head!)).map((c) => c.message)).toEqual(['벽 추가', '처음'])
    // 응답을 기다리지 않고 같은 요청을 두 번 보내도 하나만 생긴다.
    await edit(writer, [putWall('w3', 2000)])
    const twice = newRequestId()
    const [x, y] = await Promise.all([t.commit(t.f.owner, '동시', { requestId: twice }), t.commit(t.f.owner, '동시', { requestId: twice })])
    expect(x.data.commit.id).toBe(y.data.commit.id)
    expect((await t.commits((await t.branches())[0]!.head!)).map((c) => c.message)).toEqual(['동시', '벽 추가', '처음'])
    // 메시지가 비면 이유와 함께 거절한다.
    expect(await t.commit(t.f.owner, '   ')).toMatchObject({ status: 422, data: { error: 'INVALID' } })
    writer.socket.close()
  })

  it('지난 커밋 뒤 실제로 바꾼 사람만 공동 작성자다. 거절된 편집만 한 사람은 없고 에이전트는 주인과 이름으로 남는다', async () => {
    await t.commit(t.f.owner, '처음')
    const writer = await tab(t.f.writer)
    const owner = await tab(t.f.owner)
    await edit(writer, [putWall('w2')])
    // 소유자의 편집은 거절된다(없는 벽 고치기). 소유자가 커밋하므로 작성자이기도 하다.
    const rejected = owner.submit([thickness('nope', 200)])
    expect((await owner.result(rejected.opNo)).type).toBe('reject')
    // 에이전트 편집(M3-16이 토큰으로 붙인다): 토큰 주인은 reader가 아니라 writer라 했을 때의 기록 형식만 본다.
    const room = (await t.manager.open(t.f.spaceId, 'main'))!
    const agentEdit = await room.serverSubmit({
      userId: t.f.ids.writer, clientId: 'agent:Claude Code', actor: { type: 'agent', name: 'Claude Code' }, label: '에이전트',
      build: () => [putWall('w3', 2000)],
    })
    expect(agentEdit.ok).toBe(true)

    // 거절만 당한 사람(outsider는 연결도 못 하므로 owner 대신 따로 본다): 다른 쓰기 사용자를 만들어 거절만 시킨다.
    const other = new Browser(t.h)
    await other.login('other-writer')
    const otherId = (await other.me())!.id
    await t.h.store.addMember({ spaceId: t.f.spaceId, userId: otherId, role: 'writer', now: t.h.clock.now })
    const otherTab = await tab(other)
    const bad = otherTab.submit([thickness('nope', 1)])
    expect((await otherTab.result(bad.opNo)).type).toBe('reject')

    // 모두 건너뛴 실행 취소(바뀐 것 없는 확정)만 한 사람도 공동 작성자가 아니다.
    const skipped = otherTab.submit([{ ...thickness('w1', 999), expect: { thickness: [12345] as [unknown] } }], { kind: 'undo' })
    expect(await otherTab.result(skipped.opNo)).toMatchObject({ type: 'confirm', changes: [] })

    const res = await t.commit(t.f.owner, '여럿이 고침')
    expect(res.status).toBe(201)
    const commit = res.data.commit as Commit
    expect(commit.author).toEqual({ userId: t.f.ids.owner, name: 'owner' })
    expect(commit.coAuthors).toEqual([
      { userId: t.f.ids.writer, name: 'writer' },
      { userId: t.f.ids.writer, name: 'writer', agent: 'Claude Code' },
    ])
    // 커밋 뒤에는 공동 작성자를 새로 센다.
    await edit(owner, [thickness('w1', 150)])
    const next = await t.commit(t.f.writer, '다음')
    expect(next.data.commit.coAuthors).toEqual([{ userId: t.f.ids.owner, name: 'owner' }])
    for (const c of [writer, owner, otherTab]) c.socket.close()
  })

  it('읽기 권한자는 커밋할 수 없고 이력은 볼 수 있다', async () => {
    const res = await t.commit(t.f.owner, '처음')
    expect((await t.commit(t.f.reader, '읽기')).status).toBe(403)
    expect((await t.commits(res.data.commit.id, t.f.reader)).length).toBe(1)
    expect((await t.f.reader.get(t.api(`/commits/${res.data.commit.id}`))).status).toBe(200)
    expect((await t.f.owner.get(t.api('/commits?from=bad%20id'))).status).toBe(400)
    expect((await t.f.owner.get(t.api('/commits/nope'))).status).toBe(404)
  })
})

describe('되돌리기(M3-10 기준 4·5)', () => {
  beforeEach(async () => {
    t = await startHistory({ noticeMs: 150 })
  })

  async function setup() {
    const first = (await t.commit(t.f.owner, '처음')).data.commit as Commit
    const writer = await tab(t.f.writer)
    await edit(writer, [putWall('w2')])
    const second = (await t.commit(t.f.owner, '벽 둘')).data.commit as Commit
    return { first, second, writer }
  }

  const revert = (b: Browser, body: Record<string, unknown>, branchId = 'main') =>
    b.request('POST', t.api(`/branches/${branchId}/revert`), { json: { requestId: newRequestId(), ...body } })

  it('예고, 자동 커밋, 새 커밋, 교체 순서로 하고 접속자는 예고 뒤 reset을 받는다', async () => {
    const { first, second, writer } = await setup()
    // 커밋하지 않은 편집
    await edit(writer, [thickness('w1', 222)])
    const preview = await t.f.owner.request('POST', t.api('/branches/main/revert/preview'), { json: { target: { commitId: first.id, branchId: 'main' } } })
    expect(preview.data).toMatchObject({ type: 'revert', autoCommit: true, branch: { head: second.id } })
    expect(preview.data.lines.length).toBeGreaterThan(1)

    const from = writer.messages.length
    const started = Date.now()
    const pending = revert(t.f.owner, { target: { commitId: first.id, branchId: 'main' }, expectedHead: second.id })
    const upcoming = await writer.waitFor((m): m is Upcoming => m.type === 'upcoming', from)
    expect(upcoming).toEqual({ type: 'upcoming', action: 'reset', inMs: 150, cause: 'revert' })
    // 예고 뒤 기다리는 동안 보낸 편집은 자동 커밋에 들어간다.
    await edit(writer, [thickness('w1', 333)])
    const res = await pending
    expect(Date.now() - started).toBeGreaterThanOrEqual(140)
    expect(res.status).toBe(200)
    expect(res.data).toMatchObject({ status: 'done', type: 'revert', epoch: 2 })
    const [auto, reverted] = res.data.commits as Commit[]
    expect(auto).toMatchObject({ kind: 'auto', parents: [second.id] })
    expect(reverted).toMatchObject({ kind: 'revert', parents: [auto!.id], source: { commitId: first.id, branchId: 'main' } })
    expect(auto!.coAuthors).toEqual([{ userId: t.f.ids.writer, name: 'writer' }])
    expect((await storedScene(auto!.id)).walls.w1!.thickness).toBe(333)
    // 받은 순서: 예고 → reset(자동 커밋 브랜치)
    const reset = await writer.waitFor((m): m is Reset => m.type === 'reset', from)
    expect(reset.epoch).toBe(2)
    expect(reset.autoCommitBranch).toBe(res.data.autoCommitBranch)
    expect(reset.cause).toBe('revert')
    expect(sameScene(reset.scene, await storedScene(first.id))).toBe(true)
    expect(writer.messages.slice(from).findIndex((m) => m.type === 'upcoming')).toBeLessThan(writer.messages.slice(from).findIndex((m) => m.type === 'reset'))
    expect(sameScene(await t.working(), await storedScene(first.id))).toBe(true)
    // 자동 커밋 브랜치는 자동 커밋에서 시작한다.
    const autoBranch = (await t.branches()).find((b) => b.id === res.data.autoCommitBranch)!
    expect(autoBranch).toMatchObject({ head: auto!.id, base: auto!.id })
    expect(sameScene(await t.working(autoBranch.id), await storedScene(auto!.id))).toBe(true)
    // 이전 세대로 늦게 온 편집은 적용하지 않는다.
    const late = writer.submit([thickness('w1', 444)], { epoch: 1 })
    expect(await writer.result(late.opNo)).toMatchObject({ type: 'reject', rejection: { code: 'EPOCH' } })
    // 같은 요청을 다시 보내면 처음 결과다.
    writer.socket.close()
  })

  it('같은 요청을 다시 보내면 처음 결과를 돌려주고 커밋을 더 만들지 않는다. 이미 같으면 아무것도 하지 않는다', async () => {
    const { first, second, writer } = await setup()
    const body = { target: { commitId: first.id, branchId: 'main' }, expectedHead: second.id, requestId: newRequestId() }
    const a = await revert(t.f.owner, body)
    const b = await revert(t.f.owner, body)
    expect(a.data.status).toBe('done')
    expect(b.data).toMatchObject({ status: 'done', type: 'revert', commits: a.data.commits })
    const head = (await t.branches())[0]!.head!
    expect((await t.commits(head)).length).toBe(3)
    const same = await revert(t.f.owner, { target: { commitId: first.id, branchId: 'main' }, expectedHead: head })
    expect(same.data).toMatchObject({ status: 'unchanged' })
    expect((await t.branches())[0]!.head).toBe(head)
    writer.socket.close()
  })

  it('다시 보낸 되돌리기도 처음과 같은 자동 커밋 브랜치를 돌려준다(시계가 그사이 움직여도)', async () => {
    const { first, second, writer } = await setup()
    await edit(writer, [thickness('w1', 222)])
    let clock = 1_000_000
    const moving = new HistoryService({
      db: t.h.store.db, rooms: t.manager, stores: createHistoryStores(t.h.store.db, { now: () => clock++ }), noticeMs: 0,
    })
    const input = {
      target: { commitId: first.id, branchId: 'main' }, expectedHead: second.id, requestId: newRequestId(),
      author: { userId: t.f.ids.owner, name: 'owner' },
    }
    const a = await moving.revert(t.f.spaceId, 'main', input)
    const b = await moving.revert(t.f.spaceId, 'main', input)
    expect(a.status === 'done' && a.autoCommitBranch).toBeTruthy()
    expect(b).toMatchObject({ status: 'done', autoCommitBranch: (a as { autoCommitBranch: string }).autoCommitBranch })
    writer.socket.close()
  })

  it('예고를 기다리는 사이 공간이 지워지면 되돌리지 않는다', async () => {
    const { first, second, writer } = await setup()
    await edit(writer, [thickness('w1', 222)])
    const pending = revert(t.f.owner, { target: { commitId: first.id, branchId: 'main' }, expectedHead: second.id })
    await writer.waitFor((m): m is Upcoming => m.type === 'upcoming')
    expect((await t.f.owner.request('DELETE', t.api())).status).toBe(200)
    expect((await pending).status).toBe(404)
    expect((t.h.store.db.prepare('SELECT COUNT(*) AS n FROM history_commits WHERE space_id = ?').get(t.f.spaceId) as { n: number }).n).toBe(2)
    expect(await t.manager.existing(t.f.spaceId, 'main')).toBeNull()
  })

  it('두 사람이 동시에 되돌리면 하나씩 처리하고 두 번째는 바뀐 상태로 다시 확인받는다', async () => {
    const { first, second, writer } = await setup()
    const [a, b] = await Promise.all([
      revert(t.f.owner, { target: { commitId: first.id, branchId: 'main' }, expectedHead: second.id }),
      revert(t.f.writer, { target: { commitId: second.id, branchId: 'main' }, expectedHead: second.id }),
    ])
    const statuses = [a.status, b.status].sort()
    expect(statuses).toEqual([200, 409])
    const conflict = a.status === 409 ? a : b
    const head = (await t.branches())[0]!.head
    expect(conflict.data).toMatchObject({ error: 'CONFLICT', branch: { head } })
    // 바뀐 head로 다시 확인하면 된다.
    const retry = await revert(conflict === a ? t.f.owner : t.f.writer, {
      target: { commitId: conflict === a ? first.id : second.id, branchId: 'main' }, expectedHead: head,
    })
    expect(retry.status).toBe(200)
    writer.socket.close()
  })

  it('어느 단계에서 실패해도 절반만 된 상태가 없다', async () => {
    const { first, second, writer } = await setup()
    await edit(writer, [thickness('w1', 222)])
    const db = t.h.store.db
    const before = { working: await t.working(), branches: await t.branches(), epoch: (await t.manager.open(t.f.spaceId, 'main'))!.view.epoch }
    const failures = [
      // 자동 커밋 뒤 새 커밋에서 실패
      "CREATE TRIGGER fail_step BEFORE INSERT ON history_commits WHEN NEW.kind = 'revert' BEGIN SELECT RAISE(ABORT, 'boom'); END",
      // 자동 커밋 브랜치를 만들다 실패
      'CREATE TRIGGER fail_step BEFORE INSERT ON history_branches WHEN NEW.branch_id <> \'main\' BEGIN SELECT RAISE(ABORT, \'boom\'); END',
      // 작업본을 바꾸다 실패
      'CREATE TRIGGER fail_step BEFORE INSERT ON room_entities BEGIN SELECT RAISE(ABORT, \'boom\'); END',
    ]
    for (const sql of failures) {
      db.exec(sql)
      const res = await revert(t.f.owner, { target: { commitId: first.id, branchId: 'main' }, expectedHead: second.id })
      expect(res.status, sql).toBe(500)
      db.exec('DROP TRIGGER fail_step')
      expect(await t.branches()).toEqual(before.branches)
      expect((db.prepare('SELECT COUNT(*) AS n FROM history_commits').get() as { n: number }).n).toBe(2)
      const room = (await t.manager.open(t.f.spaceId, 'main'))!
      expect(room.view.epoch).toBe(before.epoch)
      expect(sameScene(room.view.scene, before.working)).toBe(true)
      const stored = await t.manager.stores.forSpace(t.f.spaceId).load('main')
      expect(stored!.epoch).toBe(before.epoch)
      expect(sameScene(stored!.scene, before.working)).toBe(true)
    }
    expect(writer.messages.some((m) => m.type === 'reset')).toBe(false)
    // 실패한 뒤에도 방은 계속 쓴다.
    await edit(writer, [thickness('w1', 250)])
    const ok = await revert(t.f.owner, { target: { commitId: first.id, branchId: 'main' }, expectedHead: second.id })
    expect(ok.data.status).toBe('done')
    writer.socket.close()
  })
})

describe('브랜치(M3-10 기준 6, 사용자 확정: 다른 브랜치의 커밋으로 main 바꾸기)', () => {
  beforeEach(async () => {
    t = await startHistory({ noticeMs: 100 })
  })

  const createBranch = (b: Browser, name: string, from: string) =>
    b.request('POST', t.api('/branches'), { json: { name, from, requestId: newRequestId() } })

  it('커밋에서 브랜치를 만들고 전환한다. 한 브랜치의 편집이 다른 브랜치에 나타나지 않는다', async () => {
    const base = (await t.commit(t.f.owner, '처음')).data.commit as Commit
    const created = await createBranch(t.f.writer, '거실 안', base.id)
    expect(created.status).toBe(201)
    const branchId = created.data.branch.id as string
    expect(created.data.branch).toMatchObject({ name: '거실 안', head: base.id, base: base.id, createdBy: { userId: t.f.ids.writer } })
    expect((await createBranch(t.f.writer, ' 거실 안', base.id)).data.error).toBe('DUPLICATE')
    expect((await createBranch(t.f.reader, '읽기', base.id)).status).toBe(403)
    expect((await createBranch(t.f.writer, '없는 커밋', 'nope')).status).toBe(404)

    const onBranch = await tab(t.f.writer, branchId)
    const onMain = await tab(t.f.owner, 'main')
    await edit(onBranch, [putWall('only-branch')])
    await edit(onMain, [putWall('only-main', 3000)])
    expect(Object.keys((await t.working(branchId)).walls).sort()).toEqual(['only-branch', 'w1'])
    expect(Object.keys((await t.working('main')).walls).sort()).toEqual(['only-main', 'w1'])
    expect(onMain.confirms().some((c) => c.changes.some((x) => 'entity' in x && x.entity.id === 'only-branch'))).toBe(false)
    // 브랜치에서 커밋해도 main의 이력은 그대로다.
    const branchCommit = (await t.commit(t.f.writer, '거실', { branchId })).data.commit as Commit
    expect((await t.branches()).find((b) => b.id === 'main')!.head).toBe(base.id)

    // 다른 브랜치의 커밋으로 main을 통째로 바꾼다(섞지 않고, 이전 상태는 자동 커밋으로 남는다).
    const replaced = await t.f.owner.request('POST', t.api('/branches/main/revert'), {
      json: { target: { commitId: branchCommit.id, branchId }, expectedHead: base.id, requestId: newRequestId() },
    })
    expect(replaced.data).toMatchObject({ status: 'done', type: 'replace' })
    const [auto, replace] = replaced.data.commits as Commit[]
    expect(auto!.kind).toBe('auto')
    expect(replace).toMatchObject({ kind: 'replace', parents: [auto!.id], source: { commitId: branchCommit.id, branchId } })
    expect(replace!.message).toContain('거실 안')
    expect(Object.keys((await t.working('main')).walls).sort()).toEqual(['only-branch', 'w1'])
    expect(Object.keys((await storedScene(auto!.id)).walls).sort()).toEqual(['only-main', 'w1'])
    onBranch.socket.close()
    onMain.socket.close()
  })

  it('main은 지울 수 없고, 사람이 있는 브랜치를 지우면 예고하고 내보낸다. 커밋은 남는다', async () => {
    const base = (await t.commit(t.f.owner, '처음')).data.commit as Commit
    const branchId = (await createBranch(t.f.writer, '안', base.id)).data.branch.id as string
    const branchCommit = (await t.commit(t.f.writer, '안 커밋', { branchId })).data
    expect(branchCommit.status).toBe('unchanged')
    const client = await tab(t.f.writer, branchId)
    await edit(client, [putWall('w9')])
    const kept = (await t.commit(t.f.writer, '안 커밋', { branchId })).data.commit as Commit

    expect((await t.f.owner.request('DELETE', t.api('/branches/main'))).status).toBe(422)
    expect((await t.f.writer.request('DELETE', t.api(`/branches/${branchId}`))).status).toBe(403)
    const from = client.messages.length
    const res = await t.f.owner.request('DELETE', t.api(`/branches/${branchId}`))
    expect(res).toMatchObject({ status: 200, data: { notified: 1 } })
    // 접속 상태(presence)는 방의 처리 줄과 따로 아무 때나 오므로 빼고 본다(M3-9).
    expect(client.messages.slice(from).map((m: ServerMessage) => m.type).filter((type) => type !== 'presence')).toEqual(['upcoming', 'closed'])
    expect(client.messages.at(-1)).toEqual({ type: 'closed', reason: 'BRANCH_GONE' })
    await client.closed()
    // 다시 붙어도 BRANCH_GONE이고 작업본이 없다.
    const again = await LiveClient.open(t.f.writer, t.live(branchId))
    await again.closed()
    expect(again.messages).toEqual([{ type: 'closed', reason: 'BRANCH_GONE' }])
    expect(await t.manager.stores.forSpace(t.f.spaceId).load(branchId)).toBeNull()
    expect((await t.branches()).map((b) => b.id)).toEqual(['main'])
    expect((await t.f.owner.get(t.api(`/commits/${kept.id}`))).status).toBe(200)
    expect((await t.f.owner.request('DELETE', t.api(`/branches/${branchId}`))).status).toBe(404)
  })

  it('이력에서 지운 브랜치는 작업본도 함께 지워져 다시 열어도 편집할 수 없다', async () => {
    const base = (await t.commit(t.f.owner, '처음')).data.commit as Commit
    const branchId = (await createBranch(t.f.writer, '안', base.id)).data.branch.id as string
    const first = await tab(t.f.writer, branchId)
    await edit(first, [putWall('w9')])
    first.socket.close()
    // 서비스를 거치지 않고 저장소만 지운 뒤 서버가 다시 시작한 것처럼 방을 닫는다.
    await t.history.stores.forSpace(t.f.spaceId).deleteBranch(branchId)
    await t.manager.closeBranch(t.f.spaceId, branchId, 'RESTART')
    const again = await LiveClient.open(t.f.writer, t.live(branchId))
    await again.closed()
    expect(again.messages).toEqual([{ type: 'closed', reason: 'BRANCH_GONE' }])
    expect(await t.manager.stores.forSpace(t.f.spaceId).load(branchId)).toBeNull()
  })

  it('브랜치의 작업본이 없으면(만든 직후 서버가 멈춤 등) 마지막 커밋에서 다시 만든다', async () => {
    const base = (await t.commit(t.f.owner, '처음')).data.commit as Commit
    const branchId = (await createBranch(t.f.writer, '안', base.id)).data.branch.id as string
    await t.manager.closeBranch(t.f.spaceId, branchId)
    await t.manager.stores.forSpace(t.f.spaceId).drop(branchId)
    expect(sameScene(await t.working(branchId), await storedScene(base.id))).toBe(true)
  })
})
