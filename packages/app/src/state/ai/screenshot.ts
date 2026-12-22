import {
  SCREENSHOT_LIMITS, answerDimensionQuestion, createLibrarySuggestions, reviewLibrarySuggestions,
  type DimensionQuestion, type FurnitureItem, type LibrarySuggestionDraft, type LibrarySuggestions, type ReviewedLibrarySuggestion, type ScreenshotBox,
  type ScreenshotProduct,
} from '@home-renderer/furniture'
import type { AiFeatureView } from './features.ts'

/**
 * 상품 스크린샷 읽기(M4-10b, FN-3·9·10·11)의 앱 쪽 계산. 서버 SCREENSHOT 작업은 상자 좌표를 보낸 스크린샷 크기로 옮긴 읽기 결과만
 * 돌려주고(M4-10a), 묶기·되묻기·양식 제안은 furniture 함수로 이 브라우저가 한다. 화면은 ui/ScreenshotAi.tsx다.
 *
 * 보내는 것은 사용자가 자른 결과뿐이다. 상태 표시줄(위쪽)을 기본으로 잘라 내고, 사용자가 알림이나 이름이 보이는 줄을 더 가릴 수 있다.
 * 원래 스크린샷은 어디에도 저장하지 않는다. 상품 영역으로 자른 사진만 사용자가 고르면 가구 사진이 된다.
 */

export const SCREENSHOT_FEATURE = 'SCREENSHOT'

/** 한 번에 보내는 스크린샷 수(서버 기능 한도와 같다) */
export const MAX_SCREENSHOTS = SCREENSHOT_LIMITS.images

/** 보낼 스크린샷의 긴 변. 서버 분석 입력의 한도(SPACE_IMAGE_LIMITS 4096)와 같다. 긴 스크롤 캡처는 줄여 보낸다 */
export const SHOT_SIDE = 4096

/** 가구 사진의 긴 변. 라이브러리 사진 한도(2048)와 같다 */
export const PRODUCT_SIDE = 2048

/** 자른 뒤 남겨야 하는 높이(px). 너무 얇으면 상품을 읽을 수 없다 */
export const MIN_KEPT = 64

/**
 * 서버에 결과를 두지 않고 이 창에서 보이는 기능. 작업 목록에는 보이지만 결과는 가구 등록 양식에서만 본다.
 * 자른 스크린샷은 창을 닫으면 사라지므로 작업 목록에서 다시 시도할 수 없다.
 */
export const screenshotFeature: AiFeatureView = {
  name: SCREENSHOT_FEATURE,
  title: '상품 스크린샷 읽기',
  sends: '자른 스크린샷',
  elsewhere: '결과는 가구 등록 양식의 ‘스크린샷으로 채우기’에서 봅니다.',
  toSuggestions() {
    throw new Error('스크린샷 읽기 결과는 가구 등록 양식에서 봅니다. 양식에서 다시 읽어 주세요.')
  },
}

export interface ShotSize {
  width: number
  height: number
}

/** 가리는 가로 띠(알림, 이름 등). 자르기 전 원래 스크린샷의 y 좌표다 */
export interface ShotBand {
  y: number
  height: number
}

/**
 * 스크린샷 한 장의 자르기. top·bottom은 위·아래에서 잘라 내는 높이(px), bands는 남긴 부분 안에서 칠해 가리는 띠다.
 * 좌우는 자르지 않는다. 쇼핑 앱 화면의 알림·이름·광고는 대개 화면 너비를 가로지르는 줄이기 때문이다.
 */
export interface ShotCrop {
  top: number
  bottom: number
  bands: ShotBand[]
}

