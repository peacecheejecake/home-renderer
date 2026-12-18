import type { Action, LinkKind } from './roles.ts'

/**
 * 읽기 링크에 함께 보낼 것(SH-6). 기본값은 모두 뺀다.
 * 쓰기 링크로 들어온 사람은 구성원이라 늘 모두 본다. 그래서 이 선택은 읽기 링크에만 있다.
 */
export interface ShareOptions {
  /** 방에 붙인 공간 사진과 가구 사본의 대표 사진 */
  photos: boolean
  /** 평면도 배경 이미지 */
  underlay: boolean
  /** 메모와 메모의 이미지 */
  memos: boolean
}

export const DEFAULT_SHARE_OPTIONS: Readonly<ShareOptions> = Object.freeze({ photos: false, underlay: false, memos: false })

/**
 * 읽기 링크로 할 수 있는 동작. 링크로 얻은 권한은 역할 표(REQUIRED_ROLE)가 아니라 이 목록과 linkAllows로만 판정한다.
 * 새 동작은 기본으로 막힌다. 링크에 열어 줄 동작만 여기에 더한다.
 */
export const READ_LINK_ACTIONS: readonly Action[] = ['view', 'viewHistory']

/** 읽기 링크가 이 동작을 할 수 있는지. 메모 읽기는 링크를 만들 때 메모를 넣기로 고른 경우에만이다. */
export function linkAllows(options: ShareOptions, action: Action): boolean {
  if (action === 'viewMemos') return options.memos === true
  return READ_LINK_ACTIONS.includes(action)
}

export const LINK_LIMITS = {
  /** 링크 이름(소유자가 알아보는 용도)의 최대 글자 수 */
  label: 100,
  /** 공간마다 살아 있는(폐기하지 않았고 만료되지 않은) 링크 수 */
  activePerSpace: 50,
  /** 만료일은 만드는 시각부터 이 기간 안이어야 한다(ms). 없으면(null) 만료되지 않는다 */
  maxLifetimeMs: 366 * 24 * 60 * 60 * 1000,
} as const

/** 링크 토큰의 형식. 256비트 난수의 base64url이다(서버의 newToken). */
export const LINK_TOKEN = /^[A-Za-z0-9_-]{43}$/

/** 공유 주소에서 토큰을 담는 조각(#) 이름 */
export const SHARE_FRAGMENT = 'share'

/**
 * 받은 사람에게 보낼 공유 주소. 토큰은 주소의 조각(#)에 둔다.
 * 조각은 브라우저가 서버로 보내지 않고 Referer에도 넣지 않아, 서버 기록과 다른 사이트로 새지 않는다.
 * 메신저의 미리보기가 이 주소를 열어도 앱 화면만 받으므로 상태가 바뀌지 않고 집 내용이 나오지 않는다.
 * 앱은 조각에서 토큰을 꺼내 서버에 POST로 넘긴 뒤 주소에서 지운다(readShareFragment, history.replaceState).
 */
export function shareUrl(appOrigin: string, token: string): string {
  if (!LINK_TOKEN.test(token)) throw new Error('링크 토큰 형식이 아니다')
  return `${appOrigin}/#${SHARE_FRAGMENT}=${token}`
}

/** location.hash에서 공유 토큰을 꺼낸다. 없거나 형식이 다르면 null */
export function readShareFragment(hash: string): string | null {
  const body = hash.startsWith('#') ? hash.slice(1) : hash
  // 토큰은 base64url이라 디코딩할 것이 없다. 다른 조각 값과 &로 이어져 있어도 찾는다.
  for (const part of body.split('&')) {
    const at = part.indexOf('=')
    if (at < 0 || part.slice(0, at) !== SHARE_FRAGMENT) continue
    const value = part.slice(at + 1)
    if (LINK_TOKEN.test(value)) return value
  }
  return null
}

/** 링크의 지금 상태 */
export type LinkStatus = 'active' | 'expired' | 'revoked'

export function linkStatus(link: { revokedAt: number | null; expiresAt: number | null }, now: number): LinkStatus {
  if (link.revokedAt !== null) return 'revoked'
  if (link.expiresAt !== null && link.expiresAt <= now) return 'expired'
  return 'active'
}

/** 공유 화면(M3-15)이 소유자에게 보여 줄 안내 */
export const SHARE_NOTICES = {
  /** 링크를 폐기하거나 사람을 내보낼 때(M3-11 기준 4) */
  revoke: '이미 상대 화면에 받은 내용과 저장한 파일은 지울 수 없습니다. 다음 요청부터 막힙니다.',
  /** 쓰기 링크를 폐기할 때 함께 내보내기를 고르는 자리(M3-11 기준 6) */
  removeJoined: '이 링크로 들어온 사람도 함께 내보냅니다. 편집 연결과 에이전트 토큰도 이 공간에서 끊깁니다.',
} as const

export type { LinkKind }
