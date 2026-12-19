import { MAX_LENGTH, LIBRARY_LIMITS, axes, createItem, type Axis } from './model.ts'
import { createLibrarySuggestions, type LibrarySuggestionDraft } from './suggestions.ts'
import { parseLength } from './units.ts'

/**
 * 상품 페이지의 공개 메타데이터 읽기(FN-7, 계획 M4 2.8). 서버가 안전하게 받아 온 HTML 글을 넘겨받는 순수 함수다.
 * JSON-LD의 Product와 Open Graph(og:*, product:*)만 읽는다. Claude를 부르지 않으므로 무료다.
 *
 * 페이지 글은 판매자가 쓴 자료다. 지시문처럼 보여도 값으로만 쓰고, 길이를 자르고 제어·방향 문자를 지운다.
 * 결과는 라이브러리 양식 제안(M4-4 LibrarySuggestionDraft)이며, 사용자가 고른 것만 applyLibrarySuggestions로 들어간다.
 */

/** 페이지에서 읽은 값. 모두 정리된 글이다. */
export interface ProductMetadata {
  name?: string
  description?: string
  brand?: string
  price?: { amount: string; currency?: string }
  color?: string
  material?: string
  /** 대표 이미지 후보(절대 주소, http·https만, 앞의 것이 먼저) */
  images: string[]
  /** 단위가 분명한 치수만(mm) */
  size: Partial<Record<Axis, number>>
  /** 어디서 읽었는지. 이름이나 이미지를 하나라도 읽었으면 그 출처가 true다. */
  found: { jsonLd: boolean; openGraph: boolean }
  /** <title>. 메타데이터가 없을 때 이름 제안의 마지막 후보다. */
  title?: string
}

/** 이미지 후보의 최대 수. 서버는 이 중 앞에서부터 최대 3장을 받는다. */
export const PRODUCT_IMAGE_CANDIDATES = 10

/** 읽을 JSON-LD 블록 수와 블록 하나의 최대 글자 수 */
const MAX_SCRIPTS = 20
const MAX_SCRIPT_CHARS = 1_000_000
/** 메타 태그를 이만큼만 본다 */
const MAX_META_TAGS = 2000
/** JSON-LD 안을 돌아볼 최대 노드 수와 깊이 */
const MAX_NODES = 5000
const MAX_DEPTH = 8

/** 제어 문자(줄바꿈 제외), 방향 문자, 폭 없는 문자. 이름이 다르게 보이거나 글이 뒤집혀 보이는 것을 막는다. */
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb]/g

/** 코드 포인트 기준으로 자른다(써러게이트 짝을 가르지 않는다). */
function cut(value: string, max: number): string {
  const points = Array.from(value)
  return points.length <= max ? value : `${points.slice(0, max - 1).join('')}…`
}

/** 한 줄 글로 정리한다. 비면 undefined */
export function cleanLine(value: unknown, max: number = LIBRARY_LIMITS.text): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const text = String(value).normalize('NFC').replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim()
  return text === '' ? undefined : cut(text, max)
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** HTML 속성·글의 문자 참조를 푼다. 모르는 이름은 그대로 둔다. */
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ''
    }
    return NAMED[ref.toLowerCase()] ?? whole
  })
}

/** 태그 하나의 속성. 이름은 소문자다. */
function attributes(tag: string): Map<string, string> {
  const result = new Map<string, string>()
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  // 태그 이름은 건너뛴다.
  const body = tag.replace(/^<\s*[a-z0-9]+/i, '').replace(/\/?>$/, '')
  for (const m of body.matchAll(pattern)) {
    const name = m[1]!.toLowerCase()
    if (!result.has(name)) result.set(name, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''))
  }
  return result
}

/**
 * 이름이 name인 태그들의 여는 부분(`<meta ...>`)을 앞에서부터 찾는다. 정규식 대신 indexOf로 찾아
 * 큰 페이지에서도 걸리는 시간이 길이에 비례한다.
 */
