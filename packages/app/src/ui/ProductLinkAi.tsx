import {
  isUserValue, pageTextProduct,
  type LibraryPhoto, type PageResponse, type ProductImportPhoto, type ProductImportResult, type ReviewedLibrarySuggestion,
} from '@home-renderer/furniture'
import type { FormAssist, PhotoInput } from '@home-renderer/furniture/ui'
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { aiJobsFor, isActive, type AiHomeRef, type AiRequest } from '../state/ai/jobs.ts'
import { COLOR_SIDE, colorDraft, productColor } from '../state/ai/parts.ts'
import { imagePixels } from '../state/ai/pixels.ts'
import {
  PAGE_FEATURE, failureText, fetchLibraryImage, importErrorText, linkAvailability, linkAvailabilityText, linkUrl, mergeDrafts, readPage,
  type LinkAvailability,
} from '../state/ai/product-link.ts'
import { answeredProduct, formSuggestions, questionKey } from '../state/ai/screenshot.ts'
import { errorMessage } from '../state/errors.ts'
import { useStore } from '../state/store.ts'
import { AiAction, AiJobWait, AiStartDialog, useAiStatus, type AiImages } from './Ai.tsx'
import { Modal } from './Modal.tsx'
import { FormSuggestionRows, Question } from './ScreenshotAi.tsx'
import type { ServerSide } from './Server.tsx'
import { notify } from './toasts.tsx'

/**
 * 가구 등록 양식의 '링크로 채우기'(M4-12b, FN-7).
 *
 * 1. 상품 주소를 넣으면 서버가 그 페이지 한 곳을 가져온다(robots.txt를 따르고, 막히면 우회하지 않는다).
 *    JSON-LD·Open Graph가 있으면 Claude 없이 양식 제안과 대표 사진(최대 3장)이 나온다.
 * 2. 메타데이터가 없으면 서버가 뽑은 페이지 글을 보이고, 사용자가 보내기 전 확인(전송 동의, 비용)을 거친 뒤에만 Claude로 정리한다.
 *    단위가 불분명한 치수는 채우지 않고 묻는다(스크린샷 읽기와 같은 처리).
 * 3. 고른 제안과 사진만 양식에 넣는다. 양식에 이미 적은 값의 제안은 고르지 않은 상태다. 사진의 대표색을 색 제안으로 함께 보인다(M4-11).
 *    서버 집은 받은 사진(내 서버 라이브러리 이미지)을 그대로 쓰고, 이 기기의 집은 이 기기로 받아 이 기기의 라이브러리에 넣는다.
 * 4. 가져올 수 없으면 까닭과 스크린샷 경로를 안내한다. 꺼진 서버, 서버 없는 기기, 로그인 안 함은 단추 옆에 까닭을 보인다.
 *
 * 페이지에서 읽은 글(이름, 비고, 근거 글)은 furniture가 cleanLine으로 정리한 자료이고, 여기서는 글자로만 그린다.
 * 창은 양식 밖(포털)에 띄운다. 안에서 Enter를 눌러도 양식이 저장되지 않게 하기 위해서다.
 */
