import {
  axes, completeSelection, evaluate, itemParts, modulesApplied, partsRequestOptions, widthBounds,
  type Axis, type FurnitureItem, type LibraryPhoto,
} from '@home-renderer/furniture'
import { ShapePreview, axisLabel, fieldNames, type FormAssist, type PhotoInput } from '@home-renderer/furniture/ui'
import type { Part, Size } from '@home-renderer/scene-core'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { aiJobsFor, isActive, type AiHomeRef, type AiRequest } from '../state/ai/jobs.ts'
import { COLOR_SIDE, PARTS_FEATURE, partsReview, productColor, readPartsJob, type PartsJob } from '../state/ai/parts.ts'
import { imagePixels } from '../state/ai/pixels.ts'
import { isColor } from '../state/ai/suggestions.ts'
import { errorMessage } from '../state/errors.ts'
import { AiAction, AiJobWait, AiStartDialog, useAiStatus, type AiImages } from './Ai.tsx'
import { Modal } from './Modal.tsx'
import type { ServerSide } from './Server.tsx'
import { notify } from './toasts.tsx'

/**
 * 가구 등록 양식의 '사진으로 3D 부품 제안'(M4-11, FN-2·FN-4).
 *
 * 1. 대표 사진(없으면 첫 사진)과 지금 양식의 확정 치수·너비 범위를 보내기 전 확인(전송 동의, 비용)을 거쳐 보낸다.
 *    가구 사진은 집 이미지가 아니라 라이브러리 사진이라 서버 집에서도 분석 입력으로 올린다.
 * 2. 결과를 사진과 나란히 지금 모양·제안 모양으로 미리 보인다. 제안 부품이 너비 최소·최대(그 밖의 모든 조합 포함)에서
 *    뒤집히거나 가구 밖으로 나가면 부품 제안을 버리고 기본 모양을 그대로 둔다고 알린다.
 * 3. 사진의 대표색(배경을 뺀 상품 색)과, 양식에 없는 치수를 사진으로 짐작한 값('추정')을 함께 제안한다.
 * 4. 고른 것만 양식에 넣는다. 저장은 양식에서 한다. 넣을 때 그때의 양식으로 다시 맞춰 본다.
 *
 * 창은 양식 밖(포털)에 띄운다. 안에서 Enter를 눌러도 양식이 저장되지 않게 하기 위해서다.
 */
export function PartsAssist({ form, server, home, photos, onSignIn }: {
  form: FormAssist
  server: ServerSide | undefined
  home: AiHomeRef
  photos: PhotoInput
  onSignIn?: (() => void) | undefined
}) {
  const status = useAiStatus(server, PARTS_FEATURE)
  const [flow, setFlow] = useState<{ photo: LibraryPhoto; request: AiRequest } | null>(null)
  const item = form.item()
  const photo = representative(item)
  const start = () => {
    const now = form.item()
    const chosen = representative(now)
    if (!chosen) return
    setFlow({
      photo: chosen,
      request: { feature: PARTS_FEATURE, home, images: [chosen.imageId], options: partsRequestOptions(now), upload: true },
    })
  }
  return (
    <div className="shot-start parts-start">
      <AiAction title="사진으로 3D 부품 제안" availability={status.availability} onSignIn={onSignIn}
        blocked={photo ? null : '가구 사진을 먼저 넣어 주세요. 대표 사진으로 부품을 제안합니다.'}
        onRecheck={() => { void server?.account.refresh(); status.refresh() }}
        manual={{ label: '기본 모양 직접 고르기', run: () => form.focus('shape') }}
        onStart={start} />
      {status.availability.state === 'ok' && photo && (
        <p className="hint">대표 사진과 지금 치수로 상판·다리·서랍 같은 부품 구성을 제안받습니다. 치수가 없는 축은 사진으로 짐작해 ‘추정’으로 넣습니다.</p>
      )}
      {flow && server && createPortal(
        <PartsFlow photo={flow.photo} request={flow.request} form={form} server={server} photos={photos}
          onClose={() => {
            setFlow(null)
            status.refresh()
          }} />,
        document.body,
      )}
    </div>
  )
}

