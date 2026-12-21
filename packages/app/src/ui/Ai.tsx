import type { CollabEvent } from '@home-renderer/collab'
import type { PixelImage } from '@home-renderer/photo-analysis'
import { distance, findEntity, type Point, type Scene, type SuggestionEvidence } from '@home-renderer/scene-core'
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react'
import type { AiEstimate, AiJobInput, AiJobView, AiUsage } from '../state/ai/api.ts'
import { hasConsent, setConsent } from '../state/ai/consent.ts'
import { aiScope } from '../state/ai/local-store.ts'
import { AI_FEATURE_VIEWS, testSuggestDrafts, type AiFeatureView } from '../state/ai/features.ts'
import { aiJobsFor, isActive, type AiHomeRef, type AiJobs, type AiRequest } from '../state/ai/jobs.ts'
import {
  afterStart, aiAvailability, aiErrorText, availabilityText, combineEstimates, costLines, estimateProblem, resetText, usd, type AiAvailability, type UsageAnswer,
} from '../state/ai/status.ts'
import {
  applySuggestions, fieldName, isColor, loadSuggestions, missingRequired, rebase, resultText, saveSuggestions, splitChanges, suggestionRows,
  valueText, type SavedSuggestions, type SuggestionRow,
} from '../state/ai/suggestions.ts'
import { alwaysReview, isLowConfidence } from '../state/ai/uncertain.ts'
import { imagePixels } from '../state/ai/pixels.ts'
import type { HomeImages } from '../state/images.ts'
import { elementName } from '../state/names.ts'
import { withoutMetadata } from '../state/server/clean-image.ts'
import type { HomeSession } from '../state/session.ts'
import { serverMessage } from '../state/server/server-library.ts'
import { useStore } from '../state/store.ts'
import { FloorplanReview } from './FloorplanReview.tsx'
import { PhotoColorReview } from './PhotoColorReview.tsx'
import { Modal } from './Modal.tsx'
import type { ServerSide } from './Server.tsx'
import { notify } from './toasts.tsx'
import { undoAction } from './undo-action.ts'

/**
 * 앱 AI 공통 화면(M4-5): 쓸 수 있는지와 그 이유, 비용 확인과 전송 동의, 작업 진행·취소·다시 시도, 사용량, 제안 목록.
 * 기능 화면(평면도, 색, 스크린샷)은 AiAction으로 시작하고 결과는 AI_FEATURE_VIEWS의 toSuggestions로 제안이 된다.
 * 이 기기의 집과 서버 집이 같은 화면을 쓴다. 다른 점은 이미지를 보내는 방법(올리기, 공간 이미지)뿐이다.
 */

const timeFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
const AI_TEXT = '분석에 쓰도록 우리 서버를 거쳐 Anthropic(Claude를 만든 회사)으로 전송됩니다.'

export type AiDialog =
  | { type: 'ai' }
  | { type: 'ai-start'; request: AiRequest }
  | { type: 'ai-result'; jobId: string }

export const isAiDialog = (dialog: { type: string } | null): dialog is AiDialog =>
  dialog !== null && (dialog.type === 'ai' || dialog.type === 'ai-start' || dialog.type === 'ai-result')

export const featureView = (name: string): AiFeatureView | undefined => AI_FEATURE_VIEWS[name]
const featureTitle = (name: string) => featureView(name)?.title ?? name

/**
 * 로그인 상태와 서버 사용량으로 정한 AI 상태. feature가 null이면 기능과 관계없이 본다(사용량 화면).
 * refresh는 작업이 끝났을 때처럼 남은 금액이 바뀌었을 때 부른다.
 */
export function useAiStatus(server: ServerSide | undefined, feature: string | null, readOnly = false) {
  const account = useStore(server?.account ?? NO_ACCOUNT)
  const [answer, setAnswer] = useState<UsageAnswer>(null)
  const turn = useRef(0)
  const signedIn = account.status === 'signedIn' ? account.user.id : null
  const load = useEffectEvent(async () => {
    const mine = ++turn.current
    if (!server || !signedIn) {
      setAnswer(null)
      return
    }
    let next: UsageAnswer
    try {
      next = { usage: await aiJobsFor(server).api.usage() }
    } catch (error) {
      next = { error }
    }
    if (mine === turn.current) setAnswer(next)
  })
  useEffect(() => { void load() }, [signedIn])
  const availability = aiAvailability(server ? account : { status: 'offline' }, answer, feature, readOnly)
  return { availability, usage: answer && 'usage' in answer ? answer.usage : null, refresh: () => load() }
}

// useSyncExternalStore는 같은 값을 돌려받아야 한다. 부를 때마다 새 객체를 만들면 끝없이 다시 그린다.
const OFFLINE = { status: 'offline' as const }
const NO_ACCOUNT = { get: () => OFFLINE, subscribe: () => () => {} }

/**
 * 기능 화면의 AI 단추(M4-5 기준 1). 쓸 수 없으면 이유와 함께 수동으로 하는 길을 보인다.
 * manual은 기능 화면이 준다(예: '직접 그리기'). 로그인하지 않았으면 로그인 단추를 함께 보인다.
 */
export function AiAction({ title, availability, blocked = null, onStart, manual, onSignIn, onRecheck }: {
  title: string
  availability: AiAvailability
  /** AI는 쓸 수 있지만 기능 화면 쪽 까닭(예: 보낼 사진이 없음)으로 시작할 수 없으면 그 문장 */
  blocked?: string | null
  onStart(): void
  manual?: { label: string; run(): void } | undefined
  onSignIn?: (() => void) | undefined
  onRecheck?: (() => void) | undefined
}) {
  const id = useId()
  return (
    <div className="ai-action" data-state={availability.state}>
      <button type="button" className="main" disabled={availability.state !== 'ok' || blocked !== null}
        aria-describedby={availability.state !== 'ok' || blocked !== null ? id : undefined} onClick={onStart}>{title}</button>
      <AiReason id={id} availability={availability} manual={manual} onSignIn={onSignIn} onRecheck={onRecheck} />
      {availability.state === 'ok' && blocked !== null && <p className="hint" id={id} role="status">{blocked}</p>}
    </div>
  )
}

