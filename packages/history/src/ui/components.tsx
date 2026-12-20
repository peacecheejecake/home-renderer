import { useId, useState, type CSSProperties, type FormEvent } from 'react'
import {
  HISTORY_LIMITS, authorLabel, branchNameProblem, messageProblem, type Branch, type Commit, type CommitKind,
} from '../model.ts'
import { shortId } from '../plan.ts'

const KIND_LABEL: Record<CommitKind, string | null> = {
  commit: null, auto: '자동 커밋', revert: '되돌리기', replace: '다른 브랜치로 바꿈', merge: '병합',
}

const timeFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
export const formatCommitTime = (time: number) => timeFormat.format(time)

const button: CSSProperties = {
  minHeight: 40, padding: '0 12px', borderWidth: 1, borderStyle: 'solid', borderColor: '#9ca3af', borderRadius: 6, background: '#fff', font: 'inherit',
  color: 'inherit', cursor: 'pointer', touchAction: 'manipulation',
}
const primary: CSSProperties = { ...button, background: '#1f2937', borderColor: '#1f2937', color: '#fff' }
const errorText: CSSProperties = { color: '#b91c1c', margin: 0 }

export interface CommitListProps {
  commits: readonly Commit[]
  hasMore: boolean
  loading: boolean
  error?: string | null
  onLoadMore(): void
  selectedId: string | null
  onSelect(commit: Commit): void
  /** 브랜치의 마지막 커밋. "최신" 표시를 붙인다 */
  headId?: string | null
  /** 지금 화면에 열어 둔 과거 시점 */
  viewingId?: string | null
}

