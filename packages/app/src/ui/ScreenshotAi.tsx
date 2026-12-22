import {
  defaultScreenshotAssignment, groupScreenshots, isUserValue, moveScreenshot, parseScreenshotReading,
  type DimensionQuestion, type LibraryPhoto, type Reference, type ReviewedLibrarySuggestion, type ScreenshotAssignment, type ScreenshotBox, type ScreenshotProduct, type ScreenshotReading,
} from '@home-renderer/furniture'
import { axisLabel, categoryNames, fieldNames, type FormAssist, type PhotoInput } from '@home-renderer/furniture/ui'
import type { FilePicker } from '@home-renderer/platform'
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { aiJobsFor, isActive, type AiHomeRef, type AiRequest } from '../state/ai/jobs.ts'
import {
  MAX_SCREENSHOTS, SCREENSHOT_FEATURE, SHOT_SIDE, answerQuestions, changeAnswer, cropProduct, defaultCrop, formSuggestions, normalizeCrop,
  renderShot, statusBarHeight,
  type ShotCrop, type ShotSize,
} from '../state/ai/screenshot.ts'
import { COLOR_SIDE, colorDraft, productColor } from '../state/ai/parts.ts'
import { imagePixels } from '../state/ai/pixels.ts'
import { isColor } from '../state/ai/suggestions.ts'
import { errorMessage } from '../state/errors.ts'
import { AiAction, AiJobWait, AiStartDialog, useAiStatus, type AiImages } from './Ai.tsx'
import { NumberField } from './fields.tsx'
import { Modal } from './Modal.tsx'
import type { ServerSide } from './Server.tsx'
import { notify } from './toasts.tsx'

/**
 * 가구 등록 양식의 '스크린샷으로 채우기'(M4-10b, FN-3·9·10·11).
 *
 * 1. 스크린샷을 고르면 자르기 화면이 나온다. 상태 표시줄 높이만큼 위쪽을 기본으로 잘라 내고, 알림이나 이름이 보이는 줄을 더 가릴 수 있다.
 * 2. 자른 결과만 보내기 전 확인(전송 동의, 비용)을 거쳐 분석 입력으로 올린다. 서버 집이어도 공간 이미지로 저장하지 않는다.
 * 3. 결과를 상품별로 묶어 보이고, 사용자가 장을 다른 묶음으로 옮길 수 있다. 고른 상품의 되묻기에 답하고, 양식 제안과 상품 영역 사진을 고른다.
 * 4. 고른 것만 양식에 넣는다. 양식에 이미 적은 값의 제안은 고르지 않은 상태로 보이고, 치수는 넣어도 '확인 필요'로 남는다. 저장은 양식에서 한다.
 *
 * 이미지 속 글(이름, 비고, 읽은 치수 글자)은 furniture가 cleanLine으로 정리한 자료이고, 여기서는 글자로만 그린다.
 * 창은 양식(form) 밖에 띄운다(포털). 안에서 Enter를 눌러도 양식이 저장되지 않게 하기 위해서다.
 */
export function ScreenshotAssist({ form, server, home, files, photos, onSignIn }: {
  form: FormAssist
  server: ServerSide | undefined
  home: AiHomeRef
  files: FilePicker
  photos: PhotoInput
  onSignIn?: (() => void) | undefined
}) {
  const status = useAiStatus(server, SCREENSHOT_FEATURE)
  const [shots, setShots] = useState<Shot[] | null>(null)
  const pick = async () => {
    const picked = await pickShots(files, 0)
    if (picked.length > 0) setShots(picked)
  }
  return (
    <div className="shot-start">
      <AiAction title="스크린샷으로 채우기" availability={status.availability} onSignIn={onSignIn}
        onRecheck={() => { void server?.account.refresh(); status.refresh() }}
        manual={{ label: '양식에 직접 입력', run: () => form.focus() }}
        onStart={() => void pick()} />
      {status.availability.state === 'ok' && <p className="hint">쇼핑 앱 화면을 찍은 스크린샷 1~{MAX_SCREENSHOTS}장에서 이름·치수·옵션과 상품 사진을 읽어 양식을 채웁니다.</p>}
      {shots && server && createPortal(
        <ScreenshotFlow initial={shots} form={form} server={server} home={home} files={files} photos={photos}
          onClose={() => {
            setShots(null)
            status.refresh()
          }} />,
        document.body,
      )}
    </div>
  )
}

