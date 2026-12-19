import type { AccountState } from '../server/account.ts'
import { isServerError } from '../server/api.ts'
import type { AiEstimate, AiJobView, AiUsage } from './api.ts'

/**
 * AI 단추를 쓸 수 있는지와 그 이유(M4-5 기준 1). 쓸 수 없어도 수동 입력과 에이전트 경로는 그대로다.
 * - checking: 로그인이나 사용량을 확인하는 중
 * - signedOut: 로그인하지 않았다
 * - offline: 서버에 닿지 않는다
 * - disabled: 서버에 AI 키가 없다
 * - forbidden: 운영자가 허용한 사람이 아니다
 * - budget: 이번 달 상한에 닿았다(내 몫이나 서버 전체)
 * - unsupported: 이 서버가 그 기능을 처리하지 않는다
 * - readOnly: 이 집을 지금 고칠 수 없다(읽기 권한, 과거 시점, 끊김)
 * - ok: 쓸 수 있다
 */
export type AiAvailability =
  | { state: 'checking' | 'signedOut' | 'offline' | 'disabled' | 'forbidden' | 'unsupported' | 'readOnly' }
  | { state: 'budget'; resetsAt: number | null }
  | { state: 'ok'; usage: AiUsage }

/** 사용량을 물은 결과. 묻지 않았으면 null */
export type UsageAnswer = { usage: AiUsage } | { error: unknown } | null

export function aiAvailability(account: AccountState, answer: UsageAnswer, feature: string | null, readOnly = false): AiAvailability {
  if (account.status === 'checking') return { state: 'checking' }
  if (account.status === 'offline') return { state: 'offline' }
  if (account.status === 'signedOut') return { state: 'signedOut' }
  if (!answer) return { state: 'checking' }
  if ('error' in answer) {
    // 로그인이 풀렸으면 로그인 안내, 그 밖에는 서버를 쓸 수 없는 것으로 본다.
    if (isServerError(answer.error) && answer.error.status === 401) return { state: 'signedOut' }
    return { state: 'offline' }
  }
  const { usage } = answer
  if (usage.status !== 'ok') return { state: usage.status }
  if (feature !== null && !usage.features?.includes(feature)) return { state: 'unsupported' }
  if (readOnly) return { state: 'readOnly' }
  if (exhausted(usage)) return { state: 'budget', resetsAt: usage.resetsAt ?? null }
  return { state: 'ok', usage }
}

/** 남은 금액이 없다. 최대 비용이 남은 금액보다 큰지는 비용을 본 뒤(estimateProblem)에 판정한다. */
const exhausted = (usage: AiUsage) => (usage.user?.remainingUsd ?? 1) <= 0 || (usage.server?.remainingUsd ?? 1) <= 0

export const resetText = (at: number | null | undefined) => at
  ? `${new Date(at).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric' })}에 다시 찹니다.`
  : '다음 달에 다시 찹니다.'

/** 쓸 수 없는 이유. ok와 checking에는 없다. */
export function availabilityText(availability: AiAvailability): string | null {
  switch (availability.state) {
    case 'ok': return null
    case 'checking': return '서버에 확인하는 중입니다…'
    case 'signedOut': return 'AI 분석은 로그인해야 쓸 수 있습니다.'
    case 'offline': return '서버에 닿지 않아 AI 분석을 쓸 수 없습니다.'
    case 'disabled': return '이 서버에는 AI 분석이 설정되어 있지 않습니다.'
    case 'forbidden': return 'AI 분석은 운영자가 허용한 사람만 쓸 수 있습니다.'
    case 'unsupported': return '이 서버는 이 AI 분석을 아직 처리하지 않습니다.'
    case 'readOnly': return '지금은 이 집을 고칠 수 없어 AI 제안을 받을 수 없습니다.'
    case 'budget': return `이번 달 AI 사용 한도에 닿았습니다. ${resetText(availability.resetsAt)}`
  }
}

export function usd(value: number): string {
  if (value === 0) return '$0'
  if (value < 0.01) return '$0.01 미만'
  return `$${value.toFixed(2)}`
}

/** 원화 참고 표시. 환율을 설정하지 않았으면 없다. 10원 단위로 올린다. */
export function krw(value: number, krwPerUsd: number | null | undefined): string | null {
  if (!krwPerUsd || value <= 0) return null
  return `약 ${(Math.ceil((value * krwPerUsd) / 10) * 10).toLocaleString('ko-KR')}원`
}

const withKrw = (value: number, rate: number | null | undefined) => {
  const won = krw(value, rate)
  return won ? `${usd(value)}(${won})` : usd(value)
}

