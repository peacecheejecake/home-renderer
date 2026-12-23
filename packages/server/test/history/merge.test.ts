import type { Confirm, Reset, Upcoming } from '@home-renderer/collab'
import { makeChoice, readStoredScene, sameScene, type Commit, type MergeConflict } from '@home-renderer/history/core'
import { applyChanges, type Scene, type WireChange } from '@home-renderer/scene-core'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRoomStores } from '../../src/rooms/store.ts'
import { createSqliteStore } from '../../src/sqlite-store.ts'
import { inProcessMergeRunner, MergeRunnerError, type MergeRunner } from '../../src/history/merge-runner.ts'
import { BodySlots } from '../../src/http/io.ts'
import type { Browser } from '../helpers.ts'
import { LiveClient, putWall, sleep, thickness } from '../rooms/helpers.ts'
import { newRequestId, startHistory, type HistoryHarness } from './helpers.ts'

let t: HistoryHarness
afterEach(async () => {
  await t?.close()
})

async function tab(b: Browser, branchId = 'main') {
  const client = await LiveClient.open(b, t.live(branchId))
  await client.hello()
  return client
}

async function edit(client: LiveClient, changes: WireChange[]) {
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

const preview = (b: Browser, body: Record<string, unknown>, target = 'main') =>
  b.request('POST', t.api(`/branches/${target}/merge/preview`), { json: body })
const merge = (b: Browser, body: Record<string, unknown>, target = 'main') =>
  b.request('POST', t.api(`/branches/${target}/merge`), { json: { requestId: newRequestId(), choices: [], ...body } })

const mainHead = async () => (await t.branches()).find((b) => b.id === 'main')!.head
const editorRows = () => t.h.store.db.prepare('SELECT user_id FROM history_editors WHERE space_id = ? AND branch_id = ? ORDER BY user_id')
  .all(t.f.spaceId, 'main') as { user_id: string }[]

/**
 * main의 첫 커밋에서 '거실 안' 브랜치를 만들고 브랜치에 변경을 커밋한다. main에는 커밋하지 않은 편집을 둔다.
 * branchEdit, mainEdit를 주지 않으면 서로 다른 벽을 더한다(충돌 없음).
 */
async function setup(options: { branchEdit?: WireChange[]; mainEdit?: WireChange[]; before?: WireChange[] } = {}) {
  const mainTab = await tab(t.f.owner)
  if (options.before) await edit(mainTab, options.before)
  const base = (await t.commit(t.f.owner, '처음')).data.commit as Commit
  const created = await t.f.writer.request('POST', t.api('/branches'), { json: { name: '거실 안', from: base.id, requestId: newRequestId() } })
  const branchId = created.data.branch.id as string
  const branchTab = await tab(t.f.writer, branchId)
  await edit(branchTab, options.branchEdit ?? [putWall('b1', 5000)])
  const branchHead = (await t.commit(t.f.writer, '브랜치 벽', { branchId })).data.commit as Commit
  await edit(mainTab, options.mainEdit ?? [putWall('m1', 8000)])
  return { base, branchId, branchHead, mainTab, branchTab }
}

describe('병합 미리보기와 적용(M5-6 기준 1, 2)', () => {
  it('미리보기로 확인한 뒤 병합하면 병합 커밋이 생기고 접속자는 확정 하나로 받는다', async () => {
    t = await startHistory()
    const { base, branchId, branchHead, mainTab, branchTab } = await setup()
    const seen = await preview(t.f.writer, { source: { branchId } })
    expect(seen.status).toBe(200)
    expect(seen.data).toMatchObject({
      status: 'ready', branch: { id: 'main', head: base.id }, source: { id: branchId, name: '거실 안' }, sourceHead: branchHead.id,
      bases: [base.id], virtualBase: false, conflicts: [], stale: [], missing: [], sourceUncommitted: 0, epoch: 1,
      outcome: { removedWithParent: [], dropped: [], replace: false, check: { structural: [], review: [] } },
    })
    expect(seen.data.outcome.diff).toEqual([{ kind: 'walls', id: 'b1', type: 'added', fields: [], provenanceOnly: [] }])
    // 화면이 그릴 장면(M5-8): 받는 쪽 작업본(커밋하지 않은 m1 포함), 보내는 커밋, 결과
    const wallsOf = (scene: Scene) => Object.keys(scene.walls).sort()
    expect(wallsOf(seen.data.scenes.ours)).toEqual(['m1', 'w1'])
    expect(sameScene(seen.data.scenes.ours, await t.working())).toBe(true)
    expect(sameScene(seen.data.scenes.theirs, await storedScene(branchHead.id))).toBe(true)
    expect(wallsOf(seen.data.scenes.result)).toEqual(['b1', 'm1', 'w1'])
    // 보내는 쪽의 커밋하지 않은 편집은 병합에 들지 않고 수만 보인다.
    await edit(branchTab, [putWall('b2', 9000)])
    expect((await preview(t.f.writer, { source: { branchId } })).data).toMatchObject({ sourceUncommitted: 1 })

    const from = mainTab.messages.length
    const res = await merge(t.f.writer, { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id })
    expect(res.status).toBe(201)
    const commit = res.data.commit as Commit
    expect(res.data).toMatchObject({ status: 'done', replaced: false, epoch: 1, branch: { id: 'main', head: commit.id } })
    expect(commit).toMatchObject({
      kind: 'merge', parents: [base.id, branchHead.id], message: '거실 안을(를) main에 병합',
      author: { userId: t.f.ids.writer }, source: { commitId: branchHead.id, branchId },
    })
    // 공동 작성자: 받는 쪽을 편집한 사람(owner)과 들어오는 커밋의 작성자(writer, 작성자라 빠진다)
    expect(commit.coAuthors).toEqual([{ userId: t.f.ids.owner, name: 'owner' }])
    const working = await t.working()
    expect(Object.keys(working.walls).sort()).toEqual(['b1', 'm1', 'w1'])
    expect(sameScene(await storedScene(commit.id), working)).toBe(true)
    // 접속자는 보통 확정으로 받는다(세대 그대로, 예고·reset 없음). 이름은 "병합: 브랜치"
    const confirm = await mainTab.waitFor((m): m is Confirm => m.type === 'confirm' && m.seq === res.data.seq, from)
    expect(confirm).toMatchObject({ label: '병합: 거실 안', userId: t.f.ids.writer, actor: { type: 'user' }, opNo: 0 })
    expect(mainTab.messages.slice(from).some((m) => m.type === 'reset' || m.type === 'upcoming')).toBe(false)
    // 편집자 기록을 비웠다.
    expect(editorRows()).toEqual([])
    expect((await t.commit(t.f.owner, '바뀐 것 없음')).data.status).toBe('unchanged')
    // 다시 병합하면 이미 병합됨이다.
    expect((await preview(t.f.writer, { source: { branchId } })).data).toMatchObject({ status: 'merged', sourceHead: branchHead.id })
    const again = await merge(t.f.writer, { source: { branchId }, sourceHead: branchHead.id, expectedHead: commit.id })
    expect(again).toMatchObject({ status: 200, data: { status: 'merged' } })
    expect(await mainHead()).toBe(commit.id)
    // 반대 방향(main을 브랜치로 가져오기)도 된다. 브랜치의 커밋하지 않은 b2는 그대로 남는다.
    const back = await merge(t.f.writer, { source: { branchId: 'main' }, sourceHead: commit.id, expectedHead: branchHead.id }, branchId)
    expect(back.status).toBe(201)
    expect(Object.keys((await t.working(branchId)).walls).sort()).toEqual(['b1', 'b2', 'm1', 'w1'])
    mainTab.socket.close()
    branchTab.socket.close()
  })

  it('다른 사람이 계속 편집하는 중에 병합해도 병합 커밋의 장면은 그 번호의 장면과 같고 남의 편집은 버려지지 않는다', async () => {
    t = await startHistory()
    const { base, branchId, branchHead, mainTab, branchTab } = await setup()
    const writer = await tab(t.f.writer)
    let stop = false
    let n = 0
    const sent: number[] = []
    const editing = (async () => {
      while (!stop) {
        const s = writer.submit([thickness('w1', 100 + (++n % 50))])
        sent.push(s.opNo)
        await sleep(20)
      }
    })()
    await sleep(60)
    const res = await merge(t.f.owner, { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id })
    await sleep(60)
    stop = true
    await editing
    expect(res.status).toBe(201)
    // 보낸 편집은 모두 확정된다(세대가 그대로라 대기 변경이 거절되지 않는다).
    for (const opNo of sent) expect((await writer.result(opNo)).type).toBe('confirm')
    let scene: Scene = (await storedScene(base.id))
    // 지켜보는 탭(mainTab)이 받은 확정을 첫 커밋 장면 뒤부터 그 번호까지 적용한 장면이 병합 커밋과 같다.
    const confirms = mainTab.confirms()
    const firstAfterBase = confirms.findIndex((c) => c.changes.some((x) => 'entity' in x && x.entity.id === 'm1'))
    for (const c of confirms.slice(firstAfterBase)) if (c.seq <= res.data.seq) scene = applyChanges(scene, c.changes)
    expect(sameScene(await storedScene(res.data.commit.id), scene)).toBe(true)
    expect(confirms.some((c) => c.seq > res.data.seq)).toBe(true)
    expect(mainTab.messages.some((m) => m.type === 'reset')).toBe(false)
    for (const c of [mainTab, branchTab, writer]) c.socket.close()
  })

  it('읽기 권한자와 회수된 사람은 병합하지 못한다', async () => {
    t = await startHistory()
    const { base, branchId, branchHead, mainTab, branchTab } = await setup()
    const body = { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id }
    expect((await preview(t.f.reader, { source: { branchId } })).status).toBe(403)
    expect((await merge(t.f.reader, body)).status).toBe(403)
    await t.h.store.removeMember(t.f.spaceId, t.f.ids.writer)
    expect((await preview(t.f.writer, { source: { branchId } })).status).toBe(404)
    expect((await merge(t.f.writer, body)).status).toBe(404)
    expect(await mainHead()).toBe(base.id)
    mainTab.socket.close()
    branchTab.socket.close()
  })
})

describe('충돌과 다시 확인(M5-6 기준 4, 사용자 결정 D)', () => {
  it('고르지 않은 충돌이 남거나 고른 값이 그사이 바뀌면 409와 새 미리보기를 주고, 고르면 병합한다', async () => {
    t = await startHistory()
    const { base, branchId, branchHead, mainTab, branchTab } = await setup({
      branchEdit: [thickness('w1', 200)], mainEdit: [thickness('w1', 300)],
    })
    const first = await preview(t.f.writer, { source: { branchId } })
    const conflicts = first.data.conflicts as MergeConflict[]
    expect(conflicts.map((c) => c.type)).toEqual(['field'])
    expect(first.data).toMatchObject({ missing: [conflicts[0]!.key], stale: [], outcome: null })
    const body = { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id }

    // 고르지 않으면 거절하고 미리보기를 준다.
    const unresolved = await merge(t.f.writer, body)
    expect(unresolved).toMatchObject({ status: 409, data: { error: 'CONFLICT', reason: 'choices', preview: { status: 'ready', missing: [conflicts[0]!.key] } } })
    // 고르면 미리보기에 결과가 있다.
    const choice = makeChoice(conflicts[0]!, 'theirs')
    const chosen = await preview(t.f.writer, { source: { branchId }, choices: [choice] })
    expect(chosen.data.outcome).not.toBeNull()
    // 그사이 main에서 그 값이 바뀌면 고른 것을 다시 묻는다.
    await edit(mainTab, [thickness('w1', 350)])
    const stale = await merge(t.f.writer, { ...body, choices: [choice] })
    expect(stale).toMatchObject({ status: 409, data: { reason: 'choices', preview: { stale: [conflicts[0]!.key], missing: [] } } })
    const fresh = makeChoice((stale.data.preview.conflicts as MergeConflict[])[0]!, 'theirs')
    const done = await merge(t.f.writer, { ...body, choices: [fresh] })
    expect(done.status).toBe(201)
    expect((await t.working()).walls.w1!.thickness).toBe(200)
    expect(await mainHead()).toBe(done.data.commit.id)
    // 확인한 뒤 받는 브랜치에 커밋이 생겼으면 head로 409다.
    const late = await merge(t.f.writer, { ...body, choices: [fresh] })
    expect(late).toMatchObject({ status: 409, data: { reason: 'head', branch: { head: done.data.commit.id }, preview: { status: 'merged' } } })
    mainTab.socket.close()
    branchTab.socket.close()
  })

  it('삭제 충돌도 지정이 없거나 고른 뒤 값이 바뀌면 409이고, 지우기를 고르면 지운다', async () => {
    t = await startHistory()
    const { base, branchId, branchHead, mainTab, branchTab } = await setup({
      branchEdit: [{ type: 'remove', kind: 'walls', id: 'w1' }], mainEdit: [thickness('w1', 300)],
    })
    const first = await preview(t.f.writer, { source: { branchId } })
    const conflicts = first.data.conflicts as MergeConflict[]
    expect(conflicts).toMatchObject([{ type: 'delete', deletedBy: 'theirs', defaultSide: 'ours' }])
    const key = conflicts[0]!.key
    // 기본(살리기)으로 결과는 보이지만 적용하려면 지정이 있어야 한다.
    expect(first.data).toMatchObject({ missing: [key], stale: [] })
    expect(first.data.outcome).not.toBeNull()
    const body = { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id }
    expect(await merge(t.f.writer, body)).toMatchObject({ status: 409, data: { reason: 'choices', preview: { missing: [key] } } })
    const keep = makeChoice(conflicts[0]!, 'ours')
    await edit(mainTab, [thickness('w1', 350)])
    expect(await merge(t.f.writer, { ...body, choices: [keep] })).toMatchObject({ status: 409, data: { reason: 'choices', preview: { stale: [key], missing: [] } } })
    expect(await mainHead()).toBe(base.id)
    const now = (await preview(t.f.writer, { source: { branchId } })).data.conflicts as MergeConflict[]
    const done = await merge(t.f.writer, { ...body, choices: [makeChoice(now[0]!, 'theirs')] })
    expect(done.status).toBe(201)
    expect((await t.working()).walls.w1).toBeUndefined()
    mainTab.socket.close()
    branchTab.socket.close()
  })

  it('보내는 브랜치가 없거나 그 브랜치의 커밋이 아니면 병합하지 않는다', async () => {
    t = await startHistory()
    const { base, branchId, branchHead, mainTab, branchTab } = await setup()
    // main을 보내는 쪽이라 하고 브랜치의 커밋을 보내면 출처가 틀리므로 거절한다.
    expect((await merge(t.f.writer, { source: { branchId: 'main' }, sourceHead: branchHead.id, expectedHead: base.id })).status).toBe(422)
    expect((await preview(t.f.writer, { source: { branchId: 'main', commitId: branchHead.id } }, branchId)).status).toBe(422)
    expect((await merge(t.f.writer, { source: { branchId: 'nope' }, sourceHead: branchHead.id, expectedHead: base.id })).status).toBe(404)
    expect((await preview(t.f.writer, { source: { branchId: 'nope' } })).status).toBe(404)
    expect(await mainHead()).toBe(base.id)
    mainTab.socket.close()
    branchTab.socket.close()
  })

  it('같은 요청을 다시 보내면(동시에 보내도) 병합 커밋은 하나다. 다른 요청에 쓴 requestId는 거절한다', async () => {
    t = await startHistory()
    const { base, branchId, branchHead, mainTab, branchTab } = await setup()
    const body = { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id, requestId: newRequestId() }
    const [a, b] = await Promise.all([merge(t.f.writer, body), merge(t.f.writer, body)])
    expect([a.status, b.status].sort()).toEqual([200, 201])
    expect(a.data.commit.id).toBe(b.data.commit.id)
    const c = await merge(t.f.writer, body)
    expect(c).toMatchObject({ status: 200, data: { status: 'done', recalled: true, commit: { id: a.data.commit.id } } })
    expect((await t.commits((await mainHead())!)).map((x) => x.kind)).toEqual(['merge', 'commit'])
    const commitRequest = newRequestId()
    await edit(mainTab, [putWall('m2', 12000)])
    expect((await t.commit(t.f.owner, '하나 더', { requestId: commitRequest })).status).toBe(201)
    expect((await merge(t.f.writer, { ...body, requestId: commitRequest })).status).toBe(422)
    // 메시지가 너무 길면 이유와 함께 거절한다.
    expect((await merge(t.f.writer, { ...body, requestId: newRequestId(), message: '가'.repeat(2000) })).status).toBe(422)
    mainTab.socket.close()
    branchTab.socket.close()
  })
})

describe('한 트랜잭션(M5-6 기준 3)', () => {
  it('병합 커밋이나 편집자 기록, 확정을 쓰다 실패하면 아무것도 남지 않고 방은 계속 쓴다', async () => {
    t = await startHistory()
    const { base, branchId, branchHead, mainTab, branchTab } = await setup()
    const db = t.h.store.db
    const room = (await t.manager.open(t.f.spaceId, 'main'))!
    const before = { view: room.view, editors: editorRows() }
    expect(before.editors.length).toBe(1)
    const failures = [
      "CREATE TRIGGER fail_step BEFORE INSERT ON history_commits WHEN NEW.kind = 'merge' BEGIN SELECT RAISE(ABORT, 'boom'); END",
      'CREATE TRIGGER fail_step BEFORE DELETE ON history_editors BEGIN SELECT RAISE(ABORT, \'boom\'); END',
      'CREATE TRIGGER fail_step BEFORE INSERT ON room_log BEGIN SELECT RAISE(ABORT, \'boom\'); END',
    ]
    const from = mainTab.messages.length
    for (const sql of failures) {
      db.exec(sql)
      const res = await merge(t.f.writer, { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id })
      expect(res.status, sql).toBe(500)
      db.exec('DROP TRIGGER fail_step')
      expect(await mainHead()).toBe(base.id)
      expect((db.prepare("SELECT COUNT(*) AS n FROM history_commits WHERE kind = 'merge'").get() as { n: number }).n).toBe(0)
      expect(editorRows()).toEqual(before.editors)
      const open = (await t.manager.open(t.f.spaceId, 'main'))!
      expect(open.view.seq).toBe(before.view.seq)
      expect(sameScene(open.view.scene, before.view.scene)).toBe(true)
      const stored = await t.manager.stores.forSpace(t.f.spaceId).load('main')
      expect(stored!.seq).toBe(before.view.seq)
      expect(sameScene(stored!.scene, before.view.scene)).toBe(true)
    }
    expect(mainTab.messages.slice(from).some((m) => m.type === 'confirm')).toBe(false)
    // 실패한 뒤에도 방과 병합이 된다.
    await edit(mainTab, [putWall('m2', 12000)])
    const ok = await merge(t.f.writer, { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id })
    expect(ok.status).toBe(201)
    mainTab.socket.close()
    branchTab.socket.close()
  })
})

describe('결과가 받는 쪽과 같은 병합(M5-6 기준 3)', () => {
  it('확정 없이 병합 커밋만 한 트랜잭션으로 쓰고, 편집자 기록을 비우다 실패하면 커밋도 남지 않는다', async () => {
    t = await startHistory()
    // 양쪽이 같은 벽을 같게 더했다. 결과는 받는 쪽 작업본 그대로다.
    const { base, branchId, branchHead, mainTab, branchTab } = await setup({ mainEdit: [putWall('b1', 5000)] })
    const seen = await preview(t.f.writer, { source: { branchId } })
    expect(seen.data).toMatchObject({ conflicts: [], outcome: { diff: [], replace: false } })
    const room = (await t.manager.open(t.f.spaceId, 'main'))!
    const before = room.view
    const db = t.h.store.db
    db.exec('CREATE TRIGGER fail_step BEFORE DELETE ON history_editors BEGIN SELECT RAISE(ABORT, \'boom\'); END')
    const body = { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id }
    expect((await merge(t.f.writer, body)).status).toBe(500)
    db.exec('DROP TRIGGER fail_step')
    expect((db.prepare("SELECT COUNT(*) AS n FROM history_commits WHERE kind = 'merge'").get() as { n: number }).n).toBe(0)
    expect(await mainHead()).toBe(base.id)
    expect(editorRows().length).toBe(1)
    const from = mainTab.messages.length
    const res = await merge(t.f.writer, body)
    expect(res.status).toBe(201)
    expect(res.data).toMatchObject({ status: 'done', seq: before.seq, epoch: before.epoch, commit: { kind: 'merge', parents: [base.id, branchHead.id] } })
    expect(room.view.seq).toBe(before.seq)
    expect(sameScene(await storedScene(res.data.commit.id), before.scene)).toBe(true)
    expect(editorRows()).toEqual([])
    await sleep(30)
    expect(mainTab.messages.slice(from).some((m) => m.type === 'confirm')).toBe(false)
    mainTab.socket.close()
    branchTab.socket.close()
  })
})

describe('병합 본문의 동시 자리', () => {
  it('큰 본문은 자리를 잡아야 받고, 자리가 없으면 읽지 않고 429다. 작은 본문은 자리 없이 받는다', async () => {
    const slots = new BodySlots(1, 4)
    t = await startHistory({ mergeSlots: slots })
    const { base, branchId, branchHead, mainTab, branchTab } = await setup()
    // 지금 계획에 없는 지정은 버리므로 본문을 키우는 데만 쓴다(16KB 넘게).
    const filler = Array.from({ length: 40 }, (_, i) => ({
      key: `${'x'.repeat(500)}${i}`, side: 'ours', seen: { items: [], ours: [], theirs: [] },
    }))
    const held = slots.acquire(t.f.ids.writer)!
    expect((await preview(t.f.writer, { source: { branchId }, choices: filler })).status).toBe(429)
    expect((await merge(t.f.writer, { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id, choices: filler })).status).toBe(429)
    expect((await preview(t.f.writer, { source: { branchId } })).status).toBe(200)
    // 다른 사람은 자기 자리로 받는다.
    expect((await preview(t.f.owner, { source: { branchId }, choices: filler })).status).toBe(200)
    held()
    expect((await merge(t.f.writer, { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id, choices: filler })).status).toBe(201)
    expect(slots.inUse).toBe(0)
    mainTab.socket.close()
    branchTab.socket.close()
  })
})

describe('강제 종료(M5-6 기준 3)', () => {
  it('병합 커밋을 쓰는 도중 프로세스가 죽으면 확정도 커밋도 남지 않는다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hr-merge-'))
    try {
      const dbPath = join(dir, 'db.sqlite')
      const prepared = await runScript([dbPath, 'prepare'])
      expect(prepared.code).toBe(0)
      const info = JSON.parse(prepared.stdout.trim())
      const db = createSqliteStore(dbPath)
      const before = await createRoomStores(db.db).forSpace(info.spaceId).load('main')
      db.db.close()
      const crashed = await runScript([dbPath, 'merge'], { MERGE_CRASH: JSON.stringify(info) })
      expect(crashed.signal).toBe('SIGKILL')
      const after = createSqliteStore(dbPath)
      const state = await createRoomStores(after.db).forSpace(info.spaceId).load('main')
      expect(state!.seq).toBe(before!.seq)
      expect(sameScene(state!.scene, before!.scene)).toBe(true)
      const count = (sql: string) => (after.db.prepare(sql).get(info.spaceId) as { n: number }).n
      expect(count("SELECT COUNT(*) AS n FROM history_commits WHERE space_id = ? AND kind = 'merge'")).toBe(0)
      expect(count('SELECT COUNT(*) AS n FROM room_log WHERE space_id = ? AND seq > ' + before!.seq)).toBe(0)
      expect(count("SELECT COUNT(*) AS n FROM history_editors WHERE space_id = ? AND branch_id = 'main'")).toBe(1)
      expect((after.db.prepare("SELECT head FROM history_branches WHERE space_id = ? AND branch_id = 'main'").get(info.spaceId) as { head: string }).head).toBe(info.base)
      after.db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
})

function runScript(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, 'merge-crash.ts'), ...args], {
      stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ...env },
    })
    let stdout = ''
    child.stdout!.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.once('exit', (code, signal) => resolve({ code, signal, stdout }))
  })
}