export function ProductLinkAssist({ form, server, home, photos, photosOnServer, onSignIn, onScreenshot }: {
  form: FormAssist
  server: ServerSide | undefined
  home: AiHomeRef
  photos: PhotoInput
  /** 가구 사진을 서버의 내 라이브러리에 두는지(서버 집). 아니면 받은 사진을 이 기기의 라이브러리로 옮긴다 */
  photosOnServer: boolean
  onSignIn?: (() => void) | undefined
  /** 스크린샷으로 채우기로 가는 길(가져올 수 없을 때 권한다) */
  onScreenshot?: (() => void) | undefined
}) {
  const status = useLinkStatus(server)
  const [open, setOpen] = useState(false)
  const id = useId()
  const { availability } = status
  const reason = linkAvailabilityText(availability)
  const settled = availability.state !== 'checking'
  return (
    <div className="link-start">
      <div className="ai-action" data-state={availability.state}>
        <button type="button" className="main" disabled={availability.state !== 'ok'} aria-describedby={reason ? id : undefined}
          onClick={() => setOpen(true)}>링크로 채우기</button>
        {reason && <p className="hint" id={id} role="status">{reason}{settled ? ' 스크린샷이나 직접 입력으로 채울 수 있습니다.' : ''}</p>}
        {reason && settled && (
          <div className="ai-action-more">
            {availability.state === 'signedOut' && onSignIn && <button type="button" onClick={onSignIn}>로그인</button>}
            {availability.state === 'offline' && <button type="button" onClick={() => { void server?.account.refresh(); status.refresh() }}>다시 확인</button>}
            {onScreenshot && <button type="button" onClick={onScreenshot}>스크린샷 쪽으로 가기</button>}
            <button type="button" onClick={() => form.focus()}>양식에 직접 입력</button>
          </div>
        )}
      </div>
      {availability.state === 'ok' && <p className="hint">쇼핑몰 상품 페이지 주소를 넣으면 서버가 그 페이지 한 곳을 읽어 이름·치수·사진을 채웁니다.</p>}
      {open && server && createPortal(
        <LinkFlow form={form} server={server} home={home} photos={photos} photosOnServer={photosOnServer}
          onScreenshot={onScreenshot && (() => {
            setOpen(false)
            // 창이 닫히면서 브라우저가 포커스를 연 단추로 되돌린다. 그 뒤에 옮긴다.
            requestAnimationFrame(() => onScreenshot())
          })}
          onClose={() => setOpen(false)} />,
        document.body,
      )}
    </div>
  )
}

const OFFLINE = { status: 'offline' as const }
const NO_ACCOUNT = { get: () => OFFLINE, subscribe: () => () => {} }

/** 로그인 상태와 이 서버가 링크 가져오기를 켰는지 */
function useLinkStatus(server: ServerSide | undefined): { availability: LinkAvailability; refresh(): void } {
  const account = useStore(server?.account ?? NO_ACCOUNT)
  const signedIn = account.status === 'signedIn' ? account.user.id : null
  const [enabled, setEnabled] = useState<boolean | null | 'error'>(null)
  const turn = useRef(0)
  const load = useEffectEvent(async () => {
    const mine = ++turn.current
    setEnabled(null)
    if (!server || !signedIn) return
    let next: boolean | 'error'
    try {
      next = await server.api.productImportEnabled()
    } catch {
      next = 'error'
    }
    if (mine === turn.current) setEnabled(next)
  })
  useEffect(() => { void load() }, [signedIn])
  return { availability: linkAvailability(server !== undefined, account, enabled), refresh: () => void load() }
}

type Imported = Extract<ProductImportResult, { ok: true }>

type Step =
  | { type: 'url' }
  | { type: 'loading' }
  | { type: 'failed'; text: string; screenshot: boolean; retry: boolean }
  | { type: 'review' }
  | { type: 'send'; request: AiRequest; text: string }
  | { type: 'wait'; jobId: string }

const NO_IMAGES: AiImages = { get: () => null, subscribe: () => () => {}, getVersion: () => 0 }

