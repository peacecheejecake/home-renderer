import { CompareList, formatCommitTime, MAIN_BRANCH, useCommitPages, type Branch, type HistoryStore } from '@home-renderer/history'
import type { DocumentStore } from '@home-renderer/platform'
import type { ElementRef, Scene, SceneDiffEntry } from '@home-renderer/scene-core'
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { makeCompareView, sameOrigin, type CompareView } from '../state/compare.ts'
import { UserError, errorMessage } from '../state/errors.ts'
import { documentName, listHomes, parseHome, type HomeSummary } from '../state/homes.ts'
import type { ServerApi } from '../state/server/api.ts'
import { commitSource } from '../state/server/history.ts'
import { serverMessage } from '../state/server/server-library.ts'
import { BranchSelect, loadCommitScene } from './History.tsx'
import { Modal } from './Modal.tsx'

/** 서버 집에서 고르는 시점. 커밋 id가 null이면 그 브랜치의 마지막 커밋이다. 작업본은 지금 편집 중인 브랜치의 것만 고른다. */
export type ComparePoint = { type: 'work' } | { type: 'commit'; branchId: string; commitId: string | null }
export interface CompareChoice { before: ComparePoint; after: ComparePoint }

/** 기본은 "이 브랜치의 지금 작업본 ↔ main의 마지막 커밋"(계획 2.6). 작업본을 고를 수 없으면 이 브랜치의 마지막 커밋이다. */
export const defaultChoice = (branchId: string, work: boolean): CompareChoice => ({
  before: { type: 'commit', branchId: MAIN_BRANCH, commitId: null },
  after: work ? { type: 'work' } : { type: 'commit', branchId, commitId: null },
})

const WORK = 'work'
const HEAD = 'head'

/** 브랜치 하나와 그 안의 시점(작업본, 마지막 커밋, 지난 커밋)을 고른다. */
function PointPicker({ legend, branches, source, value, workBranch, onChange }: {
  legend: string
  branches: readonly Branch[]
  source: Pick<HistoryStore, 'listCommits'>
  value: ComparePoint
  /** 작업본을 고를 수 있는 브랜치(지금 편집 중인 브랜치). 읽기 화면이면 null */
  workBranch: string | null
  onChange(point: ComparePoint): void
}) {
  const id = useId()
  const branchId = value.type === 'work' ? workBranch! : value.branchId
  const branch = branches.find((b) => b.id === branchId) ?? branches[0]!
  const pages = useCommitPages(source, branch.head)
  const chosen = value.type === 'work' ? WORK : value.commitId ?? HEAD
  // 고른 지난 커밋이 아직 읽은 쪽에 없어도 선택지에서 사라지지 않게 한다.
  const known = chosen === WORK || chosen === HEAD || pages.commits.some((c) => c.id === chosen)
  return (
    <fieldset className="compare-point">
      <legend>{legend}</legend>
      <BranchSelect branches={branches} value={branch.id} label="브랜치"
        onChange={(next) => onChange(next === workBranch && value.type === 'work' ? value : { type: 'commit', branchId: next, commitId: null })} />
      <div className="field">
        <label htmlFor={id}>시점</label>
        <select id={id} value={chosen} onChange={(e) => {
          const v = e.target.value
          onChange(v === WORK ? { type: 'work' } : { type: 'commit', branchId: branch.id, commitId: v === HEAD ? null : v })
        }}>
          {branch.id === workBranch && <option value={WORK}>지금 작업본 (커밋하지 않은 편집 포함)</option>}
          <option value={HEAD} disabled={branch.head === null}>{branch.head === null ? '마지막 커밋 (아직 없음)' : '마지막 커밋'}</option>
          {!known && <option value={chosen}>고른 커밋</option>}
          {pages.commits.map((c) => (
            <option key={c.id} value={c.id}>{formatCommitTime(c.createdAt)} · {c.message}</option>
          ))}
        </select>
      </div>
      {pages.hasMore && <button type="button" disabled={pages.loading} onClick={pages.loadMore}>더 지난 커밋 불러오기</button>}
      {pages.error && <p className="hint" role="alert">{pages.error}</p>}
    </fieldset>
  )
}

