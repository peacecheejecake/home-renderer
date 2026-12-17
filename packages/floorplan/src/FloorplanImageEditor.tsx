import { useEffect, useEffectEvent, useState } from 'react'
import { releaseCanvas, type ImageResult } from './canvas.ts'
import { CorrectionEditor } from './CorrectionEditor.tsx'
import { FloorplanImageError } from './errors.ts'
import { openImageFile, type OpenedFile } from './open.ts'
import { PdfPagePicker } from './PdfPagePicker.tsx'
import './editor.css'

export interface FloorplanImageEditorProps {
  /** 사용자가 고른 파일. 다른 파일로 바꾸면 처음부터 다시 시작한다. */
  file: Blob
  /** 결과의 긴 변 한도. 기본값이자 최댓값은 MAX_SIDE다. */
  maxSide?: number | undefined
  onComplete: (result: ImageResult) => void
  onCancel: () => void
  /** 화면에도 안내가 나오므로 기록 등이 필요할 때만 쓴다. */
  onError?: ((error: FloorplanImageError) => void) | undefined
}

/** 파일을 열어 자르기, 회전, 원근 보정을 하는 화면. 부모의 크기를 채운다. */
export function FloorplanImageEditor(props: FloorplanImageEditorProps) {
  const [session, setSession] = useState({ file: props.file, id: 0 })
  if (session.file !== props.file) setSession({ file: props.file, id: session.id + 1 })
  return (
    <section className="fpi" aria-label="평면도 이미지 보정">
      <Session key={session.id} {...props} onRetry={() => setSession({ ...session, id: session.id + 1 })} />
    </section>
  )
}

const RETRYABLE = new Set(['DECODER', 'MEMORY', 'UNREADABLE'])

function Session({ file, maxSide, onComplete, onCancel, onError, onRetry }: FloorplanImageEditorProps & { onRetry: () => void }) {
  const [opened, setOpened] = useState<OpenedFile | null>(null)
  const [page, setPage] = useState<number | null>(null)
  const [source, setSource] = useState<HTMLCanvasElement | null>(null)
  const [error, setError] = useState<FloorplanImageError | null>(null)

  const fail = useEffectEvent((cause: unknown) => {
    const known = cause instanceof FloorplanImageError ? cause : new FloorplanImageError('CORRUPT', cause)
    setError(known)
    onError?.(known)
  })

  useEffect(() => {
    const abort = new AbortController()
    let current: OpenedFile | undefined
    openImageFile(file, { signal: abort.signal }).then((result) => {
      if (abort.signal.aborted) return result.close()
      current = result
      setOpened(result)
      if (result.pageCount === 1) setPage(1)
    }).catch((cause: unknown) => { if (!abort.signal.aborted) fail(cause) })
    return () => {
      abort.abort()
      current?.close()
    }
  }, [file])

  useEffect(() => {
    if (!opened || page === null) return
    const abort = new AbortController()
    let canvas: HTMLCanvasElement | undefined
    opened.decode({ page, signal: abort.signal }).then((result) => {
      if (abort.signal.aborted) return releaseCanvas(result)
      canvas = result
      setSource(result)
    }).catch((cause: unknown) => { if (!abort.signal.aborted) fail(cause) })
    return () => {
      abort.abort()
      if (canvas) releaseCanvas(canvas)
    }
  }, [opened, page])

  if (error) {
    return (
      <div className="fpi-message" role="alert">
        <p>{error.message}</p>
        <div className="fpi-row">
          {opened && opened.pageCount > 1 && (
            <button type="button" onClick={() => { setError(null); setSource(null); setPage(null) }}>다른 쪽 고르기</button>
          )}
          {RETRYABLE.has(error.code) && <button type="button" onClick={onRetry}>다시 시도</button>}
          <button type="button" onClick={onCancel}>닫기</button>
        </div>
      </div>
    )
  }
  if (opened && page === null) return <PdfPagePicker file={opened} onPick={setPage} onCancel={onCancel} />
  if (!opened || !source) {
    return (
      <div className="fpi-message">
        <p role="status">파일을 여는 중입니다…</p>
        <button type="button" onClick={onCancel}>취소</button>
      </div>
    )
  }
  return (
    <CorrectionEditor
      source={source}
      format={opened.format}
      maxSide={maxSide}
      onComplete={onComplete}
      onCancel={onCancel}
      onError={onError}
      onChangePage={opened.pageCount > 1 ? () => { setSource(null); setPage(null) } : undefined}
    />
  )
}