describe('큰 병합은 교체 경로로(M5-6 기준 5)', () => {
  it('묶음이 한도를 넘으면 미리보기가 알리고, 예고 뒤 세대를 올려 바꾸며 그 장면이 병합 커밋이다', async () => {
    t = await startHistory({ noticeMs: 100 })
    const opening: WireChange = {
      type: 'put', kind: 'openings', entity: { id: 'o2', position: { wallId: 'w2', x: 6500, y: 1000 }, kind: 'window', width: 300, height: 1000, sillHeight: 900 },
    }
    const { base, branchId, branchHead, mainTab, branchTab } = await setup({
      before: [putWall('w2', 6000), opening],
      branchEdit: [{ type: 'remove', kind: 'walls', id: 'w2' }],
    })
    // 방의 계산량 한도를 0으로 내려 문·창이 달린 벽 하나를 지우는 병합도 한도를 넘게 한다. 방과 서비스가 같은 한도 객체를 본다.
    ;(t.manager.limits as { maxScanCost: number }).maxScanCost = 0
    const seen = await preview(t.f.writer, { source: { branchId } })
    expect(seen.data.outcome).toMatchObject({ replace: true })
    const from = mainTab.messages.length
    const res = await merge(t.f.writer, { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id })
    expect(res.status).toBe(201)
    expect(res.data).toMatchObject({ status: 'done', replaced: true, epoch: 2 })
    const upcoming = await mainTab.waitFor((m): m is Upcoming => m.type === 'upcoming', from)
    // 되돌리기와 구분되게 원인을 싣는다(M5-8 후속). 앱은 이것으로 예고와 '보낼 수 없음' 문구를 고른다.
    expect(upcoming).toEqual({ type: 'upcoming', action: 'reset', inMs: 100, cause: 'merge' })
    const reset = await mainTab.waitFor((m): m is Reset => m.type === 'reset', from)
    expect(reset.epoch).toBe(2)
    expect(reset.cause).toBe('merge')
    expect(reset.autoCommitBranch).toBeUndefined()
    expect(sameScene(reset.scene, await storedScene(res.data.commit.id))).toBe(true)
    expect(Object.keys(reset.scene.walls).sort()).toEqual(['m1', 'w1'])
    // 이전 세대로 늦게 온 편집은 적용하지 않는다(미리보기가 알린 대로).
    const late = mainTab.submit([thickness('w1', 444)], { epoch: 1 })
    expect(await mainTab.result(late.opNo)).toMatchObject({ type: 'reject', rejection: { code: 'EPOCH' } })
    // 끊긴 사이 병합이 있었던 탭은 다시 연결할 때 원인을 받는다.
    const old = await LiveClient.open(t.f.writer, t.live('main'))
    expect(await old.hello(0, 1)).toMatchObject({ epoch: 2, cause: 'merge' })
    old.socket.close()
    mainTab.socket.close()
    branchTab.socket.close()
  })
})