function LinkFlow({ form, server, home, photos, photosOnServer, onScreenshot, onClose }: {
  form: FormAssist
  server: ServerSide
  home: AiHomeRef
  photos: PhotoInput
  photosOnServer: boolean
  onScreenshot?: (() => void) | undefined
  onClose(): void
}) {
  const ids = useId()
  const jobs = aiJobsFor(server)
  // 양식에 적어 둔 상품 링크가 있으면 그것으로 시작한다.
  const [input, setInput] = useState(() => form.item().link ?? '')
  const [problem, setProblem] = useState<string | null>(null)
  const [step, setStep] = useState<Step>({ type: 'url' })
  const [imported, setImported] = useState<{ url: string; result: Imported } | null>(null)
  const [page, setPage] = useState<PageResponse | null>(null)
  /** 가져오기를 취소하거나 창을 닫으면 늦게 온 답을 버린다 */
  const turn = useRef(0)
  useEffect(() => () => { turn.current++ }, [])

  const fetchLink = async () => {
    const url = linkUrl(input)
    if (!url) {
      setProblem('http:// 또는 https://로 시작하는 상품 페이지 주소를 넣어 주세요.')
      return
    }
    setProblem(null)
    setStep({ type: 'loading' })
    const mine = ++turn.current
    try {
      const result = await server.api.importProduct(url)
      if (mine !== turn.current) return
      if (!result.ok) {
        setStep({ type: 'failed', ...failureText(result) })
        return
      }
      setImported({ url, result })
      setPage(null)
      setStep({ type: 'review' })
    } catch (error) {
      if (mine !== turn.current) return
      setProblem(importErrorText(error))
      setStep({ type: 'url' })
    }
  }

  const close = () => {
    turn.current++
    if (step.type === 'wait') {
      const job = jobs.get().jobs.find((j) => j.id === step.jobId)
      // 닫으면 결과를 볼 곳이 없으므로 도는 작업은 취소한다(이미 처리된 호출의 비용은 날 수 있다).
      if (!job || isActive(job)) {
        void jobs.cancel(step.jobId).catch(() => {})
        notify('페이지 글 정리를 취소했습니다. 이미 처리된 호출은 비용이 날 수 있습니다.')
      }
    }
    onClose()
  }

  if (step.type === 'send') {
    return (
      <AiStartDialog server={server} request={step.request} images={NO_IMAGES} text={step.text} onClose={() => setStep({ type: 'review' })}
        onStarted={(started) => {
          const job = started[0]
          setStep(job ? { type: 'wait', jobId: job.id } : { type: 'review' })
        }} />
    )
  }
  if (step.type === 'wait') {
    return <AiJobWait jobId={step.jobId} server={server} title="페이지 글을 정리하는 중" working="상품 정보를 읽는 중…" failedText="정리하지 못했습니다." backLabel="가져온 결과로 돌아가기"
      read={readPage} onClose={close} onBack={() => setStep({ type: 'review' })}
      onDone={(value) => {
        setPage(value)
        setStep({ type: 'review' })
      }} />
  }
  if (step.type === 'review' && imported) {
    return (
      <LinkReview url={imported.url} result={imported.result} page={page} form={form} server={server} photos={photos} photosOnServer={photosOnServer}
        onScreenshot={onScreenshot} onClose={close} onBack={() => setStep({ type: 'url' })}
        onTidy={(text) => setStep({
          type: 'send', text,
          request: { feature: PAGE_FEATURE, home, images: [], options: { text }, upload: true, forgetOptions: true },
        })} />
    )
  }
  const loading = step.type === 'loading'
  return (
    <Modal title="링크로 채우기" className="panel shot-flow link-flow" onClose={close} actions={(
      <>
        <button type="button" onClick={close}>{loading ? '취소' : '닫기'}</button>
        {step.type === 'failed' && onScreenshot && step.screenshot && <button type="button" onClick={onScreenshot}>스크린샷으로 채우기</button>}
        <button type="submit" form={`${ids}-form`} className="main" disabled={loading}>{loading ? '가져오는 중…' : step.type === 'failed' ? '다시 가져오기' : '가져오기'}</button>
      </>
    )}>
      <form id={`${ids}-form`} className="stack" noValidate onSubmit={(e) => {
        e.preventDefault()
        // React의 submit 이벤트는 포털을 지나 가구 양식(form)까지 올라간다. 올라가면 양식이 저장된다.
        e.stopPropagation()
        void fetchLink()
      }}>
        <label htmlFor={`${ids}-url`}>상품 페이지 주소</label>
        <input id={`${ids}-url`} type="url" inputMode="url" autoComplete="off" value={input} maxLength={2000} disabled={loading}
          placeholder="https://" aria-invalid={problem !== null} aria-describedby={`${ids}-hint ${ids}-problem`}
          onChange={(e) => { setInput(e.target.value); setProblem(null) }} />
        <p className="hint" id={`${ids}-hint`}>서버가 이 페이지 한 곳만 읽습니다. 쇼핑몰이 막아 두었으면 가져오지 않습니다. 받은 사진은 내 라이브러리 사진으로 저장됩니다.</p>
        <p className="field-problem" id={`${ids}-problem`} role="alert">{problem ?? ''}</p>
      </form>
      {loading && <p role="status">페이지를 가져오는 중입니다… 길게는 20초쯤 걸립니다.</p>}
      {step.type === 'failed' && (
        <div className="ai-problem" role="alert">
          <p><b>가져올 수 없습니다.</b> {step.text}</p>
          {step.screenshot && <p className="hint">상품 화면을 스크린샷으로 찍어 ‘스크린샷으로 채우기’를 쓰거나, 양식에 직접 입력해 주세요.</p>}
          {step.retry && <p className="hint">잠시 뒤 ‘다시 가져오기’를 눌러 주세요.</p>}
        </div>
      )}
    </Modal>
  )
}

