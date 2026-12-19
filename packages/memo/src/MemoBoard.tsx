import { useEffect, useId, useMemo, useState } from 'react'
import {
  authorOptions, categoryNames, categoryOf, filterMemos, memoCategories, navigationOf, roomOptions, viewMemo,
  type MemoFilter, type MemoNavigation, type MemoResolver, type MemoView,
} from './filter.ts'
import { buttonStyle, errorMessage } from './MemoComposer.tsx'
import { MemoText } from './MemoText.tsx'
import { MEMO_LIMITS, newMemoId, type Memo } from './model.ts'
import { byCreated } from './ops.ts'
import { MemoError, type MemoStore } from './store.ts'
import { useMemos } from './useMemos.ts'

export interface MemoBoardProps {
  store: MemoStore
  /** 집 id별 이름. 목록에 보이고 집으로 거를 때 쓴다. 없는 집은 id 대신 "알 수 없는 집"으로 보인다. */
  homes: Readonly<Record<string, string>>
  /** 주면 그 집의 메모만 보인다(편집 화면의 메모 칸). 없으면 모든 집의 메모다. */
  homeId?: string
  /** 열린 집의 대상 위치를 찾는다. 없거나 undefined를 돌려주면 저장해 둔 위치를 쓴다. */
  resolve?: MemoResolver
  /** 메모를 눌렀을 때. 앱이 그 집을 열고 위치로 이동한다. */
  onNavigate?: (navigation: MemoNavigation) => void
  /** 거르기 상태를 앱이 가질 때 */
  filter?: MemoFilter
  onFilterChange?: (filter: MemoFilter) => void
  /**
   * 메모마다 보일 동작. 없으면 모두 보인다(이 기기의 집). 서버 집은 내용 고치기는 작성자, 지우기는 작성자와 소유자,
   * 완료는 쓰기 권한자 모두다(M3-12). 읽기 링크는 모두 false로 주어 읽기만 한다. 서버가 다시 판정하므로 화면에서 감추는 것이다.
   */
  permissions?: (memo: Memo) => MemoPermissions
  /** 메모 속 링크를 누를 때 연다(웹뷰 앱은 시스템 브라우저로). 없으면 브라우저가 새 창으로 연다. */
  onOpenLink?: ((url: string) => void) | undefined
}

export interface MemoPermissions {
  edit: boolean
  remove: boolean
  done: boolean
}

const ALL_PERMISSIONS: MemoPermissions = { edit: true, remove: true, done: true }