/** 보낼 사진: 대표 사진, 없으면 첫 사진 */
const representative = (item: FurnitureItem) => item.photos.find((p) => p.imageId === item.primaryPhoto) ?? item.photos[0]

/** 라이브러리 사진을 보내기 전 확인 창의 이미지로 */
function photoImages(photos: PhotoInput): AiImages {
  let version = 0
  return {
    get: (id) => photos.url(id),
    subscribe: (listener) => photos.subscribe?.(() => {
      version++
      listener()
    }) ?? (() => {}),
    getVersion: () => version,
  }
}

type Step =
  | { type: 'send' }
  | { type: 'wait'; jobId: string }
  | { type: 'review'; job: PartsJob }

function PartsFlow({ photo, request, form, server, photos, onClose }: {
  photo: LibraryPhoto
  request: AiRequest
  form: FormAssist
  server: ServerSide
  photos: PhotoInput
  onClose(): void
}) {
  const [step, setStep] = useState<Step>({ type: 'send' })
  const jobs = aiJobsFor(server)
  const images = useMemo(() => photoImages(photos), [photos])

  const close = () => {
    if (step.type === 'wait') {
      const job = jobs.get().jobs.find((j) => j.id === step.jobId)
      // 닫으면 결과를 볼 곳이 없으므로 도는 작업은 취소한다. 같은 사진·치수로 다시 받으면 끝난 결과는 비용 없이 다시 쓴다.
      if (!job || isActive(job)) {
        void jobs.cancel(step.jobId).catch(() => {})
        notify('부품 제안을 취소했습니다. 이미 처리된 호출은 비용이 날 수 있습니다.')
      }
    }
    onClose()
  }

  if (step.type === 'send') {
    return (
      <AiStartDialog server={server} request={request} images={images} onClose={onClose}
        onStarted={(started) => {
          const job = started[0]
          if (job) setStep({ type: 'wait', jobId: job.id })
          else onClose()
        }} />
    )
  }
  if (step.type === 'wait') {
    return <AiJobWait jobId={step.jobId} server={server} title="부품을 제안받는 중" working="사진에서 부품 구성을 찾는 중…" backLabel="다시 보내기"
      read={readPartsJob} onClose={close} onBack={() => setStep({ type: 'send' })}
      onDone={(job) => setStep({ type: 'review', job })} />
  }
  return <PartsReview photo={photo} job={step.job} form={form} photos={photos} onClose={onClose} />
}

const mmText = (mm: number) => `${mm.toLocaleString('ko-KR')}mm`

/** 기본 조합의 크기와 모듈 개수. 치수가 모자라면 있는 것만 */
function previewOf(item: FurnitureItem): { size: Partial<Size>; modules?: number } {
  try {
    const selection = completeSelection(item)
    const e = evaluate(item, selection)
    const size = Object.fromEntries(axes.flatMap((a) => (e.axes[a].mm !== undefined && e.axes[a].mm > 0 ? [[a, e.axes[a].mm]] : []))) as Partial<Size>
    const module = item.options.find((o) => o.type === 'module')
    return { size, ...(module && { modules: selection[module.id] as number }) }
  } catch {
    return { size: Object.fromEntries(axes.flatMap((a) => (item.size[a] ? [[a, item.size[a].mm]] : []))) as Partial<Size> }
  }
}

const withModules = (parts: readonly Part[] | undefined, modules?: number) =>
  parts && modules !== undefined ? modulesApplied(parts, modules) : parts