/** 쓸 수 없는 이유와 그다음 길(로그인, 다시 확인, 수동 입력). 쓸 수 있으면 아무것도 그리지 않는다. */
export function AiReason({ id, availability, manual, onSignIn, onRecheck }: {
  id?: string
  availability: AiAvailability
  manual?: { label: string; run(): void } | undefined
  onSignIn?: (() => void) | undefined
  onRecheck?: (() => void) | undefined
}) {
  const reason = availabilityText(availability)
  if (!reason) return null
  const settled = availability.state !== 'checking'
  return (
    <>
      <p className="hint" id={id} role="status">{reason}{manual && settled ? ` ‘${manual.label}’으로 직접 할 수 있습니다.` : ''}</p>
      {settled && (
        <div className="ai-action-more">
          {availability.state === 'signedOut' && onSignIn && <button type="button" onClick={onSignIn}>로그인</button>}
          {availability.state === 'offline' && onRecheck && <button type="button" onClick={onRecheck}>다시 확인</button>}
          {manual && <button type="button" onClick={manual.run}>{manual.label}</button>}
        </div>
      )}
    </>
  )
}

/**
 * 창이 다른 창으로 바뀔 때(시작 확인 → 작업 목록 등) 누른 단추가 사라져 포커스가 문서 처음으로 떨어진다.
 * 키보드로 쓰는 사람이 처음부터 다시 찾지 않도록 새 창의 첫 단추로 옮긴다. 창 안에 이미 포커스가 있으면 그대로 둔다.
 */
function useFocusInside(className: string) {
  useEffect(() => {
    const move = () => {
      const dialog = document.querySelector<HTMLDialogElement>(`dialog.${className}[open]`)
      if (!dialog || dialog.contains(document.activeElement)) return
      dialog.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)')?.focus()
    }
    // WebKit은 같은 때에 뜬 알림(popover)을 다시 띄우면서 포커스를 한 번 더 문서로 돌린다. 조금 뒤에 다시 본다.
    const timers = [setTimeout(move), setTimeout(move, 200)]
    return () => timers.forEach(clearTimeout)
  }, [className])
}

/** 보낼 이미지를 미리 보인다(M4-5 기준 3). */
/** 보내기 전 확인 창이 쓰는 이미지. 집의 이미지(HomeImages)거나 이 창에서만 쓰는 이미지(자른 스크린샷)다 */
export type AiImages = Pick<HomeImages, 'get' | 'subscribe' | 'getVersion'>

function Previews({ ids, images }: { ids: readonly string[]; images: AiImages }) {
  useStore({ get: images.getVersion, subscribe: images.subscribe })
  return (
    <ul className="ai-previews" aria-label="보낼 이미지">
      {ids.map((id, i) => {
        const url = images.get(id)
        return (
          <li key={id}>
            {url ? <img src={url} alt={`보낼 이미지 ${i + 1}`} /> : <span className="hint">{url === null ? '이미지를 찾지 못했습니다' : '불러오는 중…'}</span>}
          </li>
        )
      })}
    </ul>
  )
}

type Prepared = { input: AiJobInput; uploaded: string[] }

/** 이미지 주소. 아직 읽는 중이면 읽을 때까지 기다린다. 없으면 null */
function imageUrl(images: AiImages, id: string): Promise<string | null> {
  return new Promise((resolve) => {
    const now = images.get(id)
    if (now !== undefined) return resolve(now)
    const stop = images.subscribe(() => {
      const url = images.get(id)
      if (url === undefined) return
      stop()
      resolve(url)
    })
  })
}

/** 이미지의 픽셀. 긴 변을 maxSide 이하로 줄여 읽는다(사진 색, M4-9). 읽지 못하면 던진다. */
async function readPixels(images: HomeImages, id: string, maxSide: number): Promise<PixelImage> {
  const url = await imageUrl(images, id)
  if (!url) throw new Error('이미지를 찾지 못했습니다.')
  return await imagePixels(url, maxSide)
}

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i])

/**
 * 이 기기의 집은 이미지를 메타데이터를 뺀 뒤 분석 입력으로 올린다. 서버 집은 공간의 이미지를 그대로 가리킨다.
 * 집에 저장하지 않는 이미지(request.upload, 자른 스크린샷)는 서버 집에서도 분석 입력으로 올린다.
 */
async function prepare(jobs: AiJobs, request: AiRequest, images: AiImages): Promise<Prepared> {
  const options = request.options === undefined ? {} : { options: request.options }
  if (request.home.kind === 'server' && !request.upload) {
    return { input: { feature: request.feature, source: { kind: 'space', spaceId: request.home.spaceId, images: request.images }, ...options }, uploaded: [] }
  }
  const uploaded: string[] = []
  try {
    for (const id of request.images) {
      const url = await imageUrl(images, id)
      if (!url) throw new Error('보낼 이미지를 이 기기에서 찾지 못했습니다.')
      const blob = await withoutMetadata(await (await fetch(url)).blob())
      uploaded.push((await jobs.api.upload(blob)).id)
    }
  } catch (error) {
    for (const id of uploaded) void jobs.api.deleteInput(id)
    throw error
  }
  return { input: { feature: request.feature, source: { kind: 'upload', inputs: uploaded }, ...options }, uploaded }
}

const problemText = (error: unknown) => aiErrorText(error) ?? (error instanceof Error && !('status' in error) && error.message.endsWith('.') ? error.message : serverMessage(error))

/**
 * 보내기 전 확인(M4-5 기준 2, 3): 보낼 이미지, 처음이면 전송 안내와 동의, 최대·보통 비용과 남은 금액.
 * 동의하기 전에는 아무것도 올리지 않는다. 창을 닫으면 올려 두고 쓰지 않은 입력을 지운다.
 * 이미지마다 작업 하나인 기능(perImage, 사진 색)은 이미지를 한 장씩 나눠 비용을 묻고 작업을 만든다.
 */