/** 메모 목록과 거르기. 완료 처리, 고치기, 지우기를 여기서 한다. */
export function MemoBoard({ store, homes, homeId, resolve, onNavigate, filter: controlled, onFilterChange, permissions, onOpenLink }: MemoBoardProps) {
  const { memos, loading, error } = useMemos(store, homeId)
  const [own, setOwn] = useState<MemoFilter>({})
  const filter = controlled ?? own
  const setFilter = (next: MemoFilter) => {
    if (!controlled) setOwn(next)
    onFilterChange?.(next)
  }
  const views = useMemo(() => memos.map((memo) => viewMemo(memo, resolve)), [memos, resolve])
  const shown = filterMemos(views, homeId === undefined ? filter : { ...filter, homeId })
  // 고치는 중인 글은 항목 상태가 아니라 여기에 둔다. 다른 곳에서 완료 처리해 거르기에서 빠지거나 지워져도 글을 잃지 않는다.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const setDraft = (id: string, draft: Draft | null) => setDrafts((old) => {
    const next = { ...old }
    if (draft) next[id] = draft
    else delete next[id]
    return next
  })
  // 목록에 없다고 지워진 것은 아니다. 읽는 중이거나 저장소가 바뀐 직후일 수 있다. 저장소에 직접 물어 없다고 확인한 것만
  // 지워진 것으로 본다. 확인한 결과는 그때의 저장소에 대한 것이다.
  const [gone, setGone] = useState<{ store: MemoStore; ids: ReadonlySet<string> }>({ store, ids: new Set() })
  const goneIds = gone.store === store ? gone.ids : new Set<string>()
  const listed = new Set(memos.map((m) => m.id))
  const unlistedKey = loading ? '' : Object.keys(drafts).filter((id) => !listed.has(id) && !goneIds.has(id)).join(' ')
  useEffect(() => {
    if (!unlistedKey) return
    let alive = true
    for (const id of unlistedKey.split(' ')) {
      store.get(id).then((found) => {
        if (!alive || found) return
        setGone((old) => ({ store, ids: new Set([...(old.store === store ? old.ids : []), id]) }))
      }, () => {
        // 확인하지 못하면 지워졌다고 하지 않는다. 다음 변경 알림 때 다시 확인한다.
      })
    }
    return () => { alive = false }
  }, [store, unlistedKey, memos])
  const rows: Row[] = shown.map((view) => ({ view, deleted: false }))
  for (const [id, draft] of Object.entries(drafts)) {
    if (rows.some((r) => r.view.memo.id === id)) continue
    // 지금 보는 집이 아닌 초안은 보이지 않고 남겨 둔다. 그 집으로 돌아오면 다시 보인다.
    if (homeId !== undefined && draft.snapshot.homeId !== homeId) continue
    const view = views.find((v) => v.memo.id === id)
    rows.push(view
      ? { view, deleted: false }
      : { view: viewMemo(draft.snapshot, resolve), deleted: goneIds.has(id) && !loading })
  }
  rows.sort((a, b) => byCreated(a.view.memo, b.view.memo))
  const groups = homeId !== undefined
    ? [{ homeId, rows }]
    : [...new Set(rows.map((r) => r.view.memo.homeId))]
      .map((id) => ({ homeId: id, rows: rows.filter((r) => r.view.memo.homeId === id) }))
      .sort((a, b) => homeName(homes, a.homeId).localeCompare(homeName(homes, b.homeId), 'ko') || (a.homeId < b.homeId ? -1 : 1))
  const list = (items: Row[]) => (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
      {items.map(({ view, deleted }) => (
        <MemoItem key={view.memo.id} view={view} deleted={deleted} store={store} onNavigate={onNavigate} onOpenLink={onOpenLink}
          can={permissions?.(view.memo) ?? ALL_PERMISSIONS}
          draft={drafts[view.memo.id] ?? null} onDraftChange={(draft) => setDraft(view.memo.id, draft)} />
      ))}
    </ul>
  )

  return (
    <section data-part="memo-board" aria-label="메모 목록" style={{ display: 'grid', gap: 8 }}>
      <Filters views={views} memos={memos} homes={homes} fixedHome={homeId} filter={filter} onChange={setFilter} />
      {loading && <p role="status">메모를 읽는 중…</p>}
      {error !== undefined && <p role="alert">메모를 읽지 못했습니다.</p>}
      {!loading && rows.length === 0 && <p data-part="memo-empty">{memos.length ? '조건에 맞는 메모가 없습니다.' : '메모가 없습니다.'}</p>}
      {homeId !== undefined ? list(rows) : groups.map((group) => (
        // 모든 집의 메모는 집(공간)마다 묶어 보인다(MM-3).
        <section key={group.homeId} data-part="memo-home" data-home-id={group.homeId} aria-label={homeName(homes, group.homeId)}
          style={{ display: 'grid', gap: 6 }}>
          <h3 style={{ margin: '4px 0 0', fontSize: '1em' }}>{homeName(homes, group.homeId)} <span style={{ fontWeight: 'normal', color: '#6b7280' }}>{group.rows.length}개</span></h3>
          {list(group.rows)}
        </section>
      ))}
    </section>
  )
}

const homeName = (homes: Readonly<Record<string, string>>, id: string) => (Object.hasOwn(homes, id) ? homes[id]! : '알 수 없는 집')

interface Row { view: MemoView; deleted: boolean }

interface FiltersProps {
  views: MemoView[]
  memos: Memo[]
  homes: Readonly<Record<string, string>>
  fixedHome: string | undefined
  filter: MemoFilter
  onChange: (filter: MemoFilter) => void
}

const ALL = ''