/** 가져온 결과: 양식 제안 고르기, 사진 고르기, (메타데이터가 없으면) 글 정리 */
function LinkReview({ url, result, page, form, server, photos, photosOnServer, onTidy, onScreenshot, onBack, onClose }: {
  url: string
  result: Imported
  page: PageResponse | null
  form: FormAssist
  server: ServerSide
  photos: PhotoInput
  photosOnServer: boolean
  onTidy(text: string): void
  onScreenshot?: (() => void) | undefined
  onBack(): void
  onClose(): void
}) {
  const pageStatus = useAiStatus(server, PAGE_FEATURE)
  const [answers, setAnswers] = useState<ReadonlyMap<string, number>>(new Map())
  /** 제안 id → 고름. 없으면 기본 선택을 따른다 */
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [skipPhotos, setSkipPhotos] = useState<ReadonlySet<string>>(new Set())
  const [applying, setApplying] = useState(false)
  const urls = useLibraryUrls(server, result.photos)

  const item = form.item()
  const category = isUserValue(item, 'category') ? item.category : undefined
  const blankName = item.provenance?.name?.source === 'document' && item.provenance.name.confidence === 0
  const pageProduct = useMemo(() => (page ? pageTextProduct(page, { ...(category && { category }), source: url }) : null), [page, category, url])
  const answered = useMemo(() => (pageProduct ? answeredProduct(pageProduct, answers) : null), [pageProduct, answers])

  const canAdd = photosOnServer || photos.add !== undefined
  const room = form.photoRoom()
  const usePhotos = canAdd ? result.photos.filter((p) => !skipPhotos.has(p.imageId)).slice(0, room) : []
  const color = useProductColor(usePhotos[0], urls)
  const drafts = useMemo(() => mergeDrafts(result.drafts, answered?.drafts ?? []), [result.drafts, answered])
  const review = useMemo(() => formSuggestions(item, color ? [...drafts, colorDraft(color)] : drafts, 'link'), [item, drafts, color])
  const isPicked = (row: ReviewedLibrarySuggestion) => row.status === 'ready' && (picked.get(row.item.id) ?? row.selected)
  const chosenRows = review.rows.filter(isPicked)
  const unanswered = pageProduct ? pageProduct.questions.filter((q) => !answers.has(questionKey(pageProduct, q))) : []

  const apply = async () => {
    setApplying(true)
    try {
      const added: LibraryPhoto[] = []
      for (const p of usePhotos) {
        if (photosOnServer) {
          added.push({ imageId: p.imageId, width: p.width, height: p.height })
        } else {
          // 이 기기의 집: 서버의 내 라이브러리에서 받아 이 기기의 라이브러리에 넣는다. 다시 그려 메타데이터를 한 번 더 뺀다.
          added.push(await photos.add!(await fetchLibraryImage(server.api, p.imageId), { width: p.width, height: p.height }))
        }
      }
      const outcome = form.apply(review.suggestions, chosenRows.map((row) => row.item.id), added)
      const parts = [
        outcome.applied.length > 0 && `제안 ${outcome.applied.length}개`,
        added.length > 0 && `사진 ${added.length}장`,
      ].filter(Boolean)
      notify(parts.length > 0 ? `양식에 넣었습니다: ${parts.join(', ')}. 확인하고 저장해 주세요.` : '양식에 넣은 것이 없습니다.')
      if (outcome.skipped.length > 0) notify(`${outcome.skipped.length}개는 그사이 바뀌었거나 넣을 수 없어 건너뛰었습니다.`, { error: true })
      onClose()
    } catch (error) {
      notify(errorMessage(error), { error: true })
      setApplying(false)
    }
  }

  const source = result.metadata === 'json-ld' ? '상품 정보 표시(JSON-LD)' : result.metadata === 'open-graph' ? '공유용 정보(Open Graph)' : null
  return (
    <Modal title="링크로 채우기: 가져온 것" className="panel shot-flow link-flow" onClose={onClose} actions={(
      <>
        <button type="button" onClick={onBack}>다른 주소</button>
        <button type="button" onClick={onClose}>닫기</button>
        <button type="button" className="main" disabled={applying || (chosenRows.length === 0 && usePhotos.length === 0)} onClick={() => void apply()}>
          {applying ? '넣는 중…' : `고른 것 양식에 넣기(${chosenRows.length + usePhotos.length})`}
        </button>
      </>
    )}>
      <p className="hint link-source">{result.domain}{source ? `의 ${source}에서 읽었습니다.` : '에서 가져왔습니다.'} 판매자가 쓴 글이라 맞는지 확인해 주세요.</p>
      {result.needsText && !page && (
        <TidySection text={result.text} availability={pageStatus.availability} onSignIn={undefined}
          onRecheck={() => { void server.account.refresh(); pageStatus.refresh() }}
          onTidy={onTidy} onScreenshot={onScreenshot} />
      )}
      {page && !pageProduct && <p className="hint" role="status">정리한 글에서 가구 상품 정보를 찾지 못했습니다. 스크린샷으로 채우거나 직접 입력해 주세요.</p>}
      <section className="shot-chosen" aria-label="양식에 넣을 것">
        <h3>양식에 넣을 것</h3>
        {pageProduct && pageProduct.questions.length > 0 && (
          <div className="shot-questions" aria-label="확인할 치수" role="group">
            {pageProduct.questions.map((q) => (
              <Question key={questionKey(pageProduct, q)} question={q} answer={answers.get(questionKey(pageProduct, q))} readingLabel={() => '페이지 글'}
                onAnswer={(mm) => {
                  const next = new Map(answers)
                  if (mm === null) next.delete(questionKey(pageProduct, q))
                  else next.set(questionKey(pageProduct, q), mm)
                  setAnswers(next)
                }} />
            ))}
            {unanswered.length > 0 && <p className="hint">답하지 않은 치수는 양식에 넣지 않습니다.</p>}
          </div>
        )}
        {answered?.notices.map((notice) => <p key={notice} className="hint">{notice}</p>)}
        <FormSuggestionRows rows={review.rows} blankName={blankName} isPicked={isPicked}
          onPick={(row, value) => setPicked(new Map(picked).set(row.item.id, value))} />
        <LinkPhotos list={result.photos} urls={urls} room={room} canAdd={canAdd} skipped={(id) => skipPhotos.has(id)}
          onToggle={(id, use) => {
            const next = new Set(skipPhotos)
            if (use) next.delete(id)
            else next.add(id)
            setSkipPhotos(next)
          }} />
        {result.skippedPhotos > 0 && (
          <p className="hint">사진 {result.skippedPhotos}장은 받지 못했습니다{result.skippedByRate > 0 ? `(그중 ${result.skippedByRate}장은 이 쇼핑몰 요청이 몰려서입니다. 잠시 뒤 다시 가져오면 받을 수 있습니다)` : ''}.</p>
        )}
      </section>
    </Modal>
  )
}

