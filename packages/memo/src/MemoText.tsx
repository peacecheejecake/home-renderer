import { splitLinks } from './text.ts'

/** 메모 본문. 글은 텍스트로만 넣고, http·https 주소만 새 창으로 여는 연결로 만든다. */
export function MemoText({ text }: { text: string }) {
  return (
    <p data-part="memo-text" style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {splitLinks(text).map((piece, i) =>
        piece.type === 'link'
          ? <a key={i} href={piece.href} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer">{piece.text}</a>
          : piece.text)}
    </p>
  )
}