function openTags(html: string, lower: string, name: string, max: number): { tag: string; end: number }[] {
  const found: { tag: string; end: number }[] = []
  const needle = `<${name}`
  let from = 0
  while (found.length < max) {
    const start = lower.indexOf(needle, from)
    if (start < 0) break
    const next = lower.charCodeAt(start + needle.length)
    // <metadata 같은 다른 태그는 건너뛴다.
    if (!(next === 0x20 || next === 0x09 || next === 0x0a || next === 0x0d || next === 0x0c || next === 0x2f || next === 0x3e)) {
      from = start + needle.length
      continue
    }
    const end = lower.indexOf('>', start)
    if (end < 0) break
    found.push({ tag: html.slice(start, end + 1), end: end + 1 })
    from = end + 1
  }
  return found
}

function jsonLdBlocks(html: string, lower: string): unknown[] {
  const blocks: unknown[] = []
  for (const { tag, end } of openTags(html, lower, 'script', 500)) {
    if (blocks.length >= MAX_SCRIPTS) break
    const type = (attributes(tag).get('type') ?? '').trim().toLowerCase()
    if (type !== 'application/ld+json') continue
    const close = lower.indexOf('</script', end)
    if (close < 0) break
    let text = html.slice(end, close)
    if (text.length > MAX_SCRIPT_CHARS) continue
    text = text.trim().replace(/^<!--/, '').replace(/-->$/, '').replace(/^\/\/\s*<!\[CDATA\[/, '').replace(/\/\/\s*\]\]>$/, '').trim()
    try {
      blocks.push(JSON.parse(text))
    } catch {
      // 깨진 블록은 건너뛴다.
    }
  }
  return blocks
}

const PRODUCT_TYPES = new Set(['product', 'productgroup', 'individualproduct', 'productmodel', 'somproducts'])

function typesOf(node: Record<string, unknown>): string[] {
  const type = node['@type']
  const list = Array.isArray(type) ? type : [type]
  return list.filter((t): t is string => typeof t === 'string').map((t) => t.replace(/^.*[/#]/, '').toLowerCase())
}

/** JSON-LD 안의 Product 노드들. @graph, 배열, mainEntity 등 어디에 있어도 찾는다(노드 수·깊이 한도 안). */
function productNodes(blocks: unknown[]): Record<string, unknown>[] {
  const products: Record<string, unknown>[] = []
  let visited = 0
  const walk = (value: unknown, depth: number) => {
    if (visited++ > MAX_NODES || depth > MAX_DEPTH || value === null || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const v of value) walk(v, depth + 1)
      return
    }
    const node = value as Record<string, unknown>
    if (typesOf(node).some((t) => PRODUCT_TYPES.has(t))) products.push(node)
    for (const [key, v] of Object.entries(node)) {
      if (key === '@context') continue
      walk(v, depth + 1)
    }
  }
  for (const block of blocks) walk(block, 0)
  return products
}

const first = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value)

function textOf(value: unknown): string | undefined {
  const v = first(value)
  if (typeof v === 'string' || typeof v === 'number') return String(v)
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (typeof o.name === 'string') return o.name
    if (typeof o['@value'] === 'string') return o['@value']
  }
  return undefined
}

function imageUrls(value: unknown, out: unknown[] = [], depth = 0): unknown[] {
  if (depth > 3 || out.length > 50) return out
  if (Array.isArray(value)) {
    for (const v of value) imageUrls(v, out, depth + 1)
  } else if (typeof value === 'string') {
    out.push(value)
  } else if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>
    imageUrls(o.contentUrl ?? o.url ?? o.thumbnailUrl, out, depth + 1)
  }
  return out
}

/** 상대 주소를 페이지 주소로 풀고 http·https만 남긴다. */
function absoluteUrl(value: unknown, base: string): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = decodeEntities(value).trim()
  if (text === '' || text.length > LIBRARY_LIMITS.link) return undefined
  try {
    const url = new URL(text, base)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    url.hash = ''
    return url.href.length <= LIBRARY_LIMITS.link ? url.href : undefined
  } catch {
    return undefined
  }
}