/** 고른 스크린샷 한 장(원래 크기). 이 창에서만 쓰고 저장하지 않는다 */
interface Shot {
  id: string
  name: string
  blob: Blob
  url: string
  size: ShotSize
  crop: ShotCrop
}

/** 보낸(자른) 스크린샷 한 장. 상품 영역 상자는 이 크기의 좌표다 */
interface SentShot {
  id: string
  blob: Blob
  url: string
  size: ShotSize
}

let counter = 0
const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`

/** 스크린샷을 골라 읽는다. 원래 크기 그대로(긴 스크롤 캡처는 보낼 때 줄인다). HEIC도 바꿔 읽는다 */
async function pickShots(files: FilePicker, have: number): Promise<Shot[]> {
  let list: File[]
  try {
    list = await files.pick({ accept: ['image/*', '.heic', '.heif'], multiple: true })
  } catch (error) {
    notify(errorMessage(error), { error: true })
    return []
  }
  const room = MAX_SCREENSHOTS - have
  if (list.length > room) notify(`스크린샷은 한 번에 ${MAX_SCREENSHOTS}장까지 보낼 수 있어 앞의 ${room}장만 넣었습니다.`)
  const shots: Shot[] = []
  for (const file of list.slice(0, Math.max(0, room))) {
    try {
      const { convertImageFile } = await import('@home-renderer/floorplan')
      // 아주 긴 캡처도 자르기 화면에서 다루도록 한 변 SHOT_SIDE의 두 배까지만 읽는다. 보낼 때 다시 SHOT_SIDE로 줄인다.
      const { blob, width, height } = await convertImageFile(file, { maxSide: SHOT_SIDE * 2 })
      const size = { width, height }
      shots.push({ id: nextId('shot'), name: file.name, blob, url: URL.createObjectURL(blob), size, crop: defaultCrop(size) })
    } catch (error) {
      notify(`${file.name}: ${errorMessage(error)}`, { error: true })
    }
  }
  return shots
}

type Step =
  | { type: 'crop' }
  | { type: 'send'; request: AiRequest; sent: SentShot[] }
  | { type: 'wait'; jobId: string; sent: SentShot[] }
  | { type: 'review'; reading: ScreenshotReading; sent: SentShot[] }

/** 끝난 작업의 결과를 읽기 결과로. 형식이 맞지 않으면 화면에 보일 문장으로 던진다 */
function readShots(result: unknown): ScreenshotReading {
  const parsed = parseScreenshotReading(result)
  if (!parsed.ok) throw new Error('읽기 결과의 형식이 맞지 않습니다. 앱을 새로 고치거나 다시 읽어 주세요.')
  return parsed.value
}

function ScreenshotFlow({ initial, form, server, home, files, photos, onClose }: {
  initial: Shot[]
  form: FormAssist
  server: ServerSide
  home: AiHomeRef
  files: FilePicker
  photos: PhotoInput
  onClose(): void
}) {
  const [shots, setShots] = useState<Shot[]>(initial)
  const [step, setStep] = useState<Step>({ type: 'crop' })
  const [busy, setBusy] = useState(false)
  const jobs = aiJobsFor(server)
  /** 만든 주소. 창을 닫을 때 모두 놓는다 */
  const urls = useRef(new Set<string>(initial.map((s) => s.url)))
  useEffect(() => () => {
    for (const url of urls.current) URL.revokeObjectURL(url)
  }, [])
  const track = (url: string) => {
    urls.current.add(url)
    return url
  }

  const toSend = async () => {
    setBusy(true)
    try {
      const sent: SentShot[] = []
      for (const shot of shots) {
        const out = await renderShot(shot.blob, shot.size, shot.crop)
        sent.push({ id: nextId('sent'), blob: out.blob, url: track(URL.createObjectURL(out.blob)), size: { width: out.width, height: out.height } })
      }
      setStep({ type: 'send', sent, request: { feature: SCREENSHOT_FEATURE, home, images: sent.map((s) => s.id), upload: true } })
    } catch (error) {
      notify(errorMessage(error), { error: true })
    } finally {
      setBusy(false)
    }
  }

  const close = () => {
    if (step.type === 'wait') {
      const job = jobs.get().jobs.find((j) => j.id === step.jobId)
      // 닫으면 결과를 볼 곳이 없으므로 도는 작업은 취소한다(이미 처리된 호출의 비용은 날 수 있다).
      if (!job || isActive(job)) {
        void jobs.cancel(step.jobId).catch(() => {})
        notify('스크린샷 읽기를 취소했습니다. 이미 처리된 호출은 비용이 날 수 있습니다.')
      }
    }
    onClose()
  }

  if (step.type === 'send') {
    const images: AiImages = {
      get: (id) => step.sent.find((s) => s.id === id)?.url ?? null,
      subscribe: () => () => {},
      getVersion: () => 0,
    }
    return (
      <AiStartDialog server={server} request={step.request} images={images} onClose={() => setStep({ type: 'crop' })}
        onStarted={(started) => {
          const job = started[0]
          if (job) setStep({ type: 'wait', jobId: job.id, sent: step.sent })
          else setStep({ type: 'crop' })
        }} />
    )
  }
  if (step.type === 'wait') {
    return <AiJobWait jobId={step.jobId} server={server} title="스크린샷을 읽는 중" working="상품 정보를 읽는 중…" failedText="읽지 못했습니다." backLabel="자르기로 돌아가기"
      read={readShots} onClose={close} onBack={() => setStep({ type: 'crop' })}
      onDone={(reading) => setStep({ type: 'review', reading, sent: step.sent })} />
  }
  if (step.type === 'review') {
    return <ReviewStep reading={step.reading} sent={step.sent} form={form} photos={photos} onClose={close} onBack={() => setStep({ type: 'crop' })} />
  }
  return (
    <Modal title="스크린샷으로 채우기: 보낼 부분 자르기" className="panel shot-flow" onClose={close} actions={(
      <>
        <button type="button" onClick={close}>취소</button>
        <button type="button" disabled={busy || shots.length >= MAX_SCREENSHOTS} onClick={async () => {
          const more = await pickShots(files, shots.length)
          for (const s of more) urls.current.add(s.url)
          setShots([...shots, ...more])
        }}>스크린샷 더 고르기</button>
        <button type="button" className="main" disabled={busy || shots.length === 0} onClick={() => void toSend()}>
          {busy ? '자르는 중…' : '다음: 보내기 전 확인'}
        </button>
      </>
    )}>
      <p className="hint">어두운 부분은 잘라 내고 보내지 않습니다. 상태 표시줄은 기본으로 잘라 냅니다. 알림, 이름, 주소처럼 보내고 싶지 않은 줄은
        그림 위를 끌거나 ‘가릴 줄 더하기’로 회색으로 가립니다. 원래 스크린샷은 저장하지 않습니다.</p>
      {shots.length === 0 && <p className="hint" role="status">보낼 스크린샷이 없습니다. ‘스크린샷 더 고르기’로 넣어 주세요.</p>}
      <ol className="shot-list" aria-label="보낼 스크린샷">
        {shots.map((shot, i) => (
          <CropItem key={shot.id} shot={shot} index={i}
            onChange={(crop) => setShots(shots.map((s) => (s.id === shot.id ? { ...s, crop } : s)))}
            onRemove={() => setShots(shots.filter((s) => s.id !== shot.id))} />
        ))}
      </ol>
    </Modal>
  )
}

/** 스크린샷 한 장의 자르기와 가리기. 마우스·터치로 끌어 가릴 줄을 그리고, 키보드로는 숫자로 고친다 */
function CropItem({ shot, index, onChange, onRemove }: {
  shot: Shot
  index: number
  onChange(crop: ShotCrop): void
  onRemove(): void
}) {
  const { size } = shot
  const crop = normalizeCrop(shot.crop, size)
  const status = statusBarHeight(size)
  const [drawing, setDrawing] = useState<{ from: number; to: number } | null>(null)
  const label = `스크린샷 ${index + 1}`
  const set = (next: Partial<ShotCrop>) => onChange(normalizeCrop({ ...crop, ...next }, size))
  const yOf = (event: ReactPointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    return Math.round(((event.clientY - rect.top) / Math.max(1, rect.height)) * size.height)
  }
  const end = size.height - crop.bottom
  const ok = (value: number, min: number, max: number) => (value >= min && value <= max ? null : `${min}~${max} 사이로 넣어 주세요.`)
  return (
    <li className="shot-item" aria-label={label}>
      <div className="shot-crop">
        <img src={shot.url} alt={`${label}(${shot.name})`} draggable={false} />
        <svg viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="none" aria-hidden="true"
          onPointerDown={(e) => {
            if (e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            const y = yOf(e)
            setDrawing({ from: y, to: y })
          }}
          onPointerMove={(e) => { if (drawing) setDrawing({ ...drawing, to: yOf(e) }) }}
          onPointerUp={() => {
            if (!drawing) return
            const y = Math.min(drawing.from, drawing.to)
            const height = Math.abs(drawing.to - drawing.from)
            setDrawing(null)
            // 누르기만 한 것은 줄로 보지 않는다.
            if (height >= Math.max(4, size.height / 200)) set({ bands: [...crop.bands, { y, height }] })
          }}
          onPointerCancel={() => setDrawing(null)}>
          {crop.top > 0 && <rect className="shot-cut" x={0} y={0} width={size.width} height={crop.top} />}
          {crop.bottom > 0 && <rect className="shot-cut" x={0} y={end} width={size.width} height={crop.bottom} />}
          {crop.bands.map((band, i) => <rect key={i} className="shot-band" x={0} y={band.y} width={size.width} height={band.height} />)}
          {drawing && <rect className="shot-band" data-drawing="" x={0} y={Math.min(drawing.from, drawing.to)} width={size.width} height={Math.abs(drawing.to - drawing.from)} />}
        </svg>
      </div>
      <div className="shot-controls">
        <p className="hint">{size.width.toLocaleString('ko-KR')}×{size.height.toLocaleString('ko-KR')}px</p>
        <label className="check">
          <input type="checkbox" checked={crop.top > 0} onChange={(e) => set({ top: e.target.checked ? Math.max(status, 1) : 0 })} /> 상태 표시줄 가리기
        </label>
        <NumberField label="위에서 잘라 낼 높이" unit="px" value={crop.top} min={0} max={Math.max(0, size.height - 64)}
          commit={(v) => ok(v, 0, size.height - 64) ?? (set({ top: v }), null)} />
        <NumberField label="아래에서 잘라 낼 높이" unit="px" value={crop.bottom} min={0} max={Math.max(0, size.height - crop.top - 64)}
          commit={(v) => ok(v, 0, size.height - crop.top - 64) ?? (set({ bottom: v }), null)} />
        {crop.bands.length > 0 && (
          <ul className="shot-bands" aria-label={`${label}의 가릴 줄`}>
            {crop.bands.map((band, i) => (
              <li key={`${i}-${band.y}-${band.height}`} role="group" aria-label={`가릴 줄 ${i + 1}`}>
                <NumberField label={`가릴 줄 ${i + 1} 위치`} unit="px" value={band.y} min={crop.top} max={end - 1}
                  commit={(v) => ok(v, crop.top, end - 1) ?? (set({ bands: crop.bands.map((b, j) => (j === i ? { ...b, y: v } : b)) }), null)} />
                <NumberField label={`가릴 줄 ${i + 1} 높이`} unit="px" value={band.height} min={1} max={end - band.y}
                  commit={(v) => ok(v, 1, end - band.y) ?? (set({ bands: crop.bands.map((b, j) => (j === i ? { ...b, height: v } : b)) }), null)} />
                <button type="button" aria-label={`가릴 줄 ${i + 1} 지우기`} onClick={() => set({ bands: crop.bands.filter((_, j) => j !== i) })}>지우기</button>
              </li>
            ))}
          </ul>
        )}
        <div className="row">
          <button type="button" onClick={() => {
            const height = Math.max(1, Math.round((end - crop.top) / 10))
            set({ bands: [...crop.bands, { y: crop.top, height }] })
          }}>가릴 줄 더하기</button>
          <button type="button" className="danger" aria-label={`${label} 빼기`} onClick={onRemove}>이 장 빼기</button>
        </div>
      </div>
    </li>
  )
}

const NONE = '__none'
const NEW = '__new'

const mmText = (mm: number) => `${mm.toLocaleString('ko-KR')}mm`

/** 제안 값을 화면 글로. 이미지 속 글은 정리된 자료라 글자로만 보인다 */
export function valueText(field: string, value: unknown): string {
  if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) return '(비어 있음)'
  if (field.startsWith('size.')) return mmText((value as { mm: number }).mm)
  if (field === 'category') return categoryNames[value as keyof typeof categoryNames] ?? String(value)
  if (field === 'references') return (value as Reference[]).map((r) => `${r.name} ${mmText(r.mm)}`).join(', ')
  if (field === 'options') {
    return (value as { name: string; type: string; axis?: string; values: unknown[] }[]).map((o) => {
      const values = o.type === 'dimension' ? (o.values as number[]).map(mmText) : (o.values as { name: string }[]).map((v) => v.name)
      return `${o.name}${o.type === 'dimension' && o.axis ? `(${axisLabel[o.axis as keyof typeof axisLabel]})` : ''}: ${values.join(', ')}`
    }).join(' / ')
  }
  if (typeof value === 'string') return value
  return JSON.stringify(value)
}

/**
 * 양식 제안 목록(스크린샷 읽기 M4-10b, 링크로 채우기 M4-12b가 함께 쓴다). 항목마다 체크, 지금 값과 제안 값, '직접 정한 값' 표시.
 * blankName이면 아직 이름을 적지 않은 새 가구라 지금 이름을 비어 있다고 보인다.
 */
export function FormSuggestionRows({ rows, blankName, isPicked, onPick }: {
  rows: readonly ReviewedLibrarySuggestion[]
  blankName: boolean
  isPicked(row: ReviewedLibrarySuggestion): boolean
  onPick(row: ReviewedLibrarySuggestion, picked: boolean): void
}) {
  if (rows.length === 0) return <p className="hint" role="status">양식에 새로 넣을 값이 없습니다.</p>
  return (
    <ul className="ai-suggestion-list" aria-label="양식 제안">
      {rows.map((row) => {
        const field = row.item.field
        const size = field.startsWith('size.')
        return (
          <li key={row.item.id} data-status={row.status}>
            <label className="check">
              <input type="checkbox" checked={isPicked(row)} disabled={row.status !== 'ready'}
                onChange={(e) => onPick(row, e.target.checked)} />
              <b>{fieldNames[field] ?? field}</b>
            </label>
            <div className="ai-badges">
              {row.userValue && <span className="badge">직접 정한 값</span>}
              {size && <span className="badge" data-kind="note">넣어도 ‘확인 필요’로 남음</span>}
              {row.item.confidence !== undefined && <span className="badge soft">신뢰도 {Math.round(row.item.confidence * 100)}%</span>}
            </div>
            <p className="ai-values shot-values">
              <span>지금 <span className="ai-value">{isColor(row.current) && <span className="swatch" style={{ background: row.current }} aria-hidden="true" />}{valueText(field, field === 'name' && blankName ? undefined : row.current)}</span></span>
              <span aria-hidden="true">→</span>
              <span>제안 <span className="ai-value">{isColor(row.item.value) && <span className="swatch" style={{ background: row.item.value }} aria-hidden="true" />}{valueText(field, row.item.value)}</span></span>
            </p>
            {row.userValue && <p className="hint">양식에 이미 적은 값입니다. 고르면 이 제안으로 바꿉니다.</p>}
          </li>
        )
      })}
    </ul>
  )
}

/** 묶음 결과, 장 옮기기, 되묻기, 양식 제안 고르기 */
function ReviewStep({ reading, sent, form, photos, onBack, onClose }: {
  reading: ScreenshotReading
  sent: SentShot[]
  form: FormAssist
  photos: PhotoInput
  onBack(): void
  onClose(): void
}) {
  const ids = useId()
  const [assignment, setAssignment] = useState<ScreenshotAssignment>(() => defaultScreenshotAssignment(reading))
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  /** questionKey(묶음, 질문) → 답한 mm. 질문 내용으로 기억하므로 장을 옮겨 질문이 바뀌면 다시 묻는다 */
  const [answers, setAnswers] = useState<ReadonlyMap<string, number>>(new Map())
  /** `${묶음}|${제안}` → 고름. 없으면 기본 선택을 따른다 */
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map())
  /** `${묶음}|${스크린샷}` → 사진으로 넣지 않음 */
  const [skipPhotos, setSkipPhotos] = useState<ReadonlySet<string>>(new Set())
  const [applying, setApplying] = useState(false)
  const newCount = useRef(0)

  const item = form.item()
  const category = isUserValue(item, 'category') ? item.category : undefined
  // 아직 이름을 적지 않은 새 가구의 이름('새 가구')은 바탕의 자리 채움이라 비어 있다고 보인다.
  const blankName = item.provenance?.name?.source === 'document' && item.provenance.name.confidence === 0
  const grouping = useMemo(() => groupScreenshots(reading, { assignment, ...(category && { category }) }), [reading, assignment, category])
  const products = grouping.products
  const chosenBase = products.find((p) => p.key === chosenKey) ?? products[0]
  const keyOf = (product: ScreenshotProduct, id: string) => `${product.key}|${id}`

  // 보일 질문은 답을 넣은 뒤의 묶음 기준이다. 옵션 값 치수의 답으로 새 질문이 생길 수 있다.
  const asked = useMemo(() => (chosenBase ? answerQuestions(chosenBase, answers) : null), [chosenBase, answers])
  const chosen = asked?.product ?? null
  /** 상품 영역의 대표색(`${묶음}|${스크린샷}` → 색). 부품 제안 전에도 색을 입힌 모양으로 보이게 양식 제안에 넣는다(M4-11 기준 3) */
  const [colors, setColors] = useState<ReadonlyMap<string, string | null>>(new Map())
  const colorShot = chosen?.photos.find((p) => sent[p.image])
  const colorKey = chosen && colorShot ? keyOf(chosen, String(colorShot.image)) : null
  useEffect(() => {
    if (!colorKey || !colorShot || colors.has(colorKey)) return
    const shot = sent[colorShot.image]!
    let stopped = false
    void imagePixels(shot.url, COLOR_SIDE).then((pixels) => {
      const f = pixels.width / shot.size.width
      const box = colorShot.box
      return productColor(pixels, { x: box.x * f, y: box.y * f, width: box.width * f, height: box.height * f })
    }, () => null).then((hex) => {
      if (!stopped) setColors((now) => new Map(now).set(colorKey, hex))
    })
    return () => { stopped = true }
  }, [colorKey])
  const color = colorKey ? colors.get(colorKey) ?? null : null
  const review = useMemo(() => (chosen ? formSuggestions(item, color ? [...chosen.drafts, colorDraft(color)] : chosen.drafts) : null), [chosen, item, color])

  const nameOf = (product: ScreenshotProduct) => product.name ?? `이름 모르는 상품 ${products.indexOf(product) + 1}`
  const move = (image: number, value: string) => {
    let key: string | null = value === NONE ? null : value
    if (value === NEW) key = `새 상품 ${++newCount.current}`
    setAssignment(moveScreenshot(assignment, image, key))
  }
  const sentUrl = (image: number) => sent[image]?.url
  const isPicked = (row: ReviewedLibrarySuggestion) =>
    row.status === 'ready' && chosen !== null && (picked.get(keyOf(chosen, row.item.id)) ?? row.selected)
  const photoChoices = chosen ? chosen.photos.filter((p) => sent[p.image]) : []
  const room = form.photoRoom()
  const usePhotos = photos.add ? photoChoices.filter((p) => chosen && !skipPhotos.has(keyOf(chosen, String(p.image)))).slice(0, room) : []
  const chosenRows = review ? review.rows.filter(isPicked) : []
  const unanswered = asked ? asked.questions.filter((s) => s.answer === undefined) : []

  const apply = async () => {
    if (!chosen || !review) return
    setApplying(true)
    try {
      const added: LibraryPhoto[] = []
      for (const p of usePhotos) {
        const out = await cropProduct(sent[p.image]!.blob, p.box)
        added.push(await photos.add!(out.blob, { width: out.width, height: out.height }))
      }
      const result = form.apply(review.suggestions, chosenRows.map((row) => row.item.id), added)
      const parts = [
        result.applied.length > 0 && `제안 ${result.applied.length}개`,
        added.length > 0 && `사진 ${added.length}장`,
      ].filter(Boolean)
      notify(parts.length > 0 ? `양식에 넣었습니다: ${parts.join(', ')}. 확인하고 저장해 주세요.` : '양식에 넣은 것이 없습니다.')
      if (result.skipped.length > 0) notify(`${result.skipped.length}개는 그사이 바뀌었거나 넣을 수 없어 건너뛰었습니다.`, { error: true })
      onClose()
    } catch (error) {
      notify(errorMessage(error), { error: true })
      setApplying(false)
    }
  }

  return (
    <Modal title="스크린샷 읽기 결과" className="panel shot-flow" onClose={onClose} actions={(
      <>
        <button type="button" onClick={onBack}>다시 자르기</button>
        <button type="button" onClick={onClose}>닫기</button>
        <button type="button" className="main" disabled={applying || !chosen || (chosenRows.length === 0 && usePhotos.length === 0)} onClick={() => void apply()}>
          {applying ? '넣는 중…' : `고른 것 양식에 넣기(${chosenRows.length + usePhotos.length})`}
        </button>
      </>
    )}>
      {products.length === 0 && <p role="status">스크린샷에서 가구 상품을 찾지 못했습니다. 상품 화면을 다시 골라 보거나 양식에 직접 입력해 주세요.</p>}
      <section className="shot-groups" aria-label="상품별 묶음">
        <h3>상품별 묶음</h3>
        <p className="hint">같은 상품의 스크린샷끼리 묶었습니다. 잘못 묶였으면 스크린샷을 다른 묶음으로 옮기세요. 그 장에서 읽은 치수도 함께 옮겨 갑니다.</p>
        {products.map((product) => (
          <fieldset key={product.key} className="shot-group" data-chosen={product === chosenBase ? '' : undefined}>
            <legend>
              <label className="check">
                <input type="radio" name={`${ids}-product`} checked={product === chosenBase} onChange={() => setChosenKey(product.key)} />
                <b>{nameOf(product)}</b>
              </label>
            </legend>
            <ShotThumbs images={product.images} sentUrl={sentUrl} groups={products} current={product.key} nameOf={nameOf} onMove={move} />
          </fieldset>
        ))}
        {grouping.unassigned.length > 0 && (
          <fieldset className="shot-group">
            <legend>상품이 아닌 스크린샷</legend>
            <ShotThumbs images={grouping.unassigned} sentUrl={sentUrl} groups={products} current={null} nameOf={nameOf} onMove={move} />
          </fieldset>
        )}
      </section>

      {chosen && chosenBase && review && (
        <section className="shot-chosen" aria-label="양식에 넣을 것">
          <h3>{nameOf(chosen)}: 양식에 넣을 것</h3>
          {asked && asked.questions.length > 0 && (
            <div className="shot-questions" aria-label="확인할 치수" role="group">
              {asked.questions.map((s) => (
                <Question key={s.key} question={s.question} answer={s.answer}
                  onAnswer={(mm) => setAnswers(changeAnswer(chosenBase, answers, s.key, mm))} />
              ))}
              {unanswered.length > 0 && <p className="hint">답하지 않은 치수는 양식에 넣지 않습니다.</p>}
            </div>
          )}
          {chosen.notices.map((notice) => <p key={notice} className="hint">{notice}</p>)}
          {review.dropped.length > 0 && <p className="hint">양식에 넣을 수 없어 뺀 제안: {review.dropped.map((f) => fieldNames[f] ?? f).join(', ')}</p>}
          <FormSuggestionRows rows={review.rows} blankName={blankName} isPicked={isPicked}
            onPick={(row, value) => setPicked(new Map(picked).set(keyOf(chosen, row.item.id), value))} />
          <ProductPhotos product={chosen} sent={sent} room={room} canAdd={photos.add !== undefined}
            skipped={(image) => skipPhotos.has(keyOf(chosen, String(image)))}
            onToggle={(image, use) => {
              const next = new Set(skipPhotos)
              if (use) next.delete(keyOf(chosen, String(image)))
              else next.add(keyOf(chosen, String(image)))
              setSkipPhotos(next)
            }} />
        </section>
      )}
    </Modal>
  )
}

/** 묶음 안의 스크린샷과 옮기기 */
function ShotThumbs({ images, sentUrl, groups, current, nameOf, onMove }: {
  images: readonly number[]
  sentUrl(image: number): string | undefined
  groups: readonly ScreenshotProduct[]
  current: string | null
  nameOf(product: ScreenshotProduct): string
  onMove(image: number, value: string): void
}) {
  return (
    <ul className="shot-thumbs">
      {images.map((image) => {
        const url = sentUrl(image)
        return (
          <li key={image}>
            {url && <img src={url} alt={`스크린샷 ${image + 1}`} />}
            <label>
              <span>스크린샷 {image + 1}</span>
              <select value={current ?? NONE} aria-label={`스크린샷 ${image + 1} 옮기기`} onChange={(e) => onMove(image, e.target.value)}>
                {groups.map((g) => <option key={g.key} value={g.key}>{nameOf(g)}</option>)}
                <option value={NEW}>새 상품으로</option>
                <option value={NONE}>상품 아님</option>
              </select>
            </label>
          </li>
        )
      })}
    </ul>
  )
}

/** 질문이 가리키는 치수의 이름. 옵션 값의 치수는 어느 옵션 값인지 함께 보인다(답한 뒤에는 질문 문장이 보이지 않으므로) */
export function questionLabel(question: DimensionQuestion): string {
  const t = question.target
  if (t.kind === 'reference') return `참고 치수 ${t.name}`
  return t.option ? `옵션 ‘${t.option.name} ${t.option.value}’의 ${axisLabel[t.axis]}` : axisLabel[t.axis]
}

/** 되묻기 하나. 선택지를 고르거나, 직접 넣는 칸(manual이거나 사용자가 열면)에 mm로 넣는다 */
export function Question({ question, answer, onAnswer, readingLabel = (image) => `스크린샷 ${image + 1}` }: {
  question: DimensionQuestion
  answer: number | undefined
  onAnswer(mm: number | null): void
  /** 근거 글이 어디서 왔는지(기본은 '스크린샷 N') */
  readingLabel?: (image: number) => string
}) {
  const ids = useId()
  const [typing, setTyping] = useState(false)
  const label = questionLabel(question)
  if (answer !== undefined) {
    return (
      <div className="shot-question" data-answered="">
        <p>{label}: <b>{mmText(answer)}</b>로 답했습니다.</p>
        <button type="button" onClick={() => onAnswer(null)}>답 바꾸기</button>
      </div>
    )
  }
  const manual = question.manual || typing
  return (
    <fieldset className="shot-question">
      <legend>{question.message}</legend>
      {question.readings.length > 0 && (
        <p className="hint">읽은 글: {question.readings.map((r) => `${readingLabel(r.image)} “${r.text}”`).join(', ')}</p>
      )}
      {question.choices.length > 0 && (
        <div className="row" role="group" aria-label={`${label} 선택지`}>
          {question.choices.map((c) => (
            <button key={c.mm} type="button" onClick={() => onAnswer(c.mm)} data-unusual={c.unusual || undefined}>
              {c.label}{c.unusual ? ' (흔한 범위 밖)' : ''}
            </button>
          ))}
          {!manual && <button type="button" className="quiet" onClick={() => setTyping(true)}>직접 입력</button>}
        </div>
      )}
      {manual && (
        <div className="shot-manual">
          <NumberField label={`${label} 직접 입력`} value={undefined} min={1} max={10_000_000} placeholder="예: 900"
            commit={(mm) => {
              if (!Number.isInteger(mm)) return 'mm 정수로 넣어 주세요.'
              onAnswer(mm)
              return null
            }} />
          <p className="hint" id={`${ids}-hint`}>mm로 넣고 Enter를 누르세요.</p>
        </div>
      )}
    </fieldset>
  )
}

/** 상품 영역으로 자른 사진. 고른 것만 가구 사진이 된다 */
function ProductPhotos({ product, sent, room, canAdd, skipped, onToggle }: {
  product: ScreenshotProduct
  sent: readonly SentShot[]
  room: number
  canAdd: boolean
  skipped(image: number): boolean
  onToggle(image: number, use: boolean): void
}) {
  const list = product.photos.filter((p) => sent[p.image])
  if (!canAdd || list.length === 0) return null
  return (
    <div className="shot-photos" role="group" aria-label="가구 사진">
      <h4>가구 사진</h4>
      <p className="hint">상품 영역만 잘라 가구 사진으로 넣습니다. 원래 스크린샷은 저장하지 않습니다.{room < list.length ? ` 사진은 ${room}장까지 더 넣을 수 있습니다.` : ''}</p>
      <ul className="shot-thumbs">
        {list.map((p) => (
          <li key={p.image}>
            <BoxThumb url={sent[p.image]!.url} size={sent[p.image]!.size} box={p.box} label={`스크린샷 ${p.image + 1}의 상품 영역`} />
            <label className="check">
              <input type="checkbox" checked={!skipped(p.image)} onChange={(e) => onToggle(p.image, e.target.checked)} />
              스크린샷 {p.image + 1}의 상품 사진 넣기
            </label>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** 보낸 스크린샷의 상자 부분만 보이는 작은 그림(잘라 저장하지 않고 화면에서만 맞춘다) */
function BoxThumb({ url, size, box, label }: { url: string; size: ShotSize; box: ScreenshotBox; label: string }) {
  return (
    <svg className="shot-box" viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`} role="img" aria-label={label}>
      <image href={url} x={0} y={0} width={size.width} height={size.height} />
    </svg>
  )
}
