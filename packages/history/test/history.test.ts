import { addEntity, applyChanges, emptyScene, updateEntity, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import {
  AUTO_COMMIT_MESSAGE, HistoryError, MAIN_BRANCH, authorLabel, branchNameProblem, commitWorkingCopy,
  createMemoryHistoryStore, describeRevertPlan, isInHistory, normalizeCoAuthors, openCommit, planCommit, planRevert,
  readStoredScene, revertBranch, sameScene, type Author, type HistoryStore, type RevertInput,
} from '../src/index.ts'
import { furnishedScene } from '../contract/index.ts'
import type { Commit, CommitPage } from '../src/index.ts'

const me: Author = { userId: 'u-1', name: '지원' }
const friend: Author = { userId: 'u-2', name: '친구' }
const agent: Author = { userId: 'u-1', name: '지원', agent: 'Claude Code' }

const rename = (scene: Scene, name: string): Scene =>
  applyChanges(scene, updateEntity(scene, 'levels', 'level-1', { name }))
const v1 = homeScene
const v2 = rename(homeScene, '이층')
const v3 = rename(homeScene, '삼층')

let n = 0
const req = () => `r${++n}`

async function setup() {
  const store = createMemoryHistoryStore()
  const c1 = await commitWorkingCopy(store, { branchId: MAIN_BRANCH, scene: v1, author: me, editors: [], message: '처음', requestId: req() })
  const c2 = await commitWorkingCopy(store, { branchId: MAIN_BRANCH, scene: v2, author: me, editors: [], message: '둘째', requestId: req() })
  if (c1.status !== 'created' || c2.status !== 'created') throw new Error('준비 실패')
  return { store, first: c1.commit, second: c2.commit }
}

async function messages(store: HistoryStore, branchId = MAIN_BRANCH) {
  const head = (await store.getBranch(branchId))!.head
  return head ? (await store.listCommits(head, 100)).commits.map((c) => c.message) : []
}

describe('장면 비교와 읽기', () => {
  it('필드 순서와 undefined 필드는 비교에 영향을 주지 않는다', () => {
    const shuffled = JSON.parse(JSON.stringify(homeScene, Object.keys(homeScene).reverse())) as Scene
    const reordered = Object.fromEntries(Object.entries(homeScene).reverse()) as Scene
    expect(sameScene(homeScene, reordered)).toBe(true)
    expect(sameScene(homeScene, { ...shuffled, ...homeScene })).toBe(true)
    expect(sameScene(homeScene, { ...homeScene, extra: undefined } as Scene)).toBe(true)
    expect(sameScene(homeScene, v2)).toBe(false)
    expect(sameScene(emptyScene(), { ...emptyScene(), walls: [] as unknown as Scene['walls'] })).toBe(false)
  })

  it('읽은 장면은 얼려 있어 고칠 수 없고, 넘긴 원본은 그대로다', () => {
    const raw = structuredClone(homeScene)
    const reading = readStoredScene(raw)
    expect(reading.status).toBe('ok')
    if (reading.status !== 'ok') return
    expect(() => { (reading.scene.levels['level-1'] as { name: string }).name = 'x' }).toThrow()
    expect(Object.isFrozen(raw)).toBe(false)
  })

  it('이전 스키마는 바꿔 읽고 원본 객체는 고치지 않는다', () => {
    const { furnitureVersions: _, ...rest } = structuredClone(homeScene)
    const old = { ...rest, schemaVersion: 1 }
    const before = structuredClone(old)
    const reading = readStoredScene(old)
    expect(reading).toMatchObject({ status: 'ok', scene: { schemaVersion: 2, furnitureVersions: {} } })
    expect(old).toEqual(before)
  })

  it('더 새로운 버전과 깨진 장면을 구분한다', () => {
    expect(readStoredScene({ ...homeScene, schemaVersion: 3 })).toEqual({ status: 'newer', version: 3 })
    expect(readStoredScene({ schemaVersion: 2 })).toMatchObject({ status: 'broken' })
    expect(readStoredScene(null)).toMatchObject({ status: 'broken' })
  })

  it('openCommit은 없는 커밋을 missing으로 알린다', async () => {
    const { store, first } = await setup()
    expect(await openCommit(store, 'nope')).toEqual({ status: 'missing' })
    const opened = await openCommit(store, first.id)
    expect(opened).toMatchObject({ status: 'ok', commit: { id: first.id } })
    if (opened.status === 'ok') expect(sameScene(opened.scene, v1)).toBe(true)
  })

  it('과거 시점을 연 뒤 브랜치에 새 커밋이 생겨도 열어 둔 장면은 바뀌지 않는다', async () => {
    const { store, first } = await setup()
    const opened = await openCommit(store, first.id)
    if (opened.status !== 'ok') throw new Error('열지 못함')
    const snapshot = structuredClone(opened.scene)
    await commitWorkingCopy(store, { branchId: MAIN_BRANCH, scene: v3, author: friend, editors: [], message: '남의 편집', requestId: req() })
    expect(opened.scene).toEqual(snapshot)
    const again = await openCommit(store, first.id)
    expect(again.status === 'ok' && sameScene(again.scene, v1)).toBe(true)
  })
})

describe('이름, 작성자', () => {
  it('브랜치 이름 검사', () => {
    expect(branchNameProblem('안')).toBeNull()
    expect(branchNameProblem('  ')).not.toBeNull()
    expect(branchNameProblem('main', [{ name: 'main' }])).not.toBeNull()
    expect(branchNameProblem(' 거실 ', [{ name: '거실' }])).not.toBeNull()
    expect(branchNameProblem('가\t나')).not.toBeNull()
  })

  it('공동 작성자는 작성자를 빼고 한 번씩만 남는다. 사람과 그 사람의 에이전트는 따로다', () => {
    expect(normalizeCoAuthors(me, [me, friend, agent, friend, { ...agent }])).toEqual([friend, agent])
  })

  it('탈퇴한 사용자와 에이전트의 표시 이름', () => {
    expect(authorLabel({ userId: 'x', name: null })).toBe('탈퇴한 사용자')
    expect(authorLabel(agent)).toBe('Claude Code (지원)')
  })
})

describe('커밋 계획', () => {
  it('마지막 커밋과 같으면 만들지 않는다', () => {
    expect(planCommit(v1, structuredClone(v1), { author: me, editors: [], message: '같음' })).toBeNull()
    expect(planCommit(null, emptyScene(), { author: me, editors: [], message: '빈 집' })).toBeNull()
  })

  it('읽을 수 없는 마지막 커밋이면 비교하지 않고 만든다', () => {
    expect(planCommit(undefined, emptyScene(), { author: me, editors: [], message: '새로' })).toMatchObject({ kind: 'commit' })
  })

  it('메시지가 비면 INVALID', () => {
    expect(() => planCommit(v1, v2, { author: me, editors: [], message: '  ' })).toThrow(HistoryError)
  })

  it('메시지 앞뒤 공백을 지우고 공동 작성자를 정리한다', () => {
    expect(planCommit(v1, v2, { author: me, editors: [me, friend], message: ' 둘째 ' }))
      .toMatchObject({ message: '둘째', coAuthors: [friend], author: me, kind: 'commit' })
  })
})

describe('되돌리기 계획', () => {
  const base = (over: Partial<RevertInput> = {}): RevertInput => ({
    branch: { id: MAIN_BRANCH, name: 'main', head: 'h' },
    head: v2,
    working: v2,
    target: { commit: { id: 'abcdef123456' }, scene: v1, branch: { id: MAIN_BRANCH, name: 'main' }, onBranch: true },
    author: me,
    editors: [friend],
    ...over,
  })

  it('변경이 없으면 되돌리는 커밋 하나만 만든다', () => {
    const plan = planRevert(base())
    expect(plan).toMatchObject({ type: 'revert', autoCommit: false })
    if (plan.type === 'unchanged') return
    expect(plan.commits).toHaveLength(1)
    expect(plan.commits[0]).toMatchObject({
      kind: 'revert', message: 'abcdef1 시점으로 되돌리기', source: { commitId: 'abcdef123456', branchId: MAIN_BRANCH }, coAuthors: [],
    })
    expect(plan.commits[0]!.scene).toBe(v1)
    expect(plan.scene).toBe(v1)
  })

  it('커밋하지 않은 변경이 있으면 자동 커밋을 먼저 만든다', () => {
    const plan = planRevert(base({ working: v3 }))
    if (plan.type === 'unchanged') throw new Error('계획 없음')
    expect(plan.autoCommit).toBe(true)
    expect(plan.commits.map((c) => c.kind)).toEqual(['auto', 'revert'])
    expect(plan.commits[0]).toMatchObject({ message: AUTO_COMMIT_MESSAGE, scene: v3, coAuthors: [friend] })
  })

  it('작업본이 이미 대상과 같으면 아무것도 하지 않는다', () => {
    expect(planRevert(base({ head: v1, working: structuredClone(v1) }))).toEqual({ type: 'unchanged' })
    // 커밋하지 않은 변경이 마침 대상과 같아도 잃을 것이 없으므로 아무것도 만들지 않는다.
    expect(planRevert(base({ head: v2, working: v1 }))).toEqual({ type: 'unchanged' })
  })

  it('대상이 마지막 커밋과 같아도 작업본이 다르면 자동 커밋 뒤 되돌린다', () => {
    const plan = planRevert(base({ head: v1, working: v3 }))
    expect(plan).toMatchObject({ type: 'revert', autoCommit: true })
  })

  it('다른 브랜치의 커밋이면 통째로 바꾸는 커밋을 만든다', () => {
    const plan = planRevert(base({
      working: v3,
      target: { commit: { id: '1234567890' }, scene: v1, branch: { id: 'b1', name: '거실 안' }, onBranch: false },
    }))
    if (plan.type === 'unchanged') throw new Error('계획 없음')
    expect(plan.type).toBe('replace')
    expect(plan.commits.map((c) => c.kind)).toEqual(['auto', 'replace'])
    expect(plan.commits[1]).toMatchObject({ source: { commitId: '1234567890', branchId: 'b1' }, message: '거실 안의 1234567(으)로 main을(를) 바꾸기' })
    expect(describeRevertPlan(plan, 'main').join(' ')).toContain('통째로')
  })

  it('커밋이 없는 브랜치에서는 빈 장면과 비교한다', () => {
    expect(planRevert(base({ head: null, working: emptyScene() }))).toMatchObject({ autoCommit: false })
    expect(planRevert(base({ head: null, working: v3 }))).toMatchObject({ autoCommit: true })
  })

  it('마지막 커밋을 읽을 수 없으면 자동 커밋을 남긴다', () => {
    expect(planRevert(base({ head: undefined, working: v2 }))).toMatchObject({ autoCommit: true })
  })

  it('준 메시지를 쓰고, 너무 길면 INVALID', () => {
    const plan = planRevert(base({ message: ' 거실 되살리기 ' }))
    expect(plan.type !== 'unchanged' && plan.commits.at(-1)!.message).toBe('거실 되살리기')
    expect(() => planRevert(base({ message: 'x'.repeat(501) }))).toThrow(HistoryError)
  })

  it('설명', () => {
    expect(describeRevertPlan({ type: 'unchanged' }, 'main')).toHaveLength(1)
    const plan = planRevert(base({ working: v3 }))
    expect(describeRevertPlan(plan, 'main')[0]).toContain('자동 커밋')
  })
})

describe('저장소 위의 동작', () => {
  it('작업본 커밋: 바뀐 것이 없으면 만들지 않고, 다시 보내도 하나만 생긴다', async () => {
    const { store, second } = await setup()
    expect(await commitWorkingCopy(store, { branchId: MAIN_BRANCH, scene: v2, author: me, editors: [], message: '같음', requestId: req() }))
      .toMatchObject({ status: 'unchanged' })
    const id = req()
    const input = { branchId: MAIN_BRANCH, scene: v3, author: me, editors: [friend, me], message: '셋째', requestId: id }
    const first = await commitWorkingCopy(store, input)
    const again = await commitWorkingCopy(store, input)
    expect(first).toMatchObject({ status: 'created', commit: { parents: [second.id], coAuthors: [friend] } })
    expect(again).toEqual(first)
    expect(await messages(store)).toEqual(['셋째', '둘째', '처음'])
  })

  it('작업본 커밋: 그사이 다른 커밋이 생기면 CONFLICT', async () => {
    const { store } = await setup()
    const slow = { getBranch: store.getBranch, readScene: store.readScene }
    let release!: () => void
    const gate = new Promise<void>((done) => { release = done })
    // 마지막 커밋을 읽은 뒤 다른 사람이 커밋하는 순간을 만든다.
    const racing: HistoryStore = { ...store, readScene: async (id) => { const s = await slow.readScene(id); await gate; return s } }
    const pending = commitWorkingCopy(racing, { branchId: MAIN_BRANCH, scene: v3, author: me, editors: [], message: '늦음', requestId: req() })
    await commitWorkingCopy(store, { branchId: MAIN_BRANCH, scene: v1, author: friend, editors: [], message: '먼저', requestId: req() })
    release()
    await expect(pending).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await messages(store)).toEqual(['먼저', '둘째', '처음'])
  })

  it('없는 브랜치를 커밋하면 NOT_FOUND', async () => {
    const store = createMemoryHistoryStore()
    await expect(commitWorkingCopy(store, { branchId: 'x', scene: v1, author: me, editors: [], message: 'm', requestId: req() }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('되돌리기: 자동 커밋과 되돌리는 커밋이 한 번에 붙고 새 작업본을 돌려준다', async () => {
    const { store, first, second } = await setup()
    const result = await revertBranch(store, {
      branchId: MAIN_BRANCH, working: v3, target: { commitId: first.id, branchId: MAIN_BRANCH }, author: me, editors: [friend], requestId: req(),
    })
    if (result.status !== 'done') throw new Error('되돌리지 않음')
    expect(result.type).toBe('revert')
    expect(result.commits.map((c) => c.kind)).toEqual(['auto', 'revert'])
    expect(result.commits[0]!.parents).toEqual([second.id])
    expect(sameScene(result.scene, v1)).toBe(true)
    expect(await messages(store)).toEqual([`${first.id.slice(0, 7)} 시점으로 되돌리기`, AUTO_COMMIT_MESSAGE, '둘째', '처음'])
    const auto = await openCommit(store, result.commits[0]!.id)
    expect(auto.status === 'ok' && sameScene(auto.scene, v3)).toBe(true)
  })

  it('되돌리기: 같은 requestId로 다시 부르면 처음 결과를 돌려준다', async () => {
    const { store, first } = await setup()
    const input = { branchId: MAIN_BRANCH, working: v2, target: { commitId: first.id, branchId: MAIN_BRANCH }, author: me, editors: [], requestId: req() }
    const a = await revertBranch(store, input)
    const b = await revertBranch(store, input)
    expect(b).toEqual(a)
    expect(await messages(store)).toHaveLength(3)
  })

  it('되돌리기: 작업본이 이미 그 시점이면 아무것도 만들지 않는다', async () => {
    const { store, second } = await setup()
    expect(await revertBranch(store, {
      branchId: MAIN_BRANCH, working: v2, target: { commitId: second.id, branchId: MAIN_BRANCH }, author: me, editors: [], requestId: req(),
    })).toMatchObject({ status: 'unchanged' })
    expect(await messages(store)).toHaveLength(2)
  })

  it('다른 브랜치의 커밋으로 main을 통째로 바꾼다. 이전 main은 커밋으로 남는다', async () => {
    const { store, first, second } = await setup()
    const branch = await store.createBranch({ name: '거실 안', from: first.id, createdBy: friend, requestId: req() })
    const plan = await commitWorkingCopy(store, { branchId: branch.id, scene: v3, author: friend, editors: [], message: '거실 바꿈', requestId: req() })
    if (plan.status !== 'created') throw new Error('커밋 실패')
    const result = await revertBranch(store, {
      branchId: MAIN_BRANCH, working: v2, target: { commitId: plan.commit.id, branchId: branch.id }, author: me, editors: [], requestId: req(),
    })
    if (result.status !== 'done') throw new Error('바꾸지 않음')
    expect(result.type).toBe('replace')
    expect(result.commits).toHaveLength(1)
    expect(result.commits[0]).toMatchObject({ kind: 'replace', parents: [second.id], source: { commitId: plan.commit.id, branchId: branch.id } })
    expect(result.commits[0]!.message).toContain('거실 안')
    expect(sameScene(result.scene, v3)).toBe(true)
    // 거실 안 브랜치는 그대로다.
    expect(await messages(store, branch.id)).toEqual(['거실 바꿈', '처음'])
  })

  it('브랜치를 갈라 온 커밋(갈래 전 커밋)은 다른 브랜치 목록에서 골라도 되돌리기다', async () => {
    const { store, first } = await setup()
    const branch = await store.createBranch({ name: '안', from: first.id, createdBy: me, requestId: req() })
    expect(await isInHistory(store, first.id, (await store.getBranch(MAIN_BRANCH))!.head)).toBe(true)
    const result = await revertBranch(store, {
      branchId: MAIN_BRANCH, working: v2, target: { commitId: first.id, branchId: branch.id }, author: me, editors: [], requestId: req(),
    })
    expect(result).toMatchObject({ status: 'done', type: 'revert' })
  })

  it('지워진 브랜치의 커밋으로도 바꿀 수 있다', async () => {
    const { store, first } = await setup()
    const branch = await store.createBranch({ name: '안', from: first.id, createdBy: me, requestId: req() })
    const c = await commitWorkingCopy(store, { branchId: branch.id, scene: v3, author: me, editors: [], message: '안 편집', requestId: req() })
    await store.deleteBranch(branch.id)
    if (c.status !== 'created') throw new Error('커밋 실패')
    const result = await revertBranch(store, {
      branchId: MAIN_BRANCH, working: v2, target: { commitId: c.commit.id, branchId: branch.id }, author: me, editors: [], requestId: req(),
    })
    expect(result).toMatchObject({ status: 'done', type: 'replace' })
  })

  it('되돌리기 중 그사이 커밋이 생기면 CONFLICT이고 자동 커밋도 남지 않는다', async () => {
    const { store, first } = await setup()
    let release!: () => void
    const gate = new Promise<void>((done) => { release = done })
    const racing: HistoryStore = { ...store, getCommit: async (id) => { const c = await store.getCommit(id); await gate; return c } }
    const pending = revertBranch(racing, {
      branchId: MAIN_BRANCH, working: v3, target: { commitId: first.id, branchId: MAIN_BRANCH }, author: me, editors: [], requestId: req(),
    })
    await commitWorkingCopy(store, { branchId: MAIN_BRANCH, scene: v1, author: friend, editors: [], message: '먼저', requestId: req() })
    release()
    await expect(pending).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await messages(store)).toEqual(['먼저', '둘째', '처음'])
  })

  it('더 새로운 버전의 커밋으로는 되돌리지 않는다', async () => {
    const store = createMemoryHistoryStore()
    const result = await store.append({ branchId: MAIN_BRANCH, expectedHead: null, requestId: req(),
      commits: [{ author: me, coAuthors: [], message: '미래', kind: 'commit', scene: { ...v1, schemaVersion: 3 } as unknown as Scene }] })
    await expect(revertBranch(store, {
      branchId: MAIN_BRANCH, working: v2, target: { commitId: result.commits[0]!.id, branchId: MAIN_BRANCH }, author: me, editors: [], requestId: req(),
    })).rejects.toMatchObject({ code: 'INVALID' })
    expect(await openCommit(store, result.commits[0]!.id)).toMatchObject({ status: 'newer', version: 3 })
    // 마지막 커밋을 읽을 수 없어도 작업본 커밋은 된다.
    expect(await commitWorkingCopy(store, { branchId: MAIN_BRANCH, scene: v1, author: me, editors: [], message: '지금', requestId: req() }))
      .toMatchObject({ status: 'created' })
  })

  it('없는 커밋으로 되돌리면 NOT_FOUND', async () => {
    const { store } = await setup()
    await expect(revertBranch(store, {
      branchId: MAIN_BRANCH, working: v2, target: { commitId: 'nope', branchId: MAIN_BRANCH }, author: me, editors: [], requestId: req(),
    })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('빈 장면에 요소를 더한 작업본의 첫 커밋', async () => {
    const store = createMemoryHistoryStore()
    const scene = applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', { name: '1층', elevation: 0, ceilingHeight: 2300 }))
    expect(await commitWorkingCopy(store, { branchId: MAIN_BRANCH, scene, author: me, editors: [], message: '첫', requestId: req() }))
      .toMatchObject({ status: 'created', commit: { parents: [] } })
  })

  it('가구 사본이 든 커밋으로 되돌리면 사본과 배치가 그대로 돌아오고, 다시 되돌려도 남는다', async () => {
    const store = createMemoryHistoryStore()
    const furnished = furnishedScene()
    const a = await commitWorkingCopy(store, { branchId: MAIN_BRANCH, scene: furnished, author: me, editors: [], message: '가구', requestId: req() })
    const b = await commitWorkingCopy(store, { branchId: MAIN_BRANCH, scene: v1, author: me, editors: [], message: '비움', requestId: req() })
    if (a.status !== 'created' || b.status !== 'created') throw new Error('준비 실패')
    const back = await revertBranch(store, { branchId: MAIN_BRANCH, working: v1, target: { commitId: a.commit.id, branchId: MAIN_BRANCH }, author: me, editors: [], requestId: req() })
    if (back.status !== 'done') throw new Error('되돌리지 않음')
    expect(back.scene).toEqual(furnished)
    const again = await revertBranch(store, { branchId: MAIN_BRANCH, working: back.scene, target: { commitId: b.commit.id, branchId: MAIN_BRANCH }, author: me, editors: [], requestId: req() })
    if (again.status !== 'done') throw new Error('되돌리지 않음')
    const opened = await openCommit(store, back.commits[0]!.id)
    expect(opened.status === 'ok' && opened.scene).toEqual(furnished)
  })

  it('조상 확인은 커밋마다가 아니라 쪽 단위로 읽는다', async () => {
    const store = createMemoryHistoryStore()
    let head: string | null = null
    for (let i = 0; i < 450; i++) {
      head = (await store.append({ branchId: MAIN_BRANCH, expectedHead: head, requestId: req(),
        commits: [{ author: me, coAuthors: [], message: `c${i}`, kind: 'commit', scene: v1 }] })).branch.head
    }
    const oldest = (await store.listCommits(head!, 1)).commits[0]!
    let calls = 0
    const counting = { listCommits: (from: string, limit: number) => { calls++; return store.listCommits(from, limit) } }
    let first = oldest.id
    for (let next: string | null = head; next;) { const page = await store.listCommits(next, 200); next = page.next; first = page.commits.at(-1)!.id }
    expect(await isInHistory(counting, first, head)).toBe(true)
    expect(calls).toBe(3)
    calls = 0
    expect(await isInHistory(counting, 'nope', head)).toBe(false)
    expect(calls).toBe(3)
  })

  it('조상 확인은 병합 커밋의 다른 부모도 걷는다', async () => {
    const c = (id: string, parents: string[]): Commit => ({ id, parents, author: me, coAuthors: [], message: id, createdAt: 0, kind: 'commit' })
    const graph: Record<string, Commit> = {
      m: c('m', ['a', 'x']), a: c('a', ['root']), x: c('x', ['y']), y: c('y', ['root']), root: c('root', []),
    }
    const fake = {
      async listCommits(from: string, limit: number): Promise<CommitPage> {
        const commits: Commit[] = []
        let id: string | undefined = from
        while (id && graph[id] && commits.length < limit) { commits.push(graph[id]!); id = graph[id]!.parents[0] }
        return { commits, next: id ?? null }
      },
    }
    expect(await isInHistory(fake, 'y', 'm')).toBe(true)
    expect(await isInHistory(fake, 'root', 'x')).toBe(true)
    expect(await isInHistory(fake, 'a', 'x')).toBe(false)
  })
})
