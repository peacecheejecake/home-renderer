import { createHash, randomUUID } from 'node:crypto'

const NAMELESS = '이름 없는 에이전트'
/** runTool이 이름을 60자로 자르므로 그 안에 들어야 뒤에 붙인 구분 값이 남는다. */
const MAX_NAME = 60

/**
 * 에이전트가 스스로 밝힌 이름. 앱의 화면과 실행 취소 목록에 보이므로 줄 바꿈과 보이지 않는 글자를 빼고 줄인다.
 * 손본 이름에는 원래 이름에서 만든 값을 붙인다. 요청 id는 이름마다 따로 기억하므로, 다른 이름이 같아지면 안 된다.
 */
export function agentName(value: unknown): string {
  if (typeof value !== 'string' || value === '') return NAMELESS
  const clean = value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim()
  if (clean === value && clean.length <= MAX_NAME) return clean
  const mark = createHash('sha256').update(value).digest('hex').slice(0, 8)
  return `${clean.slice(0, MAX_NAME - 10).replace(/[\uD800-\uDBFF]$/, '').trim() || NAMELESS} #${mark}`
}

/**
 * 2025년판 MCP는 처음(initialize)에만 이름을 밝힌다. 그 이름을 세션 id에 담아 돌려받는다.
 * 세션을 기억하지 않으므로 메모리가 늘지 않고, 프로그램을 다시 켜도 에이전트가 끊기지 않는다.
 * 접속 권한은 토큰이 정한다. 세션 id를 꾸며 내도 이름을 달리 밝히는 것과 같다.
 */
export const sessionOf = (name: string) => `${randomUUID()}.${Buffer.from(name).toString('base64url')}`

export function nameOfSession(session: string): string | null {
  const encoded = /^[0-9a-f-]{36}\.([\w-]{1,400})$/.exec(session)?.[1]
  return encoded === undefined ? null : agentName(Buffer.from(encoded, 'base64url').toString())
}