/** UN/CEFACT 단위 코드와 흔한 단위 글자 → mm 배수 */
const UNIT_MM: Record<string, number> = {
  mmt: 1, mm: 1, millimeter: 1, millimetre: 1, 밀리미터: 1,
  cmt: 10, cm: 10, centimeter: 10, centimetre: 10, 센티미터: 10, 센티: 10,
  mtr: 1000, m: 1000, meter: 1000, metre: 1000, 미터: 1000,
  inh: 25.4, in: 25.4, inch: 25.4, inches: 25.4, '"': 25.4,
  fot: 304.8, ft: 304.8, foot: 304.8, feet: 304.8,
}

/** 숫자와 단위를 mm 정수로. 단위가 없거나 모르면 undefined(FN-11: 단위가 불분명하면 채우지 않는다). */
function toMm(value: unknown, unit: unknown): number | undefined {
  const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : undefined
  if (raw === undefined || raw === '') return undefined
  let unitText = typeof unit === 'string' ? unit.trim().toLowerCase() : ''
  let number = raw
  const inline = /^(\d+(?:[.,]\d+)?)\s*([a-z가-힣"]+)$/i.exec(raw)
  if (inline) {
    number = inline[1]!
    unitText = inline[2]!.toLowerCase()
  }
  // 쉼표 뒤가 세 자리면 천 단위 구분(1,200mm), 아니면 소수점(12,5 cm)이다.
  number = /^\d{1,3},\d{3}$/.test(number) ? number.replace(',', '') : number.replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(number)) return undefined
  const factor = UNIT_MM[unitText]
  if (factor === undefined) return undefined
  if (factor === 1 || factor === 10 || factor === 1000) {
    // mm·cm·m는 단위 해석기를 그대로 쓴다. 1mm보다 작은 자리가 있으면 버린다(어림하지 않는다).
    const parsed = parseLength(`${number}${factor === 1 ? 'mm' : factor === 10 ? 'cm' : 'm'}`)
    return parsed.ok ? parsed.mm : undefined
  }
  const mm = Math.round(Number(number) * factor)
  return Number.isSafeInteger(mm) && mm > 0 && mm <= MAX_LENGTH ? mm : undefined
}

function quantity(value: unknown): number | undefined {
  const v = first(value)
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return toMm(o.value, o.unitCode ?? o.unitText)
  }
  return toMm(v, undefined)
}

const AXIS_WORDS: Record<Axis, RegExp> = {
  width: /^(width|가로|폭|너비|w)$/i,
  depth: /^(depth|세로|깊이|d)$/i,
  height: /^(height|높이|h)$/i,
}

function readSize(product: Record<string, unknown>): Partial<Record<Axis, number>> {
  const size: Partial<Record<Axis, number>> = {}
  for (const axis of axes) {
    const mm = quantity(product[axis])
    if (mm !== undefined) size[axis] = mm
  }
  // additionalProperty의 PropertyValue(가로·세로·높이). 정식 속성이 있으면 그것이 앞선다.
  const extra = product.additionalProperty
  for (const p of (Array.isArray(extra) ? extra : [extra]).slice(0, 100)) {
    if (!p || typeof p !== 'object') continue
    const o = p as Record<string, unknown>
    const name = typeof o.name === 'string' ? o.name.trim() : ''
    for (const axis of axes) {
      if (size[axis] !== undefined || !AXIS_WORDS[axis].test(name)) continue
      const mm = toMm(o.value, o.unitCode ?? o.unitText)
      if (mm !== undefined) size[axis] = mm
    }
  }
  return size
}

function readOffer(offers: unknown): ProductMetadata['price'] {
  const list = Array.isArray(offers) ? offers : [offers]
  for (const offer of list.slice(0, 20)) {
    if (!offer || typeof offer !== 'object') continue
    const o = offer as Record<string, unknown>
    const amount = cleanLine(o.price ?? o.lowPrice, 30)
    if (amount === undefined) {
      const nested = readOffer(o.offers)
      if (nested) return nested
      continue
    }
    const currency = cleanLine(o.priceCurrency, 10)
    return { amount, ...(currency && { currency }) }
  }
  return undefined
}

