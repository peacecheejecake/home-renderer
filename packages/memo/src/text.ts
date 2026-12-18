/**
 * 메모 본문을 글과 주소로 나눈다. 화면은 글을 텍스트 노드로만 넣고 HTML로 해석하지 않는다.
 * 주소는 http와 https만 연결로 만든다. `javascript:`, `data:` 같은 주소는 글로 남는다.
 */
export type TextPiece = { type: 'text'; text: string } | { type: 'link'; text: string; href: string }

// 끝에 붙은 문장 부호와 닫는 괄호는 주소에서 뺀다. 문장 끝의 주소에 마침표가 붙는 일이 흔하다.
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'`]+/giu
const TRAILING = /[.,;:!?。、)\]}>'"]$/u
const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

/** 끝의 문장 부호를 하나씩 뺀다. 닫는 괄호는 주소 안의 괄호 짝이 맞으면 남긴다(위키백과 주소 등). */
function trimUrl(url: string): string {
  let end = url.length
  while (end > 0 && TRAILING.test(url[end - 1]!)) {
    const last = url[end - 1]!
    const open = PAIRS[last]
    if (open) {
      const body = url.slice(0, end)
      if (body.split(open).length - 1 >= body.split(last).length - 1) break
    }
    end--
  }
  return url.slice(0, end)
}

export function splitLinks(text: string): TextPiece[] {
  const pieces: TextPiece[] = []
  let last = 0
  const push = (piece: TextPiece) => {
    const before = pieces.at(-1)
    if (piece.type === 'text' && before?.type === 'text') before.text += piece.text
    else if (piece.text) pieces.push(piece)
  }
  for (const match of text.matchAll(URL_PATTERN)) {
    const raw = trimUrl(match[0])
    const start = match.index
    const href = safeHref(raw)
    push({ type: 'text', text: text.slice(last, start) })
    push(href ? { type: 'link', text: raw, href } : { type: 'text', text: raw })
    last = start + raw.length
  }
  push({ type: 'text', text: text.slice(last) })
  return pieces
}

/** http, https 주소이고 사용자·비밀번호가 없을 때만 연결 주소를 돌려준다. */
export function safeHref(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  // 'https://은행.com@나쁜곳' 같은 주소는 다른 곳으로 가는 것을 숨긴다.
  if (url.username || url.password) return null
  return url.href
}