/**
 * 상태 표시줄 높이 어림. 세로 휴대폰 화면은 너비의 16%다. iPhone 14 Pro(1179px)에서 189px로 Dynamic Island 기종의 177px(59pt@3x)보다
 * 조금 크고, Android 1080px에서는 173px로 흔한 24dp(약 63px)보다 훨씬 넉넉하다. 그 밖(태블릿 가로, 컴퓨터 화면)은 높이의 4%다. 넉넉하게 잘라도 상품 이름은 대개 그 아래에 있다. 사용자가 고칠 수 있다.
 */
export function statusBarHeight({ width, height }: ShotSize): number {
  return Math.round(height > width * 1.3 ? width * 0.16 : height * 0.04)
}

/** 처음 보이는 자르기: 상태 표시줄을 가린다(계획 2.8, M4-10 기준 1) */
export const defaultCrop = (size: ShotSize): ShotCrop => ({ top: statusBarHeight(size), bottom: 0, bands: [] })

const clampInt = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number.isFinite(value) ? value : min)))

/**
 * 범위를 맞춘 자르기. 위·아래를 자르고도 MIN_KEPT(이미지가 그보다 작으면 이미지 높이)만큼은 남긴다.
 * 띠는 남긴 부분 안으로 자르고, 남긴 부분 밖이거나 높이가 없으면 뺀다.
 */
export function normalizeCrop(crop: ShotCrop, size: ShotSize): ShotCrop {
  const keep = Math.min(MIN_KEPT, size.height)
  const top = clampInt(crop.top, 0, size.height - keep)
  const bottom = clampInt(crop.bottom, 0, size.height - keep - top)
  const end = size.height - bottom
  const bands = crop.bands.flatMap((band) => {
    const y = clampInt(band.y, top, end)
    const bandEnd = clampInt(band.y + band.height, top, end)
    return bandEnd > y ? [{ y, height: bandEnd - y }] : []
  })
  return { top, bottom, bands }
}

/** 보낼 이미지의 크기: 남긴 부분을 긴 변 maxSide 안으로 줄인 것. scale은 남긴 부분 픽셀 → 보낼 픽셀 배율 */
export function shotOutput(crop: ShotCrop, size: ShotSize, maxSide = SHOT_SIDE): ShotSize & { scale: number } {
  const c = normalizeCrop(crop, size)
  const kept = { width: size.width, height: size.height - c.top - c.bottom }
  const scale = Math.min(1, maxSide / Math.max(kept.width, kept.height))
  return { width: Math.max(1, Math.round(kept.width * scale)), height: Math.max(1, Math.round(kept.height * scale)), scale }
}

/** 상품 영역 사진의 크기: 상자를 긴 변 maxSide 안으로 줄인 것 */
export function productOutput(box: ScreenshotBox, maxSide = PRODUCT_SIDE): ShotSize & { scale: number } {
  const scale = Math.min(1, maxSide / Math.max(box.width, box.height))
  return { width: Math.max(1, Math.round(box.width * scale)), height: Math.max(1, Math.round(box.height * scale)), scale }
}

/**
 * 고른 상품의 양식 제안 묶음. 초안마다 지금 양식 항목에 넣어 보아 맞지 않는 것은 뺀다(예: 이미 옵션이 많아 더 넣을 수 없음).
 * 빠진 초안은 dropped로 알린다.
 */
export function formSuggestions(item: FurnitureItem, drafts: readonly LibrarySuggestionDraft[], id = 'screenshot'):
  { suggestions: LibrarySuggestions; rows: ReviewedLibrarySuggestion[]; dropped: string[] } {
  const kept: LibrarySuggestionDraft[] = []
  const dropped: string[] = []
  for (const draft of drafts) {
    try {
      createLibrarySuggestions(item, { id, items: [draft] })
      kept.push(draft)
    } catch {
      dropped.push(draft.field)
    }
  }
  const suggestions = createLibrarySuggestions(item, { id, items: kept })
  const rows = reviewLibrarySuggestions(item, suggestions).filter((row) => row.status !== 'same')
  return { suggestions, rows, dropped }
}