/** 제안 값을 화면 글로 */
function valueText(field: string, value: unknown): string {
  if (value === undefined || value === null) return '(비어 있음)'
  if (field.startsWith('size.')) {
    const { mm, estimated } = value as { mm: number; estimated?: boolean }
    return `${mmText(mm)}${estimated ? ' (추정)' : ''}`
  }
  if (field === 'parts') {
    const parts = value as Part[]
    const names = [...new Set(parts.flatMap((p) => (p.type === 'repeat' ? p.parts.map((q) => q.name ?? '부품') : [p.name ?? '부품'])))]
    return `부품 ${parts.length}개(${names.join(', ')})`
  }
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** 사진과 지금·제안 모양을 나란히 보이고 고른 것을 양식에 넣는다 */
function PartsReview({ photo, job, form, photos, onClose }: {
  photo: LibraryPhoto
  job: PartsJob
  form: FormAssist
  photos: PhotoInput
  onClose(): void
}) {
  // 창이 떠 있는 동안 양식은 뒤에 가려 바뀌지 않는다. 넣을 때는 그때의 양식으로 다시 맞춰 본다.
  const [item] = useState(() => form.item())
  const [, setVersion] = useState(0)
  useEffect(() => photos.subscribe?.(() => setVersion((v) => v + 1)), [photos])
  const url = photos.url(photo.imageId)
  /** 대표색. undefined는 재는 중, null은 잴 수 없음 */
  const [color, setColor] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    if (!url) {
      if (url === null) setColor(null)
      return
    }
    let stopped = false
    void imagePixels(url, COLOR_SIDE).then((pixels) => productColor(pixels), () => null).then((hex) => {
      if (!stopped) setColor(hex)
    })
    return () => { stopped = true }
  }, [url])
  const review = useMemo(() => partsReview(item, job, color ?? null), [item, job, color])
  const { plan } = review
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [applying, setApplying] = useState(false)

  const isPicked = (row: (typeof review.rows)[number]) => row.status === 'ready' && (picked.get(row.item.field) ?? row.selected)
  const chosen = review.rows.filter(isPicked)
  const chosenColor = chosen.find((r) => r.item.field === 'color')?.item.value as string | undefined
  const now = previewOf(item)
  const next = previewOf(plan.item)
  const bounds = widthBounds(plan.sizes)
  const estimated = (target: FurnitureItem) => Object.fromEntries(axes.map((a) => [a, target.size[a]?.estimated ?? false])) as Record<Axis, boolean>
  const partsRow = review.rows.find((r) => r.item.field === 'parts')

  const apply = () => {
    setApplying(true)
    try {
      const fields = new Set(chosen.map((r) => r.item.field))
      // 그때의 양식으로 다시 맞춰 본다. 그사이 치수가 바뀌어 부품이 맞지 않으면 부품은 넣지 않는다.
      const fresh = partsReview(form.item(), job, color ?? null)
      const ids = fresh.suggestions.items.filter((s) => fields.has(s.field)).map((s) => s.id)
      const lost = fields.has('parts') && !fresh.suggestions.items.some((s) => s.field === 'parts')
      const result = form.apply(fresh.suggestions, ids)
      notify(result.applied.length > 0 ? `양식에 넣었습니다: 제안 ${result.applied.length}개. 확인하고 저장해 주세요.` : '양식에 넣은 것이 없습니다.')
      if (lost) notify('그사이 치수가 바뀌어 부품이 맞지 않아 넣지 않았습니다. 기본 모양을 그대로 둡니다.', { error: true })
      if (result.skipped.length > 0) notify(`${result.skipped.length}개는 그사이 바뀌었거나 넣을 수 없어 건너뛰었습니다.`, { error: true })
      onClose()
    } catch (error) {
      notify(errorMessage(error), { error: true })
      setApplying(false)
    }
  }

  return (
    <Modal title="부품 제안 결과" className="panel shot-flow parts-flow" onClose={onClose} actions={(
      <>
        <button type="button" onClick={onClose}>닫기</button>
        <button type="button" className="main" disabled={applying || chosen.length === 0} onClick={apply}>
          {applying ? '넣는 중…' : `고른 것 양식에 넣기(${chosen.length})`}
        </button>
      </>
    )}>
      <section className="parts-compare hrf" aria-label="사진과 모양 비교">
        <figure className="parts-photo">
          {url ? <img src={url} alt="가구 사진" /> : <p className="hint">{url === null ? '사진을 찾을 수 없습니다' : '사진을 불러오는 중…'}</p>}
          <figcaption>가구 사진{color ? <> · 대표색 <span className="swatch" style={{ background: color }} aria-hidden="true" /> {color}</> : color === undefined ? ' · 대표색을 재는 중…' : ''}</figcaption>
        </figure>
        <figure className="parts-shape" aria-label="지금 모양">
          <h3>지금 모양</h3>
          <ShapePreview parts={withModules(itemParts(item), now.modules)} size={now.size} color={item.color} estimated={estimated(item)} />
        </figure>
        <figure className="parts-shape" aria-label="제안 모양" data-rejected={plan.rejected.length > 0 || undefined}>
          <h3>제안 모양</h3>
          {plan.rejected.length > 0 ? (
            <div className="parts-rejected" role="status">
              <p><b>제안받은 부품이 치수에 맞지 않아 버렸습니다. 기본 모양을 그대로 둡니다.</b></p>
              <ul>{plan.rejected.slice(0, 5).map((p, i) => <li key={i}>{p.message}</li>)}</ul>
              {plan.rejected.length > 5 && <p className="hint">그 밖에 {plan.rejected.length - 5}개</p>}
            </div>
          ) : (
            <ShapePreview parts={withModules(partsRow && isPicked(partsRow) ? plan.parts : itemParts(item), next.modules)} size={next.size}
              color={chosenColor ?? item.color} estimated={estimated(plan.item)} />
          )}
          {bounds && bounds.min.width !== bounds.max.width && plan.rejected.length === 0 && (
            <p className="hint">너비 {mmText(bounds.min.width)}~{mmText(bounds.max.width)}의 모든 조합에서 맞춰 봤습니다.</p>
          )}
        </figure>
      </section>
      {color === null && <p className="hint">사진에서 대표색을 재지 못했습니다.</p>}
      {review.rows.length === 0 ? <p className="hint" role="status">양식에 새로 넣을 값이 없습니다.</p> : (
        <ul className="ai-suggestion-list" aria-label="양식 제안">
          {review.rows.map((row) => {
            const field = row.item.field
            const size = field.startsWith('size.')
            const estimate = size && (row.item.value as { estimated?: boolean }).estimated
            return (
              <li key={row.item.id} data-status={row.status}>
                <label className="check">
                  <input type="checkbox" checked={isPicked(row)} disabled={row.status !== 'ready'}
                    onChange={(e) => setPicked(new Map(picked).set(field, e.target.checked))} />
                  <b>{size ? axisLabel[field.slice('size.'.length) as Axis] : field === 'color' ? '대표 색' : fieldNames[field] ?? field}</b>
                </label>
                <div className="ai-badges">
                  {row.userValue && <span className="badge">직접 정한 값</span>}
                  {estimate && <span className="badge" data-kind="note">추정(사진만 보고 짐작)</span>}
                  {size && <span className="badge" data-kind="note">넣어도 ‘확인 필요’로 남음</span>}
                  {row.item.confidence !== undefined && <span className="badge soft">신뢰도 {Math.round(row.item.confidence * 100)}%</span>}
                </div>
                <p className="ai-values shot-values">
                  <span>지금 <span className="ai-value">
                    {isColor(row.current) && <span className="swatch" style={{ background: row.current }} aria-hidden="true" />}
                    {field === 'parts' && row.current === undefined ? '기본 모양' : valueText(field, row.current)}
                  </span></span>
                  <span aria-hidden="true">→</span>
                  <span>제안 <span className="ai-value">
                    {isColor(row.item.value) && <span className="swatch" style={{ background: row.item.value }} aria-hidden="true" />}
                    {valueText(field, row.item.value)}
                  </span></span>
                </p>
                {row.userValue && <p className="hint">양식에 이미 정한 값입니다. 고르면 이 제안으로 바꿉니다.</p>}
              </li>
            )
          })}
        </ul>
      )}
    </Modal>
  )
}
