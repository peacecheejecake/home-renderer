import {
  addEntity, applyChanges, boxVersion, createId, diffScenes, moveCorner, placeFurniture, removeEntity, updateEntity,
  type Change, type Scene, type SceneDiffEntry,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { StrictMode, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  CompareList, MAIN_BRANCH, MergePanel, createMemoryHistoryStore, defaultChoices, entityLabel, issueLabel, mergeBranch,
  previewMerge, type Author, type ElementRef, type HistoryStore, type MergeChoice, type MergePreview,
} from '../src/index.ts'

/** 비교·병합 부품(M5-4) 데모. 실제 앱 연결은 M5-7·M5-8이 한다. */

const me: Author = { userId: 'u-me', name: '지원' }
const friend: Author = { userId: 'u-friend', name: '친구' }
const SOFA = boxVersion({ width: 2000, depth: 900, height: 800 }, '소파')
const TABLE = boxVersion({ width: 1400, depth: 800, height: 750 }, '식탁')
const BED = boxVersion({ width: 1500, depth: 2000, height: 450 }, '침대')
const DESK = boxVersion({ width: 1200, depth: 600, height: 720 }, '책상')
const CHAIR = boxVersion({ width: 500, depth: 500, height: 800 }, '의자')

type Edit = (s: Scene) => Change[]
const apply = (scene: Scene, ...edits: Edit[]) => edits.reduce((s, edit) => applyChanges(s, edit(s)), scene)
const place = (version: typeof SOFA, id: string, x: number, y: number): Edit => (s) =>
  placeFurniture(s, version, { id, levelId: 'level-1', position: { x, y, elevation: 0 }, rotation: 0 })
const rename = (kind: 'rooms', id: string, name: string): Edit => (s) => updateEntity(s, kind, id, { name })
const moveTo = (id: string, x: number, y: number): Edit => (s) =>
  updateEntity(s, 'placements', id, { position: { x, y, elevation: 0 } })
const addWindow = (id: string, x: number): Edit => (s) =>
  addEntity(s, 'openings', { id, position: { wallId: 'wall-top', x, y: 0 }, kind: 'window', width: 1200, height: 1200, sillHeight: 900 })

const base = apply(homeScene, place(SOFA, 'p-sofa', 1300, 1500), place(TABLE, 'p-table', 3900, 1700), place(BED, 'p-bed', 1700, 4700))

/** 시나리오마다 받는 쪽(main 작업본)과 보내는 쪽(브랜치 커밋) */
const SCENARIOS = {
  conflicts: {
    label: '충돌 여러 개',
    ours: apply(base,
      rename('rooms', 'room-living', '큰 거실'), moveTo('p-sofa', 1300, 1900), (s) => removeEntity(s, 'placements', 'p-bed'),
      (s) => moveCorner(s, 'level-1', { x: 7500, y: 2030 }, { x: 7700, y: 2030 })),
    theirs: apply(base,
      rename('rooms', 'room-living', '가족실'), moveTo('p-sofa', 1700, 1500), moveTo('p-bed', 1900, 4700),
      // 같은 값을 사람이 다시 정해 출처만 바뀐다(비교 목록에서 기본으로 숨는 항목).
      (s) => updateEntity(s, 'walls', 'wall-top', { thickness: 100 }),
      (s) => moveCorner(s, 'level-1', { x: 7500, y: 2030 }, { x: 7500, y: 1800 }),
      place(DESK, 'p-desk', 6275, 3400), (s) => updateEntity(s, 'rooms', 'room-bedroom', { floorColor: '#ddeeff' }),
      (s) => removeEntity(s, 'placements', 'p-table')),
  },
  structure: {
    label: '구조 문제',
    ours: apply(base, rename('rooms', 'room-living', '큰 거실'), addWindow('w-main', 1300), place(CHAIR, 'p-chair', 1300, 2400)),
    theirs: apply(base, rename('rooms', 'room-living', '가족실'), addWindow('w-branch', 1900), place(CHAIR, 'p-chair-2', 1500, 2400)),
  },
  clean: {
    label: '충돌 없음',
    ours: apply(base, rename('rooms', 'room-kitchen', '부엌')),
    theirs: apply(base, place(DESK, 'p-desk', 6275, 3400)),
  },
} as const
type ScenarioKey = keyof typeof SCENARIOS

async function seed(key: ScenarioKey): Promise<{ store: HistoryStore; source: string }> {
  let time = Date.UTC(2026, 11, 1)
  const store = createMemoryHistoryStore({ now: () => (time += 60_000) })
  const head = (await store.append({ branchId: MAIN_BRANCH, expectedHead: null, requestId: createId(),
    commits: [{ author: me, coAuthors: [], message: '가구 놓기', kind: 'commit', scene: base }] })).branch.head!
  const branch = await store.createBranch({ name: '거실 안', from: head, createdBy: friend, requestId: createId() })
  await store.append({ branchId: branch.id, expectedHead: branch.head, requestId: createId(),
    commits: [{ author: friend, coAuthors: [], message: '거실 안 고치기', kind: 'commit', scene: SCENARIOS[key].theirs }] })
  return { store, source: branch.id }
}

type Ready = Extract<MergePreview, { status: 'ready' }>

function Demo() {
  const [scenario, setScenario] = useState<ScenarioKey>('conflicts')
  const [setup, setSetup] = useState<{ store: HistoryStore; source: string; key: ScenarioKey } | null>(null)
  const [working, setWorking] = useState<Scene>(SCENARIOS.conflicts.ours)
  const [choices, setChoices] = useState<MergeChoice[]>([])
  const [preview, setPreview] = useState<Ready | null>(null)
  const [pending, setPending] = useState(false)
  const [open, setOpen] = useState(true)
  const [uncommitted, setUncommitted] = useState(2)
  const [notice, setNotice] = useState('')
  const [selected, setSelected] = useState<ElementRef | null>(null)
  const [merged, setMerged] = useState<Scene | null>(null)
  // 시험용: 앱이 지난 결과를 잠깐 넘기는 경우를 흉내 낸다(고를 것이 남아도 마지막 결과를 그대로 준다).
  const [sticky, setSticky] = useState(false)
  /** 서버가 시간 안에 검사하지 못한 것처럼(check: null) 결과를 준다(M5-8) */
  const [unchecked, setUnchecked] = useState(false)
  const [lastOutcome, setLastOutcome] = useState<Ready['outcome']>(null)
  useEffect(() => { if (preview?.outcome) setLastOutcome(preview.outcome) }, [preview])

  useEffect(() => {
    let alive = true
    void seed(scenario).then((s) => {
      if (!alive) return
      setSetup({ ...s, key: scenario })
      setWorking(SCENARIOS[scenario].ours)
      setChoices([])
      setPreview(null)
      setMerged(null)
      setOpen(true)
    })
    return () => { alive = false }
  }, [scenario])

  // 지정이 바뀌면 미리보기(결과와 검사)를 다시 계산한다. 서버 집에서는 미리보기 경로가 이 자리다.
  useEffect(() => {
    if (!setup || setup.key !== scenario) return
    let alive = true
    setPending(true)
    void previewMerge(setup.store, { branchId: MAIN_BRANCH, working, source: { branchId: setup.source }, choices }).then((p) => {
      if (!alive || p.status !== 'ready') return
      setPreview(p)
      setPending(false)
      // 처음 열 때는 삭제 충돌의 기본(살리기)만 고른 채로 둔다.
      if (choices.length === 0 && p.plan.conflicts.some((c) => c.defaultSide)) setChoices(defaultChoices(p.plan))
    })
    return () => { alive = false }
  }, [setup, scenario, working, choices])

  const select = useCallback((ref: ElementRef) => {
    setSelected(ref)
    setNotice(`선택: ${entityLabel([working, preview?.theirs], ref)}`)
  }, [working, preview])

  ;(window as unknown as { demo: unknown }).demo = {
    /** 그사이 main 작업본을 누가 고친 것처럼 만든다(고른 충돌의 값이 바뀌어 다시 묻는지 보기) */
    editOurs: () => setWorking((w) => apply(w, rename('rooms', 'room-living', '거실 (그사이 바뀜)'))),
    /** 결과를 늘 마지막 것으로 준다. 병합 창이 스스로 고를 것을 세어 막는지 본다 */
    stickyOutcome: () => setSticky(true),
    /** 삭제 충돌의 지정을 뺀다. 병합 창이 기본(살리기)을 채워 보내는지 본다 */
    dropDeleteChoices: () => setChoices((list) => list.filter((c) => !c.key.startsWith('delete:'))),
    /** 검사하지 못한 결과와 큰 병합 알림을 준다(M5-8) */
    uncheckedOutcome: () => setUnchecked(true),
  }

  const sourceName = '거실 안'
  return (
    <main>
      <header className="bar">
        <h1>비교·병합 부품</h1>
        <label>시나리오{' '}
          <select value={scenario} onChange={(e) => setScenario(e.target.value as ScenarioKey)}>
            {Object.entries(SCENARIOS).map(([key, s]) => <option key={key} value={key}>{s.label}</option>)}
          </select>
        </label>
        <label>보내는 쪽 커밋 안 된 편집{' '}
          <input type="number" min={0} value={uncommitted} onChange={(e) => setUncommitted(Number(e.target.value))} style={{ width: 64 }} />
        </label>
        <button type="button" onClick={() => setWorking((w) => apply(w, rename('rooms', 'room-living', '거실 (그사이 바뀜)')))}>
          그사이 main 작업본 고치기
        </button>
        {!open && <button type="button" onClick={() => setOpen(true)}>병합 창 다시 열기</button>}
        <output data-testid="notice" aria-live="polite">{notice}</output>
      </header>
      <div className="panes">
        <div>
          {open && preview && !merged && (
            <MergePanel key={`${scenario}`} targetName={MAIN_BRANCH} sourceName={sourceName} ours={working} theirs={preview.theirs}
              conflicts={preview.plan.conflicts} choices={choices} onChoicesChange={setChoices}
              outcome={(() => {
                const shown = sticky ? preview.outcome ?? lastOutcome : pending ? null : preview.outcome
                return shown && unchecked ? { ...shown, check: null } : shown
              })()} pending={sticky ? false : pending}
              notices={unchecked ? ['바뀌는 것이 많아 main 작업본을 통째로 바꿉니다.'] : []}
              sourceUncommitted={uncommitted} onCommitSource={() => { setUncommitted(0); setNotice(`${sourceName}을(를) 커밋했다고 칩니다`) }}
              onSelectEntity={select}
              // 항목이 하나면 그 요소를 고르고(onSelectEntity와 같다), 여럿이면 넘겨받은 항목을 모두 적는다.
              onShowConflict={(c) => c.items.length === 1
                ? select({ kind: c.items[0]!.kind, id: c.items[0]!.id })
                : setNotice(`자리: ${c.items.length}곳 (${c.items.map((i) => `${i.kind}:${i.id}`).join(', ')})`)}
              onSelectIssue={(issue) => {
                const target = issue.targets[0]
                if (target) setSelected(target)
                setNotice(`문제: ${issueLabel(issue, [preview.outcome?.scene, working]).title}`)
              }}
              onAlignInSource={() => { setOpen(false); setNotice(`먼저 ${sourceName}에서 맞추기를 골랐습니다(M5-8에서 main을 그 브랜치로 가져옵니다)`) }}
              onCancel={() => { setOpen(false); setNotice('병합하지 않았습니다') }}
              onMerge={async ({ choices: final, despiteIssues }) => {
                const result = await mergeBranch(setup!.store, {
                  branchId: MAIN_BRANCH, working, source: { branchId: setup!.source }, choices: final,
                  author: me, editors: [], requestId: createId(),
                })
                if (result.status === 'choose') {
                  setChoices(final)
                  throw new Error('그사이 바뀐 충돌이 있습니다. 다시 고르세요')
                }
                if (result.status !== 'done') throw new Error(result.status === 'merged' ? '이미 병합되었습니다' : '공통 조상이 없습니다')
                setMerged(result.scene)
                setNotice(`병합 커밋을 만들었습니다${despiteIssues ? ' (구조 문제를 알고 병합)' : ''}: ${result.commit.message}`)
              }} />
          )}
          {merged && <p data-testid="merged">병합했습니다. 오른쪽 목록은 병합 전 main 작업본과 결과의 차이입니다.</p>}
        </div>
        <section className="view" aria-label="비교 데모">
          <h2>비교: main 작업본 → {merged ? '병합 결과' : `${sourceName} 마지막 커밋`}</h2>
          {preview && (
            <CompareList before={working} after={merged ?? preview.theirs} selected={selected}
              onSelect={(entry: SceneDiffEntry) => select(entry)} />
          )}
          <p className="hint">전체 차이 {preview ? diffScenes(working, merged ?? preview.theirs).length : 0}개(숨긴 것 포함)</p>
        </section>
      </div>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><Demo /></StrictMode>)