/** 메타데이터가 없는 페이지: 뽑은 글을 보이고, 동의한 뒤에만 Claude로 정리한다(M4-12 기준 3) */
function TidySection({ text, availability, onSignIn, onRecheck, onTidy, onScreenshot }: {
  text: string | undefined
  availability: ReturnType<typeof useAiStatus>['availability']
  onSignIn: (() => void) | undefined
  onRecheck(): void
  onTidy(text: string): void
  onScreenshot?: (() => void) | undefined
}) {
  if (!text) {
    return (
      <div className="link-tidy" role="status">
        <p>이 페이지에는 상품 정보 표시도, 읽을 글도 없습니다. 화면을 자바스크립트로 그리는 쇼핑몰일 수 있습니다. 상품 화면을 스크린샷으로 찍어 채워 주세요.</p>
        {onScreenshot && <div className="row"><button type="button" onClick={onScreenshot}>스크린샷으로 채우기</button></div>}
      </div>
    )
  }
  return (
    <section className="link-tidy" aria-label="페이지 글 정리">
      <p>이 페이지에는 상품 정보 표시(JSON-LD·Open Graph)가 없어 제목만 읽었습니다. 아래 페이지 글을 Claude로 정리하면 이름·치수를 더 읽을 수 있습니다. 보내기 전에 비용을 보이고 동의를 받습니다.</p>
      <details>
        <summary>페이지에서 뽑은 글 보기({text.length.toLocaleString('ko-KR')}자)</summary>
        <pre className="ai-text-preview" tabIndex={0}>{text}</pre>
      </details>
      <AiAction title="Claude로 글 정리" availability={availability} onSignIn={onSignIn} onRecheck={onRecheck}
        manual={onScreenshot && { label: '스크린샷으로 채우기', run: onScreenshot }}
        onStart={() => onTidy(text)} />
    </section>
  )
}

