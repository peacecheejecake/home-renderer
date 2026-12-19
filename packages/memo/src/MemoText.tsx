import type { MouseEvent } from 'react'
import { splitLinks } from './text.ts'

/**
 * 메모 본문. 글은 텍스트로만 넣고, http·https 주소만 새 창으로 여는 연결로 만든다.
 * onOpenLink를 주면 링크를 누를 때 그것으로 연다(웹뷰 앱은 시스템 브라우저). 조합키를 누르거나 가운데 단추로 누르면 브라우저에 맡긴다.
 */
export function MemoText({ text, onOpenLink }: { text: string; onOpenLink?: ((url: string) => void) | undefined }) {
  const open = (href: string) => onOpenLink && ((event: MouseEvent) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onOpenLink(href)
  })
  return (
    <p data-part="memo-text" style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {splitLinks(text).map((piece, i) =>
        piece.type === 'link'
          ? <a key={i} href={piece.href} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" onClick={open(piece.href)}>{piece.text}</a>
          : piece.text)}
    </p>
  )
}
