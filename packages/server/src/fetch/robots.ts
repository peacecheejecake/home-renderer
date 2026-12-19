/**
 * robots.txt 해석(RFC 9309). 상품 주소 가져오기는 사용자가 누를 때 한 페이지만 받지만, robots.txt가 막으면 가져오지 않는다
 * (사용자 결정, 계획 6장 7번). 우리 이름(home-renderer)의 묶음이 있으면 그것을, 없으면 '*' 묶음을 따른다.
 * 규칙은 가장 길게 맞는 것이 이기고, 길이가 같으면 Allow가 이긴다. '*'와 끝의 '$'를 받는다.
 */

interface Rule {
  allow: boolean
  pattern: string
}

export interface Robots {
  /** 경로(쿼리 포함)를 가져와도 되는지 */
  allows(pathAndQuery: string): boolean
}

export const ALLOW_ALL: Robots = { allows: () => true }
export const DISALLOW_ALL: Robots = { allows: () => false }

/**
 * 비교할 모양으로 맞춘다(RFC 9309 2.2.2). ASCII가 아닌 글자는 UTF-8 퍼센트 인코딩으로 바꾸고(규칙에 '/상품'처럼 적은 사이트가 있다),
 * 퍼센트 인코딩의 16진수는 대문자로 맞춘다. URL.pathname은 이미 인코딩되어 있어 경로와 규칙이 같은 모양이 된다.
 */
function normalize(path: string): string {
  let out = ''
  for (const ch of path) {
    if (ch.codePointAt(0)! <= 0x7f) out += ch
    else {
      try {
        out += encodeURIComponent(ch)
      } catch {
        // 짝 없는 써러게이트는 대체 문자로 본다.
        out += '%EF%BF%BD'
      }
    }
  }
  return out.replace(/%[0-9a-f]{2}/gi, (m) => m.toUpperCase())
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$')
  const body = anchored ? pattern.slice(0, -1) : pattern
  const parts = body.split('*')
  // '*'를 하나씩 앞에서부터 맞춘다(정규식을 만들지 않아 긴 규칙에도 시간이 일정하다).
  let index = 0
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    if (i === 0) {
      if (!path.startsWith(part)) return false
      index = part.length
      continue
    }
    if (i === parts.length - 1 && anchored) {
      return path.length - part.length >= index && path.endsWith(part)
    }
    const found = path.indexOf(part, index)
    if (found < 0) return false
    index = found + part.length
  }
  return anchored ? index === path.length : true
}

/** 묶음에 맞는 user-agent 값인지. 우리 이름과 대소문자 없이 같으면 맞다. */
const isOurs = (agent: string, name: string) => agent.toLowerCase() === name.toLowerCase()

export function parseRobots(text: string, name: string): Robots {
  const groups: { agents: string[]; rules: Rule[] }[] = []
  let current: { agents: string[]; rules: Rule[] } | null = null
  let lastWasAgent = false
  for (const rawLine of text.split(/\r\n|\r|\n/).slice(0, 20_000)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const key = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] }
        groups.push(current)
      }
      current.agents.push(value)
      lastWasAgent = true
    } else if (key === 'allow' || key === 'disallow') {
      lastWasAgent = false
      if (!current) continue
      // 빈 Disallow는 아무것도 막지 않는다.
      if (value === '') continue
      current.rules.push({ allow: key === 'allow', pattern: normalize(value) })
    } else {
      lastWasAgent = false
    }
  }
  // 같은 이름의 묶음이 여럿이면 합친다(RFC 9309 2.2.1).
  const ours = groups.filter((g) => g.agents.some((a) => isOurs(a, name)))
  const chosen = ours.length > 0 ? ours : groups.filter((g) => g.agents.includes('*'))
  const rules = chosen.flatMap((g) => g.rules)
  return {
    allows(pathAndQuery) {
      const path = normalize(pathAndQuery || '/')
      // robots.txt 자체는 언제나 받을 수 있다.
      if (path === '/robots.txt') return true
      let best: Rule | null = null
      for (const rule of rules) {
        if (!matches(rule.pattern, path)) continue
        if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule
      }
      return best ? best.allow : true
    },
  }
}
