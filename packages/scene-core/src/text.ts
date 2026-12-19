/**
 * 바깥에서 온 글(AI가 읽은 평면도 글자, 상품 페이지·스크린샷 글)을 화면에 보일 한 줄로 정리한다(M4-13 보안 공격 조치).
 * 평면도(floorplan)와 가구(furniture)가 함께 쓰므로, 기능 모듈끼리 직접 참조하지 않도록 둘이 함께 의존하는 여기에 둔다.
 *
 * 이름이 다르게 보이거나, 글이 뒤집혀 보이거나, 보이지 않는 글자에 내용을 숨기는 것을 막는다.
 * - 제어 문자와 줄·문단 구분 문자는 공백으로 바꾼다(글자 사이를 가르던 자리라서).
 * - 서식 문자(방향 문자 포함)와 기본 무시 문자(폭 없는 문자, 한글 채움 문자, 변이 선택자, 태그 문자 등),
 *   짝 없는 써러게이트, 비문자는 지운다.
 * - 다만 이모지 사이의 ZWJ와 이모지 바로 뒤의 VS16(U+FE0F) 하나는 남긴다. 이것을 지우면 가족·무지개 깃발·키캡 같은 이모지가 갈라진다.
 *   이모지 뒤에 변이 선택자를 줄줄이 붙여 내용을 숨기는 수법은 두 번째부터 지워져 막힌다.
 * - 결합 문자(발음 부호 등)는 정상 글자의 일부라 남긴다.
 */

// eslint-disable-next-line no-control-regex
const CONTROL = /[\p{Cc}\u2028\u2029]/gu

const INVISIBLE = /^[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Cs}\p{Noncharacter_Code_Point}]$/u

// 피부색 수식 문자 뒤의 ZWJ도 남겨야 직업 이모지(예: 👩🏽‍💻)가 갈라지지 않는다.
const PICTOGRAPH = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}]$/u

const ZWJ = '\u200d'
const VS16 = '\ufe0f'

function keepOrDrop(text: string): string {
  const points = Array.from(text)
  const out: string[] = []
  const pictograph = (ch: string | undefined) => ch !== undefined && PICTOGRAPH.test(ch)
  points.forEach((ch, i) => {
    if (!INVISIBLE.test(ch)) out.push(ch)
    else if (ch === VS16 && pictograph(out.at(-1))) out.push(ch)
    // 키캡 이모지(1️⃣)는 숫자·#·* 뒤에 VS16과 U+20E3이 온다.
    else if (ch === VS16 && /^[0-9#*]$/.test(out.at(-1) ?? '') && points[i + 1] === '\u20e3') out.push(ch)
    else if (ch === ZWJ && pictograph(points[i + 1])
      && (pictograph(out.at(-1)) || (out.at(-1) === VS16 && pictograph(out.at(-2))))) out.push(ch)
  })
  return out.join('')
}

/** 코드 포인트 기준으로 자른다(써러게이트 짝을 가르지 않는다). 넘치면 끝을 '…'로 바꾼다. */
export function cutText(value: string, max: number): string {
  const points = Array.from(value)
  return points.length <= max ? value : `${points.slice(0, max - 1).join('').trimEnd()}…`
}

/**
 * 한 줄 글로 정리한다. 글자 수(코드 포인트)는 max를 넘지 않는다. 문자열·수가 아니거나 정리한 뒤 비면 undefined.
 * 정리 결과에는 짝 없는 써러게이트가 남지 않는다.
 */
export function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const text = keepOrDrop(String(value).normalize('NFC').replace(CONTROL, ' ')).replace(/\s+/g, ' ').trim()
  return text === '' ? undefined : cutText(text, Math.max(1, Math.floor(max)))
}