function Filters({ views, memos, homes, fixedHome, filter, onChange }: FiltersProps) {
  const rooms = roomOptions(fixedHome === undefined && filter.homeId !== undefined
    ? views.filter((v) => v.memo.homeId === filter.homeId)
    : views)
  const authors = authorOptions(memos)
  const homeIds = [...new Set(memos.map((m) => m.homeId))]
  const roomValue = filter.room === undefined ? ALL : filter.room === 'none' ? 'none' : JSON.stringify([filter.room.homeId, filter.room.id])
  const set = <K extends keyof MemoFilter>(key: K, value: MemoFilter[K] | undefined) => {
    const next = { ...filter }
    if (value === undefined) delete next[key]
    else next[key] = value
    // 다른 집으로 바꾸면 이전 집의 방 거르기는 뜻이 없다.
    if (key === 'homeId' && typeof next.room === 'object' && next.room.homeId !== value) delete next.room
    onChange(next)
  }
  const id = useId()
  return (
    <div data-part="memo-filters" role="group" aria-label="메모 거르기" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 12px' }}>
      {fixedHome === undefined && (
        <Select id={`${id}-home`} label="집" value={filter.homeId ?? ALL}
          onChange={(v) => set('homeId', v === ALL ? undefined : v)}
          options={homeIds.map((h) => [h, homes[h] ?? '알 수 없는 집'])} />
      )}
      <Select id={`${id}-room`} label="방" value={roomValue}
        onChange={(v) => set('room', v === ALL ? undefined : v === 'none' ? 'none' : toRoom(v))}
        options={[
          ...rooms.map((r): [string, string] => [JSON.stringify([r.homeId, r.id]),
            fixedHome === undefined && filter.homeId === undefined ? `${homes[r.homeId] ?? '알 수 없는 집'} · ${r.name}` : r.name]),
          ['none', '방 없음'],
        ]} />
      <Select id={`${id}-category`} label="대상" value={filter.category ?? ALL}
        onChange={(v) => set('category', v === ALL ? undefined : memoCategories.find((c) => c === v))}
        options={memoCategories.map((c) => [c, categoryNames[c]])} />
      {filter.target && (
        <button type="button" data-part="memo-target-filter" style={buttonStyle} onClick={() => set('target', undefined)}>
          대상 하나만 보는 중 · 해제
        </button>
      )}
      <Select id={`${id}-author`} label="작성자" value={filter.authorId ?? ALL}
        onChange={(v) => set('authorId', v === ALL ? undefined : v)}
        options={authors.map((a) => [a.id, a.name])} />
      <Select id={`${id}-done`} label="완료" value={filter.done === undefined ? ALL : String(filter.done)}
        onChange={(v) => set('done', v === ALL ? undefined : v === 'true')}
        options={[['false', '할 일'], ['true', '완료']]} />
    </div>
  )
}

function toRoom(value: string): MemoFilter['room'] {
  const [homeId, id] = JSON.parse(value) as [string, string]
  return { homeId, id }
}

function Select({ id, label, value, options, onChange }: {
  id: string; label: string; value: string; options: [string, string][]; onChange: (value: string) => void
}) {
  return (
    <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} style={{ minHeight: 36, font: 'inherit' }}>
        <option value={ALL}>전체</option>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </span>
  )
}

interface MemoItemProps {
  view: MemoView
  /** 고치는 사이 다른 곳에서 지운 메모. 쓰던 글을 새 메모로 저장하거나 버린다. */
  deleted: boolean
  store: MemoStore
  onNavigate: ((navigation: MemoNavigation) => void) | undefined
  onOpenLink: ((url: string) => void) | undefined
  can: MemoPermissions
  draft: Draft | null
  onDraftChange: (draft: Draft | null) => void
}

interface Draft {
  draft: string
  /** 고치기 시작할 때의 본문. 그사이 다른 곳에서 고쳤는지 확인한다. */
  base: string
  /** 저장하려 할 때 다른 곳에서 고쳐 두었던 본문 */
  theirs?: string
  /** 고치기 시작할 때의 메모. 그사이 지워지면 이것으로 보이고 새 메모를 만든다. */
  snapshot: Memo
  /** 지워진 메모를 새 메모로 저장할 때의 id. 다시 시도해도 하나만 생기게 한 번 정한다. */
  newId: string
}

