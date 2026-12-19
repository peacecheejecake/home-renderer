import type { FilePicker } from '@home-renderer/platform'
import type { Photo, Scene } from '@home-renderer/scene-core'
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { HomeImages } from '../state/images.ts'
import { Icon } from './icons.tsx'
import { Modal } from './Modal.tsx'

/** 화면에서 크게 보고 색을 찍기에 충분한 크기. 원본을 그대로 두면 사진 몇 장에 저장 공간이 빠르게 찬다. */
const PHOTO_SIDE = 2048

export const pickPhotos = (files: FilePicker) => files.pick({ accept: ['image/*', '.heic', '.heif'], multiple: true })

/** 휴대폰의 메모리를 넘지 않도록 한 장씩 바꿔 저장한다. 위치 등 부가 정보는 남기지 않는다. */
export async function storePhotos(
  list: readonly File[], images: HomeImages, report: { stopped(): boolean; progress(done: number): void; failed(file: File, error: unknown): void },
): Promise<Pick<Photo, 'imageId' | 'width' | 'height'>[]> {
  const stored: Pick<Photo, 'imageId' | 'width' | 'height'>[] = []
  for (const [index, file] of list.entries()) {
    if (report.stopped()) break
    report.progress(index)
    try {
      const { convertImageFile } = await import('@home-renderer/floorplan')
      const { blob, width, height } = await convertImageFile(file, { maxSide: PHOTO_SIDE })
      stored.push({ imageId: await images.add(blob), width, height })
    } catch (error) {
      report.failed(file, error)
    }
  }
  return stored
}

export function useImages(images: HomeImages) {
  useSyncExternalStore(images.subscribe, images.getVersion)
  return images.get
}

export function PhotoImage({ photo, images, alt }: { photo: Photo; images: HomeImages; alt: string }) {
  const url = useImages(images)(photo.imageId)
  if (!url) {
    const text = url === undefined ? '불러오는 중' : images.deleted?.(photo.imageId) ? '삭제된 사진' : '사진을 찾을 수 없습니다'
    return <span className="photo-missing">{text}</span>
  }
  return <img src={url} width={photo.width} height={photo.height} alt={alt} />
}

/** 방의 사진을 크게 본다. */
export function PhotoViewer({ photos, start, room, images, onDelete, onClose }: {
  photos: readonly Photo[]
  start: string
  room: string
  images: HomeImages
  /** 없으면 지우기를 감춘다(과거 시점과 고칠 수 없는 상태) */
  onDelete?: ((id: string) => void) | undefined
  onClose(): void
}) {
  const [index, setIndex] = useState(Math.max(0, photos.findIndex((p) => p.id === start)))
  const at = Math.min(index, photos.length - 1)
  const photo = photos[at]
  const move = (step: number) => setIndex((at + step + photos.length) % photos.length)
  if (!photo) return null
  return (
    <Modal title={`${room} 사진 ${at + 1}/${photos.length}`} className="wide" onClose={onClose} actions={(
      <>
        {onDelete && <button type="button" className="danger" onClick={() => onDelete(photo.id)}>사진 지우기</button>}
        {photos.length > 1 && <button type="button" onClick={() => move(-1)}>이전</button>}
        {photos.length > 1 && <button type="button" onClick={() => move(1)}>다음</button>}
        <button type="button" className="main" autoFocus onClick={onClose}>닫기</button>
      </>
    )}>
      <div className="photo-large"><PhotoImage photo={photo} images={images} alt={`${room} 사진 ${at + 1}`} /></div>
    </Modal>
  )
}

const SAMPLE = 2
const LOUPE = 96
const ZOOM = 8

/** 색을 찍을 수 있는 사진 하나 */
export interface PickablePhoto {
  key: string
  imageId: string
  width: number
  height: number
  /** 사진 고르기 버튼의 이름 */
  label: string
}

