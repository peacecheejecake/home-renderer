import {
  parsePageResult, type LibrarySuggestionDraft, type PageResponse, type ProductImportFailure, type ProductImportResult,
} from '@home-renderer/furniture'
import { isServerError, OfflineError, type ServerApi } from '../server/api.ts'
import { serverMessage } from '../server/server-library.ts'
import { UserError } from '../errors.ts'
import type { AccountState } from '../server/account.ts'
import type { AiFeatureView } from './features.ts'

/**
 * 가구 등록 양식의 '링크로 채우기'(M4-12b, FN-7)의 앱 쪽 계산. 화면은 ui/ProductLinkAi.tsx다.
 *
 * 1. 서버가 상품 주소 한 페이지를 가져와(POST /api/library/import, M4-12a) JSON-LD·Open Graph로 양식 제안 초안과 사진을 준다.
 *    이 단계는 Claude를 부르지 않고 AI 허용 목록과도 관계없다. 로그인한 서버에서 운영자가 켠 경우에만 된다.
 * 2. 메타데이터가 없으면 서버가 페이지 글을 함께 준다. 사용자가 그 글을 보고 동의한 뒤에만 AI 작업 PAGE로 Claude에 보낸다.
 * 3. 받은 사진은 서버의 내 라이브러리 이미지다. 서버 집은 그대로 쓰고, 이 기기의 집은 이 기기로 받아 이 기기의 라이브러리에 넣는다.
 */

export const PAGE_FEATURE = 'PAGE'

/** 결과는 가구 등록 양식에서만 본다. 글은 이 브라우저 기록에 남기지 않으므로 작업 목록에서 다시 시도할 수 없다 */
export const pageFeature: AiFeatureView = {
  name: PAGE_FEATURE,
  title: '상품 페이지 글 정리',
  sends: '상품 페이지 글',
  elsewhere: '결과는 가구 등록 양식의 ‘링크로 채우기’에서 봅니다.',
  toSuggestions() {
    throw new Error('상품 페이지 글 정리 결과는 가구 등록 양식에서 봅니다. 양식에서 다시 가져와 주세요.')
  },
}

/**
 * 링크로 채우기를 쓸 수 있는지.
 * - noServer: 이 앱이 서버에 이어져 있지 않다(이 기기에서만 쓰는 중)
 * - checking, offline, signedOut: 로그인 상태
 * - disabled: 서버 운영자가 켜지 않았다(기본 꺼짐)
 */
export type LinkAvailability = { state: 'noServer' | 'checking' | 'offline' | 'signedOut' | 'disabled' | 'ok' }

export function linkAvailability(hasServer: boolean, account: AccountState, enabled: boolean | null | 'error'): LinkAvailability {
  if (!hasServer) return { state: 'noServer' }
  if (account.status === 'checking') return { state: 'checking' }
  if (account.status === 'offline') return { state: 'offline' }
  if (account.status === 'signedOut') return { state: 'signedOut' }
  if (enabled === null) return { state: 'checking' }
  if (enabled === 'error') return { state: 'offline' }
  return { state: enabled ? 'ok' : 'disabled' }
}

export function linkAvailabilityText(availability: LinkAvailability): string | null {
  switch (availability.state) {
    case 'ok': return null
    case 'checking': return '서버에 확인하는 중입니다…'
    case 'noServer': return '링크로 채우기는 서버가 페이지를 가져와야 해서, 서버에 이어지지 않은 이 기기에서는 쓸 수 없습니다.'
    case 'offline': return '서버에 닿지 않아 링크로 채우기를 쓸 수 없습니다.'
    case 'signedOut': return '링크로 채우기는 로그인해야 쓸 수 있습니다.'
    case 'disabled': return '이 서버는 링크로 가져오기를 켜지 않았습니다. 운영자가 켤 수 있습니다.'
  }
}

