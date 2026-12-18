import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { LIBRARY_LIMITS, type LibraryPhoto } from '../model.ts'
import type { CropRect, PhotoInput } from './fields.tsx'

/**
 * 한 가구의 사진들(FN-10 일부). 여러 장을 묶고 대표를 고르고, 하나를 크게 띄워 보면서 치수를 적는다.
 * 사진 고르기와 저장은 주입받은 PhotoInput이 한다. 지우기는 양식의 목록에서만 빼며 이미지 자체는 지우지 않는다.
 */
export function PhotosEditor({ photos, primary, input, url, viewing, onView, onChange, onCrop, busy }: {
  photos: readonly LibraryPhoto[]
  primary: string | undefined
  input: PhotoInput | undefined
  url(imageId: string): string | null | undefined
  viewing: string | undefined
  onView(imageId: string | undefined): void
  onChange(photos: LibraryPhoto[], primary: string | undefined): void
  /** opener는 누른 버튼이다. 닫을 때 초점을 돌려준다(WebKit은 누른 버튼에 초점을 주지 않아 activeElement로는 알 수 없다). */
  onCrop(photo: LibraryPhoto, opener: HTMLElement): void
  busy: boolean
}) {
  const ids = useId()
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const room = LIBRARY_LIMITS.photos - photos.length
  return (
    <fieldset>
      <legend>사진</legend>
      <p className="hrf-hint">같은 상품의 사진과 스크린샷을 여러 장 묶습니다. 대표 사진만 놓은 가구와 함께 집에 들어갑니다.</p>
      {photos.length > 0 && (
        <ul className="hrf-photos" aria-label="이 가구의 사진">
          {photos.map((photo, index) => {
            const src = url(photo.imageId)
            const isPrimary = photo.imageId === primary
            return (
              <li key={photo.imageId} data-primary={isPrimary || undefined} data-photo={photo.imageId}>
                {src ? <img src={src} alt={`사진 ${index + 1}${isPrimary ? ' (대표)' : ''}`} />
                  : <span className="hrf-hint" style={{ height: 99, display: 'grid', placeItems: 'center' }}>{src === null ? '사진을 찾을 수 없습니다' : '불러오는 중'}</span>}
                <label>
                  <input type="radio" name={`${ids}-primary`} checked={isPrimary} onChange={() => onChange([...photos], photo.imageId)} />
                  대표 사진
                </label>
                <div className="hrf-row">
                  <button type="button" aria-pressed={viewing === photo.imageId} aria-label={`사진 ${index + 1} 보며 적기`}
                    onClick={() => onView(viewing === photo.imageId ? undefined : photo.imageId)}>보며 적기</button>
                  {input?.crop && <button type="button" aria-label={`사진 ${index + 1} 자르기`} aria-disabled={busy || undefined} onClick={(e) => { if (!busy) onCrop(photo, e.currentTarget) }}>자르기</button>}
                  <button type="button" data-danger="" aria-label={`사진 ${index + 1} 빼기`} onClick={() => {
                    const rest = photos.filter((p) => p.imageId !== photo.imageId)
                    if (viewing === photo.imageId) onView(undefined)
                    onChange(rest, isPrimary ? rest[0]?.imageId : primary)
                  }}>빼기</button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {input && (
        <div className="hrf-row" style={{ marginTop: 8 }}>
          <button type="button" disabled={room <= 0 || adding} onClick={async () => {
            setError(null)
            setAdding(true)
            try {
              const picked = await input.pick()
              const have = new Set(photos.map((p) => p.imageId))
              const fresh = picked.filter((p) => !have.has(p.imageId))
              const kept = fresh.slice(0, room)
              if (fresh.length > kept.length) setError(`사진은 ${LIBRARY_LIMITS.photos}장까지 넣을 수 있어 ${fresh.length - kept.length}장은 넣지 않았습니다`)
              if (kept.length > 0) {
                const next = [...photos, ...kept]
                onChange(next, primary ?? next[0]!.imageId)
                if (!viewing) onView(kept[0]!.imageId)
              }
            } catch (e) {
              setError(`사진을 넣지 못했습니다: ${String((e as Error)?.message ?? e)}`)
            } finally {
              setAdding(false)
            }
          }}>{adding ? '사진 넣는 중' : '사진 더하기'}</button>
          <span className="hrf-hint">{photos.length}/{LIBRARY_LIMITS.photos}장</span>
        </div>
      )}
      {error && <p className="hrf-problem" role="alert">{error}</p>}
    </fieldset>
  )
}

/**
 * 사진 직접 자르기(FN-9 일부). 끌어서 영역을 고르거나 네 값을 숫자로 적는다(키보드만으로도 된다).
 * 자른 픽셀을 만드는 것은 PhotoInput.crop이 한다.
 */
export function CropDialog({ photo, src, opener, onDone, onCancel }: {
  photo: LibraryPhoto
  /** 닫을 때 초점을 돌려줄 요소 */
  opener?: HTMLElement | null | undefined
  src: string
  onDone(rect: CropRect): void
  onCancel(): void
}) {
  const ids = useId()
  const [rect, setRect] = useState<CropRect>({ x: 0, y: 0, width: photo.width, height: photo.height })
  const image = useRef<HTMLImageElement>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const first = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // 닫으면 연 버튼으로 초점을 돌려준다.
    const back = opener ?? (document.activeElement as HTMLElement | null)
    first.current?.focus()
    return () => { if (back?.isConnected) back.focus() }
  }, [])
  const toImage = (e: ReactPointerEvent) => {
    const box = image.current!.getBoundingClientRect()
    const clamp = (v: number, max: number) => Math.round(Math.min(max, Math.max(0, v)))
    return { x: clamp(((e.clientX - box.left) / box.width) * photo.width, photo.width), y: clamp(((e.clientY - box.top) / box.height) * photo.height, photo.height) }
  }
  const set = (key: keyof CropRect, value: number) => setRect((r) => fit({ ...r, [key]: value }, photo))
  const valid = rect.width >= 1 && rect.height >= 1
  const full = rect.x === 0 && rect.y === 0 && rect.width === photo.width && rect.height === photo.height
  return (
    <div ref={dialog} className="hrf-dialog" role="dialog" aria-modal="true" aria-labelledby={`${ids}-title`} onKeyDown={(e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onCancel()
      } else if (e.key === 'Tab') {
        // 대화상자 안에서만 돈다.
        const items = [...dialog.current!.querySelectorAll<HTMLElement>('input, button:not(:disabled)')]
        const at = items.indexOf(document.activeElement as HTMLElement)
        const next = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at === items.length - 1 ? 0 : at + 1)
        e.preventDefault()
        items[next]?.focus()
      }
    }}>
      <div>
        <h2 id={`${ids}-title`}>사진 자르기</h2>
        <p className="hrf-hint">상품 부분만 남도록 사진 위를 끌어 고르세요. 상태 표시줄, 광고, 알림을 빼면 좋습니다. 원본 사진은 그대로 남습니다.</p>
        <div className="hrf-crop" data-part="crop-area"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            start.current = toImage(e)
          }}
          onPointerMove={(e) => {
            if (!start.current) return
            const p = toImage(e)
            const s = start.current
            setRect({ x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), width: Math.abs(p.x - s.x), height: Math.abs(p.y - s.y) })
          }}
          onPointerUp={() => { start.current = null }}
          onPointerCancel={() => { start.current = null }}>
          <img ref={image} src={src} alt="자를 사진" draggable={false} />
          <span className="hrf-crop-box" style={{
            left: `${(rect.x / photo.width) * 100}%`, top: `${(rect.y / photo.height) * 100}%`,
            width: `${(rect.width / photo.width) * 100}%`, height: `${(rect.height / photo.height) * 100}%`,
          }} />
        </div>
        <div className="hrf-row">
          {(['x', 'y', 'width', 'height'] as const).map((key, i) => (
            <div key={key} className="hrf-field hrf-length">
              <label htmlFor={`${ids}-${key}`}>{{ x: '왼쪽', y: '위', width: '너비', height: '높이' }[key]}(px)</label>
              <input ref={i === 0 ? first : undefined} id={`${ids}-${key}`} inputMode="numeric" value={rect[key]}
                onChange={(e) => set(key, Number(e.target.value.replace(/\D/g, '')) || 0)} />
            </div>
          ))}
        </div>
        {!valid && <p className="hrf-problem" role="alert">자를 영역이 없습니다. 사진 위를 끌어 주세요.</p>}
        <div className="hrf-actions">
          <button type="button" onClick={onCancel}>취소</button>
          <button type="button" onClick={() => setRect({ x: 0, y: 0, width: photo.width, height: photo.height })}>전체</button>
          <button type="button" data-main="" disabled={!valid || full} onClick={() => onDone(rect)}>자르기</button>
        </div>
      </div>
    </div>
  )
}

/** 사진 안으로 맞춘 영역 */
function fit(rect: CropRect, photo: LibraryPhoto): CropRect {
  const x = Math.min(Math.max(0, rect.x), photo.width - 1)
  const y = Math.min(Math.max(0, rect.y), photo.height - 1)
  return { x, y, width: Math.min(Math.max(0, rect.width), photo.width - x), height: Math.min(Math.max(0, rect.height), photo.height - y) }
}
