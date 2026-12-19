import { isIPv4, isIPv6 } from 'node:net'

/**
 * 바깥으로 가져와도 되는 주소인지(계획 M4 2.9 SSRF 방어). 집 컴퓨터 서버라면 공유기와 내부망이 바로 옆에 있다.
 * 허용 목록 방식이다: IPv4는 특수 용도 대역을 뺀 나머지, IPv6는 전역 유니캐스트(2000::/3)에서 특수 대역을 뺀 나머지만 받는다.
 * 그래서 IPv4 사상(::ffff:0:0/96), IPv4 호환(::/96), NAT64(64:ff9b::/96), ULA, 링크 로컬, 멀티캐스트는 따로 적지 않아도 거절된다.
 * IPv4를 품는 6to4(2002::/16)와 Teredo(2001::/32)도 안의 IPv4가 무엇이든 거절한다.
 */

/** IANA IPv4 특수 용도 대역과 멀티캐스트·예약 대역 */
const IPV4_BLOCKED: readonly [string, number][] = [
  ['0.0.0.0', 8], // 이 망
  ['10.0.0.0', 8], // 사설
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // 루프백
  ['169.254.0.0', 16], // 링크 로컬(클라우드 메타데이터 169.254.169.254 포함)
  ['172.16.0.0', 12], // 사설
  ['192.0.0.0', 24], // IETF 프로토콜 할당
  ['192.0.2.0', 24], // 문서용
  ['192.88.99.0', 24], // 6to4 중계
  ['192.168.0.0', 16], // 사설
  ['198.18.0.0', 15], // 성능 시험
  ['198.51.100.0', 24], // 문서용
  ['203.0.113.0', 24], // 문서용
  ['224.0.0.0', 4], // 멀티캐스트
  ['240.0.0.0', 4], // 예약, 브로드캐스트
]

/** 2000::/3 안의 특수 대역 */
const IPV6_BLOCKED: readonly [string, number][] = [
  ['2001::', 23], // IETF 프로토콜 할당(Teredo, 시험, ORCHID 등)
  ['2001:db8::', 32], // 문서용
  ['2002::', 16], // 6to4(안에 아무 IPv4나 담을 수 있다)
  ['3fff::', 20], // 문서용
]

function ipv4Bytes(address: string): number[] {
  return address.split('.').map(Number)
}

/** IPv6 글을 16바이트로. 끝에 IPv4 표기가 붙은 형식(::ffff:1.2.3.4)도 받는다. */
function ipv6Bytes(address: string): number[] {
  let text = address.toLowerCase()
  const zone = text.indexOf('%')
  if (zone >= 0) text = text.slice(0, zone)
  let tail: number[] = []
  const lastColon = text.lastIndexOf(':')
  if (text.slice(lastColon + 1).includes('.')) {
    tail = ipv4Bytes(text.slice(lastColon + 1))
    text = `${text.slice(0, lastColon + 1)}0:0`
  }
  const [head, rest] = text.includes('::') ? text.split('::') as [string, string] : [text, null]
  const left = head ? head.split(':') : []
  const right = rest === null ? [] : rest ? rest.split(':') : []
  const missing = 8 - left.length - right.length
  const groups = [...left, ...(rest === null ? [] : new Array<string>(missing).fill('0')), ...right]
  const bytes = groups.flatMap((g) => {
    const n = parseInt(g || '0', 16)
    return [n >> 8, n & 255]
  })
  if (tail.length === 4) bytes.splice(12, 4, ...tail)
  return bytes
}

function inPrefix(bytes: readonly number[], prefix: readonly number[], length: number): boolean {
  for (let bit = 0; bit < length; bit++) {
    const i = bit >> 3
    const mask = 0x80 >> (bit & 7)
    if ((bytes[i]! & mask) !== (prefix[i]! & mask)) return false
  }
  return true
}

const V4 = IPV4_BLOCKED.map(([a, l]) => [ipv4Bytes(a), l] as const)
const V6 = IPV6_BLOCKED.map(([a, l]) => [ipv6Bytes(a), l] as const)
const GLOBAL_UNICAST = ipv6Bytes('2000::')

/** 바깥으로 연결해도 되는 IP 주소인지. IP 주소 글이 아니면 false다. */
export function isPublicAddress(address: string): boolean {
  if (isIPv4(address)) {
    const bytes = ipv4Bytes(address)
    return !V4.some(([prefix, length]) => inPrefix(bytes, prefix, length))
  }
  if (isIPv6(address)) {
    const bytes = ipv6Bytes(address)
    if (bytes.length !== 16 || !inPrefix(bytes, GLOBAL_UNICAST, 3)) return false
    return !V6.some(([prefix, length]) => inPrefix(bytes, prefix, length))
  }
  return false
}

/**
 * 이름만으로 내부임이 분명한 호스트(이름 풀기 전에 거절). 주소 검사가 본 방어이고 이것은 덧붙인 것이다.
 * 점이 없는 이름(공유기, 사내 이름)과 내부용 최상위 이름을 거절한다.
 */
export function isInternalHostname(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, '')
  if (!name.includes('.')) return true
  return /(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|home\.arpa|localdomain|onion)$/.test(name)
}

/** URL.hostname의 IPv6 대괄호를 벗긴다. IP 주소가 아니면 null */
export function literalAddress(hostname: string): string | null {
  const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
  return isIPv4(bare) || isIPv6(bare) ? bare : null
}