/**
 * 되묻기 답을 기억하는 열쇠. 질문 id(reference.0 등)는 묶음에 든 장의 순서로 정해져 장을 옮기면 다른 치수를 가리킬 수 있으므로,
 * 묶음과 질문 내용(대상, 까닭, 근거 글, 선택지)으로 만든다. 장을 옮겨 질문이 달라지면 열쇠도 달라져 앞 답은 쓰이지 않는다.
 * 옵션 값의 치수 질문은 옵션 이름과 값도 넣는다. 같은 축·같은 근거 글·같은 선택지인 두 옵션 값의 답이 섞이지 않게 하려는 것이다.
 * 옵션 없는 질문의 열쇠는 옵션 질문이 생기기 전과 같은 글자다.
 */
export function questionKey(product: ScreenshotProduct, question: DimensionQuestion): string {
  const t = question.target
  const target = t.kind === 'reference' ? ['reference', t.name] : t.option ? ['size', t.axis, t.option.name, t.option.value] : ['size', t.axis]
  return JSON.stringify([
    product.key, target, question.reason,
    question.readings.map((r) => [r.image, r.text]),
    question.choices.map((c) => c.mm),
  ])
}

/** 화면에 보일 되묻기 하나. answer가 있으면 그 답이 묶음에 들어갔다 */
export interface ShownQuestion {
  key: string
  question: DimensionQuestion
  answer?: number
}

const isOptionQuestion = (q: DimensionQuestion) => q.target.kind === 'size' && q.target.option !== undefined

/**
 * 열쇠가 맞는 답을 넣은 묶음과, 보일 질문 목록(답한 것과 아직 답하지 않은 것).
 *
 * 옵션 값 치수의 답은 묶음을 처음부터 다시 만들어 새 질문(예: 모든 옵션 값이 같아져 생긴 '이상한 값' 질문)이 생기거나
 * 있던 질문이 없어질 수 있다. 그래서 답을 하나씩 넣으며 그때의 묶음에서 다음 질문을 찾는다. 옵션 답을 먼저 넣는 것은,
 * 다시 만든 묶음에 더는 없는 보통 치수 질문의 답을 furniture가 버리기 때문이다. 새 질문은 그것을 만든 질문 바로 뒤에 보인다.
 * product는 groupScreenshots(또는 pageTextProduct)가 돌려준 객체 그대로여야 한다. 복사하면 옵션 답을 넣을 수 없다.
 */
export function answerQuestions(product: ScreenshotProduct, answers: ReadonlyMap<string, number>): { product: ScreenshotProduct; questions: ShownQuestion[] } {
  const shown: ShownQuestion[] = product.questions.map((question) => ({ key: questionKey(product, question), question }))
  const tried = new Set<string>()
  let result = product
  for (;;) {
    const pending = result.questions.filter((q) => {
      const key = questionKey(result, q)
      return answers.has(key) && !tried.has(key)
    })
    const question = pending.find(isOptionQuestion) ?? pending[0]
    if (!question) break
    const key = questionKey(result, question)
    tried.add(key)
    const mm = answers.get(key)!
    let next: ScreenshotProduct
    try {
      next = answerDimensionQuestion(result, question.id, mm)
    } catch (error) {
      // 화면이 받는 값은 이미 검사했으므로 여기서 나는 오류는 묶음을 복사해 넘긴 경우 같은 결함이다. 답한 것으로 보이지 않게 두고 알린다.
      console.error('되묻기 답을 넣지 못했습니다', question.id, error)
      continue
    }
    let at = shown.findIndex((s) => s.key === key)
    if (at < 0) at = shown.push({ key, question }) - 1
    shown[at] = { key, question, answer: mm }
    const known = new Set(shown.map((s) => s.key))
    const fresh = next.questions.flatMap((q) => {
      const k = questionKey(next, q)
      return known.has(k) ? [] : [{ key: k, question: q }]
    })
    shown.splice(at + 1, 0, ...fresh)
    result = next
  }
  // 답하지 않았고 마지막 묶음에도 없는 질문(다른 옵션 답으로 정해져 사라진 것)은 보이지 않는다.
  const remaining = new Map(result.questions.map((q) => [questionKey(result, q), q]))
  const questions = shown.flatMap((s): ShownQuestion[] => {
    if (s.answer !== undefined) return [s]
    const q = remaining.get(s.key)
    return q ? [{ key: s.key, question: q }] : []
  })
  return { product: result, questions }
}

