import { PlanEditor, type PlanEditorHandle } from '@home-renderer/editor-2d'
import { CommitList, MAIN_BRANCH, formatCommitTime, useCommitPages, type Branch, type Commit } from '@home-renderer/history'
import { MemoBoard } from '@home-renderer/memo'
import { findEntity, type ElementRef, type Scene, type SceneDiffEntry, type Selection } from '@home-renderer/scene-core'
import type { ShareOptions } from '@home-renderer/sharing'
import { useEffect, useMemo, useRef, useState } from 'react'
import { levelOfEntity, sceneOfEntry, type CompareView } from '../state/compare.ts'
import { comparePair, pairLevel } from '../state/pair.ts'
import { UserError } from '../state/errors.ts'
import type { HomeImages } from '../state/images.ts'
import { READ_ONLY_MEMOS, sceneResolver, sharedMemoStore } from '../state/memos.ts'
import { elementName } from '../state/names.ts'
import type { ImageUrlStatus, ServerApi } from '../state/server/api.ts'
import { commitSource } from '../state/server/history.ts'
import { ServerImages } from '../state/server/server-images.ts'
import { serverMessage } from '../state/server/server-library.ts'
import { Store } from '../state/store.ts'
import { CompareBanner, ComparePanel, CompareSetup, type CompareChoice } from './Compare.tsx'
import { BranchSelect, loadCommitScene } from './History.tsx'
import { LazyPart, lazyPart } from './LazyPart.tsx'
import { Modal } from './Modal.tsx'
import { useOpenLink } from './links.ts'
import { PairStage, PairToggle } from './Pair.tsx'
import { useImages } from './Photos.tsx'
import type { ThreeState } from './ThreePane.tsx'
import { notify } from './toasts.tsx'

const ThreePane = lazyPart(() => import('./ThreePane.tsx'))

/** 읽기 링크가 커밋과 함께 받은 이미지 주소. 링크가 고르지 않은 이미지는 장면에 없다. */
class LinkImages implements HomeImages {
  private urls: Record<string, ImageUrlStatus> = {}
  private version = 0
  private readonly listeners = new Set<() => void>()
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  getVersion = () => this.version
  get = (id: string) => {
    const entry = this.urls[id]
    return entry?.status === 'ok' ? entry.url : null
  }
  deleted = (id: string) => this.urls[id]?.status === 'deleted'
  set(urls: Record<string, ImageUrlStatus>) {
    this.urls = { ...this.urls, ...urls }
    this.version += 1
    for (const listener of [...this.listeners]) listener()
  }
  keep = async () => {}
  add = async (): Promise<string> => { throw new UserError('보기 화면에서는 이미지를 올릴 수 없습니다.') }
  close = async () => {}
}

interface Shown { commit: Commit; scene: Scene; branchId: string; branchName: string }
interface Info { name: string; link: boolean; options: ShareOptions | null }

/**
 * 마지막 커밋 보기 화면(M3-15, #/view/<공간>). 읽기 링크로 연 사람과 읽기 권한자가 쓴다.
 * 3D, 평면도, 이력을 보지만 고칠 수 없고 실시간 연결을 열지 않는다. 메모를 넣은 읽기 링크면 메모를 읽기만 한다.
 * 장면과 이미지는 서버가 링크의 선택대로 뺀 것을 받는다(M3-11). 커밋하지 않은 편집은 보이지 않는다.
 */