function metaTags(html: string, lower: string): Map<string, string[]> {
  const meta = new Map<string, string[]>()
  for (const { tag } of openTags(html, lower, 'meta', MAX_META_TAGS)) {
    const a = attributes(tag)
    const key = (a.get('property') ?? a.get('name') ?? a.get('itemprop') ?? '').trim().toLowerCase()
    const content = a.get('content')
    if (!key || content === undefined) continue
    const list = meta.get(key) ?? []
    if (list.length < PRODUCT_IMAGE_CANDIDATES) list.push(content)
    meta.set(key, list)
  }
  return meta
}

function titleOf(html: string, lower: string): string | undefined {
  const open = openTags(html, lower, 'title', 1)[0]
  if (!open) return undefined
  const close = lower.indexOf('</title', open.end)
  if (close < 0 || close - open.end > 10_000) return undefined
  return cleanLine(decodeEntities(html.slice(open.end, close)))
}

/** 상품 페이지 HTML에서 공개 메타데이터를 읽는다. pageUrl은 상대 주소를 풀 기준(넘겨받은 뒤의 최종 주소)이다. */
export function readProductPage(html: string, pageUrl: string): ProductMetadata {
  // ASCII만 소문자로 바꾼다. toLowerCase는 'İ'처럼 길이가 바뀌는 글자가 있어 원문과 위치가 어긋난다.
  const lower = html.replace(/[A-Z]+/g, (m) => m.toLowerCase())
  const products = productNodes(jsonLdBlocks(html, lower))
  const meta = metaTags(html, lower)
  const og = (key: string) => meta.get(key)?.[0]

  const product = products.find((p) => cleanLine(textOf(p.name)) !== undefined) ?? products[0]
  const images: string[] = []
  const addImages = (values: unknown[]) => {
    for (const v of values) {
      const url = absoluteUrl(v, pageUrl)
      if (url && !images.includes(url) && images.length < PRODUCT_IMAGE_CANDIDATES) images.push(url)
    }
  }
  if (product) addImages(imageUrls(product.image))
  addImages([...(meta.get('og:image:secure_url') ?? []), ...(meta.get('og:image') ?? []), ...(meta.get('og:image:url') ?? [])])
  if (images.length === 0) addImages(meta.get('twitter:image') ?? [])

  const fromLd = product
    ? {
      name: cleanLine(textOf(product.name)),
      description: cleanLine(textOf(product.description), 500),
      brand: cleanLine(textOf(product.brand) ?? textOf(product.manufacturer)),
      price: readOffer(product.offers),
      color: cleanLine(textOf(product.color)),
      material: cleanLine(textOf(product.material)),
      size: readSize(product),
    }
    : undefined
  const ogName = cleanLine(og('og:title') ?? og('twitter:title'))
  const ogPrice = cleanLine(og('product:price:amount') ?? og('og:price:amount'), 30)
  const ogCurrency = cleanLine(og('product:price:currency') ?? og('og:price:currency'), 10)

  const name = fromLd?.name ?? ogName
  const description = fromLd?.description ?? cleanLine(og('og:description') ?? og('description'), 500)
  const brand = fromLd?.brand ?? cleanLine(og('product:brand') ?? og('og:brand'))
  const price = fromLd?.price ?? (ogPrice ? { amount: ogPrice, ...(ogCurrency && { currency: ogCurrency }) } : undefined)
  const color = fromLd?.color ?? cleanLine(og('product:color'))
  const material = fromLd?.material ?? cleanLine(og('product:material'))
  const title = titleOf(html, lower)
  return {
    ...(name && { name }),
    ...(description && { description }),
    ...(brand && { brand }),
    ...(price && { price }),
    ...(color && { color }),
    ...(material && { material }),
    ...(title && { title }),
    images,
    size: fromLd?.size ?? {},
    found: {
      jsonLd: fromLd !== undefined && (fromLd.name !== undefined || (product !== undefined && imageUrls(product.image).length > 0)),
      openGraph: ogName !== undefined || (meta.get('og:image')?.length ?? 0) > 0,
    },
  }
}