/** 방의 사진에서 바닥·벽·천장 색을 찍는다. 이 방의 사진을 먼저 보여주되 다른 방의 사진에서도 고를 수 있다. */
export function PhotoColorPicker({ scene, roomId, surface, images, suggestion, onPick, onAdd, onClose }: {
  scene: Scene
  roomId: string
  surface: string
  images: HomeImages
  /** 이 면에 사진으로 제안한 색과 그 근거(M4-9). 없으면 점 찍기만 한다 */
  suggestion?: SuggestedColor | null | undefined
  onPick(color: string): void
  onAdd(): void
  onClose(): void
}) {
  const photos = Object.values(scene.photos).sort((a, b) => Number(b.roomId === roomId) - Number(a.roomId === roomId))
    .map((p, i) => ({ key: p.id, imageId: p.imageId, width: p.width, height: p.height, label: `${scene.rooms[p.roomId]?.name || '방'} 사진 ${i + 1}` }))
  const getUrl = useImages(images)
  return (
    <ImageColorPicker title={`사진에서 ${surface} 색 고르기`} action={`이 색을 ${surface}에 쓰기`} photos={photos} url={getUrl} onPick={onPick} onClose={onClose}
      suggestion={suggestion && photos.some((p) => p.imageId === suggestion.evidence.imageId) ? suggestion : null}
      empty={(
        <div className="stack">
          <p>아직 올린 사진이 없습니다. 방 사진을 올리면 사진 속 색을 찍어 쓸 수 있습니다.</p>
          <button type="button" className="main" onClick={onAdd}>사진 올리기</button>
        </div>
      )} />
  )
}

/** 사진으로 제안한 색(M4-9)과 그 근거. 근거 영역은 그 사진의 픽셀 좌표다 */
export interface SuggestedColor {
  hex: string
  evidence: { imageId: string; region: readonly { x: number; y: number }[] }
}

/**
 * 사진의 한 점을 찍어 색을 고른다. 작은 얼룩에 흔들리지 않게 주위 픽셀의 평균을 쓴다.
 * 사진으로 제안한 색이 있으면 함께 보이고, 누르면 그 색을 고르고 근거 사진 위에 근거 영역을 그린다(M4-9).
 */