const branchName = (branches: readonly Branch[], id: string) => branches.find((b) => b.id === id)?.name ?? '지워진 브랜치'

/** 고른 시점의 장면과 이름을 읽는다. 작업본은 부르는 쪽이 지금 장면을 준다. */
async function loadPoint(api: ServerApi, spaceId: string, branches: readonly Branch[], point: ComparePoint, workScene: (() => Scene) | null,
  workBranch: string | null): Promise<{ scene: Scene; label: string }> {
  if (point.type === 'work') {
    if (!workScene || !workBranch) throw new UserError('이 화면에서는 작업본을 고를 수 없습니다.')
    return { scene: workScene(), label: `${branchName(branches, workBranch)} · 지금 작업본` }
  }
  const branch = branches.find((b) => b.id === point.branchId)
  const commitId = point.commitId ?? branch?.head ?? null
  if (!commitId) throw new UserError(`‘${branch?.name ?? '그 브랜치'}’에는 아직 커밋이 없습니다.`)
  const { commit, scene } = await loadCommitScene(api, spaceId, commitId)
  const name = branchName(branches, point.branchId)
  return { scene, label: point.commitId === null ? `${name} · 마지막 커밋 ‘${commit.message}’` : `${name} · ‘${commit.message}’ (${formatCommitTime(commit.createdAt)})` }
}

/**
 * 서버 집의 비교 고르기(VC-5). 커밋, 브랜치의 마지막 커밋, 지금 작업본 가운데 둘을 고른다.
 * 읽기 화면(읽기 권한, 읽기 링크)은 work를 주지 않아 커밋끼리만 고른다. 링크는 서버가 사진 등을 뺀 커밋 장면을 준다.
 */
