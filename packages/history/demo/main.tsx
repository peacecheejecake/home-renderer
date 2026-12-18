import { applyChanges, createId, updateEntity, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { StrictMode, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  HistoryPanel, MAIN_BRANCH, commitWorkingCopy, createMemoryHistoryStore, describeRevertPlan, openCommit,
  previewRevert, revertBranch, type Author, type Branch, type Commit, type HistoryStore, type OpenedCommit,
} from '../src/index.ts'

const me: Author = { userId: 'u-me', name: '지원' }
const friend: Author = { userId: 'u-friend', name: '친구' }
const agent: Author = { userId: 'u-me', name: '지원', agent: 'Claude Code' }
const gone: Author = { userId: 'u-gone', name: null }

const rename = (scene: Scene, name: string): Scene => applyChanges(scene, updateEntity(scene, 'levels', 'level-1', { name }))
const levelName = (scene: Scene) => scene.levels['level-1']?.name ?? '(층 없음)'

async function seed(): Promise<HistoryStore> {
  let time = Date.UTC(2026, 11, 1, 0, 0)
  const store = createMemoryHistoryStore({ now: () => (time += 3_600_000) })
  // 장면 스키마 1 시절의 커밋. 읽을 때만 지금 스키마로 바뀐다.
  const { furnitureVersions: _, ...rest } = homeScene
  const old = { ...structuredClone(rest), schemaVersion: 1 } as unknown as Scene
  let head = (await store.append({ branchId: MAIN_BRANCH, expectedHead: null, requestId: createId(),
    commits: [{ author: gone, coAuthors: [], message: '처음 만든 집 (이전 스키마)', kind: 'commit', scene: old }] })).branch.head
  const people = [me, friend, agent]
  let fork: string | null = null
  for (let i = 1; i <= 120; i++) {
    const author = people[i % 3]!
    const result = await store.append({ branchId: MAIN_BRANCH, expectedHead: head, requestId: createId(), commits: [{
      author, coAuthors: i % 4 === 0 ? [friend, agent].filter((p) => p !== author) : [], message: `층 이름 바꾸기 ${i}`,
      kind: 'commit', scene: rename(homeScene, `편집 ${i}`),
    }] })
    head = result.branch.head
    if (i === 60) fork = head
  }
  const branch = await store.createBranch({ name: '거실 안', from: fork!, createdBy: friend, requestId: createId() })
  let branchHead = branch.head
  for (let i = 1; i <= 3; i++) {
    branchHead = (await store.append({ branchId: branch.id, expectedHead: branchHead, requestId: createId(), commits: [{
      author: friend, coAuthors: [], message: `거실 안 ${i}`, kind: 'commit', scene: rename(homeScene, `거실 안 ${i}`),
    }] })).branch.head
  }
  return store
}

function Demo({ store }: { store: HistoryStore }) {
  const [branches, setBranches] = useState<Branch[]>([])
  const [current, setCurrent] = useState(MAIN_BRANCH)
  const [listed, setListed] = useState(MAIN_BRANCH)
  const [selected, setSelected] = useState<string | null>(null)
  const [viewing, setViewing] = useState<OpenedCommit | null>(null)
  // 브랜치마다 작업본이 하나다(요구사항 4.11).
  const [working, setWorking] = useState<Record<string, Scene>>({})
  const [readOnly, setReadOnly] = useState(false)
  const [notice, setNotice] = useState('')

  const refresh = useCallback(async () => {
    const list = await store.listBranches()
    setBranches(list)
    return list
  }, [store])

  const workingOf = useCallback(async (branch: Branch): Promise<Scene> => {
    if (working[branch.id]) return working[branch.id]!
    const opened = branch.head ? await openCommit(store, branch.head) : null
    const scene = opened?.status === 'ok' ? structuredClone(opened.scene) as Scene : homeScene
    setWorking((old) => ({ ...old, [branch.id]: scene }))
    return scene
  }, [store, working])

  useEffect(() => { void refresh() }, [refresh])
  const currentBranch = branches.find((b) => b.id === current)
  useEffect(() => { if (currentBranch) void workingOf(currentBranch) }, [currentBranch, workingOf])

  const scene = working[current]
  ;(window as unknown as { demo: unknown }).demo = {
    store, working: scene,
    otherCommit: async (name: string) => {
      const branch = (await store.getBranch(current))!
      await commitWorkingCopy(store, { branchId: current, scene: rename(homeScene, name), author: friend, editors: [], message: `친구: ${name}`, requestId: createId() })
      setWorking((old) => ({ ...old, [current]: rename(homeScene, name) }))
      await refresh()
      return branch.head
    },
  }

  const view = async (commit: Commit | null) => setViewing(commit ? await openCommit(store, commit.id) : null)
  const input = (commit: Commit) => ({
    branchId: current, working: scene!, target: { commitId: commit.id, branchId: listed }, author: me, editors: [friend],
  })

  return (
    <main>
      <div className="side">
        <HistoryPanel store={store} branches={branches} currentBranchId={current} listedBranchId={listed}
          onListedBranchChange={(id) => { setListed(id); setSelected(null) }}
          selectedCommitId={selected} onSelectCommit={(commit) => setSelected(commit?.id ?? null)}
          viewingCommitId={viewing && viewing.status !== 'missing' ? viewing.commit.id : null} onView={view}
          onSwitchBranch={(id) => { setCurrent(id); setListed(id); setSelected(null); setNotice(`${branches.find((b) => b.id === id)?.name}(으)로 전환했습니다`) }}
          blockedReason={readOnly ? '읽기 링크에서는 볼 수만 있습니다' : null}
          onCommit={async (message) => {
            const result = await commitWorkingCopy(store, { branchId: current, scene: scene!, author: me, editors: [friend], message, requestId: createId() })
            if (result.status === 'unchanged') throw new Error('지난 커밋과 바뀐 것이 없습니다')
            await refresh()
            setNotice('커밋했습니다')
          }}
          onCreateBranch={async (name, from) => {
            const branch = await store.createBranch({ name, from: from.id, createdBy: me, requestId: createId() })
            await refresh()
            setNotice(`브랜치 ${branch.name}을(를) 만들었습니다`)
          }}
          previewRevert={async (commit) => describeRevertPlan((await previewRevert(store, input(commit))).plan, currentBranch!.name)}
          onRevert={async (commit) => {
            const result = await revertBranch(store, { ...input(commit), requestId: createId() })
            if (result.status === 'done') setWorking((old) => ({ ...old, [current]: structuredClone(result.scene) as Scene }))
            await refresh()
            setListed(current)
            setNotice(result.status === 'done' ? `${result.commits.length}개 커밋을 만들었습니다` : '바뀐 것이 없습니다')
          }} />
      </div>
      <section className="view" aria-label="장면">
        <label><input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} /> 읽기 링크로 보기</label>
        <output data-testid="notice" aria-live="polite">{notice}</output>
        <h2 style={{ margin: 0, fontSize: 16 }}>작업본 ({currentBranch?.name})</h2>
        {scene && (
          <dl data-testid="working">
            <dt>층 이름</dt><dd>{levelName(scene)}</dd>
          </dl>
        )}
        <button type="button" disabled={!scene || readOnly}
          onClick={() => setWorking((old) => ({ ...old, [current]: rename(scene!, `내 편집 ${Date.now() % 1000}`) }))}>작업본 고치기</button>
        {viewing && (
          <div className="past" data-testid="past" aria-label="과거 시점">
            {viewing.status === 'missing' && <p>커밋을 찾을 수 없습니다.</p>}
            {viewing.status === 'newer' && <p>더 새로운 버전의 앱이 만든 커밋입니다.</p>}
            {viewing.status === 'broken' && <p>커밋을 읽을 수 없습니다: {viewing.reason}</p>}
            {viewing.status === 'ok' && (
              <>
                <strong>과거 시점 (읽기 전용): {viewing.commit.message}</strong>
                <dl>
                  <dt>층 이름</dt><dd data-testid="past-level">{levelName(viewing.scene)}</dd>
                  <dt>벽</dt><dd>{Object.keys(viewing.scene.walls).length}개</dd>
                  <dt>스키마</dt><dd data-testid="past-schema">{viewing.scene.schemaVersion}</dd>
                </dl>
              </>
            )}
          </div>
        )}
      </section>
    </main>
  )
}

void seed().then((store) => {
  createRoot(document.getElementById('root')!).render(<StrictMode><Demo store={store} /></StrictMode>)
})