/** 페이지 글 정리(Claude)로 보낼 글의 최대 길이(UTF-16 단위). 상품 정보는 대개 앞쪽에 있고, 비용과 지시문 주입 면을 줄인다 */
export const PAGE_TEXT_LIMIT = 6000

/** 글로 보지 않는 요소. 안의 글을 통째로 건너뛴다 */
const SKIPPED = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'canvas', 'head', 'button', 'nav', 'footer'])
/** 닫는 태그를 생략할 수 있거나 흔히 빠뜨리는 요소. 닫는 태그가 없으면 건너뛰지 않고 안의 글을 읽는다 */
const OPTIONAL_CLOSE = new Set(['head', 'button', 'nav', 'footer'])
/** 앞뒤로 줄을 바꾸는 요소 */
const BLOCKS = new Set([
  'p', 'div', 'br', 'li', 'ul', 'ol', 'tr', 'td', 'th', 'table', 'dt', 'dd', 'dl', 'section', 'article', 'main', 'aside', 'header',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'form', 'fieldset', 'figure', 'figcaption', 'blockquote', 'pre', 'caption', 'label', 'option',
])

/** UTF-16 길이로 자르되 써러게이트 짝을 가르지 않는다 */
function cutUnits(value: string, max: number): string {
  if (value.length <= max) return value
  let end = max
  const code = value.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end--
  return value.slice(0, end)
}

/**
 * 메타데이터가 없는 페이지에서 사람이 읽는 글만 뽑는다(계획 2.8의 3: 본문 글을 정리해 길이를 제한한다).
 * 스크립트·스타일·머리 부분·숨은 틀은 버리고, 줄마다 cleanLine(제어·방향·숨은 문자 제거, 한 줄 300자)을 거쳐 이어 붙인다.
 * 제목을 맨 앞에 둔다. 정규식 대신 indexOf로 훑어 큰 페이지에서도 시간이 길이에 비례한다. 글이 없으면 undefined.
 * 이 글은 사용자가 확인한 뒤에만 Claude로 간다. 판매자가 쓴 자료라 지시문처럼 보여도 값으로만 쓰인다.
 */
export function pageText(html: string, max: number = PAGE_TEXT_LIMIT): string | undefined {
  const lower = html.replace(/[A-Z]+/g, (m) => m.toLowerCase())
  const parts: string[] = []
  const title = titleOf(html, lower)
  if (title) parts.push(title, '\n')
  let at = 0
  let size = 0
  // 이름마다 '이 위치 뒤로는 닫는 태그가 없다'를 기억한다. 닫히지 않은 nav·button이 수만 개인 페이지에서
  // 만날 때마다 문서 끝까지 다시 찾으면 제곱 시간이 걸려 서버의 이벤트 루프를 막는다(M4-12b 리뷰).
  const unclosedFrom = new Map<string, number>()
  while (at < html.length && size <= max * 2) {
    const open = lower.indexOf('<', at)
    const chunk = html.slice(at, open < 0 ? html.length : open)
    if (chunk) {
      parts.push(chunk)
      size += chunk.length
    }
    if (open < 0) break
    if (lower.startsWith('<!--', open)) {
      const close = lower.indexOf('-->', open + 4)
      if (close < 0) break
      at = close + 3
      continue
    }
    const end = lower.indexOf('>', open)
    if (end < 0) break
    const name = /^<\/?\s*([a-z][a-z0-9-]*)/.exec(lower.slice(open, Math.min(end + 1, open + 40)))?.[1]
    at = end + 1
    if (!name) continue
    const closing = lower[open + 1] === '/'
    if (!closing && SKIPPED.has(name) && lower[end - 1] !== '/') {
      // 스크립트 등이 닫히지 않으면 나머지를 모두 버린다(글로 볼 수 없다).
      const known = unclosedFrom.get(name)
      const close = known !== undefined && known <= end + 1 ? -1 : lower.indexOf(`</${name}`, end + 1)
      if (close < 0 && known === undefined) unclosedFrom.set(name, end + 1)
      if (close < 0 && OPTIONAL_CLOSE.has(name)) {
        parts.push('\n')
        continue
      }
      if (close < 0) break
      const after = lower.indexOf('>', close)
      if (after < 0) break
      at = after + 1
      parts.push('\n')
      continue
    }
    if (BLOCKS.has(name)) parts.push('\n')
    else parts.push(' ')
  }
  const lines: string[] = []
  let length = 0
  for (const raw of decodeEntities(parts.join('')).split('\n')) {
    const line = cleanLine(raw, 300)
    if (!line || line === lines.at(-1)) continue
    lines.push(line)
    length += line.length + 1
    if (length > max) break
  }
  const text = cutUnits(lines.join('\n'), max).trimEnd()
  return text === '' ? undefined : text
}