export function CompareSetup({ api, spaceId, work, initial, onCompare, onClose }: {
  api: ServerApi
  spaceId: string
  /** 작업본을 고를 수 있으면 그 브랜치와 지금 장면 */
  work: { branchId: string; scene(): Scene } | null
  initial: CompareChoice | null
  onCompare(view: CompareView, choice: CompareChoice): void
  onClose(): void
}) {
  const source = useMemo(() => commitSource(api, spaceId), [api, spaceId])
  const [branches, setBranches] = useState<Branch[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [choice, setChoice] = useState<CompareChoice | null>(initial)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let alive = true
    api.branches(spaceId).then((list) => {
      if (!alive) return
      setBranches(list)
      // 지난번에 고른 브랜치가 그사이 지워졌으면 기본으로 돌아간다.
      const exists = (p: ComparePoint) => p.type === 'work' ? work !== null : list.some((b) => b.id === p.branchId)
      setChoice((old) => old && exists(old.before) && exists(old.after) ? old : defaultChoice(work?.branchId ?? MAIN_BRANCH, work !== null))
    }, (error: unknown) => { if (alive) setProblem(serverMessage(error)) })
    return () => { alive = false }
  }, [api, spaceId])

  const run = async () => {
    if (!branches || !choice) return
    setBusy(true)
    setProblem(null)
    try {
      const [before, after] = await Promise.all([choice.before, choice.after].map((p) =>
        loadPoint(api, spaceId, branches, p, work && work.scene, work?.branchId ?? null)))
      onCompare(makeCompareView({ before: before!.scene, after: after!.scene, beforeLabel: before!.label, afterLabel: after!.label }), choice)
    } catch (error) {
      setProblem(error instanceof UserError ? error.message : serverMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="두 시점 비교" className="panel compare-setup" onClose={onClose} actions={(
      <>
        <button type="button" onClick={onClose}>취소</button>
        <button type="button" className="main" disabled={!branches || !choice || busy} onClick={() => void run()}>{busy ? '읽는 중…' : '비교'}</button>
      </>
    )}>
      <p className="hint">
        이전 시점에서 이후 시점으로 무엇이 달라졌는지 목록과 2D·3D 색으로 봅니다. 비교하는 동안에는 고칠 수 없습니다.
        {!work && ' 이 화면에서는 커밋끼리만 비교합니다.'}
      </p>
      {!branches && !problem && <p role="status">브랜치를 읽는 중…</p>}
      {branches && choice && (
        <div className="compare-points">
          <PointPicker legend="이전" branches={branches} source={source} value={choice.before} workBranch={work?.branchId ?? null}
            onChange={(before) => setChoice({ ...choice, before })} />
          <PointPicker legend="이후" branches={branches} source={source} value={choice.after} workBranch={work?.branchId ?? null}
            onChange={(after) => setChoice({ ...choice, after })} />
          <button type="button" onClick={() => setChoice({ before: choice.after, after: choice.before })}>이전과 이후 바꾸기</button>
        </div>
      )}
      {problem && <p role="alert">{problem}</p>}
    </Modal>
  )
}

/**
 * 이 기기의 집의 비교(계획 2.8). 이력이 없으므로 이 집과 다른 집(보통 사본)을 2방향으로 비교한다.
 * 고른 집이 '이전', 열린 집의 지금 상태가 '이후'다. 같은 집에서 나온 사본이 아니면 알리고, 그래도 볼 수 있다.
 */
export function LocalCompareSetup({ documents, homeId, title, scene, onCompare, onClose }: {
  documents: DocumentStore
  homeId: string
  title: string
  scene(): Scene
  onCompare(view: CompareView): void
  onClose(): void
}) {
  const id = useId()
  const [homes, setHomes] = useState<HomeSummary[] | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [other, setOther] = useState<{ id: string; title: string; scene: Scene } | null>(null)
  const [swapped, setSwapped] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    listHomes(documents).then((list) => {
      if (!alive) return
      const others = list.filter((h) => h.id !== homeId && h.home).sort((a, b) => b.updatedAt - a.updatedAt)
      setHomes(others)
    }, (error: unknown) => { if (alive) setProblem(errorMessage(error)) })
    return () => { alive = false }
  }, [documents, homeId])
  // 고른 집을 읽어 사본인지 미리 알린다.
  useEffect(() => {
    if (!chosen) return setOther(null)
    let alive = true
    documents.load(documentName(chosen)).then((stored) => {
      if (!alive) return
      if (!stored) throw new UserError('그사이 지워진 집입니다.')
      const home = parseHome(stored.data)
      setOther({ id: chosen, title: home.title, scene: home.scene })
      setProblem(null)
    }).catch((error: unknown) => { if (alive) { setOther(null); setProblem(errorMessage(error)) } })
    return () => { alive = false }
  }, [documents, chosen])
  const related = other ? sameOrigin(other.scene, scene()) : true

  const run = () => {
    if (!other) return
    const mine = { scene: scene(), label: `‘${title}’ (지금)` }
    const theirs = { scene: other.scene, label: `‘${other.title}’` }
    const [before, after] = swapped ? [mine, theirs] : [theirs, mine]
    onCompare(makeCompareView({ before: before.scene, after: after.scene, beforeLabel: before.label, afterLabel: after.label, twoWay: true, unrelated: !related }))
  }

  return (
    <Modal title="다른 집과 비교" className="panel compare-setup" onClose={onClose} actions={(
      <>
        <button type="button" onClick={onClose}>취소</button>
        <button type="button" className="main" disabled={!other} onClick={run}>비교</button>
      </>
    )}>
      <p className="hint">
        이 기기의 집은 이력이 없어 이 집과 그 사본(다른 이름으로 저장하거나 사본으로 만든 집)을 비교합니다.
        두 집만 견주므로 누가 언제 바꿨는지는 알 수 없습니다. 비교하는 동안에는 고칠 수 없습니다.
      </p>
      {!homes && !problem && <p role="status">이 기기의 집을 읽는 중…</p>}
      {homes?.length === 0 && <p className="hint">비교할 다른 집이 없습니다. 메뉴의 ‘사본 만들기’로 사본을 만든 뒤 고쳐 보세요.</p>}
      {homes && homes.length > 0 && (
        <div className="field">
          <label htmlFor={id}>비교할 집</label>
          <select id={id} value={chosen ?? ''} onChange={(e) => setChosen(e.target.value || null)}>
            <option value="">고르세요</option>
            {homes.map((h) => <option key={h.id} value={h.id}>{h.home!.title}</option>)}
          </select>
        </div>
      )}
      {other && (
        <>
          <p>
            이전: <b>{swapped ? `‘${title}’ (지금)` : `‘${other.title}’`}</b> → 이후: <b>{swapped ? `‘${other.title}’` : `‘${title}’ (지금)`}</b>{' '}
            <button type="button" onClick={() => setSwapped(!swapped)}>이전과 이후 바꾸기</button>
          </p>
          {!related && (
            <p className="hint compare-unrelated" role="alert">
              같은 집에서 나온 사본이 아닙니다. 따로 만든 집은 요소가 이어지지 않아 모든 것이 추가와 삭제로 보입니다.
            </p>
          )}
        </>
      )}
      {problem && <p role="alert">{problem}</p>}
    </Modal>
  )
}