/** 커밋 목록. 최신 순이며 작성자, 공동 작성자, 시각, 메시지, 부모를 보여준다. */
export function CommitList(props: CommitListProps) {
  const { commits, hasMore, loading, error, onLoadMore, selectedId, onSelect, headId, viewingId } = props
  return (
    <section aria-label="커밋 목록" style={{ display: 'grid', gap: 8 }}>
      {commits.length === 0 && !loading && !error && <p style={{ margin: 0, color: '#6b7280' }}>아직 커밋이 없습니다.</p>}
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4 }}>
        {commits.map((commit) => {
          const selected = commit.id === selectedId
          const kind = KIND_LABEL[commit.kind]
          return (
            <li key={commit.id}>
              <button type="button" aria-pressed={selected} data-commit={commit.id} onClick={() => onSelect(commit)}
                style={{
                  ...button, width: '100%', textAlign: 'left', padding: '8px 12px', display: 'grid', gap: 2,
                  background: selected ? '#e0e7ff' : '#fff', borderColor: selected ? '#4f46e5' : '#d1d5db',
                }}>
                <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                  {commit.message}
                  {kind && <span style={badge}>{kind}</span>}
                  {commit.id === headId && <span style={badge}>최신</span>}
                  {commit.id === viewingId && <span style={{ ...badge, background: '#fef3c7' }}>보는 중</span>}
                </span>
                <span style={{ color: '#4b5563', fontSize: 13 }}>
                  {authorLabel(commit.author)}
                  {commit.coAuthors.length > 0 && ` · 함께: ${commit.coAuthors.map(authorLabel).join(', ')}`}
                </span>
                <span style={{ color: '#6b7280', fontSize: 12 }}>
                  <time dateTime={new Date(commit.createdAt).toISOString()}>{formatCommitTime(commit.createdAt)}</time>
                  {' · '}<code>{shortId(commit.id)}</code>
                  {' · 부모 '}{commit.parents.length ? commit.parents.map((p) => <code key={p}>{shortId(p)}</code>) : '없음'}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
      {error && <p role="alert" style={errorText}>목록을 불러오지 못했습니다: {error}</p>}
      {(hasMore || error) && (
        <button type="button" style={button} disabled={loading} onClick={onLoadMore}>
          {error ? '다시 불러오기' : '더 보기'}
        </button>
      )}
      {loading && <p role="status" style={{ margin: 0, color: '#6b7280' }}>불러오는 중…</p>}
    </section>
  )
}

const badge: CSSProperties = {
  marginLeft: 6, padding: '1px 6px', borderRadius: 4, background: '#f3f4f6', fontSize: 12, fontWeight: 400,
}

export interface BranchPickerProps {
  branches: readonly Branch[]
  value: string
  onChange(id: string): void
  label?: string
  disabled?: boolean
}

export function BranchPicker({ branches, value, onChange, label = '브랜치', disabled }: BranchPickerProps) {
  return (
    <label style={{ display: 'flex', gap: 6, alignItems: 'center', minHeight: 40 }}>
      {label}
      <select aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}
        style={{ ...button, padding: '0 8px' }}>
        {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
      </select>
    </label>
  )
}

export interface CommitFormProps {
  /** 커밋할 수 없는 이유. 있으면 막고 보여준다(끊김, 읽기 전용 등) */
  blockedReason?: string | null
  /** 실패하면 던진다. 쓰던 메시지는 남는다 */
  onCommit(message: string): Promise<void>
}

/** 메시지를 적어 작업본을 커밋한다(VC-1). */
export function CommitForm({ blockedReason, onCommit }: CommitFormProps) {
  const id = useId()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const problem = messageProblem(message)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (problem || busy || blockedReason) return
    setBusy(true)
    setError(null)
    onCommit(message.trim()).then(
      () => { setMessage(''); setBusy(false) },
      (reason: unknown) => { setError(reason instanceof Error ? reason.message : String(reason)); setBusy(false) },
    )
  }
  return (
    <form aria-label="커밋" onSubmit={submit} style={{ display: 'grid', gap: 6 }}>
      <label htmlFor={id}>커밋 메시지</label>
      <textarea id={id} value={message} rows={2} maxLength={HISTORY_LIMITS.message * 2} disabled={busy}
        onChange={(event) => setMessage(event.target.value)} style={{ font: 'inherit', padding: 8 }} />
      {message.trim() && problem && <p style={errorText}>{problem}</p>}
      {blockedReason && <p role="status" style={{ margin: 0, color: '#6b7280' }}>{blockedReason}</p>}
      {error && <p role="alert" style={errorText}>커밋하지 못했습니다: {error}</p>}
      <button type="submit" style={primary} disabled={Boolean(problem || busy || blockedReason)}>
        {busy ? '커밋하는 중…' : '커밋'}
      </button>
    </form>
  )
}

export interface CommitDetailProps {
  commit: Commit
  /** 이 커밋을 고른 브랜치 */
  branch: Branch
  /** 지금 편집 중인 브랜치 */
  currentBranch: Branch
  branches: readonly Branch[]
  /** 이 커밋이 지금 브랜치의 이력에 있는지. 아니면 되돌리기 대신 "바꾸기"가 된다 */
  onCurrentBranch: boolean
  /** 브랜치 만들기와 되돌리기를 막는 이유(읽기 전용, 끊김 등) */
  blockedReason?: string | null
  viewing: boolean
  onView(commit: Commit | null): void
  onCreateBranch(name: string, from: Commit): Promise<void>
  /** 되돌리기를 누르면 확인 창에 보일 설명을 계산한다 */
  previewRevert(commit: Commit): Promise<string[]>
  onRevert(commit: Commit): Promise<void>
}

/** 고른 커밋의 동작: 과거 보기, 여기서 브랜치 만들기, 되돌리기 또는 바꾸기 */
export function CommitDetail(props: CommitDetailProps) {
  const { commit, branch, currentBranch, branches, onCurrentBranch, blockedReason, viewing } = props
  const nameId = useId()
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<string[] | null>(null)
  const nameProblem = branchNameProblem(name, branches)
  const revertLabel = onCurrentBranch
    ? `${currentBranch.name}을(를) 이 시점으로 되돌리기`
    : `이 커밋으로 ${currentBranch.name} 바꾸기`

  const run = (task: () => Promise<void>, done?: () => void) => {
    setBusy(true)
    setError(null)
    task().then(
      () => { setBusy(false); done?.() },
      (reason: unknown) => { setBusy(false); setError(reason instanceof Error ? reason.message : String(reason)) },
    )
  }

  return (
    <section aria-label="커밋 동작" style={{ display: 'grid', gap: 8, padding: 12, border: '1px solid #d1d5db', borderRadius: 8, background: '#fff' }}>
      <div style={{ overflowWrap: 'anywhere' }}>
        <strong>{commit.message}</strong> <code>{shortId(commit.id)}</code>
        <div style={{ color: '#6b7280', fontSize: 13 }}>{branch.name} · {formatCommitTime(commit.createdAt)}</div>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <button type="button" style={viewing ? primary : button} aria-pressed={viewing}
          onClick={() => props.onView(viewing ? null : commit)}>
          {viewing ? '과거 보기 닫기' : '이 시점 보기'}
        </button>
        <button type="button" style={button} disabled={Boolean(blockedReason) || busy}
          aria-expanded={creating} onClick={() => setCreating(!creating)}>여기서 브랜치 만들기</button>
        <button type="button" style={button} disabled={Boolean(blockedReason) || busy}
          onClick={() => run(async () => setPreview(await props.previewRevert(commit)))}>{revertLabel}</button>
      </div>
      {blockedReason && <p role="status" style={{ margin: 0, color: '#6b7280' }}>{blockedReason}</p>}
      {creating && !blockedReason && (
        <form aria-label="브랜치 만들기" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}
          onSubmit={(event) => {
            event.preventDefault()
            if (nameProblem || busy) return
            run(() => props.onCreateBranch(name.trim(), commit), () => { setName(''); setCreating(false) })
          }}>
          <label htmlFor={nameId}>새 브랜치 이름</label>
          <input id={nameId} value={name} onChange={(event) => setName(event.target.value)} disabled={busy}
            style={{ ...button, cursor: 'text' }} />
          <button type="submit" style={primary} disabled={Boolean(nameProblem) || busy}>만들기</button>
          {name.trim() && nameProblem && <p style={{ ...errorText, width: '100%' }}>{nameProblem}</p>}
        </form>
      )}
      {preview && (
        <div role="alertdialog" aria-label="되돌리기 확인" style={{ display: 'grid', gap: 6, padding: 8, background: '#fef3c7', borderRadius: 6 }}>
          {preview.map((line) => <p key={line} style={{ margin: 0 }}>{line}</p>)}
          <p style={{ margin: 0 }}>접속한 사람에게 알린 뒤 실행합니다.</p>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" style={primary} disabled={busy}
              onClick={() => run(() => props.onRevert(commit), () => setPreview(null))}>실행</button>
            <button type="button" style={button} disabled={busy} onClick={() => setPreview(null)}>취소</button>
          </div>
        </div>
      )}
      {error && <p role="alert" style={errorText}>{error}</p>}
    </section>
  )
}
