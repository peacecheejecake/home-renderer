import { ConfigError } from '../config.ts'
import type { HealthTarget } from './deploy.ts'
import { ALERT_CODES, type Alert } from './status.ts'

/**
 * 바깥 알림: 죽은 사람 스위치(M3-17h). 주기 실행(timer, launchd)이 `ops.ts heartbeat`를 부르면, 서버가 살아 있고
 * 알림이 없을 때만 바깥 감시 서비스(예: Healthchecks)의 주소를 부른다. 정해진 시간 안에 신호가 오지 않으면 그 서비스가
 * 운영자에게 알린다. 그래서 서버나 기기가 통째로 죽어도(아무것도 보내지 못해도) 알림이 온다.
 *
 * 주소는 아는 사람 누구나 신호를 보낼 수 있는 비밀값이다. 주소와 응답 본문은 출력과 오류 문장에 넣지 않는다.
 */
export const HEARTBEAT_ENV = 'HOME_RENDERER_HEARTBEAT_URL'
/** 바깥 주소 한 번 부르기의 시간 제한. 주기 실행이 겹치거나 오래 걸리지 않게 한다. */
export const HEARTBEAT_TIMEOUT_MS = 10_000
/**
 * 서버가 답하지 않을 때 다시 물어보는 시간. 배포·되돌리기는 서버를 몇 초 멈추므로, 그때 마침 돈 확인이
 * 실패 신호를 보내지 않게 기다린다.
 */
export const HEARTBEAT_SERVER_WAIT_MS = 30_000

/** 환경 변수에서 감시 주소를 읽는다. 없으면 null. https만 받고, 틀려도 값은 오류에 넣지 않는다. */
export function loadHeartbeatUrl(env: Record<string, string | undefined>): URL | null {
  const raw = env[HEARTBEAT_ENV]
  if (raw === undefined || raw === '') return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new ConfigError(`${HEARTBEAT_ENV}는 https 주소여야 한다`)
  }
  if (url.protocol !== 'https:') throw new ConfigError(`${HEARTBEAT_ENV}는 https 주소여야 한다`)
  // fetch는 사용자 정보가 든 주소를 거절한다. 설정할 때 알게 미리 거절한다.
  if (url.username !== '' || url.password !== '') throw new ConfigError(`${HEARTBEAT_ENV}에 사용자 이름이나 암호를 넣지 않는다`)
  url.hash = ''
  return url
}

/** Healthchecks 방식의 실패 주소: `<주소>/fail`(질의 문자열은 그대로 둔다). */
export function failUrlOf(url: URL): URL {
  const fail = new URL(url)
  fail.pathname = `${fail.pathname.replace(/\/+$/, '')}/fail`
  return fail
}

/** 서버가 알린 상태. 이 기기 안에서 바로 부른 /api/health만 알림 코드를 준다(docs/operations.md 7장). */
export type ServerHealth =
  | { up: true; alerts: string[] }
  | { up: false; reason: 'unreachable' | 'no-detail' }

/**
 * 이 기기 안의 서버에 /api/health를 묻는다. 답하지 않으면 waitMs 동안 2초 간격으로 다시 묻는다.
 * 프록시를 거치지 않으므로 알림 코드까지 받는다. 받지 못하면(바깥에서 부른 것처럼 `{ok:true}`만 오면) 알림을 볼 수 없으므로 살아 있다고 치지 않는다.
 */
export async function readServerHealth(
  target: HealthTarget,
  options: { waitMs: number; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number },
): Promise<ServerHealth> {
  const doFetch = options.fetch ?? fetch
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = options.now ?? Date.now
  const host = target.host.includes(':') ? `[${target.host}]` : target.host
  const url = `http://${host}:${target.port}/api/health`
  const end = now() + options.waitMs
  let last: ServerHealth = { up: false, reason: 'unreachable' }
  for (;;) {
    try {
      const res = await doFetch(url, { signal: AbortSignal.timeout(2000), redirect: 'error' })
      if (res.ok) {
        const body = await res.json() as { ok?: unknown; alerts?: unknown }
        if (body.ok === true && Array.isArray(body.alerts)) {
          return { up: true, alerts: body.alerts.filter((a): a is string => typeof a === 'string') }
        }
        last = { up: false, reason: 'no-detail' }
      } else {
        await res.body?.cancel()
        last = { up: false, reason: 'unreachable' }
      }
    } catch {
      last = { up: false, reason: 'unreachable' }
    }
    if (now() >= end) return last
    await sleep(Math.min(2000, Math.max(0, end - now())))
  }
}

