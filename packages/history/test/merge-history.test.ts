import { applyChanges, removeEntity, updateEntity, type Scene } from '@home-renderer/scene-core'
import { describe, expect, it } from 'vitest'
import {
  HistoryError, MAIN_BRANCH, chooseAll, createMemoryHistoryStore, defaultChoices, findMergeBases, mergeBaseScene, mergeBranch,
  planMergeCommit, previewMerge, type Author, type Commit, type HistoryStore, type NewCommit,
} from '../src/core.ts'
import { gridHouse } from './merge-support/scenes.ts'

const me: Author = { userId: 'u-1', name: '지원' }
const friend: Author = { userId: 'u-2', name: '친구' }
const agent: Author = { userId: 'u-1', name: '지원', agent: 'Claude Code' }
const B = gridHouse(2, 1, 1)
const named = (scene: Scene, room: string, name: string) => applyChanges(scene, updateEntity(scene, 'rooms', room, { name }))

let counter = 0
async function put(store: HistoryStore, branchId: string, scene: Scene, extra: Partial<NewCommit> = {}): Promise<string> {
  const head = (await store.getBranch(branchId))!.head
  const result = await store.append({
    branchId, expectedHead: head, requestId: `r-${++counter}`,
    commits: [{ author: me, coAuthors: [], message: `커밋 ${counter}`, kind: 'commit', scene, ...extra }],
  })
  return result.commits[0]!.id
}

/** main과 브랜치 '안'이 c0에서 갈라졌다. main은 room0-0 이름을, 브랜치는 room0-1 이름을 바꿨다. */
async function diverged(mainName = '거실', branchName = '서재') {
  let t = 0
  const store = createMemoryHistoryStore({ now: () => ++t })
  const c0 = await put(store, MAIN_BRANCH, B)
  const branch = await store.createBranch({ name: '안', from: c0, createdBy: friend, requestId: `b-${++counter}` })
  const mainScene = named(B, 'room0-0', mainName)
  const branchScene = named(B, 'room0-1', branchName)
  const m1 = await put(store, MAIN_BRANCH, mainScene)
  const b1 = await put(store, branch.id, branchScene, { author: friend, coAuthors: [agent] })
  return { store, c0, m1, b1, branch, mainScene, branchScene }
}

describe('공통 조상', () => {
  it('공통 조상이 없으면 빈 목록, 없는 커밋이면 NOT_FOUND', async () => {
    const commits = new Map<string, Commit>([
      ['a', { id: 'a', parents: [], author: me, coAuthors: [], message: 'a', createdAt: 1, kind: 'commit' }],
      ['b', { id: 'b', parents: [], author: me, coAuthors: [], message: 'b', createdAt: 2, kind: 'commit' }],
    ])
    const store = { getCommit: async (id: string) => commits.get(id) }
    expect(await findMergeBases(store, 'a', 'b')).toEqual([])
    await expect(findMergeBases(store, 'a', 'nope')).rejects.toBeInstanceOf(HistoryError)
  })

  it('후보의 공통 조상이 또 여럿이면 가상 조상을 되풀이해 만든다', async () => {
    // 두 번 엇갈려 병합한다. 마지막 두 머리의 후보(A2, B2)끼리의 공통 조상이 다시 A1, B1 둘이다.
    const { store, m1: A1, b1: B1, branch } = await diverged()
    const both = named(named(B, 'room0-0', '거실'), 'room0-1', '서재')
    await put(store, MAIN_BRANCH, both, { kind: 'merge', mergeParent: B1 })
    await put(store, branch.id, both, { kind: 'merge', mergeParent: A1 })
    const A2 = await put(store, MAIN_BRANCH, named(both, 'room0-0', '큰 거실'))
    const B2 = await put(store, branch.id, named(both, 'room0-1', '큰 서재'))
    expect((await store.mergeBases(A2, B2)).sort()).toEqual([A1, B1].sort())
    const final = named(named(both, 'room0-0', '큰 거실'), 'room0-1', '큰 서재')
    await put(store, MAIN_BRANCH, final, { kind: 'merge', mergeParent: B2 })
    await put(store, branch.id, final, { kind: 'merge', mergeParent: A2 })
    const A3 = await put(store, MAIN_BRANCH, named(final, 'room0-0', '가장 큰 거실'))
    const B3 = await put(store, branch.id, named(final, 'room0-1', '가장 큰 서재'))
    const bases = await store.mergeBases(A3, B3)
    expect(bases.sort()).toEqual([A2, B2].sort())
    const base = await mergeBaseScene(store, bases)
    expect(base.virtual).toBe(true)
    // 두 후보가 함께 가진 값(조상 이후 각자 바꾼 이름)이 가상 조상에 남는다.
    expect([base.scene.rooms['room0-0']!.name, base.scene.rooms['room0-1']!.name]).toEqual(['큰 거실', '큰 서재'])
  })
})