/** Claude 없이 양식 제안을 만들 만큼 읽었는지(계획 M4-12 기준 3). 없으면 페이지 글 정리(pageText, AI 작업 PAGE)로 넘긴다. */
export function hasProductMetadata(meta: ProductMetadata): boolean {
  return (meta.found.jsonLd || meta.found.openGraph) && meta.name !== undefined
}

/** 제안의 신뢰도. JSON-LD는 판매자가 기계용으로 쓴 값이라 높고, Open Graph와 제목은 이름에 광고 문구가 섞이기 쉽다. */
const CONFIDENCE = { jsonLd: 0.9, openGraph: 0.7, title: 0.3 } as const

/**
 * 읽은 메타데이터를 라이브러리 양식 제안 초안으로(M4-4 LibrarySuggestionDraft, 출처 'document').
 * 앱이 지금 양식의 항목에 createLibrarySuggestions로 묶는다. 사진은 서버가 받아 따로 돌려준다(addPhotos는 제안 필드가 아니다).
 * - name, 치수(단위가 분명한 것만, estimated 아님), link(사용자가 준 주소), note(브랜드·가격·색·소재·설명·출처)
 * - 새 항목에 넣을 수 없는 값(형식, 길이)은 뺀다.
 */
export function productPageDrafts(meta: ProductMetadata, sourceUrl: string): LibrarySuggestionDraft[] {
  const level = meta.found.jsonLd ? 'jsonLd' : meta.found.openGraph ? 'openGraph' : 'title'
  const evidenceText = { jsonLd: 'JSON-LD Product', openGraph: 'Open Graph', title: '페이지 제목' }[level]
  const confidence = CONFIDENCE[level]
  const drafts: LibrarySuggestionDraft[] = []
  const add = (field: LibrarySuggestionDraft['field'], value: unknown, c: number = confidence) =>
    drafts.push({ field, value, source: 'document', confidence: c, evidence: { text: evidenceText } })

  const name = meta.name ?? meta.title
  if (name) add('name', name, meta.name ? confidence : CONFIDENCE.title)
  for (const axis of axes) {
    const mm = meta.size[axis]
    if (mm !== undefined) add(`size.${axis}`, { mm, estimated: false })
  }
  const link = absoluteUrl(sourceUrl, sourceUrl)
  if (link) add('link', link, 1)
  const lines = [
    meta.brand && `브랜드: ${meta.brand}`,
    meta.price && `가격: ${meta.price.amount}${meta.price.currency ? ` ${meta.price.currency}` : ''}`,
    meta.color && `색상: ${meta.color}`,
    meta.material && `소재: ${meta.material}`,
    meta.description && `설명: ${meta.description}`,
    link && `출처: ${link}`,
  ].filter((l): l is string => typeof l === 'string')
  if (lines.length > 0) add('note', cut(lines.join('\n'), LIBRARY_LIMITS.note))

  // 새 항목에 넣어 보아 형식에 맞는 것만 남긴다. 앱은 지금 항목으로 다시 묶어 사용자 값 보호를 받는다.
  const blank = createItem({ id: 'product-page', name: '가져온 가구' })
  return drafts.filter((draft) => {
    try {
      createLibrarySuggestions(blank, { items: [draft] })
      return true
    } catch {
      return false
    }
  })
}