/** 호출 전에 보일 비용 문장들(M4-5 기준 2) */
export function costLines(estimate: AiEstimate): { cost: string; remaining: string | null } {
  const rate = estimate.usage.krwPerUsd
  const cost = estimate.reuse
    ? '같은 입력의 이전 결과를 다시 씁니다. 비용 없음'
    : `최대 ${withKrw(estimate.maxUsd, rate)}${estimate.typicalUsd !== null ? `, 보통 ${withKrw(estimate.typicalUsd, rate)}` : ''}`
  const { user, server } = estimate.usage
  const remaining = user && server
    ? `이번 달 남은 금액: 내 몫 ${usd(user.remainingUsd)} / ${usd(user.limitUsd)}, 서버 전체 ${usd(server.remainingUsd)}`
    : null
  return { cost, remaining }
}

/**
 * 이미지마다 작업 하나인 기능(사진 색)의 비용을 하나로 합친다. 최대·보통 비용은 더하고, 모두 재사용일 때만 재사용이다.
 * 남은 금액은 마지막에 물은 것을 쓴다. 비면 null.
 */
export function combineEstimates(list: readonly AiEstimate[]): AiEstimate | null {
  const last = list.at(-1)
  if (!last) return null
  const typical = list.every((e) => e.typicalUsd !== null) ? list.reduce((sum, e) => sum + e.typicalUsd!, 0) : null
  return {
    feature: last.feature, model: last.model, reuse: list.every((e) => e.reuse),
    maxUsd: list.reduce((sum, e) => sum + e.maxUsd, 0), typicalUsd: typical, usage: last.usage,
  }
}

/** 최대 비용이 남은 금액보다 크면 시작할 수 없다. 서버도 같은 판정으로 AI_BUDGET을 돌려준다. */
export function estimateProblem(estimate: AiEstimate): string | null {
  if (estimate.reuse) return null
  const left = Math.min(estimate.usage.user?.remainingUsd ?? Infinity, estimate.usage.server?.remainingUsd ?? Infinity)
  if (estimate.maxUsd <= left) return null
  return `최대 비용이 이번 달 남은 금액보다 커서 시작할 수 없습니다. ${resetText(estimate.usage.resetsAt)}`
}

/** 서버의 AI 오류 코드를 사람이 읽을 문장으로 */
export function aiErrorText(error: unknown): string | null {
  if (!isServerError(error)) return null
  switch (error.code) {
    case 'AI_DISABLED': return '이 서버에는 AI 분석이 설정되어 있지 않습니다.'
    case 'AI_FORBIDDEN': return 'AI 분석은 운영자가 허용한 사람만 쓸 수 있습니다.'
    case 'AI_BUDGET': return `이번 달 AI 사용 한도에 닿았습니다. 남은 금액 ${usd(Number(error.data.remainingUsd ?? 0))}. ${resetText(error.data.resetsAt as number | undefined)}`
    case 'AI_CONFIG': return '서버의 AI 설정이 잘못되었습니다. 운영자에게 알려 주세요.'
    case 'BUSY': return '기다리는 AI 작업이 많습니다. 앞의 작업이 끝난 뒤 다시 시도해 주세요.'
    case 'UNKNOWN_FEATURE': return '이 서버는 이 AI 분석을 아직 처리하지 않습니다.'
    case 'IMAGE_COUNT': return `보낼 이미지는 ${String(error.data.min)}~${String(error.data.max)}장이어야 합니다.`
    case 'IMAGE_NOT_FOUND': case 'INPUT_NOT_FOUND': return '보낼 이미지를 서버에서 찾지 못했습니다. 다시 시도해 주세요.'
    case 'INPUT_USED': return '이미 보낸 이미지입니다. 다시 시도해 주세요.'
    case 'METADATA': return '사진에 위치 등 메타데이터가 남아 있어 보내지 않았습니다.'
    case 'DISK_FULL': return '서버의 저장 공간이 부족합니다. 운영자에게 알려 주세요.'
    case 'RATE': return '짧은 시간에 너무 많이 올렸습니다. 잠시 뒤 다시 시도해 주세요.'
    default: return null
  }
}

/**
 * 작업을 만든 뒤의 알림과 열 창. 모두 이전 결과(끝난 작업)이고 기다리는 것이 없으면 제안을 바로 연다.
 * 모두 서버 대기열을 기다리면(started가 빔) 기다린다는 알림은 이미 보였으므로 작업 목록으로만 간다.
 */
export function afterStart(started: readonly Pick<AiJobView, 'id' | 'state'>[], deferred: number, title: string): { notice: string | null; open: string | null } {
  const last = started.at(-1)
  if (!last) return { notice: null, open: null }
  if (deferred === 0 && started.every((job) => job.state === 'done')) return { notice: '이전 결과를 비용 없이 받았습니다.', open: last.id }
  return { notice: `${title}을(를) 시작했습니다. 끝나면 알려 드립니다.`, open: null }
}