/** 서버의 내 라이브러리 사진 주소(미리보기와 대표색). 읽는 중이면 없다 */
function useLibraryUrls(server: ServerSide, list: readonly ProductImportPhoto[]): ReadonlyMap<string, string | null> {
  const [urls, setUrls] = useState<ReadonlyMap<string, string | null>>(new Map())
  const key = list.map((p) => p.imageId).join(',')
  useEffect(() => {
    if (list.length === 0) return
    let stopped = false
    server.api.imageUrls(null, list.map((p) => p.imageId)).then((found) => {
      if (stopped) return
      setUrls(new Map(list.map((p) => {
        const entry = found[p.imageId]
        return [p.imageId, entry?.status === 'ok' ? server.api.baseUrl + entry.url : null]
      })))
    }, () => {
      if (!stopped) setUrls(new Map(list.map((p) => [p.imageId, null])))
    })
    return () => { stopped = true }
  }, [server, key])
  return urls
}

/** 넣을 첫 사진의 대표색(배경을 뺀 상품 색, M4-11). AI를 부르지 않고 이 브라우저에서 잰다 */
function useProductColor(photo: ProductImportPhoto | undefined, urls: ReadonlyMap<string, string | null>): string | null {
  const [colors, setColors] = useState<ReadonlyMap<string, string | null>>(new Map())
  const url = photo && urls.get(photo.imageId)
  useEffect(() => {
    if (!photo || !url || colors.has(photo.imageId)) return
    let stopped = false
    void imagePixels(url, COLOR_SIDE).then((pixels) => productColor(pixels), () => null).then((hex) => {
      if (!stopped) setColors((now) => new Map(now).set(photo.imageId, hex))
    })
    return () => { stopped = true }
  }, [photo?.imageId, url])
  return photo ? colors.get(photo.imageId) ?? null : null
}

/** 받은 상품 사진. 고른 것만 가구 사진이 된다 */
function LinkPhotos({ list, urls, room, canAdd, skipped, onToggle }: {
  list: readonly ProductImportPhoto[]
  urls: ReadonlyMap<string, string | null>
  room: number
  canAdd: boolean
  skipped(imageId: string): boolean
  onToggle(imageId: string, use: boolean): void
}) {
  if (!canAdd || list.length === 0) return null
  return (
    <div className="shot-photos" role="group" aria-label="가구 사진">
      <h4>가구 사진</h4>
      <p className="hint">쇼핑몰의 상품 사진을 다시 그려(위치 같은 부가 정보 없음) 내 라이브러리에만 둡니다.{room < list.length ? ` 사진은 ${room}장까지 더 넣을 수 있습니다.` : ''}</p>
      <ul className="shot-thumbs">
        {list.map((p, i) => {
          const url = urls.get(p.imageId)
          return (
            <li key={p.imageId}>
              {url ? <img src={url} alt={`상품 사진 ${i + 1}`} /> : <span className="hint">{url === null ? '사진을 찾지 못했습니다' : '불러오는 중…'}</span>}
              <label className="check">
                <input type="checkbox" checked={!skipped(p.imageId)} onChange={(e) => onToggle(p.imageId, e.target.checked)} />
                상품 사진 {i + 1} 넣기
              </label>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