describe('병합 미리보기와 병합 커밋', () => {
  it('충돌이 없으면 바로 결과와 검사를 주고, 병합 커밋은 부모가 둘이며 들어온 커밋의 작성자가 공동 작성자다', async () => {
    const { store, m1, b1, branch, mainScene } = await diverged()
    const working = named(mainScene, 'room0-0', '작업 중 거실')
    const preview = await previewMerge(store, { branchId: MAIN_BRANCH, working, source: { branchId: branch.id } })
    expect(preview.status).toBe('ready')
    if (preview.status !== 'ready') return
    expect(preview.plan.conflicts).toEqual([])
    expect(preview.base).toMatchObject({ virtual: false })
    expect(preview.outcome!.scene.rooms['room0-0']!.name).toBe('작업 중 거실')
    expect(preview.outcome!.scene.rooms['room0-1']!.name).toBe('서재')
    expect(preview.outcome!.check).toEqual({ structural: [], review: [] })

    const done = await mergeBranch(store, {
      branchId: MAIN_BRANCH, working, source: { branchId: branch.id }, author: me, editors: [me, friend], requestId: 'merge-1',
    })
    expect(done.status).toBe('done')
    if (done.status !== 'done') return
    expect(done.commit).toMatchObject({
      parents: [m1, b1], kind: 'merge', message: '안을(를) main에 병합', source: { commitId: b1, branchId: branch.id },
      coAuthors: [friend, agent],
    })
    expect(done.branch.head).toBe(done.commit.id)
    expect(done.scene.rooms['room0-1']!.name).toBe('서재')
    // 같은 요청을 다시 보내면 처음 결과다.
    const again = await mergeBranch(store, {
      branchId: MAIN_BRANCH, working, source: { branchId: branch.id }, author: me, editors: [], requestId: 'merge-1',
    })
    expect(again).toMatchObject({ status: 'done', commit: done.commit })
    // 이미 병합한 커밋은 "이미 병합됨"이다.
    expect((await previewMerge(store, { branchId: MAIN_BRANCH, working: done.scene, source: { branchId: branch.id } })).status).toBe('merged')
    // 반대로 main을 브랜치에 병합하면 충돌 없이 맞춰진다(계획 2.5 "먼저 브랜치에서 맞추기").
    const back = await previewMerge(store, { branchId: branch.id, working: named(B, 'room0-1', '서재'), source: { branchId: MAIN_BRANCH } })
    expect(back.status === 'ready' && back.plan.conflicts).toEqual([])
    expect(back.status === 'ready' && back.outcome!.scene.rooms['room0-0']!.name).toBe('작업 중 거실')
  })

  it('고르지 않은 충돌이 있으면 병합 커밋을 만들지 않고 다시 고를 것을 돌려준다', async () => {
    const { store, branch } = await diverged('거실', '서재')
    const working = named(named(B, 'room0-0', '거실'), 'room0-1', '안방')
    const input = { branchId: MAIN_BRANCH, working, source: { branchId: branch.id }, author: me, editors: [], requestId: 'merge-2' }
    const first = await mergeBranch(store, input)
    expect(first.status).toBe('choose')
    if (first.status !== 'choose') return
    expect(first.preview.outcome).toBeNull()
    expect(first.preview.reconciled.missing.map((c) => c.key)).toEqual(['field:rooms:room0-1:name'])
    expect(defaultChoices(first.preview.plan)).toEqual([])
    const head = (await store.getBranch(MAIN_BRANCH))!.head

    // 고른 뒤 그사이 작업본의 같은 값이 바뀌면 다시 묻는다(기준 4).
    const choices = chooseAll(first.preview.plan, 'theirs')
    const moved = await mergeBranch(store, { ...input, working: named(working, 'room0-1', '손님방'), choices })
    expect(moved.status === 'choose' && moved.preview.reconciled.stale.map((c) => c.key)).toEqual(['field:rooms:room0-1:name'])
    expect((await store.getBranch(MAIN_BRANCH))!.head).toBe(head)

    const done = await mergeBranch(store, { ...input, choices, message: '  서재안 합치기 ' })
    expect(done.status === 'done' && [done.commit.message, done.scene.rooms['room0-1']!.name]).toEqual(['서재안 합치기', '서재'])
  })

  it('삭제 충돌도 고른 뒤 값이 바뀌거나 새로 생기면 기본값으로 커밋하지 않고 다시 묻는다(기준 4)', async () => {
    // 브랜치는 가구 둘을 지웠다. main은 처음에 하나만 고쳤다.
    let t = 0
    const store = createMemoryHistoryStore({ now: () => ++t })
    const c0 = await put(store, MAIN_BRANCH, B)
    const branch = await store.createBranch({ name: '안', from: c0, createdBy: friend, requestId: `b-${++counter}` })
    const pruned = applyChanges(B, [...removeEntity(B, 'placements', 'p0-0-0'), ...removeEntity(B, 'placements', 'p0-1-0')])
    await put(store, branch.id, pruned, { author: friend })
    const renamed = (scene: Scene, id: string, name: string) => applyChanges(scene, updateEntity(scene, 'placements', id, { name }))
    const working = renamed(B, 'p0-0-0', '소파')
    const input = { branchId: MAIN_BRANCH, working, source: { branchId: branch.id }, author: me, editors: [], requestId: 'merge-del' }
    const first = await mergeBranch(store, input)
    if (first.status !== 'choose') throw new Error(first.status)
    expect(first.preview.reconciled.missing.map((c) => c.key)).toEqual(['delete:placements:p0-0-0'])
    const choices = defaultChoices(first.preview.plan)
    const head = (await store.getBranch(MAIN_BRANCH))!.head

    // 고른 뒤 작업본에서 같은 가구를 또 고쳤다.
    const stale = await mergeBranch(store, { ...input, working: renamed(working, 'p0-0-0', '큰 소파'), choices })
    expect(stale.status === 'choose' && stale.preview.reconciled.stale.map((c) => c.key)).toEqual(['delete:placements:p0-0-0'])
    // 고른 뒤 작업본에서 브랜치가 지운 다른 가구를 고쳐 새 삭제 충돌이 생겼다.
    const fresh = await mergeBranch(store, { ...input, working: renamed(working, 'p0-1-0', '의자'), choices })
    expect(fresh.status === 'choose' && fresh.preview.reconciled.missing.map((c) => c.key)).toEqual(['delete:placements:p0-1-0'])
    expect(fresh.status === 'choose' && fresh.preview.outcome).not.toBeNull()
    expect((await store.getBranch(MAIN_BRANCH))!.head).toBe(head)

    const done = await mergeBranch(store, { ...input, choices })
    expect(done.status === 'done' && Object.keys(done.scene.placements).sort()).toEqual(['p0-0-0'])
  })

  it('공통 조상이 없으면 "관계없음"이다', async () => {
    const real = createMemoryHistoryStore()
    const head = await put(real, MAIN_BRANCH, B)
    const lone: Commit = { id: 'lone', parents: [], author: me, coAuthors: [], message: 'x', createdAt: 1, kind: 'commit' }
    // 같은 저장소에서는 만들 수 없는 모양이라(브랜치는 커밋에서 갈라진다) 다른 뿌리의 커밋을 흉내 낸다.
    const store: HistoryStore = {
      ...real,
      getBranch: async (id) => (id === 'other' ? { ...(await real.getBranch(MAIN_BRANCH))!, id: 'other', name: '남', head: 'lone' } : real.getBranch(id)),
      getCommit: async (id) => (id === 'lone' ? lone : real.getCommit(id)),
      readScene: async (id) => (id === 'lone' ? B : real.readScene(id)),
      mergeBases: (a, b) => findMergeBases({ getCommit: (id) => store.getCommit(id) }, a, b),
    }
    expect(await store.mergeBases(head, 'lone')).toEqual([])
    const preview = await previewMerge(store, { branchId: MAIN_BRANCH, working: B, source: { branchId: 'other' } })
    expect(preview.status).toBe('unrelated')
  })

  it('보낼 브랜치나 커밋이 없으면 NOT_FOUND, 받는 쪽에 이미 있는 커밋이면 이미 병합됨', async () => {
    const { store, branch, mainScene } = await diverged()
    const preview = await previewMerge(store, { branchId: MAIN_BRANCH, working: mainScene, source: { branchId: branch.id } })
    expect(preview.status).toBe('ready')
    await expect(previewMerge(store, { branchId: MAIN_BRANCH, working: mainScene, source: { branchId: 'nope' } }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(previewMerge(store, { branchId: MAIN_BRANCH, working: mainScene, source: { branchId: branch.id, commitId: 'nope' } }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' })
    const empty = createMemoryHistoryStore()
    const c = await put(empty, MAIN_BRANCH, B)
    expect((await previewMerge(empty, { branchId: MAIN_BRANCH, working: B, source: { branchId: MAIN_BRANCH, commitId: c } })).status).toBe('merged')
  })

  it('병합 커밋 메시지가 너무 길면 INVALID', () => {
    expect(() => planMergeCommit({
      author: me, editors: [], incoming: [], target: { name: 'main' }, source: { id: 'x', name: '안' }, sourceHead: 'c',
      scene: B, message: '가'.repeat(501),
    })).toThrow(HistoryError)
  })
})