export function ImageColorPicker({ title, action, photos, url: getUrl, onPick, onClose, empty, suggestion }: {
  title: string
  /** 고른 색을 쓰는 버튼의 이름 */
  action: string
  photos: readonly PickablePhoto[]
  /** 사진 주소. 불러오는 중이면 undefined, 찾을 수 없으면 null */
  url(imageId: string): string | null | undefined
  onPick(color: string): void
  onClose(): void
  /** 사진이 없을 때 보여줄 것 */
  empty: ReactNode
  suggestion?: SuggestedColor | null | undefined
}) {
  const [chosen, setChosen] = useState<string | null>(null)
  /** 제안 색을 눌러 근거 영역을 보이는 중 */
  const [showing, setShowing] = useState(false)
  const photo = photos.find((p) => p.key === chosen) ?? photos[0]
  const url = photo && getUrl(photo.imageId)
  const [loaded, setLoaded] = useState<{ url: string; canvas: HTMLCanvasElement } | null>(null)
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null)
  const [color, setColor] = useState<string | null>(null)
  const loupe = useRef<HTMLCanvasElement>(null)
  const source = loaded && loaded.url === url ? loaded.canvas : null
  useEffect(() => {
    setPoint(null)
    if (!showing) setColor(null)
    if (!url) return
    let live = true
    const image = new Image()
    image.src = url
    image.decode().then(() => {
      if (!live) return
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      canvas.getContext('2d', { willReadFrequently: true })!.drawImage(image, 0, 0)
      setLoaded({ url, canvas })
    }, () => {})
    return () => { live = false }
  }, [url])

  const sample = (x: number, y: number) => {
    if (!source) return
    const cx = Math.max(0, Math.min(source.width - 1, Math.floor(x)))
    const cy = Math.max(0, Math.min(source.height - 1, Math.floor(y)))
    const left = Math.max(0, cx - SAMPLE)
    const top = Math.max(0, cy - SAMPLE)
    const { data } = source.getContext('2d')!.getImageData(left, top,
      Math.min(source.width, cx + SAMPLE + 1) - left, Math.min(source.height, cy + SAMPLE + 1) - top)
    const sum = [0, 0, 0]
    for (let i = 0; i < data.length; i += 4) for (const c of [0, 1, 2]) sum[c]! += data[i + c]!
    setPoint({ x: cx, y: cy })
    setShowing(false)
    setColor(`#${sum.map((v) => Math.round((v * 4) / data.length).toString(16).padStart(2, '0')).join('')}`)
    const view = loupe.current?.getContext('2d')
    if (!view) return
    const side = LOUPE / ZOOM
    view.imageSmoothingEnabled = false
    view.fillStyle = '#fff'
    view.fillRect(0, 0, LOUPE, LOUPE)
    view.drawImage(source, cx - side / 2, cy - side / 2, side, side, 0, 0, LOUPE, LOUPE)
    view.strokeStyle = '#1f6feb'
    view.lineWidth = 2
    view.strokeRect(LOUPE / 2 - ZOOM * 2, LOUPE / 2 - ZOOM * 2, ZOOM * 5, ZOOM * 5)
  }
  const onPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (!source || (event.type === 'pointermove' && event.buttons === 0)) return
    if (event.type === 'pointerdown') event.currentTarget.setPointerCapture(event.pointerId)
    const box = event.currentTarget.getBoundingClientRect()
    sample(((event.clientX - box.left) / box.width) * source.width, ((event.clientY - box.top) / box.height) * source.height)
  }
  const onKey = (event: KeyboardEvent) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (!step || !source) return
    event.preventDefault()
    const size = event.shiftKey ? 1 : Math.max(1, Math.round(source.width / 60))
    const from = point ?? { x: source.width / 2, y: source.height / 2 }
    sample(from.x + step[0]! * size, from.y + step[1]! * size)
  }

  const showSuggestion = () => {
    if (!suggestion) return
    const target = photos.find((p) => p.imageId === suggestion.evidence.imageId)
    if (target) setChosen(target.key)
    setShowing(true)
    setPoint(null)
    setColor(suggestion.hex)
  }
  const region = showing && suggestion && photo?.imageId === suggestion.evidence.imageId ? suggestion.evidence.region : null

  return (
    <Modal title={title} className="wide" onClose={onClose} actions={(
      <>
        <button type="button" onClick={onClose}>취소</button>
        {photo && <button type="button" className="main" disabled={!color} onClick={() => color && onPick(color)}>{action}</button>}
      </>
    )}>
      {!photo ? empty : (
        <>
          <div className="pick-head">
            <div className="stack">
              <p>원하는 색이 있는 곳을 누르거나 끌어서 맞추세요.</p>
              {suggestion && (
                <button type="button" className="pick-suggested" aria-pressed={showing} onClick={showSuggestion}>
                  <span className="swatch" style={{ background: suggestion.hex }} aria-hidden="true" />사진으로 제안한 색 {suggestion.hex}
                </button>
              )}
            </div>
            <div className="pick-result" aria-live="polite">
              <canvas ref={loupe} width={LOUPE} height={LOUPE} hidden={!color || showing} aria-hidden="true" />
              {color && <span className="swatch" style={{ background: color }} />}
              {color && <b>{color}</b>}
            </div>
          </div>
          <div className="pick-stage">
            {url && source ? (
              <div className="pick-photo" tabIndex={0} role="application" aria-label="색을 고를 사진. 방향키로 옮기고 Shift를 누르면 조금씩 움직입니다"
                onPointerDown={onPointer} onPointerMove={onPointer} onKeyDown={onKey}>
                <img src={url} width={photo.width} height={photo.height} alt="" draggable={false} />
                {region && (
                  <svg className="pick-region" viewBox={`0 0 ${photo.width} ${photo.height}`} role="img" aria-label="제안한 색의 근거 영역">
                    <polygon points={region.map((p) => `${p.x},${p.y}`).join(' ')} />
                  </svg>
                )}
                {point && <i style={{ left: `${((point.x + 0.5) / source.width) * 100}%`, top: `${((point.y + 0.5) / source.height) * 100}%` }} />}
              </div>
            ) : <p role="status">{url === null ? '이 사진을 찾을 수 없습니다. 다른 사진을 골라 주세요.' : '사진을 불러오는 중입니다…'}</p>}
          </div>
          {photos.length > 1 && (
            <div className="photo-strip" role="group" aria-label="사진 고르기">
              {photos.map((p) => (
                <button key={p.key} type="button" aria-pressed={p.key === photo.key} aria-label={p.label} onClick={() => setChosen(p.key)}>
                  <Thumb url={getUrl(p.imageId)} width={p.width} height={p.height} />
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </Modal>
  )
}

const Thumb = ({ url, width, height }: { url: string | null | undefined; width: number; height: number }) =>
  url ? <img src={url} width={width} height={height} alt="" /> : <span className="photo-missing">{url === null ? '사진을 찾을 수 없습니다' : '불러오는 중'}</span>

export function PhotoGrid({ photos, room, images, onOpen, onAdd, progress }: {
  photos: readonly Photo[]
  room: string
  images: HomeImages
  onOpen(id: string): void
  /** 없으면 올리기를 감춘다(과거 시점과 고칠 수 없는 상태) */
  onAdd?: (() => void) | undefined
  progress: string | null
}) {
  return (
    <div className="photo-grid">
      {photos.map((photo, i) => (
        <button key={photo.id} type="button" aria-label={`${room} 사진 ${i + 1} 크게 보기`} onClick={() => onOpen(photo.id)}>
          <PhotoImage photo={photo} images={images} alt="" />
        </button>
      ))}
      {onAdd && <button type="button" className="photo-add" disabled={progress !== null} onClick={onAdd}><Icon name="plus" />{progress ?? '사진 올리기'}</button>}
    </div>
  )
}
