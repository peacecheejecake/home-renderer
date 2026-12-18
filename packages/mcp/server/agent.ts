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
 * binding(서버 MCP의 토큰 id)을 주면 세션 id 끝에 그 값과 묶은 표시를 붙인다. 다른 토큰으로 같은 세션 id를 보내면
 * 표시가 맞지 않아 없는 세션으로 본다. 토큰 id는 비밀이 아니어도 된다: 자기 토큰의 세션은 원래 만들 수 있고,
 * 막으려는 것은 남의 세션 id를 다른 토큰에 섞어 쓰는 것이다.
 */
export const sessionOf = (name: string, binding?: string) => {
  const base = `${randomUUID()}.${Buffer.from(name).toString('base64url')}`
  return binding === undefined ? base : `${base}.${tagOf(base, binding)}`
}

const tagOf = (base: string, binding: string) => createHash('sha256').update(`${base}\n${binding}`).digest('base64url').slice(0, 22)

export function nameOfSession(session: string, binding?: string): string | null {
  const match = /^([0-9a-f-]{36}\.([\w-]{1,400}))(?:\.([\w-]{22}))?$/.exec(session)
  if (!match) return null
  const [, base, encoded, tag] = match
  if (binding === undefined ? tag !== undefined : tag !== tagOf(base!, binding)) return null
  return agentName(Buffer.from(encoded!, 'base64url').toString())
}
