import {
  addEntity, applyChanges, boxVersion, emptyScene, furnitureVersionId, placeFurniture, type FurnitureVersion, type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import {
  HISTORY_LIMITS, HistoryError, MAIN_BRANCH, openCommit, type Author, type HistoryErrorCode, type HistoryStore,
  type NewCommit,
} from '../src/core.ts'

/**
 * 가구 사본(부품, 반복, 원기둥, 대표 사진, 옵션, 추정 표시, 색), 사본을 가리키는 배치, 빈 공간, 공간 사진이 든 장면.
 * 저장소가 JSON으로 저장하며 중첩·선택 필드를 잃거나 바꾸지 않는지 보는 데 쓴다.
 */
export function furnishedScene(): Scene {
  const content: Omit<FurnitureVersion, 'id'> = {
    furnitureId: 'f-shelf', name: '책장 (월넛, 5칸)', category: 'bookshelf',
    options: [{ name: '색상', value: '월넛' }, { name: '칸', value: '5' }],
    size: { width: 800, depth: 300, height: 1800 },
    estimated: { width: false, depth: true, height: false },
    color: '#7a5230',
    parts: [
      { type: 'box', name: '옆판', x: [{ ratio: 0, mm: 0 }, { ratio: 0, mm: 18 }], y: [{ ratio: 0, mm: 0 }, { ratio: 1, mm: 0 }], z: [{ ratio: 0, mm: 0 }, { ratio: 1, mm: 0 }] },
      { type: 'cylinder', color: '#222222', x: [{ ratio: 0.5, mm: -20 }, { ratio: 0.5, mm: 20 }], y: [{ ratio: 0.5, mm: -20 }, { ratio: 0.5, mm: 20 }], z: [{ ratio: 0, mm: 0 }, { ratio: 0, mm: 40 }] },
      { type: 'repeat', axis: 'x', count: 5, parts: [
        { type: 'box', x: [{ ratio: 0, mm: 0 }, { ratio: 1, mm: 0 }], y: [{ ratio: 0, mm: 0 }, { ratio: 1, mm: 0 }], z: [{ ratio: 0.2, mm: 0 }, { ratio: 0.2, mm: 18 }] },
      ] },
    ],
    image: { imageId: 'img-shelf', width: 1200, height: 900 },
    mount: 'floor', rug: false,
  }
  const shelf: FurnitureVersion = { id: furnitureVersionId(content), ...content }
  let scene = homeScene
  const apply = (changes: Parameters<typeof applyChanges>[1]) => { scene = applyChanges(scene, changes) }
  apply(placeFurniture(scene, shelf, { id: 'p-shelf', levelId: 'level-1', position: { x: 1000, y: 1000, elevation: 0 }, rotation: 90 }))
  apply(placeFurniture(scene, shelf.id, { id: 'p-shelf-2', levelId: 'level-1', position: { x: 2000, y: 1000, elevation: 0 }, rotation: 0, name: '두 번째 책장' }))
  apply(placeFurniture(scene, boxVersion({ width: 900, depth: 600, height: 450 }, '소파 자리'), { id: 'p-box', levelId: 'level-1', position: { x: 1500, y: 2000, elevation: 0 }, rotation: 0 }))
  apply(addEntity(scene, 'placements', { id: 'p-void', levelId: 'level-1', name: '비울 곳', position: { x: 500, y: 500, elevation: 0 }, rotation: 0, size: { width: 600, depth: 600, height: 10 }, item: { type: 'void' } }))
  apply(addEntity(scene, 'photos', { id: 'ph-1', roomId: 'room-living', imageId: 'img-room', width: 4032, height: 3024 }))
  return scene
}

/**
 * HistoryStore 구현이 지켜야 할 공용 시험. 로컬 구현과 서버 구현(M3-10)이 같은 시험을 통과해야 한다.
 *
 * ```ts
 * historyStoreContract('서버 이력 저장소', async () => createServerHistoryStore(await freshDatabase()))
 * ```
 * makeStore는 부를 때마다 비어 있는 새 저장소(main 하나, 커밋 없음)를 돌려줘야 한다. options.now가 있으면 커밋 시각을
 * 그 시계로 정해야 한다(시각 순서를 보는 시험이 쓴다).
 */
export function historyStoreContract(
  name: string, makeStore: (options?: { now?: () => number }) => HistoryStore | Promise<HistoryStore>,
) {
  const me: Author = { userId: 'u-1', name: '지원' }
  const friend: Author = { userId: 'u-2', name: '친구' }
  const agent: Author = { userId: 'u-1', name: '지원', agent: 'Claude Code' }

  let counter = 0
  const request = () => `req-${++counter}-${Math.random().toString(36).slice(2)}`
  const commit = (message: string, scene: Scene = homeScene, extra: Partial<NewCommit> = {}): NewCommit =>
    ({ author: me, coAuthors: [], message, kind: 'commit', scene, ...extra })
  const sceneNamed = (levelName: string): Scene =>
    applyChanges(emptyScene(), addEntity(emptyScene(), 'levels', { name: levelName, elevation: 0, ceilingHeight: 2300 }))

  async function rejects(promise: Promise<unknown>, code: HistoryErrorCode) {
    const error = await promise.then(() => null, (reason: unknown) => reason)
    expect(error, `${code}로 거절해야 한다`).toBeInstanceOf(HistoryError)
    expect((error as HistoryError).code).toBe(code)
  }

  async function seed(store: HistoryStore, count: number, branchId = MAIN_BRANCH) {
    let head = (await store.getBranch(branchId))!.head
    const ids: string[] = []
    for (let i = 0; i < count; i++) {
      const result = await store.append({ branchId, expectedHead: head, commits: [commit(`커밋 ${i}`, sceneNamed(`층 ${i}`))], requestId: request() })
      head = result.branch.head
      ids.push(result.commits[0]!.id)
    }
    return ids
  }

  describe(`${name}: HistoryStore 공용 시험`, () => {
    it('새 저장소에는 커밋 없는 main 하나만 있다', async () => {
      const store = await makeStore()
      const branches = await store.listBranches()
      expect(branches).toHaveLength(1)
      expect(branches[0]).toMatchObject({ id: MAIN_BRANCH, name: MAIN_BRANCH, head: null, base: null })
    })

    it('첫 커밋은 부모가 없고 브랜치의 마지막 커밋이 된다', async () => {
      const store = await makeStore()
      const result = await store.append({ branchId: MAIN_BRANCH, expectedHead: null, commits: [commit('처음')], requestId: request() })
      const [first] = result.commits
      expect(first).toMatchObject({ parents: [], message: '처음', kind: 'commit', author: me, coAuthors: [] })
      expect(typeof first!.createdAt).toBe('number')
      expect(result.branch.head).toBe(first!.id)
      expect((await store.getBranch(MAIN_BRANCH))!.head).toBe(first!.id)
      expect(await store.getCommit(first!.id)).toEqual(first)
    })

    it('여러 커밋을 넘기면 순서대로 이어 붙는다', async () => {
      const store = await makeStore()
      const [base] = await seed(store, 1)
      const result = await store.append({
        branchId: MAIN_BRANCH, expectedHead: base!, requestId: request(),
        commits: [commit('자동', sceneNamed('가'), { kind: 'auto', coAuthors: [friend, agent] }),
          commit('되돌리기', sceneNamed('나'), { kind: 'revert', source: { commitId: base!, branchId: MAIN_BRANCH } })],
      })
      const [auto, revert] = result.commits
      expect(auto).toMatchObject({ parents: [base], kind: 'auto', coAuthors: [friend, agent] })
      expect(revert).toMatchObject({ parents: [auto!.id], kind: 'revert', source: { commitId: base, branchId: MAIN_BRANCH } })
      expect(result.branch.head).toBe(revert!.id)
    })

    it('그사이 마지막 커밋이 바뀌었으면 CONFLICT로 거절하고 아무것도 남기지 않는다', async () => {
      const store = await makeStore()
      const [first, second] = await seed(store, 2)
      await rejects(store.append({ branchId: MAIN_BRANCH, expectedHead: first!, commits: [commit('늦음')], requestId: request() }), 'CONFLICT')
      await rejects(store.append({ branchId: MAIN_BRANCH, expectedHead: null, commits: [commit('늦음')], requestId: request() }), 'CONFLICT')
      expect((await store.getBranch(MAIN_BRANCH))!.head).toBe(second)
      expect((await store.listCommits(second!, 10)).commits.map((c) => c.message)).toEqual(['커밋 1', '커밋 0'])
    })

    it('동시에 같은 마지막 커밋에 붙이면 하나만 성공한다', async () => {
      const store = await makeStore()
      const [head] = await seed(store, 1)
      const results = await Promise.allSettled([1, 2, 3].map((i) =>
        store.append({ branchId: MAIN_BRANCH, expectedHead: head!, commits: [commit(`동시 ${i}`)], requestId: request() })))
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      for (const r of results) if (r.status === 'rejected') expect((r.reason as HistoryError).code).toBe('CONFLICT')
      expect((await store.listCommits((await store.getBranch(MAIN_BRANCH))!.head!, 10)).commits).toHaveLength(2)
    })

    it('목록의 뒤쪽 커밋이 잘못되면 앞의 것도 남지 않는다', async () => {
      const store = await makeStore()
      const [head] = await seed(store, 1)
      await rejects(store.append({ branchId: MAIN_BRANCH, expectedHead: head!, requestId: request(),
        commits: [commit('맞음'), commit('  ')] }), 'INVALID')
      await rejects(store.append({ branchId: MAIN_BRANCH, expectedHead: head!, requestId: request(),
        commits: [commit('맞음'), commit('x'.repeat(HISTORY_LIMITS.message + 1))] }), 'INVALID')
      await rejects(store.append({ branchId: MAIN_BRANCH, expectedHead: head!, requestId: request(),
        commits: [commit('맞음'), commit('없는 곳에서', homeScene, { kind: 'revert', source: { commitId: 'nope', branchId: MAIN_BRANCH } })] }), 'INVALID')
      await rejects(store.append({ branchId: MAIN_BRANCH, expectedHead: head!, requestId: request(), commits: [] }), 'INVALID')
      expect((await store.getBranch(MAIN_BRANCH))!.head).toBe(head)
      expect((await store.listCommits(head!, 10)).commits).toHaveLength(1)
    })

    it('없는 브랜치에 붙이면 NOT_FOUND', async () => {
      const store = await makeStore()
      await rejects(store.append({ branchId: 'nope', expectedHead: null, commits: [commit('x')], requestId: request() }), 'NOT_FOUND')
    })

    it('같은 requestId로 다시 보내면 처음 결과를 돌려주고 커밋은 하나다', async () => {
      const store = await makeStore()
      const id = request()
      const first = await store.append({ branchId: MAIN_BRANCH, expectedHead: null, commits: [commit('한 번')], requestId: id })
      // 응답을 잃은 클라이언트는 같은 내용을 그대로 다시 보낸다. expectedHead가 이제 맞지 않아도 처음 결과가 와야 한다.
      const again = await store.append({ branchId: MAIN_BRANCH, expectedHead: null, commits: [commit('한 번')], requestId: id })
      expect(again).toEqual(first)
      expect(await store.recall(id)).toEqual(first)
      expect(await store.recall(request())).toBeUndefined()
      expect((await store.listCommits(first.branch.head!, 10)).commits).toHaveLength(1)
    })

    it('브랜치 만들기에 쓴 requestId를 append에 다시 쓰면 INVALID', async () => {
      const store = await makeStore()
      const [head] = await seed(store, 1)
      const id = request()
      await store.createBranch({ name: '안', from: head!, createdBy: me, requestId: id })
      await rejects(store.append({ branchId: MAIN_BRANCH, expectedHead: head!, commits: [commit('x')], requestId: id }), 'INVALID')
      expect(await store.recall(id)).toBeUndefined()
    })

    it('가구 사본, 배치, 사진이 든 장면을 필드 하나 잃지 않고 돌려준다', async () => {
      const store = await makeStore()
      const scene = furnishedScene()
      expect(Object.keys(scene.furnitureVersions)).toHaveLength(2)
      const result = await store.append({ branchId: MAIN_BRANCH, expectedHead: null, commits: [commit('가구', scene)], requestId: request() })
      const id = result.commits[0]!.id
      expect(await store.readScene(id)).toEqual(scene)
      const opened = await openCommit(store, id)
      expect(opened.status === 'ok' && opened.scene).toEqual(scene)
    })

    it('가구 배치가 있는 이전 스키마의 커밋은 배치를 남기고 사본은 빈 채로 열린다', async () => {
      const store = await makeStore()
      const { furnitureVersions: _, ...rest } = furnishedScene()
      const old = { ...structuredClone(rest), schemaVersion: 1 }
      const result = await store.append({ branchId: MAIN_BRANCH, expectedHead: null, requestId: request(),
        commits: [commit('옛 가구', old as unknown as Scene)] })
      const opened = await openCommit(store, result.commits[0]!.id)
      expect(opened.status).toBe('ok')
      if (opened.status !== 'ok') return
      expect(Object.keys(opened.scene.placements).sort()).toEqual(['p-box', 'p-shelf', 'p-shelf-2', 'p-void'])
      expect(opened.scene.furnitureVersions).toEqual({})
      expect(await store.readScene(result.commits[0]!.id)).toEqual(old)
    })

    it('장면을 받은 그대로 돌려주고, 주고받은 값을 고쳐도 저장된 것은 바뀌지 않는다', async () => {
      const store = await makeStore()
      const scene = structuredClone(furnishedScene())
      const result = await store.append({ branchId: MAIN_BRANCH, expectedHead: null, commits: [commit('원본', scene)], requestId: request() })
      const id = result.commits[0]!.id
      ;(scene.levels as Record<string, unknown>)['level-1'] = null
      const read = await store.readScene(id) as Scene
      expect(read).toEqual(furnishedScene())
      ;(read as { walls: unknown }).walls = {}
      ;(Object.values(read.furnitureVersions)[0]!.parts![0] as { name?: string }).name = '고침'
      expect(await store.readScene(id)).toEqual(furnishedScene())
      const got = (await store.getCommit(id))!
      got.message = '고침'
      got.parents.push('x')
      expect((await store.getCommit(id))!.message).toBe('원본')
      expect((await store.getCommit(id))!.parents).toEqual([])
      result.commits[0]!.message = '고침'
      expect((await store.getCommit(id))!.message).toBe('원본')
    })

    it('없는 커밋은 getCommit이 undefined, readScene이 NOT_FOUND', async () => {
      const store = await makeStore()
      expect(await store.getCommit('nope')).toBeUndefined()
      await rejects(store.readScene('nope'), 'NOT_FOUND')
    })

    it('이전 스키마의 커밋을 열 수 있고 저장된 원본은 바뀌지 않는다', async () => {
      const store = await makeStore()
      const { furnitureVersions: _, ...rest } = homeScene
      const old = { ...structuredClone(rest), schemaVersion: 1 }
      const result = await store.append({ branchId: MAIN_BRANCH, expectedHead: null, requestId: request(),
        commits: [commit('옛 버전', old as unknown as Scene)] })
      const id = result.commits[0]!.id
      const opened = await openCommit(store, id)
      expect(opened.status).toBe('ok')
      if (opened.status !== 'ok') return
      expect(opened.scene.schemaVersion).toBe(2)
      expect(opened.scene.furnitureVersions).toEqual({})
      expect(await store.readScene(id)).toEqual(old)
    })

    it('커밋 목록을 최신 순으로 나눠 불러온다', async () => {
      const store = await makeStore()
      const ids = await seed(store, 250)
      const head = (await store.getBranch(MAIN_BRANCH))!.head!
      const seen: string[] = []
      let next: string | null = head
      let pages = 0
      while (next) {
        const page = await store.listCommits(next, 100)
        expect(page.commits.length).toBeLessThanOrEqual(100)
        seen.push(...page.commits.map((c) => c.id))
        next = page.next
        pages++
      }
      expect(pages).toBe(3)
      expect(seen).toEqual([...ids].reverse())
      expect((await store.listCommits(head, 10_000)).commits).toHaveLength(HISTORY_LIMITS.page)
      expect((await store.listCommits(head, 0)).commits).toHaveLength(1)
      expect(await store.listCommits('nope', 10)).toEqual({ commits: [], next: null })
      const last = await store.listCommits(ids[0]!, 10)
      expect(last).toEqual({ commits: [await store.getCommit(ids[0]!)], next: null })
    })

    it('커밋에서 브랜치를 만들면 그 커밋에서 시작하고, 한 브랜치의 커밋이 다른 브랜치에 나타나지 않는다', async () => {
      const store = await makeStore()
      const [first, second] = await seed(store, 2)
      const branch = await store.createBranch({ name: '  거실 안 ', from: first!, createdBy: friend, requestId: request() })
      expect(branch).toMatchObject({ name: '거실 안', head: first, base: first, createdBy: friend })
      expect(branch.id).not.toBe(MAIN_BRANCH)
      expect(await store.getBranch(branch.id)).toEqual(branch)
      const ids = await seed(store, 1, branch.id)
      const onBranch = (await store.listCommits((await store.getBranch(branch.id))!.head!, 10)).commits.map((c) => c.id)
      expect(onBranch).toEqual([ids[0], first])
      expect((await store.getBranch(MAIN_BRANCH))!.head).toBe(second)
      expect((await store.listBranches()).map((b) => b.name).sort()).toEqual(['main', '거실 안'].sort())
    })

    it('브랜치 이름이 비었거나 길거나 겹치면 거절한다', async () => {
      const store = await makeStore()
      const [head] = await seed(store, 1)
      await store.createBranch({ name: '안', from: head!, createdBy: me, requestId: request() })
      await rejects(store.createBranch({ name: ' ', from: head!, createdBy: me, requestId: request() }), 'INVALID')
      await rejects(store.createBranch({ name: '가'.repeat(HISTORY_LIMITS.branchName + 1), from: head!, createdBy: me, requestId: request() }), 'INVALID')
      await rejects(store.createBranch({ name: '줄\n바꿈', from: head!, createdBy: me, requestId: request() }), 'INVALID')
      await rejects(store.createBranch({ name: '안 ', from: head!, createdBy: me, requestId: request() }), 'DUPLICATE')
      await rejects(store.createBranch({ name: 'MAIN', from: head!, createdBy: me, requestId: request() }), 'DUPLICATE')
      await rejects(store.createBranch({ name: '새 안', from: 'nope', createdBy: me, requestId: request() }), 'NOT_FOUND')
      expect(await store.listBranches()).toHaveLength(2)
    })

    it('같은 requestId로 브랜치를 다시 만들면 처음 브랜치를 돌려준다', async () => {
      const store = await makeStore()
      const [head] = await seed(store, 1)
      const id = request()
      const first = await store.createBranch({ name: '안', from: head!, createdBy: me, requestId: id })
      const again = await store.createBranch({ name: '안', from: head!, createdBy: me, requestId: id })
      expect(again).toEqual(first)
      expect(await store.listBranches()).toHaveLength(2)
    })

    /** main에서 갈라진 브랜치 하나와 양쪽 커밋. c0 ─ m1(main), c0 ─ b1(브랜치) */
    async function diverged(store: HistoryStore) {
      const [c0] = await seed(store, 1)
      const branch = await store.createBranch({ name: '안', from: c0!, createdBy: me, requestId: request() })
      const [m1] = await seed(store, 1)
      const [b1] = await seed(store, 1, branch.id)
      return { c0: c0!, m1: m1!, b1: b1!, branch }
    }
    const mergeCommit = (mergeParent: string, message = '병합'): NewCommit =>
      commit(message, sceneNamed('병합'), { kind: 'merge', mergeParent, coAuthors: [friend] })

    it('병합 커밋은 부모가 둘이고, 목록은 첫 부모를 따라간다', async () => {
      const store = await makeStore()
      const { c0, m1, b1, branch } = await diverged(store)
      const id = request()
      const result = await store.append({
        branchId: MAIN_BRANCH, expectedHead: m1, requestId: id,
        commits: [commit('병합 전 자동', sceneNamed('자동'), { kind: 'auto' }), mergeCommit(b1)],
      })
      const [auto, merged] = result.commits
      expect(merged).toMatchObject({ parents: [auto!.id, b1], kind: 'merge', coAuthors: [friend] })
      expect(await store.getCommit(merged!.id)).toEqual(merged)
      expect((await store.listCommits(merged!.id, 10)).commits.map((c) => c.id)).toEqual([merged!.id, auto!.id, m1, c0])
      expect(await store.recall(id)).toEqual(result)
      expect((await store.getBranch(branch.id))!.head).toBe(b1)
    })

    it('병합 커밋의 형식이 맞지 않으면 INVALID로 거절하고 아무것도 남기지 않는다', async () => {
      const store = await makeStore()
      const { m1, b1 } = await diverged(store)
      const bad: NewCommit[][] = [
        [commit('병합 아님', homeScene, { kind: 'merge' })],
        [commit('보통 커밋', homeScene, { mergeParent: b1 })],
        [mergeCommit('nope')],
        [mergeCommit(m1)],
        [commit('맞음'), mergeCommit('nope')],
      ]
      for (const commits of bad) {
        await rejects(store.append({ branchId: MAIN_BRANCH, expectedHead: m1, requestId: request(), commits }), 'INVALID')
      }
      expect((await store.getBranch(MAIN_BRANCH))!.head).toBe(m1)
      const empty = await makeStore()
      const [other] = await seed(empty, 1)
      await rejects(empty.append({ branchId: MAIN_BRANCH, expectedHead: other!, requestId: request(), commits: [mergeCommit(other!)] }), 'INVALID')
    })

    it('가장 가까운 공통 조상: 일직선, 갈라짐, 병합 뒤, 같은 커밋', async () => {
      const store = await makeStore()
      const { c0, m1, b1, branch } = await diverged(store)
      expect(await store.mergeBases(m1, b1)).toEqual([c0])
      expect(await store.mergeBases(b1, m1)).toEqual([c0])
      expect(await store.mergeBases(c0, m1)).toEqual([c0])
      expect(await store.mergeBases(m1, m1)).toEqual([m1])
      // 브랜치를 main에 병합하면, 그 뒤 브랜치와의 공통 조상은 병합한 브랜치 커밋이다(두 번째 부모를 따라간다).
      const merged = (await store.append({ branchId: MAIN_BRANCH, expectedHead: m1, requestId: request(), commits: [mergeCommit(b1)] })).commits[0]!
      const [b2] = await seed(store, 1, branch.id)
      expect(await store.mergeBases(merged.id, b2!)).toEqual([b1])
      expect(await store.mergeBases(merged.id, b1)).toEqual([b1])
      await rejects(store.mergeBases('nope', b1), 'NOT_FOUND')
      await rejects(store.mergeBases(b1, 'nope'), 'NOT_FOUND')
    })

    it('엇갈린 병합에서는 공통 조상 후보를 모두 최근 순으로 돌려준다', async () => {
      const store = await makeStore()
      const { m1, b1, branch } = await diverged(store)
      // 두 브랜치가 서로를 병합한다. 그 뒤 두 머리의 가장 가까운 공통 조상은 m1과 b1 둘이다.
      const ma = (await store.append({ branchId: MAIN_BRANCH, expectedHead: m1, requestId: request(), commits: [mergeCommit(b1)] })).commits[0]!
      const mb = (await store.append({ branchId: branch.id, expectedHead: b1, requestId: request(), commits: [mergeCommit(m1)] })).commits[0]!
      const [m2] = await seed(store, 1)
      const [b2] = await seed(store, 1, branch.id)
      expect(ma.parents).toEqual([m1, b1])
      expect(mb.parents).toEqual([b1, m1])
      const bases = await store.mergeBases(m2!, b2!)
      const commits = await Promise.all([m1, b1].map(async (id) => (await store.getCommit(id))!))
      const newestFirst = commits.sort((p, q) => q.createdAt - p.createdAt || (p.id < q.id ? 1 : -1)).map((c) => c.id)
      expect(bases).toEqual(newestFirst)
      expect(await store.mergeBases(b2!, m2!)).toEqual(newestFirst)
    })

    it('공통 조상 후보는 id가 아니라 커밋 시각으로 최근 순이다', async () => {
      // 시각이 모두 같으면 id 순서만 보게 되므로 시계를 늘린다. 순서는 가상 조상의 첫 후보를 정한다.
      let t = 1_000
      const store = await makeStore({ now: () => (t += 1_000) })
      const { m1, b1, branch } = await diverged(store)
      await store.append({ branchId: MAIN_BRANCH, expectedHead: m1, requestId: request(), commits: [mergeCommit(b1)] })
      await store.append({ branchId: branch.id, expectedHead: b1, requestId: request(), commits: [mergeCommit(m1)] })
      const [m2] = await seed(store, 1)
      const [b2] = await seed(store, 1, branch.id)
      const [cm, cb] = await Promise.all([m1, b1].map(async (id) => (await store.getCommit(id))!.createdAt))
      expect(cm! < cb!).toBe(true)
      expect(await store.mergeBases(m2!, b2!)).toEqual([b1, m1])
    })

    it('main은 지울 수 없고, 브랜치를 지워도 커밋은 남는다', async () => {
      const store = await makeStore()
      const [head] = await seed(store, 1)
      await rejects(store.deleteBranch(MAIN_BRANCH), 'INVALID')
      await rejects(store.deleteBranch('nope'), 'NOT_FOUND')
      const branch = await store.createBranch({ name: '안', from: head!, createdBy: me, requestId: request() })
      const [onBranch] = await seed(store, 1, branch.id)
      await store.deleteBranch(branch.id)
      expect(await store.getBranch(branch.id)).toBeUndefined()
      expect(await store.getCommit(onBranch!)).toMatchObject({ parents: [head] })
      expect(await store.readScene(onBranch!)).toBeTruthy()
    })
  })
}