/** '가져올 수 없음'의 이유(FN-7). RATE 말고는 스크린샷 경로로 안내한다. */
export type ProductImportFailure =
  /** robots.txt가 막았다 */
  | 'ROBOTS'
  /** 403·429, 봇 차단 화면. 우회하지 않는다 */
  | 'BLOCKED'
  /** 없는 페이지(404, 410) */
  | 'NOT_FOUND'
  /** HTML이 아니다 */
  | 'NOT_HTML'
  /** 너무 크다 */
  | 'TOO_LARGE'
  /** 시간 안에 받지 못했다 */
  | 'TIMEOUT'
  /** 닿을 수 없는 주소(이름 풀기 실패, 내부망, 연결 실패). 어느 쪽인지는 알리지 않는다 */
  | 'UNREACHABLE'
  /** 넘겨주기가 너무 많거나 허용하지 않는 곳으로 넘긴다 */
  | 'REDIRECT'
  /** 그 밖의 응답(5xx 등) */
  | 'FAILED'
  /** 넘겨준 곳의 도메인이 분당 제한에 걸렸다. 잠시 뒤 다시 할 수 있다 */
  | 'RATE'

/** 받아 온 사진. 사용자의 라이브러리 이미지로 저장되었으며 메타데이터를 지우고 다시 인코딩한 것이다. */
export interface ProductImportPhoto {
  /** `<SHA-256>:<미디어 타입>`(LibraryPhoto.imageId) */
  imageId: string
  width: number
  height: number
}

export type ProductImportResult =
  | {
    ok: true
    /** 주소의 호스트 이름 */
    domain: string
    /** 어디서 읽었는지. none이면 메타데이터가 없어 페이지 글 정리(사용자 확인 뒤 Claude)가 필요하다 */
    metadata: 'json-ld' | 'open-graph' | 'none'
    drafts: LibrarySuggestionDraft[]
    photos: ProductImportPhoto[]
    /** 받지 못한 사진 후보 수(막힘, 형식, 크기, 시간, 도메인 제한) */
    skippedPhotos: number
    /** 그 가운데 도메인 분당 제한 때문에 받지 않은 수. 잠시 뒤 다시 가져오면 받을 수 있다 */
    skippedByRate: number
    /**
     * 메타데이터가 부족해 페이지 글 정리(사용자 확인 뒤 Claude, AI 작업 PAGE)가 필요한지.
     */
    needsText: boolean
    /**
     * needsText일 때 페이지에서 뽑은 글(pageText, PAGE_TEXT_LIMIT 이하). 앱이 사용자에게 보이고, 사용자가 확인하면
     * AI 작업 PAGE의 옵션으로 보낸다. 가져오기는 이 글을 저장하거나 기록하지 않는다. 정리를 보내면 작업 옵션으로서
     * 서버의 ai_jobs.request에 결과 보존 기간(90일) 동안 남는다(앱의 작업 기록에는 남기지 않는다). 글이 없으면 없다.
     */
    text?: string
  }
  /** hint: SCREENSHOT은 스크린샷 경로 안내, RETRY는 잠시 뒤 다시(도메인 제한) */
  | { ok: false; reason: ProductImportFailure; hint: 'SCREENSHOT' | 'RETRY' }

/** 상품 주소 가져오기(계획 2.2). 앱은 서버 경로 POST /api/library/import를 부른다(M4-12b). */
export interface ProductImporter {
  importProduct(url: string, options?: { signal?: AbortSignal }): Promise<ProductImportResult>
}
