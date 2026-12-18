import { useId, useState } from 'react'
import { categoryNames, categoryOf } from './filter.ts'
import { MEMO_LIMITS, newMemoId, sameMemo, type Memo, type MemoAuthor, type MemoPlace, type MemoTarget } from './model.ts'
import { MemoError, type MemoStore } from './store.ts'

export interface MemoComposerProps {
  store: MemoStore
  homeId: string
  /** 메모를 붙일 대상. 앱의 선택에서 만든다. */
  target: MemoTarget
  /** 대상의 지금 위치. 집 전체 메모는 null */
  place: MemoPlace | null
  author?: MemoAuthor | null
  origin?: Memo['origin']
  onCreated?: (memo: Memo) => void
}

/**
 * 새 메모 쓰기. 저장에 실패하면 쓰던 글을 그대로 두고 다시 저장할 수 있다.
 * 다시 저장할 때 같은 id를 쓰므로, 응답만 받지 못했던 경우에도 메모가 두 개 생기지 않는다.
 */
export function MemoComposer({ store, homeId, target, place, author = null, origin = null, onCreated }: MemoComposerProps) {
  const [text, setText] = useState('')
  const [id, setId] = useState(newMemoId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const field = useId()
  // 위치를 모르는 배치는 가구인지 빈 공간인지 알 수 없다.
  const kind = target.kind === 'placement' && !place ? '배치' : categoryNames[categoryOf({ memo: { target } as Memo, place })]
  const label = target.kind === 'home' ? kind : `${kind}${place?.label ? `: ${place.label}` : ''}`

  const submit = async () => {
    if (busy || !text.trim()) return
    setBusy(true)
    setError('')
    try {
      let memo = await store.create({ id, homeId, target, place, text, author, origin })
      // 앞선 시도가 실제로는 저장되었고 그 뒤 글이나 대상을 고쳤다면 지금 내용으로 맞춘다.
      if (memo.text !== text || !sameMemo(memo.target, target)) {
        memo = await store.update(id, { text, target, place })
      }
      setText('')
      setId(newMemoId())
      onCreated?.(memo)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form data-part="memo-composer" aria-label="메모 쓰기" style={{ display: 'grid', gap: 6 }}
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}>
      <label htmlFor={field}>메모 대상: <strong data-part="memo-target">{label}</strong></label>
      <textarea id={field} value={text} maxLength={MEMO_LIMITS.text} rows={3} placeholder="메모 내용"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            void submit()
          }
        }}
        style={{ font: 'inherit', padding: 8, minHeight: 64, resize: 'vertical' }} />
      {error && <p role="alert" data-part="memo-error" style={{ margin: 0, color: '#b91c1c' }}>{error}</p>}
      <div>
        <button type="submit" disabled={busy || !text.trim()} style={buttonStyle}>{busy ? '저장 중…' : '메모 저장'}</button>
      </div>
    </form>
  )
}

export const buttonStyle = { minHeight: 40, padding: '0 12px', font: 'inherit' } as const

export function errorMessage(error: unknown): string {
  if (error instanceof MemoError) {
    switch (error.code) {
      case 'CONFLICT': return '그사이 다른 곳에서 이 메모를 고쳤습니다.'
      case 'NOT_FOUND': return '메모가 지워졌습니다.'
      case 'INVALID': return '메모 내용을 저장할 수 없습니다. 길이를 확인하세요.'
      case 'DUPLICATE': return '같은 메모가 이미 있습니다.'
      case 'FORBIDDEN': return '이 메모를 바꿀 권한이 없습니다.'
      default: break
    }
  }
  return '메모를 저장하지 못했습니다. 쓰던 글은 남아 있으니 다시 시도하세요.'
}