/** 붙여 넣은 주소를 정리한다. 주소 앞뒤 글(예: '상품명 https://…')은 버리고, 앞에 http(s)가 없으면 https로 본다. 쓸 수 없으면 null */
export function linkUrl(input: string): string | null {
  const text = input.trim()
  if (text === '') return null
  const found = /https?:\/\/\S+/i.exec(text)?.[0] ?? (/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text.split(/\s/)[0]}`)
  try {
    const url = new URL(found)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (!url.hostname.includes('.')) return null
    return url.href.length <= 2000 ? url.href : null
  } catch {
    return null
  }
}

/** 남은 시간 글. 1분보다 짧으면 초, 아니면 분(올림) */
export function waitText(ms: unknown): string {
  const value = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 60_000
  return value < 60_000 ? `${Math.max(1, Math.ceil(value / 1000))}초` : `${Math.ceil(value / 60_000)}분`
}

const FAILURES: Record<ProductImportFailure, string> = {
  ROBOTS: '이 쇼핑몰은 프로그램이 페이지를 가져가는 것을 허용하지 않습니다(robots.txt). 따르기 위해 가져오지 않았습니다.',
  BLOCKED: '쇼핑몰이 자동 요청을 막았습니다. 막힌 것을 피해 가져오지는 않습니다.',
  NOT_FOUND: '페이지를 찾을 수 없습니다. 주소를 확인해 주세요.',
  NOT_HTML: '웹 페이지가 아닌 주소입니다. 상품 페이지 주소를 넣어 주세요.',
  TOO_LARGE: '페이지가 너무 커서 가져오지 않았습니다.',
  TIMEOUT: '쇼핑몰이 제시간에 답하지 않았습니다.',
  UNREACHABLE: '이 주소에 닿을 수 없습니다. 주소를 확인해 주세요.',
  REDIRECT: '허용하지 않는 곳으로 넘겨주거나 넘겨주기가 너무 많아 가져오지 않았습니다.',
  FAILED: '쇼핑몰이 오류로 답했습니다.',
  RATE: '이 쇼핑몰에 요청이 몰려 잠시 쉬어야 합니다. 1분쯤 뒤 다시 해 주세요.',
}

/** 가져올 수 없음(ok:false)의 안내. screenshot이면 스크린샷 경로를 함께 권한다 */
export function failureText(result: Extract<ProductImportResult, { ok: false }>): { text: string; screenshot: boolean; retry: boolean } {
  return { text: FAILURES[result.reason] ?? FAILURES.FAILED, screenshot: result.hint === 'SCREENSHOT', retry: result.hint === 'RETRY' }
}

const URL_REASONS: Record<string, string> = {
  SCHEME: 'http:// 또는 https:// 주소만 가져올 수 있습니다.',
  PORT: '포트 번호가 붙은 주소는 가져올 수 없습니다.',
  USERINFO: '아이디나 비밀번호가 든 주소는 가져오지 않습니다.',
  ADDRESS: '내부망이나 이 컴퓨터를 가리키는 주소는 가져올 수 없습니다.',
}

/** 가져오기 요청의 오류(꺼짐, 주소, 제한)를 화면 문장으로 */
export function importErrorText(error: unknown): string {
  if (isServerError(error)) {
    switch (error.code) {
      case 'IMPORT_DISABLED': return '이 서버는 링크로 가져오기를 켜지 않았습니다. 운영자가 켤 수 있습니다.'
      case 'INVALID_URL': return URL_REASONS[String(error.data.reason)] ?? '주소 형식이 맞지 않습니다.'
      case 'INVALID': return '주소 형식이 맞지 않습니다.'
      case 'RATE': return error.data.scope === 'domain'
        ? `이 쇼핑몰에 요청이 몰려 잠시 쉬어야 합니다. ${waitText(error.data.retryAfterMs)} 뒤 다시 해 주세요.`
        : `한 시간에 가져올 수 있는 횟수를 모두 썼습니다. ${waitText(error.data.retryAfterMs)} 뒤 다시 할 수 있습니다.`
      case 'BUSY': return '이미 가져오는 중이거나 서버가 바쁩니다. 앞의 가져오기가 끝난 뒤 다시 해 주세요.'
    }
  }
  if (error instanceof OfflineError) return '서버에 닿지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.'
  return serverMessage(error)
}

/** 같은 필드면 뒤의 초안(글 정리 결과)이 앞의 것(메타데이터)을 대신한다 */
export function mergeDrafts(base: readonly LibrarySuggestionDraft[], extra: readonly LibrarySuggestionDraft[]): LibrarySuggestionDraft[] {
  const fields = new Set(extra.map((d) => d.field))
  return [...base.filter((d) => !fields.has(d.field)), ...extra]
}

/** 끝난 PAGE 작업의 결과. 형식이 맞지 않으면 화면에 보일 문장으로 던진다 */
export function readPage(result: unknown): PageResponse {
  const parsed = parsePageResult(result)
  if (!parsed.ok) throw new Error('글 정리 결과의 형식이 맞지 않습니다. 앱을 새로 고치거나 다시 정리해 주세요.')
  return parsed.value
}

/** 서버의 내 라이브러리 사진을 받아 온다(이 기기의 집에 넣을 때). 없으면 던진다 */
export async function fetchLibraryImage(api: ServerApi, imageId: string): Promise<Blob> {
  const entry = (await api.imageUrls(null, [imageId]))[imageId]
  if (entry?.status !== 'ok') throw new UserError('가져온 사진을 서버에서 찾지 못했습니다.')
  const res = await api.fetch(api.baseUrl + entry.url, { credentials: 'same-origin' })
  if (!res.ok) throw new UserError('가져온 사진을 받지 못했습니다.')
  return await res.blob()
}