/** 비교하는 동안 위쪽에 계속 보이는 안내. 편집은 모두 막힌다. */
export function CompareBanner({ view, onChange, onClose, pair }: { view: CompareView; onChange(): void; onClose(): void; pair?: ReactNode }) {
  return (
    <div className="notice past compare" role="status">
      <p>
        <b>비교 중 (읽기 전용)</b> {view.beforeLabel} → {view.afterLabel}. 이후 시점을 그리고 달라진 곳을 색으로 보입니다.
        {view.unrelated && ' 같은 집에서 나온 사본이 아닙니다.'}
      </p>
      <div>
        {pair}
        <button type="button" onClick={onChange}>다시 고르기</button>
        <button type="button" className="main" onClick={onClose}>비교 닫기</button>
      </div>
    </div>
  )
}

/** 범례. 색만으로 구별하지 않도록 무늬 설명을 글자로 함께 적는다(계획 2.6). */
function Legend({ paired }: { paired: boolean }) {
  // 나란히 보면 옛 장면이 왼쪽에 있으므로 유령 대신 그 장면의 요소를 칠한다(M5-9).
  return paired ? (
    <ul className="compare-legend" aria-label="범례">
      <li data-tone="added">추가: 초록 빗금, 이후 쪽</li>
      <li data-tone="moved">이동·변경: 주황, 양쪽</li>
      <li data-tone="removed">삭제: 빨강, 이전 쪽</li>
    </ul>
  ) : (
    <ul className="compare-legend" aria-label="범례">
      <li data-tone="added">추가: 초록 빗금</li>
      <li data-tone="moved">이동·변경: 주황, 옮기기 전 자리는 점선</li>
      <li data-tone="removed">삭제: 빨간 반투명 유령</li>
    </ul>
  )
}

/** 비교 목록(속성 자리에 둔다). 누르면 그 요소가 있는 층을 열고 2D에서 그 자리로 간다. */
export function ComparePanel({ view, selected, onSelect, paired = false }: {
  view: CompareView
  /** 나란히 보는 중(M5-9). 범례가 달라진다. */
  paired?: boolean
  selected: ElementRef | null
  onSelect(entry: SceneDiffEntry): void
}) {
  return (
    <div className="compare-panel">
      <h2>비교</h2>
      <p className="compare-sides"><span>이전</span> {view.beforeLabel}<br /><span>이후</span> {view.afterLabel}</p>
      {view.twoWay && <p className="hint">두 집만 견주므로 누가 바꿨는지는 알 수 없습니다.</p>}
      {view.unrelated && <p className="hint compare-unrelated">같은 집에서 나온 사본이 아니라 모든 요소가 추가·삭제로 보입니다.</p>}
      <Legend paired={paired} />
      <CompareList before={view.before} after={view.after} entries={view.entries} selected={selected} onSelect={onSelect} />
    </div>
  )
}