export function AiStartDialog({ server, request, images, text, onStarted, onClose }: {
  server: ServerSide
  request: AiRequest
  images: AiImages
  /** 이미지 대신 보낼 글(상품 페이지 글, M4-12b). 있으면 보낼 이미지 대신 이 글을 미리 보인다 */
  text?: string | undefined
  /** 만든 작업들(perImage가 아니면 하나)과 서버 대기열이 차서 기다리는 수. 모두 기다리면 started가 빈다 */
  onStarted(jobs: AiJobView[], deferred: number): void
  onClose(): void
}) {
  useFocusInside('ai-start')
  const jobs = aiJobsFor(server)
  const scope = aiScope(request.home, useStore(server.account).status === 'signedIn' ? server.account.userId() : null)
  const view = featureView(request.feature)
  const requests = useMemo(() => (view?.perImage ? request.images.map((id) => ({ ...request, images: [id] })) : [request]), [view, request])
  const [consented, setConsented] = useState(() => hasConsent(request.feature, scope))
  const [agree, setAgree] = useState(false)
  const [prepared, setPrepared] = useState<Prepared[] | null>(null)
  const [estimates, setEstimates] = useState<AiEstimate[] | null>(null)
  const [rerun, setRerun] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** 작업에 쓴 입력. 창을 닫을 때 나머지만 지운다 */
  const used = useRef(new Set<string>())
  const uploaded = useRef<string[]>([])

  const load = useEffectEvent(async () => {
    setProblem(null)
    setBusy(true)
    try {
      let ready = prepared
      if (!ready) {
        ready = []
        for (const one of requests) {
          const next = await prepare(jobs, one, images)
          uploaded.current.push(...next.uploaded)
          ready.push(next)
        }
        setPrepared(ready)
      }
      const list: AiEstimate[] = []
      for (const one of ready) list.push(await jobs.api.estimate({ ...one.input, ...(rerun && { rerun: true }) }))
      setEstimates(list)
    } catch (error) {
      setProblem(problemText(error))
    } finally {
      setBusy(false)
    }
  })
  useEffect(() => { if (consented) void load() }, [consented, rerun])
  // 쓰지 않은 입력은 서버가 한 시간 뒤에 지우지만, 닫을 때 바로 지운다.
  useEffect(() => () => {
    for (const id of uploaded.current) if (!used.current.has(id)) void jobs.api.deleteInput(id)
  }, [jobs])

  const start = async () => {
    if (!prepared) return
    setBusy(true)
    setProblem(null)
    let outcome: Awaited<ReturnType<AiJobs['startAll']>>
    try {
      const list = prepared.map((one, i) => ({ request: requests[i]!, input: { ...one.input, ...(rerun && { rerun: true }) } }))
      // 대기열이 찼을 때 기다렸다 잇는 것은 이미지마다 작업 하나인 기능만이다. 나머지는 BUSY를 그대로 알린다.
      outcome = view?.perImage ? await jobs.startAll(list) : { started: [await jobs.start(list[0]!.request, list[0]!.input)], deferred: 0, problem: null }
    } catch (error) {
      setProblem(problemText(error))
      setBusy(false)
      return
    }
    const { started, deferred, problem: stopped } = outcome
    // 만든 작업과 기다리는 작업의 입력은 지우지 않는다.
    for (const one of prepared.slice(0, started.length + deferred)) for (const id of one.uploaded) used.current.add(id)
    if (deferred > 0) notify(`${deferred}장은 서버 대기열이 차서 기다립니다. 앞의 작업이 끝나면 이어서 분석합니다.`)
    // 대기열 밖의 문제로 멈췄다. 다시 누르면 시작한 것은 비용 없이 다시 쓴다.
    if (stopped) notify(`${prepared.length - started.length}장은 시작하지 못했습니다. ${problemText(stopped)} 다시 눌러 주세요.`, { error: true })
    onStarted(started, deferred)
  }

  const estimate = estimates && combineEstimates(estimates)
  const reused = estimates?.filter((e) => e.reuse).length ?? 0
  const cost = estimate && costLines(estimate)
  const blocked = estimate && estimateProblem(estimate)
  const title = view?.title ?? request.feature
  return (
    <Modal title={`${title}: 보내기 전 확인`} className="panel ai-start" onClose={onClose} actions={(
      <>
        <button type="button" onClick={onClose}>취소</button>
        {consented
          ? <button type="button" className="main" disabled={!estimate || busy || blocked !== null} onClick={() => void start()}>{estimate?.reuse ? '이전 결과 받기' : '분석 시작'}</button>
          : <button type="button" className="main" disabled={!agree} onClick={() => { setConsent(request.feature, true, scope); setConsented(true) }}>동의하고 비용 보기</button>}
      </>
    )}>
      {text !== undefined ? (
        <section>
          <h3>보낼 글 {text.length.toLocaleString('ko-KR')}자</h3>
          <pre className="ai-text-preview" tabIndex={0} aria-label="보낼 글">{text}</pre>
        </section>
      ) : (
      <section>
        <h3>보낼 이미지 {request.images.length}장</h3>
        <Previews ids={request.images} images={images} />
        {view?.perImage && request.images.length > 1 && <p className="hint">한 장씩 따로 분석합니다. 이미 분석한 것은 이전 결과를 비용 없이 다시 씁니다.</p>}
      </section>
      )}
      {!consented ? (
        <section className="ai-consent">
          <p><b>{view?.sends ?? '이미지'}이(가) {AI_TEXT}</b></p>
          {text !== undefined
            ? <p className="hint">위의 글만 보냅니다. 글 속 문장은 자료로만 다루고, 결과는 제안으로만 보이며 고른 것만 {view?.elsewhere ? '양식에 넣습니다' : '집에 적용됩니다'}. 보낸 글은 서버의 작업 기록에 90일 남고, 그동안 같은 글을 다시 보내면 이전 결과를 비용 없이 씁니다.</p>
            : <p className="hint">위치 같은 사진 속 부가 정보는 빼고 보냅니다. 결과는 제안으로만 보이고, 고른 것만 {view?.elsewhere ? '양식에 넣습니다' : '집에 적용됩니다'}. {request.upload ? '이 이미지는 어디에도 저장하지 않고, 분석이 끝나면 서버에서도 바로 지웁니다.' : '이 기기의 집에서 보낸 이미지는 분석이 끝나면 서버에서 바로 지웁니다.'}</p>}
          <label className="check"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> 이 기능에서 {text !== undefined ? '글을' : '이미지를'} 보내는 데 동의합니다</label>
        </section>
      ) : (
        <section className="ai-cost" aria-live="polite">
          <h3>비용</h3>
          {cost ? (
            <>
              <p className="ai-cost-line">{cost.cost}</p>
              {!estimate.reuse && reused > 0 && <p className="hint">{estimates!.length}장 중 {reused}장은 이전 결과를 다시 씁니다(비용 없음).</p>}
              {cost.remaining && <p className="hint">{cost.remaining}</p>}
              {(reused > 0 || rerun) && (
                <label className="check"><input type="checkbox" checked={rerun} onChange={(e) => setRerun(e.target.checked)} /> 이전 결과를 쓰지 않고 다시 분석(비용이 납니다)</label>
              )}
              {blocked && <p className="field-problem" role="alert">{blocked}</p>}
            </>
          ) : busy ? <p className="hint">{request.home.kind === 'local' && !prepared ? '이미지를 서버에 올리고 비용을 계산하는 중입니다…' : '비용을 계산하는 중입니다…'}</p> : null}
          <p className="hint">{view?.sends ?? '이미지'}이(가) {AI_TEXT} <button type="button" className="quiet" onClick={() => { setConsent(request.feature, false, scope); onClose() }}>동의 거두기</button></p>
        </section>
      )}
      {problem && (
        <div className="ai-problem" role="alert">
          <p className="field-problem">{problem}</p>
          {consented && <button type="button" onClick={() => void load()}>다시 해 보기</button>}
        </div>
      )}
    </Modal>
  )
}

