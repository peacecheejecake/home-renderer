import { useEffect, useRef, useState } from 'react'
import { releaseCanvas } from './canvas.ts'
import type { OpenedFile } from './open.ts'

interface PdfPagePickerProps {
  file: OpenedFile
  onPick: (page: number) => void
  onCancel: () => void
}

export function PdfPagePicker({ file, onPick, onCancel }: PdfPagePickerProps) {
  return (
    <>
      <h2 className="fpi-title">평면도가 있는 쪽을 고르세요</h2>
      <ul className="fpi-pages">
        {Array.from({ length: file.pageCount }, (_, i) => i + 1).map((page) => (
          <li key={page}>
            <button type="button" aria-label={`${page}쪽`} onClick={() => onPick(page)}>
              <Thumbnail file={file} page={page} />
              <span>{page}</span>
            </button>
          </li>
        ))}
      </ul>
      <footer className="fpi-footer">
        <span>모두 {file.pageCount}쪽</span>
        <button type="button" onClick={onCancel}>취소</button>
      </footer>
    </>
  )
}

/** 쪽이 많아도 느려지지 않게 화면에 보일 때만 그리고, 벗어나면 비운다. */
function Thumbnail({ file, page }: { file: OpenedFile; page: number }) {
  const host = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry!.isIntersecting), { rootMargin: '200px' })
    observer.observe(host.current!)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!visible) return
    const abort = new AbortController()
    let canvas: HTMLCanvasElement | undefined
    file.decode({ page, maxSide: 360, signal: abort.signal }).then((result) => {
      if (abort.signal.aborted) return releaseCanvas(result)
      canvas = result
      host.current?.replaceChildren(result)
    }).catch(() => { if (!abort.signal.aborted) setFailed(true) })
    return () => {
      abort.abort()
      if (!canvas) return
      canvas.remove()
      releaseCanvas(canvas)
    }
  }, [file, page, visible])

  // 캔버스는 React 밖에서 넣으므로 안내 문구와 같은 요소에 두지 않는다
  return (
    <span className="fpi-thumbnail">
      <span ref={host} className="fpi-thumbnail-image" />
      {failed && <span>미리 볼 수 없음</span>}
    </span>
  )
}