/** 신호를 보내지 못한 이유. 주소나 응답 본문, 오류 문장(주소의 일부가 들 수 있다)은 담지 않는다. */
export type PingFailure = 'timeout' | 'network' | `http-${number}`

export interface HeartbeatResult {
  /** 알릴 것. 서버 알림 코드와 이 명령이 본 것(SERVER_DOWN 등)을 합친 것. 비면 성공 신호를 보냈다. */
  problems: string[]
  /** 보낸 신호. success: 그 주소, fail: `<주소>/fail` */
  signal: 'success' | 'fail'
  /** 바깥 주소에 닿았는지 */
  delivered: boolean
  failure: PingFailure | null
}

/**
 * 서버 상태와 이 기기에서 본 알림을 합쳐, 문제가 없으면 성공 신호를, 있으면 실패 신호(`<주소>/fail`)를 보낸다.
 * 실패 신호를 보내는 이유: 감시 서비스가 유예 시간을 기다리지 않고 바로 알리고, 다음 성공 신호에 '풀렸다'를 알린다.
 * 실패 신호의 본문에는 알림 코드만 넣는다(자세한 문장에는 경로나 오류가 들 수 있어 바깥으로 보내지 않는다).
 */
export async function runHeartbeat(options: {
  url: URL
  server: ServerHealth
  /** 이 명령이 직접 본 알림(백업 상태 파일, 디스크). 서버의 확인 주기(10분)를 기다리지 않고 바로 본다. */
  localAlerts: readonly Alert[]
  timeoutMs?: number
  fetch?: typeof fetch
}): Promise<HeartbeatResult> {
  const problems = new Set<string>()
  if (!options.server.up) problems.add(options.server.reason === 'no-detail' ? 'SERVER_HEALTH_UNREADABLE' : 'SERVER_DOWN')
  else {
    // 서버는 10분마다 확인하므로 그 코드는 늦을 수 있다(풀린 백업 실패가 아직 남아 있는 등). 이 명령이 직접 볼 수 있는
    // 코드는 직접 본 것을 따르고, 서버에서는 이 명령이 모르는 코드만 더한다.
    for (const code of options.server.alerts) if (!LOCAL_CODES.has(code)) problems.add(code)
  }
  for (const alert of options.localAlerts) problems.add(alert.code)
  const list = [...problems].sort()
  const signal = list.length === 0 ? 'success' : 'fail'
  const target = signal === 'success' ? options.url : failUrlOf(options.url)
  const failure = await ping(target, signal === 'fail' ? `${list.join('\n')}\n` : null, options.timeoutMs ?? HEARTBEAT_TIMEOUT_MS, options.fetch ?? fetch)
  return { problems: list, signal, delivered: failure === null, failure }
}

const LOCAL_CODES: ReadonlySet<string> = new Set(ALERT_CODES)

async function ping(url: URL, body: string | null, timeoutMs: number, doFetch: typeof fetch): Promise<PingFailure | null> {
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    // 다른 주소로 넘기는 응답은 따르지 않는다(https가 아닌 곳으로 주소를 다시 보내지 않게).
    const res = await doFetch(url, {
      method: body === null ? 'GET' : 'POST', redirect: 'error', signal,
      ...(body === null ? {} : { body, headers: { 'content-type': 'text/plain; charset=utf-8' } }),
    })
    // 응답 본문은 읽지 않고 버린다(출력에 나오지 않게).
    await res.body?.cancel().catch(() => {})
    return res.status >= 200 && res.status < 300 ? null : `http-${res.status}`
  } catch {
    return signal.aborted ? 'timeout' : 'network'
  }
}