/**
 * 결과를 기능 화면이 직접 보이는 작업(스크린샷 읽기 M4-10b, 부품 제안 M4-11)이 끝나기를 기다린다. 끝나면 read로 결과를 검사해 넘긴다.
 * read가 던진 Error의 문장은 화면에 그대로 보인다. 닫으면(onClose) 도는 작업을 어떻게 할지는 부른 쪽이 정한다.
 */
export function AiJobWait<T>({ jobId, server, title, working, failedText = '분석하지 못했습니다.', backLabel, read, onDone, onBack, onClose }: {
  jobId: string
  server: ServerSide
  title: string
  /** 도는 동안 보일 문장 */
  working: string
  /** 실패했을 때 서버가 준 까닭 앞에 붙일 문장 */
  failedText?: string
  backLabel: string
  read(result: unknown): T
  onDone(value: T): void
  onBack(): void
  onClose(): void
}) {
  const jobs = aiJobsFor(server)
  const state = useStore(jobs)
  const job = state.jobs.find((j) => j.id === jobId)
  const [problem, setProblem] = useState<string | null>(null)
  const fetchResult = useEffectEvent(async () => {
    try {
      const done = await jobs.result(jobId)
      onDone(read(done.result))
    } catch (error) {
      setProblem(error instanceof Error && !('status' in error) ? error.message : problemText(error))
    }
  })
  useEffect(() => { if (job?.state === 'done') void fetchResult() }, [job?.state])
  const failed = job && (job.state === 'failed' || job.state === 'cancelled')
  return (
    <Modal title={title} className="panel shot-flow" onClose={onClose} actions={(
      <>
        {failed || problem ? <button type="button" onClick={onBack}>{backLabel}</button> : null}
        <button type="button" onClick={onClose}>{failed || problem ? '닫기' : '취소'}</button>
      </>
    )}>
      <p role="status">
        {problem ?? (job?.state === 'failed' ? `${failedText} ${job.error?.message ?? ''}`
          : job?.state === 'cancelled' ? '취소했습니다.'
          : job?.state === 'queued' ? `기다리는 중${job.queuePosition ? `(앞에 ${job.queuePosition}개)` : ''}…`
          : job?.state === 'done' ? '결과를 불러오는 중…'
          : working)}
      </p>
      {!failed && !problem && <p className="hint">보통 수십 초 걸립니다. 취소해도 이미 처리된 호출의 비용은 날 수 있습니다.</p>}
      {(failed || problem) && <p className="hint">양식에 직접 입력할 수도 있습니다.</p>}
    </Modal>
  )
}

function jobStateText(job: AiJobView): string {
  switch (job.state) {
    case 'queued': return job.queuePosition ? `기다리는 중(앞에 ${job.queuePosition}개)` : '기다리는 중'
    case 'running': return '분석 중…'
    case 'done': return job.reused ? '끝남 · 이전 결과를 다시 씀(비용 없음)' : `끝남 · ${usd(job.costUsd)}${job.uncertainCost ? '(정확한 비용을 몰라 최대 비용으로 셈)' : ''}`
    case 'cancelled': return job.uncertainCost ? `취소함 · 이미 보낸 호출의 최대 비용 ${usd(job.costUsd)}로 셈` : '취소함'
    case 'failed': return `실패: ${job.error?.message ?? '알 수 없는 문제'}${job.uncertainCost ? ` · 최대 비용 ${usd(job.costUsd)}로 셈` : ''}`
  }
}

function Budget({ label, view }: { label: string; view: NonNullable<AiUsage['user']> }) {
  return (
    <div className="ai-budget">
      <span>{label}</span>
      <meter min={0} max={view.limitUsd || 1} value={view.usedUsd + view.reservedUsd} aria-label={`${label} 사용량`} />
      <span>{usd(view.usedUsd)} 씀{view.reservedUsd > 0 ? `, ${usd(view.reservedUsd)} 진행 중` : ''} / {usd(view.limitUsd)} · 남은 금액 {usd(view.remainingUsd)}</span>
    </div>
  )
}

/** 시험 기능의 시작 단추에 쓸 이미지: 지금 층의 평면도 그림, 없으면 첫 사진 */
function sampleImage(scene: Scene, levelId: string): string | null {
  return scene.levels[levelId]?.underlay?.imageId ?? Object.values(scene.photos)[0]?.imageId ?? null
}

/**
 * AI 작업과 사용량(M4-5 기준 4와 사용량 화면). 이 집에서 시작한 작업을 보이고 취소·다시 시도·결과 보기를 한다.
 * 서버 작업 상태를 다시 읽으므로 새로고침하거나 다른 화면에 다녀와도 그대로 찾는다.
 */
