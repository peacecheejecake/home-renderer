import { createHmac, randomBytes } from 'node:crypto'
import type { LinkPass, Principal } from '../access.ts'
import { safeEqual } from '../tokens.ts'
import type { ImageOwner } from './records.ts'

/**
 * 이미지 주소의 만료 서명(계획 2.11). 서명에는 이미지가 속한 곳, 해시, 받는 사람의 권한 id(grant), 만료 시각이 들어간다.
 * 서명이 맞아도 요청마다 권한 함수로 지금도 볼 수 있는지 다시 확인한다. 그래서 해시나 주소를 안다고 파일을 받을 수 없다.
 */
export interface UrlSigner {
  sign(owner: ImageOwner, hash: string, grant: string, expiresAt: number): string
  verify(owner: ImageOwner, hash: string, grant: string, expiresAt: number, signature: string): boolean
}

const ownerKey = (owner: ImageOwner) => (owner.kind === 'space' ? `space:${owner.spaceId}` : `library:${owner.userId}`)

/** key가 없으면 프로세스마다 새로 만든다. 서버를 다시 시작하면 이전 주소가 모두 무효가 되고 앱은 주소를 다시 받는다. */
export function createUrlSigner(key: Uint8Array = randomBytes(32)): UrlSigner {
  if (key.length < 32) throw new Error('이미지 서명 열쇠는 32바이트 이상이어야 한다')
  const mac = (owner: ImageOwner, hash: string, grant: string, expiresAt: number) =>
    createHmac('sha256', key).update(`${ownerKey(owner)}\n${hash}\n${grant}\n${expiresAt}`).digest('base64url')
  return {
    sign: mac,
    verify: (owner, hash, grant, expiresAt, signature) => safeEqual(mac(owner, hash, grant, expiresAt), signature),
  }
}

/** 읽기 링크가 받을 수 있는 이미지의 갈래(SH-6). photos는 공간 사진과 가구 사본의 대표 사진, underlay는 평면도 배경이다. */
export type LinkImageClass = 'photos' | 'underlay'

const LINK_IMAGE_CLASSES: readonly LinkImageClass[] = ['photos', 'underlay']

/**
 * 요청한 쪽의 권한 id. 서명한 사람과 요청한 사람이 같아야 한다. 주소가 새어도 다른 사람의 쿠키로는 열리지 않는다.
 * 근거가 구성원 역할이면 사람은 사용자 id, 에이전트 토큰(M3-16)은 토큰 id를 쓴다.
 * 근거가 읽기 링크(link)면 로그인했어도 링크 id와 이미지 갈래를 쓴다(M3-11). 그래서 구성원일 때 받은 주소는
 * 회수된 뒤 읽기 링크로 볼 때 열리지 않고, 링크 주소는 링크가 고른 갈래(photos, underlay)의 이미지에만 나온다.
 * 회수하거나 폐기하면 권한 함수가 거절한다.
 */
export function grantOf(principal: Principal, link: LinkPass | null, linkClass?: LinkImageClass): string | null {
  if (link) return linkClass !== undefined && link.options[linkClass] ? `l:${link.linkId}:${linkClass}` : null
  if (principal.kind === 'user') return principal.agent ? `t:${principal.agent.tokenId}` : `u:${principal.userId}`
  return null
}

/** 주소를 확인할 때 받아 줄 권한 id들. 링크면 링크가 고른 갈래마다 하나씩이고, 고른 것이 없으면 비어 있다. */
export function acceptedGrants(principal: Principal, link: LinkPass | null): string[] {
  if (link) return LINK_IMAGE_CLASSES.map((c) => grantOf(principal, link, c)).filter((g): g is string => g !== null)
  const grant = grantOf(principal, null)
  return grant === null ? [] : [grant]
}