/** 열쇠가 맞는 답만 넣은 상품. 넣을 수 없는 답은 버린다 */
export function answeredProduct(product: ScreenshotProduct, answers: ReadonlyMap<string, number>): ScreenshotProduct {
  return answerQuestions(product, answers).product
}

/**
 * 질문 하나의 답을 넣거나(mm) 지운(null) 새 답 목록. 그 바람에 보이지 않게 된 질문의 답은 함께 지운다.
 * 옵션 답으로 생긴 질문에 답한 뒤 옵션 답을 바꾸거나 되돌리면 그 질문이 사라지는데, 답을 남겨 두면 나중에 같은 질문이 다시 생길 때
 * 사용자가 다시 보지 않은 답이 들어가기 때문이다.
 */
export function changeAnswer(
  product: ScreenshotProduct, answers: ReadonlyMap<string, number>, key: string, mm: number | null,
): ReadonlyMap<string, number> {
  const next = new Map(answers)
  if (mm === null) next.delete(key)
  else next.set(key, mm)
  const before = answerQuestions(product, answers).questions
  const after = new Set(answerQuestions(product, next).questions.map((s) => s.key))
  for (const s of before) if (s.key !== key && !after.has(s.key)) next.delete(s.key)
  return next
}

/** 브라우저: 자른 스크린샷 이미지(PNG). 띠는 회색으로 칠한다. 다시 그리므로 메타데이터가 남지 않는다 */
export async function renderShot(blob: Blob, size: ShotSize, crop: ShotCrop): Promise<{ blob: Blob } & ShotSize> {
  const c = normalizeCrop(crop, size)
  const out = shotOutput(c, size)
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = out.width
    canvas.height = out.height
    const context = canvas.getContext('2d')!
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    const kept = size.height - c.top - c.bottom
    context.drawImage(bitmap, 0, c.top, size.width, kept, 0, 0, out.width, out.height)
    context.fillStyle = '#808080'
    for (const band of c.bands) {
      const y = Math.floor((band.y - c.top) * out.scale)
      context.fillRect(0, y, out.width, Math.ceil((band.y + band.height - c.top) * out.scale) - y)
    }
    const png = await toBlob(canvas, 'image/png')
    canvas.width = 0
    canvas.height = 0
    return { blob: png, width: out.width, height: out.height }
  } finally {
    bitmap.close()
  }
}

/** 브라우저: 보낸 스크린샷에서 상품 영역을 잘라 가구 사진으로(JPEG, 긴 변 PRODUCT_SIDE 이하) */
export async function cropProduct(blob: Blob, box: ScreenshotBox): Promise<{ blob: Blob } & ShotSize> {
  const out = productOutput(box)
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = out.width
    canvas.height = out.height
    const context = canvas.getContext('2d')!
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    // JPEG는 투명을 검게 그리므로 흰 바탕을 먼저 깐다.
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, out.width, out.height)
    context.drawImage(bitmap, box.x, box.y, box.width, box.height, 0, 0, out.width, out.height)
    const jpeg = await toBlob(canvas, 'image/jpeg', 0.92)
    canvas.width = 0
    canvas.height = 0
    return { blob: jpeg, width: out.width, height: out.height }
  } finally {
    bitmap.close()
  }
}

async function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality))
  if (!blob) throw new Error('이미지를 만들지 못했습니다. 메모리가 부족할 수 있습니다.')
  return blob
}