export function AiJobsDialog({ server, home, scene, levelId, readOnly, onStart, onResult, onSignIn, onClose }: {
  server: ServerSide | undefined
  home: AiHomeRef
  scene: Scene
  levelId: string
  readOnly: boolean
  onStart(request: AiRequest): void
  onResult(jobId: string): void
  onSignIn?: (() => void) | undefined
  onClose(): void
}) {
  useFocusInside('ai-jobs')
  const status = useAiStatus(server, null, readOnly)
  const { availability, usage } = status
  const account = useStore(server?.account ?? NO_ACCOUNT)
  const signedIn = account.status === 'signedIn' ? account.user.id : null
  // 로그인하지 않았으면 작업도 없다. 묻지 않는다(401).
  const jobs = server && signedIn ? aiJobsFor(server) : null
  const state = useStore(jobs ?? EMPTY_JOBS)
  useEffect(() => { void jobs?.refresh() }, [jobs, signedIn])
  const list = jobs ? jobs.forHome(home) : []
  const waiting = jobs ? jobs.waitingFor(home) : []
  // 작업이 끝나거나 시작되면 쓴 금액과 잡아 둔 금액이 바뀐다.
  const active = state.jobs.filter(isActive).map((job) => job.id).join()
  useEffect(() => { status.refresh() }, [active])

  const retry = (job: AiJobView) => {
    const request = jobs?.requestOf(job.id)
    if (request) onStart(request)
  }
  const cancel = async (job: AiJobView) => {
    try {
      await jobs!.cancel(job.id)
      status.refresh()
    } catch (error) {
      notify(problemText(error), { error: true })
    }
  }
  const testFeatures = Object.values(AI_FEATURE_VIEWS).filter((f) => f.test && usage?.features?.includes(f.name))
  const sample = sampleImage(scene, levelId)

  return (
    <Modal title="AI 작업과 사용량" className="panel ai-jobs" onClose={onClose} actions={<button type="button" onClick={onClose}>닫기</button>}>
      <section aria-label="이번 달 사용량">
        <h3>이번 달 사용량</h3>
        {usage?.status === 'ok' && usage.user && usage.server ? (
          <>
            <Budget label="내 몫" view={usage.user} />
            <Budget label="서버 전체" view={usage.server} />
            <p className="hint">{resetText(usage.resetsAt)} 작업을 시작할 때 최대 비용을 잡아 두었다가 끝나면 실제 비용으로 정산합니다.</p>
          </>
        ) : (
          <AiReason availability={availability} onSignIn={onSignIn} onRecheck={() => { void server?.account.refresh(); status.refresh() }} />
        )}
      </section>
      {testFeatures.map((feature) => (
        <section key={feature.name} aria-label={feature.title}>
          <h3>{feature.title}</h3>
          <p className="hint">개발 서버의 시험 기능입니다. 실제 AI를 부르지 않습니다.</p>
          <AiAction title={`${feature.title} 시작`} availability={sample ? aiAvailabilityFor(availability, feature.name) : { state: 'unsupported' }}
            manual={{ label: '속성에서 직접 고치기', run: onClose }} onSignIn={onSignIn}
            onStart={() => sample && onStart({
              feature: feature.name, home, images: [sample],
              options: { items: testSuggestDrafts(scene, levelId, sample).map((d) => JSON.stringify(d)) },
            })} />
          {!sample && <p className="hint">보낼 그림이 없습니다. 평면도 그림이나 방 사진을 먼저 넣어 주세요.</p>}
        </section>
      ))}
      <section aria-label="이 집의 AI 작업">
        <h3>이 집의 AI 작업</h3>
        {state.problem !== null && <p className="field-problem" role="alert">작업 목록을 읽지 못했습니다. {problemText(state.problem)}</p>}
        {list.length === 0 ? <p className="hint">{state.loaded || !jobs ? '아직 없습니다.' : '불러오는 중…'}</p> : (
          <ul className="ai-job-list">
            {list.map((job) => {
              const title = featureTitle(job.feature)
              const request = jobs?.requestOf(job.id)
              const label = request && featureView(job.feature)?.jobLabel?.(request, scene)
              const elsewhere = featureView(job.feature)?.elsewhere
              const canRetry = !elsewhere && (job.state === 'cancelled' || (job.state === 'failed' && job.error?.retryable)) && jobs?.requestOf(job.id)
              return (
                <li key={job.id} data-state={job.state}>
                  <div>
                    <b>{title}{label ? ` · ${label}` : ''}</b>
                    <span>{timeFormat.format(job.createdAt)} · <span role="status">{jobStateText(job)}</span></span>
                    {job.state === 'running' && <span className="hint">취소해도 이미 처리된 호출의 비용은 날 수 있습니다.</span>}
                    {job.state === 'failed' && !job.error?.retryable && <span className="hint">다시 해도 같은 결과일 수 있습니다. 직접 입력해 주세요.</span>}
                    {elsewhere && <span className="hint">{elsewhere}</span>}
                  </div>
                  <div className="share-actions">
                    {isActive(job) && <button type="button" aria-label={`${title} 취소`} onClick={() => void cancel(job)}>취소</button>}
                    {job.state === 'done' && !elsewhere && <button type="button" className="main" aria-label={`${title} 제안 보기`} onClick={() => onResult(job.id)}>제안 보기</button>}
                    {canRetry && <button type="button" aria-label={`${title} 다시 시도`} disabled={readOnly} onClick={() => retry(job)}>다시 시도</button>}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        {waiting.length > 0 && (
          <div className="ai-waiting" role="status">
            <p className="hint">{waiting.length}개가 서버 대기열이 차서 기다립니다. 앞의 작업이 끝나면 이어서 시작합니다.</p>
            <button type="button" onClick={() => jobs?.dropWaiting(home)}>기다리는 것 취소</button>
          </div>
        )}
        {list.some((job) => (job.state === 'failed' || job.state === 'cancelled') && !jobs?.requestOf(job.id) && !featureView(job.feature)?.elsewhere) && (
          <p className="hint">다른 기기에서 시작한 작업은 그 기기에서 다시 시도할 수 있습니다.</p>
        )}
      </section>
    </Modal>
  )
}

const NO_JOBS = { jobs: [], loaded: true, problem: null, deferred: [] }
const EMPTY_JOBS = { get: () => NO_JOBS, subscribe: () => () => {} }

/** 기능과 관계없이 본 상태를 기능 하나에 맞춘다. */
function aiAvailabilityFor(availability: AiAvailability, feature: string): AiAvailability {
  if (availability.state !== 'ok') return availability
  return availability.usage.features?.includes(feature) ? availability : { state: 'unsupported' }
}

/**
 * 이 집의 작업이 끝나면 알린다. 화면을 열기 전에 끝난 것은 알리지 않는다.
 * 로그인 상태를 구독하므로 편집 화면 전체가 다시 그려지지 않게 따로 그리는 부품으로 둔다.
 */
export function AiFinishedNotices({ server, home, onResult }: { server: ServerSide | undefined; home: AiHomeRef; onResult(jobId: string): void }) {
  useAiFinished(server, home, onResult)
  return null
}

function useAiFinished(server: ServerSide | undefined, home: AiHomeRef, onResult: (jobId: string) => void) {
  const account = useStore(server?.account ?? NO_ACCOUNT)
  const signedIn = account.status === 'signedIn' ? account.user.id : null
  const jobs = server && signedIn ? aiJobsFor(server) : null
  const state = useStore(jobs ?? EMPTY_JOBS)
  const seen = useRef<Map<string, string> | null>(null)
  const homeKey = home.kind === 'server' ? `s:${home.spaceId}` : `l:${home.homeId}`
  const check = useEffectEvent(() => {
    if (!jobs) return
    const mine = jobs.forHome(home)
    const before = seen.current
    seen.current = new Map(mine.map((job) => [job.id, job.state]))
    if (!before || !state.loaded) return
    const told = new Set<string>()
    for (const job of mine) {
      const was = before.get(job.id)
      if (!was || was === job.state) continue
      const title = featureTitle(job.feature)
      // 이미지마다 작업 하나인 기능은 같은 기능의 남은 작업이 모두 끝났을 때 한 번만 알린다.
      const view = featureView(job.feature)
      // 기능 화면이 직접 결과를 보이는 기능은 그 화면이 알린다.
      if (view?.elsewhere) continue
      const more = view?.perImage && (mine.some((j) => j.feature === job.feature && isActive(j)) || jobs.waitingFor(home).some((d) => d.request.feature === job.feature))
      if (job.state === 'done' && (more || (view?.perImage && told.has(job.feature)))) continue
      told.add(job.feature)
      if (job.state === 'done') notify(`${title}이(가) 끝났습니다.`, { action: { label: '제안 보기', run: () => onResult(job.id) } })
      else if (job.state === 'failed') notify(`${title}을(를) 하지 못했습니다. ${job.error?.message ?? ''}`, { error: true })
    }
  })
  useEffect(() => { check() }, [state, homeKey])
  // 화면을 열 때 한 번 읽는다. 도는 작업이 있으면 AiJobs가 이어서 묻는다.
  useEffect(() => { void jobs?.refresh() }, [jobs, signedIn])
}

function Evidence({ evidence, images }: { evidence: SuggestionEvidence; images: HomeImages }) {
  const [open, setOpen] = useState(false)
  useStore({ get: images.getVersion, subscribe: images.subscribe })
  const url = evidence.imageId ? images.get(evidence.imageId) : null
  const region = evidence.region
  return (
    <div className="ai-evidence">
      {evidence.text && <span>읽은 글자: “{evidence.text}”</span>}
      {url && <button type="button" className="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '근거 닫기' : '근거 보기'}</button>}
      {open && url && <EvidenceImage url={url} region={region} />}
    </div>
  )
}

function EvidenceImage({ url, region }: { url: string; region: SuggestionEvidence['region'] }) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  return (
    <figure className="ai-evidence-image">
      <img src={url} alt="근거 이미지" onLoad={(e) => setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })} />
      {size && region && (
        <svg viewBox={`0 0 ${size.width} ${size.height}`} aria-label="근거 영역" role="img">
          <polygon points={region.map((p) => `${p.x},${p.y}`).join(' ')} />
        </svg>
      )}
    </figure>
  )
}

function Value({ value }: { value: unknown }) {
  return (
    <span className="ai-value">
      {isColor(value) && <span className="swatch" style={{ background: value }} aria-hidden="true" />}
      {value === undefined && <span className="swatch" data-empty aria-hidden="true" />}
      {valueText(value)}
    </span>
  )
}

const STATUS_TEXT: Partial<Record<SuggestionRow['status'], string>> = {
  changed: '그사이 바뀜', gone: '대상 없음', applied: '이미 만듦',
}

/** 제안 행의 신뢰도 낮음 판정. 갱신 제안은 바꾸는 필드의 기준을 쓴다(사진 색은 방 이름과 기준이 다르다) */
const lowOf = (item: { type: string; kind: string; confidence?: number | undefined; field?: string | undefined }) =>
  item.confidence !== undefined && isLowConfidence(item.kind, item.confidence, item.type === 'update' ? item.field : undefined)

const OPENING_NAMES: Record<string, string> = { door: '여닫이문', 'sliding-door': '미닫이문', window: '창', passage: '개구부' }

function rowTitle(scene: Scene, row: SuggestionRow): string {
  const { item } = row
  if (item.type === 'add' && item.kind === 'walls') {
    const { start, end } = item.entity as { start: Point; end: Point }
    return `새 벽: 길이 ${Math.round(distance(start, end)).toLocaleString('ko-KR')}mm`
  }
  if (item.type === 'add' && item.kind === 'openings') {
    const { kind, width } = item.entity as { kind: string; width: number }
    return `새 ${OPENING_NAMES[kind] ?? '문·창'}: 폭 ${Math.round(width).toLocaleString('ko-KR')}mm`
  }
  if (item.type === 'add') {
    const name = typeof item.entity.name === 'string' && item.entity.name ? item.entity.name : elementName(scene, { kind: item.kind, id: '' })
    return `새 ${elementName(scene, { kind: item.kind, id: '' })}: ${name}`
  }
  const exists = findEntity(scene, item.kind, item.target)
  return `${exists ? elementName(scene, { kind: item.kind, id: item.target }) : elementName(scene, { kind: item.kind, id: '' })} ${fieldName(item.field)}`
}

/**
 * 제안 목록(M4-5 기준 5, 6): 항목별 체크, 지금 값과 제안 값, 근거, '직접 정한 값'·'그사이 바뀜'·'대상 없음' 표시.
 * 지금 장면으로 매번 다시 판정하므로 서버 집에서 다른 사람이 고치거나 지워도 바로 반영된다.
 * 고른 항목은 한 번의 편집(실행 취소 한 단계)으로 적용한다.
 */
export function AiSuggestionsDialog({ server, home, jobId, session, images, readOnly, onClose }: {
  server: ServerSide
  home: AiHomeRef
  jobId: string
  session: HomeSession
  images: HomeImages
  readOnly: boolean
  onClose(): void
}) {
  useFocusInside('ai-suggestions')
  const jobs = aiJobsFor(server)
  const scope = aiScope(home, useStore(server.account).status === 'signedIn' ? server.account.userId() : null)
  const scene = useStore({ get: () => session.getSnapshot().scene, subscribe: session.subscribe })
  const [saved, setSaved] = useState<SavedSuggestions | null>(() => loadSuggestions(jobId, scope))
  const [problem, setProblem] = useState<string | null>(null)
  const [title, setTitle] = useState('AI 제안')
  const [progress, setProgress] = useState<string | null>(null)
  /** 사용자가 직접 바꾼 체크. 없으면 기본(제안 상태가 정한 것)을 따른다. */
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map())

  const load = useEffectEvent(async () => {
    try {
      const job = await jobs.result(jobId)
      const view = featureView(job.feature)
      setTitle(`${view?.title ?? job.feature} 제안`)
      if (saved) return
      if (job.state !== 'done') throw new Error('아직 끝나지 않은 작업입니다.')
      if (!view) throw new Error('이 앱이 아직 모르는 AI 기능입니다. 앱을 새로 고쳐 주세요.')
      const context = { scene: session.getSnapshot().scene, jobId, request: jobs.requestOf(jobId) }
      if (view.collect) {
        // 다른 작업과 모으므로 목록을 한 번은 읽어 둔다(새로고침 직후 알림에서 바로 열 때).
        if (!jobs.get().loaded) await jobs.refresh()
        const collected = await view.collect({ ...context, home, jobs, pixels: (id, maxSide) => readPixels(images, id, maxSide), progress: setProgress })
        const before = loadSuggestions(collected.key, scope)
        if (before && sameIds(before.sources ?? [], collected.sources) && (collected.reusable?.(before) ?? true)) {
          setSaved(before)
          return
        }
        const next: SavedSuggestions = { jobId: collected.key, applied: [], sources: collected.sources, ...(await collected.build()) }
        saveSuggestions(next, scope)
        setSaved(next)
        return
      }
      const next: SavedSuggestions = view.toSuggestionSet
        ? { jobId, applied: [], ...view.toSuggestionSet(job.result, context) }
        : { jobId, applied: [], suggestions: view.toSuggestions(job.result, context) }
      saveSuggestions(next, scope)
      setSaved(next)
    } catch (error) {
      setProblem(error instanceof Error && !('status' in error) ? error.message : problemText(error))
    }
  })
  useEffect(() => { void load() }, [jobId])

  const rows = useMemo(() => (saved ? suggestionRows(scene, saved) : []), [scene, saved])
  const isPicked = (row: SuggestionRow) => row.status === 'ready' && (picked.get(row.item.id) ?? row.selected)
  const chosen = rows.filter(isPicked)
  const ready = rows.filter((row) => row.status === 'ready')
  const chosenIds = chosen.map((row) => row.item.id)
  const warnings = saved ? missingRequired(saved, rows, new Set(chosenIds)) : []

  const toggle = (id: string, value: boolean) => setPicked(new Map(picked).set(id, value))
  const setAll = (value: boolean) => setPicked(new Map(ready.map((row) => [row.item.id, value])))
  const rebaseRow = (row: SuggestionRow) => {
    if (!saved) return
    const next = rebase(session.getSnapshot().scene, saved, [row.item.id])
    saveSuggestions(next, scope)
    setSaved(next)
    // 다시 본 항목은 기본 선택(사용자 값이 아니면 고름)을 따른다.
    const map = new Map(picked)
    map.delete(row.item.id)
    setPicked(map)
  }

  const apply = () => {
    if (!saved || readOnly) return
    const before = session.getSnapshot().scene
    const { result, saved: next } = applySuggestions(before, saved, chosen.map((row) => row.item.id))
    const label = `AI 제안 적용: ${title.replace(/ 제안$/, '')}`
    // 서버 집은 공동 편집 묶음 한도 안으로 나눠 보낸다. 나뉘면 같은 이름이라 이력에서 한 일로 읽힌다.
    const parts = (session.live ? splitChanges(result.changes) : [result.changes]).filter((part) => part.length > 0)
    setPicked(new Map())
    const done = () => {
      saveSuggestions(next, scope)
      setSaved(next)
      notify(resultText(result), parts.length === 0 ? {} : { action: undoAction(session, parts.length) })
    }
    if (!session.live || parts.length === 0) {
      for (const part of parts) session.edit(part, label)
      return done()
    }
    // 서버 집은 서버가 확정해야 적용된 것이다. 그사이 지워진 요소 등으로 거절되면 장면이 되돌아가므로
    // 적용 기록과 성공 알림을 남기지 않는다. 목록은 되돌아간 장면으로 다시 판정된다(계획 2.5).
    const waiting = settledBatches(session.live.client, label, parts.length)
    for (const part of parts) session.edit(part, label)
    void waiting.then((ok) => {
      if (ok) done()
      else notify('제안을 적용하지 못했습니다. 그사이 다른 사람이 바꾼 것이 있어 제안을 다시 판정했습니다. 목록에서 다시 골라 주세요.', { error: true })
    })
  }

  return (
    <Modal title={title} className="panel ai-suggestions" onClose={onClose} actions={(
      <>
        <button type="button" onClick={onClose}>닫기</button>
        <button type="button" className="main" disabled={readOnly || chosen.length === 0} onClick={apply}>고른 제안 {chosen.length}개 적용</button>
      </>
    )}>
      {problem && <p className="field-problem" role="alert">{problem}</p>}
      {!saved && !problem && <p className="hint" role="status">{progress ?? '결과를 불러오는 중…'}</p>}
      {saved && rows.length === 0 && (
        <p className="hint" role="status">{saved.suggestions.items.length > 0 ? '새로 적용할 제안이 없습니다. 모두 지금 값과 같습니다.' : '제안할 것을 찾지 못했습니다.'}</p>
      )}
      {readOnly && <p className="hint">지금은 이 집을 고칠 수 없어 제안을 적용할 수 없습니다.</p>}
      {saved && <FloorplanReview scene={scene} saved={saved} chosen={chosenIds} images={images} />}
      {saved && <PhotoColorReview saved={saved} />}
      {warnings.map((warning) => <p key={warning} className="field-problem" role="alert">{warning}</p>)}
      {ready.length > 1 && (
        <div className="ai-select-all">
          <button type="button" onClick={() => setAll(true)}>모두 고르기</button>
          <button type="button" onClick={() => setAll(false)}>모두 해제</button>
        </div>
      )}
      {rows.length > 0 && (
        <ul className="ai-suggestion-list" aria-label="제안 목록">
          {rows.map((row) => {
            const name = rowTitle(scene, row)
            const badge = row.recreate ? '지웠던 것 다시 만들기' : STATUS_TEXT[row.status]
            return (
              <li key={row.item.id} data-status={row.status}>
                <label className="check">
                  <input type="checkbox" checked={isPicked(row)} disabled={readOnly || row.status !== 'ready'}
                    onChange={(e) => toggle(row.item.id, e.target.checked)} />
                  <b>{name}</b>
                </label>
                <div className="ai-badges">
                  {row.userValue && <span className="badge">직접 정한 값</span>}
                  {row.note && row.status === 'ready' && <span className="badge" data-kind="note">{row.note}</span>}
                  {badge && <span className="badge" data-kind={row.status}>{badge}</span>}
                  {row.item.confidence !== undefined && (
                    <span className="badge soft" data-low={lowOf(row.item) ? '' : undefined}>
                      신뢰도 {Math.round(row.item.confidence * 100)}%{lowOf(row.item) ? (alwaysReview(row.item.kind) ? '(확인 필요)' : '(낮음)') : ''}
                    </span>
                  )}
                </div>
                {row.item.type === 'update' ? (
                  <p className="ai-values">
                    <span>지금 <Value value={row.status === 'gone' ? undefined : row.current} /></span>
                    <span aria-hidden="true">→</span>
                    <span>제안 <Value value={row.item.value} /></span>
                  </p>
                ) : row.recreate ? <p className="hint">이 제안으로 만들었다가 지운 것입니다. 고르면 다시 만듭니다.</p> : null}
                {row.userValue && row.status === 'ready' && <p className="hint">고르면 직접 정한 값을 이 제안으로 바꿉니다.</p>}
                {row.status === 'changed' && row.item.type === 'add' && (
                  <p className="hint">이 제안이 기대는 요소가 그사이 바뀌어 적용할 수 없습니다. 다시 인식해 주세요.</p>
                )}
                {row.status === 'changed' && row.item.type === 'update' && (
                  <p className="hint">제안을 만든 뒤 값이 바뀌었습니다. <button type="button" className="quiet" onClick={() => rebaseRow(row)}>지금 값으로 다시 보기</button></p>
                )}
                {row.status === 'gone' && <p className="hint">대상이 지워졌거나 딸린 요소가 없어 적용할 수 없습니다.</p>}
                {row.item.evidence && <Evidence evidence={row.item.evidence} images={images} />}
              </li>
            )
          })}
        </ul>
      )}
    </Modal>
  )
}

/**
 * 방금 보낸 묶음 count개(이름이 label)가 모두 확정되면 true, 하나라도 거절되면 false.
 * 응답을 받지 못했지만 서버가 처리한 묶음(settled)은 결과가 장면에 들어 있으므로 확정으로 본다.
 * 묶음 id를 받을 수 없어 이름과 순서로 찾는다. 같은 이름의 적용을 겹쳐 보내면 구별하지 못한다.
 */
function settledBatches(client: { on(listener: (event: CollabEvent) => void): () => void }, label: string, count: number): Promise<boolean> {
  return new Promise((resolve) => {
    let left = count
    const stop = client.on((event) => {
      const mine = (b: { label: string; kind: string }) => b.kind === 'edit' && b.label === label
      if (event.type === 'rejected' && mine(event.batch)) {
        stop()
        resolve(false)
        return
      }
      const settled = event.type === 'confirmed' ? [event.batch].filter(mine).length
        : event.type === 'settled' ? event.batches.filter(mine).length : 0
      left -= settled
      if (left <= 0) {
        stop()
        resolve(true)
      }
    })
  })
}

/** 편집 화면의 AI 창들. Editor.tsx는 이것만 잇는다. */
export function AiDialogs({ dialog, server, home, session, scene, levelId, images, readOnly, onDialog, onSignIn }: {
  dialog: AiDialog
  server: ServerSide | undefined
  home: AiHomeRef
  session: HomeSession
  scene: Scene
  levelId: string
  images: HomeImages
  readOnly: boolean
  onDialog(next: AiDialog | null): void
  onSignIn?: (() => void) | undefined
}) {
  if (dialog.type === 'ai') {
    return <AiJobsDialog server={server} home={home} scene={scene} levelId={levelId} readOnly={readOnly} onSignIn={onSignIn}
      onStart={(request) => onDialog({ type: 'ai-start', request })} onResult={(jobId) => onDialog({ type: 'ai-result', jobId })}
      onClose={() => onDialog(null)} />
  }
  if (!server) return null
  if (dialog.type === 'ai-start') {
    return <AiStartDialog server={server} request={dialog.request} images={images} onClose={() => onDialog({ type: 'ai' })}
      onStarted={(started, deferred) => {
        const next = afterStart(started, deferred, featureTitle(dialog.request.feature))
        if (next.notice) notify(next.notice)
        onDialog(next.open ? { type: 'ai-result', jobId: next.open } : { type: 'ai' })
      }} />
  }
  return <AiSuggestionsDialog server={server} home={home} jobId={dialog.jobId} session={session} images={images} readOnly={readOnly} onClose={() => onDialog(null)} />
}