function MemoItem({ view, deleted, store, onNavigate, onOpenLink, can, draft: editing, onDraftChange }: MemoItemProps) {
  const { memo, place, missing } = view
  const setEditing = (next: Draft | null | ((old: Draft | null) => Draft | null)) =>
    onDraftChange(typeof next === 'function' ? next(editing) : next)
  const [confirming, setConfirming] = useState(false)
  // 저장이 끝나기 전에도 누른 대로 보인다. 실패하면 저장된 값으로 돌아가고 오류를 보인다.
  // 저장이 끝나도 목록은 저장소를 다시 읽은 뒤에야 바뀌므로, 목록이 저장한 때(updatedAt)까지 따라올 때까지 누른 값을 보인다.
  // 그 사이 누른 값을 놓으면 체크 상자가 잠깐 이전 값으로 되돌아간다.
  const [doneDraft, setDoneDraft] = useState<{ done: boolean; savedAt?: number } | null>(null)
  const pendingDone = doneDraft && !(doneDraft.savedAt !== undefined && memo.updatedAt >= doneDraft.savedAt) ? doneDraft.done : null
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const field = useId()
  const category = categoryNames[categoryOf(view)]
  const title = memo.target.kind === 'home' ? category : `${category}${place?.label ? `: ${place.label}` : ''}`

  const act = async (work: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await work()
      return true
    } catch (e) {
      if (e instanceof MemoError && e.code === 'CONFLICT' && e.current) {
        const theirs = e.current.text
        // 다른 곳의 글을 보여 주고, 다시 저장하면 그 글을 바탕으로 내 글이 남는다. 쓰던 글은 그대로 둔다.
        setEditing((old) => old && { ...old, base: theirs, theirs })
      }
      setError(errorMessage(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    if (!editing || !editing.draft.trim()) return
    const { draft, newId } = editing
    const ok = await act(() => deleted
      ? store.create({ id: newId, homeId: memo.homeId, target: memo.target, place: memo.place, text: draft, author: memo.author, origin: memo.origin })
      : store.update(memo.id, { text: draft }, { text: editing.base }))
    if (ok) setEditing(null)
  }

  return (
    <li data-part="memo" data-memo-id={memo.id} data-done={memo.done || undefined} data-missing={missing || undefined}
      data-deleted={deleted || undefined}
      style={{ border: '1px solid #d1d5db', borderRadius: 8, padding: 10, background: memo.done ? '#f3f4f6' : '#fff', display: 'grid', gap: 6 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 10px', alignItems: 'center', fontSize: '0.9em', color: '#4b5563' }}>
        <span data-part="memo-target">{title}</span>
        {memo.target.kind !== 'room' && place && place.rooms.length > 0 && <span data-part="memo-rooms">{place.rooms.map((r) => r.name).join(', ')}</span>}
        {missing && <strong data-part="memo-missing" style={{ color: '#b45309' }}>대상 없음</strong>}
        <span>{memo.author?.name ?? '작성자 없음'}</span>
        <time dateTime={new Date(memo.updatedAt).toISOString()}>{new Date(memo.updatedAt).toLocaleString('ko-KR')}</time>
      </div>
      {editing ? (
        <div style={{ display: 'grid', gap: 6 }}>
          <label htmlFor={field} style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>메모 고치기</label>
          <textarea id={field} value={editing.draft} maxLength={MEMO_LIMITS.text} rows={3}
            onChange={(e) => setEditing({ ...editing, draft: e.target.value })}
            style={{ font: 'inherit', padding: 8, resize: 'vertical' }} />
          {editing.theirs !== undefined && (
            <div data-part="memo-theirs" style={{ borderLeft: '3px solid #b45309', paddingLeft: 8 }}>
              <p style={{ margin: 0 }}>다른 곳에서 고친 내용:</p>
              <MemoText text={editing.theirs} onOpenLink={onOpenLink} />
            </div>
          )}
        </div>
      ) : <MemoText text={memo.text} onOpenLink={onOpenLink} />}
      {deleted && <p role="alert" data-part="memo-deleted" style={{ margin: 0, color: '#b45309' }}>
        고치는 사이 다른 곳에서 이 메모를 지웠습니다. 쓰던 글을 새 메모로 저장하거나 버리세요.</p>}
      {error && <p role="alert" data-part="memo-error" style={{ margin: 0, color: '#b91c1c' }}>{error}</p>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        {can.done ? (
          <label style={{ display: 'flex', gap: 4, alignItems: 'center', minHeight: 40 }}>
            <input type="checkbox" checked={pendingDone ?? memo.done} disabled={busy || deleted}
              onChange={(e) => {
                const done = e.target.checked
                let savedAt: number | undefined
                setDoneDraft({ done })
                void act(async () => { savedAt = (await store.setDone(memo.id, done)).updatedAt })
                  .then((ok) => setDoneDraft(ok && savedAt !== undefined ? { done, savedAt } : null))
              }} />
            완료
          </label>
        ) : <span data-part="memo-done">{memo.done ? '완료' : '할 일'}</span>}
        {onNavigate && !editing && (
          <button type="button" style={buttonStyle} onClick={() => onNavigate(navigationOf(view))}>위치로 이동</button>
        )}
        {editing ? (
          <>
            <button type="button" style={buttonStyle} disabled={busy || !editing.draft.trim()} onClick={() => void save()}>
              {deleted ? '새 메모로 저장' : editing.theirs === undefined ? '저장' : '내 글로 저장'}
            </button>
            <button type="button" style={buttonStyle} disabled={busy} onClick={() => {
              setEditing(null)
              setError('')
            }}>{deleted ? '버리기' : '취소'}</button>
          </>
        ) : can.edit && (
          <button type="button" style={buttonStyle} disabled={busy}
            onClick={() => setEditing({ draft: memo.text, base: memo.text, snapshot: memo, newId: newMemoId() })}>고치기</button>
        )}
        {!editing && can.remove && (confirming ? (
          <>
            <button type="button" style={{ ...buttonStyle, color: '#b91c1c' }} disabled={busy}
              onClick={() => void act(() => store.remove(memo.id)).then(() => setConfirming(false))}>정말 지우기</button>
            <button type="button" style={buttonStyle} onClick={() => setConfirming(false)}>지우지 않기</button>
          </>
        ) : (
          <button type="button" style={buttonStyle} disabled={busy} onClick={() => setConfirming(true)}>지우기</button>
        ))}
      </div>
    </li>
  )
}