export function ReadView({ api, spaceId, onLeave }: { api: ServerApi; spaceId: string; onLeave(): void }) {
  const [info, setInfo] = useState<Info | null>(null)
  const [branches, setBranches] = useState<Branch[]>([])
  const [shown, setShown] = useState<Shown | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [empty, setEmpty] = useState(false)
  const [view, setView] = useState<'plan' | '3d'>('plan')
  const [dialog, setDialog] = useState<'history' | 'memos' | 'compare' | null>(null)
  /** 커밋끼리의 비교(M5-7). 읽기 링크면 서버가 사진 등을 뺀 커밋 장면끼리 견준다. 작업본은 고를 수 없다. */
  const [compare, setCompare] = useState<CompareView | null>(null)
  const [compareChoice, setCompareChoice] = useState<CompareChoice | null>(null)
  const [compareFocus, setCompareFocus] = useState<ElementRef | null>(null)
  const [beforeCompare, setBeforeCompare] = useState<{ level: string | null; view: 'plan' | '3d' } | null>(null)
  /** 나란히 비교(M5-9). 비교를 닫으면 꺼진다. */
  const [paired, setPaired] = useState(false)
  const pairPlan = useRef<PlanEditorHandle>(null)
  const [sheet, setSheet] = useState(false)
  const [selection, setSelection] = useState<Selection>(null)
  const [chosenLevel, setChosenLevel] = useState<string | null>(null)
  const [three] = useState(() => new Store<ThreeState>({ mode: 'orbit', viewpoint: null }))
  const linkImages = useMemo(() => new LinkImages(), [])
  const pair = useMemo(() => (paired && compare ? comparePair(compare) : null), [paired, compare])
  const memberImages = useMemo(() => new ServerImages(api, spaceId), [api, spaceId])
  const images: HomeImages = info?.link ? linkImages : memberImages
  const getImage = useImages(images)

  const show = async (commitId: string, branchId: string, branchName: string) => {
    try {
      const loaded = await loadCommitScene(api, spaceId, commitId)
      if (loaded.images) linkImages.set(loaded.images)
      setShown({ commit: loaded.commit, scene: loaded.scene, branchId, branchName })
      setInfo((old) => old && { ...old, link: loaded.options !== undefined, options: loaded.options ?? null })
      setSelection(null)
    } catch (error) {
      notify(error instanceof UserError ? error.message : serverMessage(error), { error: true })
    }
  }

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const space = await api.space(spaceId)
        const list = await api.branches(spaceId)
        if (!alive) return
        setInfo({ name: space.name, link: false, options: null })
        setBranches(list)
        document.title = `${space.name} - 우리 집 3D`
        const main = list.find((b) => b.id === MAIN_BRANCH)
        if (!main?.head) return setEmpty(true)
        await show(main.head, main.id, main.name)
      } catch (error) {
        if (alive) setProblem(serverMessage(error))
      }
    })()
    return () => { alive = false }
  }, [api, spaceId])

  if (problem) {
    return (
      <div className="part-message" role="alert">
        <p>이 집을 볼 수 없습니다. {problem} 링크가 폐기되었거나 만료되었을 수 있습니다.</p>
        <button type="button" className="main" onClick={onLeave}>첫 화면으로</button>
      </div>
    )
  }
  if (empty) {
    return (
      <div className="part-message" role="status">
        <p>‘{info?.name}’에는 아직 커밋이 없어 보여줄 내용이 없습니다.</p>
        <button type="button" className="main" onClick={onLeave}>첫 화면으로</button>
      </div>
    )
  }
  if (!shown || !info) return <p className="part-message" role="status">집을 받는 중입니다…</p>

  const scene = compare?.after ?? shown.scene
  const levels = Object.values(scene.levels)
  const levelId = chosenLevel && findEntity(scene, 'levels', chosenLevel) ? chosenLevel : levels[0]!.id
  const memos = info.options?.memos === true
  const name = selection && findEntity(scene, selection.kind, selection.id) ? elementName(scene, selection) : null
  const pick = (next: Selection) => {
    setSelection(next)
    setCompareFocus(null)
  }
  const closeCompare = () => {
    setCompare(null)
    setCompareFocus(null)
    setPaired(false)
    setSelection(null)
    setSheet(false)
    if (beforeCompare) {
      setChosenLevel(beforeCompare.level)
      setView(beforeCompare.view)
    }
    setBeforeCompare(null)
  }
  const goToEntry = (entry: SceneDiffEntry) => {
    if (!compare) return
    const at = sceneOfEntry(compare, entry)
    const target = { kind: entry.kind, id: entry.id } as ElementRef
    const level = levelOfEntity(at, target)
    if (level && (findEntity(compare.after, 'levels', level) || (pair && findEntity(compare.before, 'levels', level)))) setChosenLevel(level)
    const selectable = entry.type !== 'removed' && entry.kind !== 'levels' && entry.kind !== 'furnitureVersions' && findEntity(compare.after, entry.kind, entry.id)
    setSelection(selectable ? target : null)
    setCompareFocus(selectable ? null : target)
    setView('plan')
    setSheet(false)
    requestAnimationFrame(() => pairPlan.current?.fitAll())
  }

  return (
    <div className="editor read-view" data-view={view} data-compare={compare ? true : undefined} data-sheet={(compare && sheet) || undefined}>
      <header className="top">
        <button type="button" onClick={onLeave}>첫 화면</button>
        <h1 className="title">{info.name}</h1>
        <div className="segments views" role="group" aria-label="보기">
          <button type="button" aria-pressed={view === 'plan'} onClick={() => setView('plan')}>평면도</button>
          <button type="button" aria-pressed={view === '3d'} onClick={() => setView('3d')}>3D</button>
        </div>
        <button type="button" onClick={() => setDialog('history')} disabled={compare !== null}>이력</button>
        <button type="button" onClick={() => setDialog('compare')}>비교</button>
        {memos && <button type="button" onClick={() => setDialog('memos')}>메모</button>}
      </header>
      <div className="editor-notices">
      {compare ? <CompareBanner view={compare} onChange={() => setDialog('compare')} onClose={closeCompare} pair={<PairToggle paired={paired} onChange={setPaired} />} /> : <div className="notice past" role="status">
        <p><b>보기 전용</b> {shown.branchName} · ‘{shown.commit.message}’ · {formatCommitTime(shown.commit.createdAt)}. {info.link ? '공유 링크로 보는 화면입니다. ' : ''}커밋한 내용만 보입니다.{name ? ` 고른 것: ${name}` : ''}</p>
        {levels.length > 1 && (
          <div>
            <label htmlFor="read-level">층</label>
            <select id="read-level" value={levelId} onChange={(e) => { setSelection(null); setChosenLevel(e.target.value) }}>
              {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </div>
        )}
      </div>}
      {compare && !pair && levels.length > 1 && (
        <div className="notice past compare-level">
          <label htmlFor="compare-level">층</label>
          <select id="compare-level" value={levelId} onChange={(e) => { pick(null); setChosenLevel(e.target.value) }}>
            {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
      )}
      </div>
      <div className="stage">
        {pair ? (
          <PairStage pair={pair} view={view} levelId={pairLevel(pair, chosenLevel, levelId)} onLevel={(id) => { pick(null); setChosenLevel(id) }}
            selected={compareFocus ?? selection} three={three} onMode={(mode) => three.set({ ...three.get(), mode })}
            underlayUrl={getImage} underlayOpacity={0.5} planRef={pairPlan}
            onSelect={(next, side) => {
              if (side === 'before' && next && !findEntity(compare!.after, next.kind, next.id)) {
                setSelection(null)
                setCompareFocus(next)
              } else pick(next)
            }} />
        ) : <>
        <div className="pane plan" hidden={view === '3d'}>
          <PlanEditor key={compare ? 'compare' : 'shown'} scene={scene} levelId={levelId} selection={selection} onSelect={pick} tool={{ type: 'select' }}
            onExitTool={() => {}} onChange={() => {}} readOnly snap={{ enabled: false }} underlayUrl={getImage} underlayOpacity={0.5}
            emphasis={compare?.emphasis} ghosts={compare?.ghosts} />
        </div>
        {view === '3d' && (
          <div className="pane">
            <LazyPart what="3D 화면" waiting="3D 화면을 준비하는 중입니다…">
              <ThreePane scene={scene} levelId={levelId} selection={selection} onSelect={pick} view={three}
                onMode={(mode) => three.set({ ...three.get(), mode })} onEmpty={() => {}} tool={{ type: 'select' }} snap={false}
                onChange={() => {}} onExitTool={() => {}} readOnly emphasis={compare?.emphasis} ghosts={compare?.ghosts} />
            </LazyPart>
          </div>
        )}
        </>}
      </div>
      {compare && (
        <aside className="side" aria-label="비교 목록">
          <button type="button" className="sheet-toggle" aria-expanded={sheet} onClick={() => setSheet(!sheet)}>
            <b>비교 목록</b><span>{sheet ? '닫기' : `달라진 것 ${compare.entries.length}개`}</span>
          </button>
          <div className="side-body">
            <ComparePanel view={compare} selected={compareFocus ?? selection} onSelect={goToEntry} paired={pair !== null} />
          </div>
        </aside>
      )}
      {dialog === 'compare' && (
        <CompareSetup api={api} spaceId={spaceId} work={null}
          initial={compareChoice ?? { before: { type: 'commit', branchId: MAIN_BRANCH, commitId: null }, after: { type: 'commit', branchId: shown.branchId, commitId: shown.commit.id } }}
          onCompare={(next, choice) => {
            if (!compare) setBeforeCompare({ level: chosenLevel, view })
            setCompareChoice(choice)
            setCompare(next)
            setSelection(null)
            setCompareFocus(null)
            setDialog(null)
          }} onClose={() => setDialog(null)} />
      )}
      {dialog === 'history' && (
        <ReadHistory api={api} spaceId={spaceId} branches={branches} viewing={shown.commit.id}
          onPick={(commit, branch) => { setDialog(null); void show(commit.id, branch.id, branch.name) }} onClose={() => setDialog(null)} />
      )}
      {dialog === 'memos' && (
        <Modal title={`‘${info.name}’ 메모`} className="panel memos" onClose={() => setDialog(null)} actions={<button type="button" onClick={() => setDialog(null)}>닫기</button>}>
          <p className="hint">공유 링크로는 메모를 읽기만 합니다.</p>
          <SharedMemos api={api} spaceId={spaceId} name={info.name} scene={scene} />
        </Modal>
      )}
    </div>
  )
}

function SharedMemos({ api, spaceId, name, scene }: { api: ServerApi; spaceId: string; name: string; scene: Scene }) {
  const store = useMemo(() => sharedMemoStore(() => api.spaceMemos(spaceId)), [api, spaceId])
  const resolve = useMemo(() => sceneResolver(spaceId, scene), [spaceId, scene])
  const openLink = useOpenLink()
  return <MemoBoard store={store} homes={{ [spaceId]: name }} homeId={spaceId} resolve={resolve} permissions={READ_ONLY_MEMOS} onOpenLink={openLink} />
}

/** 보기 화면의 이력: 브랜치를 골라 커밋 목록을 보고, 누른 커밋을 연다. */
function ReadHistory({ api, spaceId, branches, viewing, onPick, onClose }: {
  api: ServerApi
  spaceId: string
  branches: readonly Branch[]
  viewing: string
  onPick(commit: Commit, branch: Branch): void
  onClose(): void
}) {
  const source = useMemo(() => commitSource(api, spaceId), [api, spaceId])
  const [listed, setListed] = useState(MAIN_BRANCH)
  const branch = branches.find((b) => b.id === listed) ?? branches[0]
  const pages = useCommitPages(source, branch?.head ?? null)
  return (
    <Modal title="이력" className="panel history" onClose={onClose} actions={<button type="button" onClick={onClose}>닫기</button>}>
      {branch && <BranchSelect branches={branches} value={branch.id} label="브랜치" onChange={setListed} />}
      <p className="hint">커밋을 누르면 그 시점을 봅니다.</p>
      <CommitList commits={pages.commits} hasMore={pages.hasMore} loading={pages.loading} error={pages.error} onLoadMore={pages.loadMore}
        selectedId={null} headId={branch?.head ?? null} viewingId={viewing} onSelect={(commit) => branch && onPick(commit, branch)} />
    </Modal>
  )
}