describe('병합 계산을 맡는 곳의 실패', () => {
  const failing = (fail: Partial<Record<'compute' | 'check', MergeRunnerError>>): MergeRunner => {
    const inner = inProcessMergeRunner()
    return {
      compute: (input, lane) => (fail.compute ? Promise.reject(fail.compute) : inner.compute(input, lane)),
      check: (input) => (fail.check ? Promise.reject(fail.check) : inner.check(input)),
      close: () => inner.close(),
    }
  }

  it('검사가 한도 안에 끝나지 않으면 검사 없이 미리보기를 주고 병합은 된다', async () => {
    t = await startHistory({ merges: failing({ check: new MergeRunnerError('TIMEOUT', '느림') }) })
    const { base, branchId, branchHead, mainTab, branchTab } = await setup()
    const seen = await preview(t.f.writer, { source: { branchId } })
    expect(seen.data.outcome).toMatchObject({ check: null, diff: [] })
    expect((await merge(t.f.writer, { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id })).status).toBe(201)
    mainTab.socket.close()
    branchTab.socket.close()
  })

  it('계산이 밀리면 503이고 아무것도 바뀌지 않는다', async () => {
    t = await startHistory({ merges: failing({ compute: new MergeRunnerError('BUSY', '밀림') }) })
    const { base, branchId, branchHead, mainTab, branchTab } = await setup()
    expect(await preview(t.f.writer, { source: { branchId } })).toMatchObject({ status: 503, data: { error: 'BUSY' } })
    expect(await merge(t.f.writer, { source: { branchId }, sourceHead: branchHead.id, expectedHead: base.id })).toMatchObject({ status: 503 })
    expect(await mainHead()).toBe(base.id)
    mainTab.socket.close()
    branchTab.socket.close()
  })
})

