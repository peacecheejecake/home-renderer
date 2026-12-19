import { deltaE2000, hexToRgb, srgbToLab } from '@home-renderer/photo-analysis'
import { expect, test, type Page } from '@playwright/test'
import { button, choose, image, plan, shot, startExample, storedHomes, watch } from './support.ts'

/**
 * 부품 3D 제안(M4-11). 시험 서버는 개발 설정의 가짜 AI(HOME_RENDERER_AI_FAKE)라 바깥으로 요청하지 않는다.
 * 가짜 전송은 PARTS에 보낸 옵션으로 시험 부품(server src/ai/testing.ts의 syntheticPartsResponse)을 답한다:
 * 상판(두께 30mm), 검은 다리 넷, 너비 700mm로 고정한 가운데 서랍. 주어지지 않은 깊이는 600mm로 짐작한다.
 * 가구 사진은 코드로 그린 합성 PNG다(samples/를 쓰지 않는다).
 */

const furniture = (page: Page) => page.locator('dialog.furniture-dialog')
const form = (page: Page) => furniture(page).locator('form.hrf-form')
const modal = (page: Page, name: string) => page.getByRole('dialog', { name })
const SEND = '사진으로 3D 부품 제안: 보내기 전 확인'
const RESULT = '부품 제안 결과'
const PRODUCT = '#8b5a3c'

/** 흰 배경 가운데에 갈색 가구가 있는 상품 사진 */
const productPhoto = (page: Page) => image(page, 400, 300, [[PRODUCT, 120, 60, 160, 200]])

async function login(page: Page, sub: string) {
  await expect(page.getByRole('heading', { name: '가짜 로그인(시험용)' })).toBeVisible()
  await page.getByLabel('sub').fill(sub)
  await page.getByLabel('이름').fill(sub)
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
}

async function signIn(page: Page, sub: string) {
  await page.goto('/')
  await button(page, 'Google로 로그인').click()
  await login(page, sub)
  await expect(page.getByText('로그인했습니다.')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await startExample(page)
  await expect(plan(page).locator('> g').first()).toBeAttached()
}

async function openNewForm(page: Page) {
  await page.getByRole('button', { name: '가구', exact: true }).click()
  await furniture(page).getByRole('button', { name: '새 가구 등록' }).click()
  await expect(form(page)).toBeVisible()
}

type StoredItem = {
  name: string; color?: string; parts?: { type: string; name?: string }[]
  size: Record<string, { mm: number; source: string; estimated: boolean } | undefined>; provenance?: Record<string, { source: string; confidence?: number } | undefined>
}
const storedLibrary = (page: Page) => storedHomes(page).then((docs) => docs.filter((d) => d.name.startsWith('furniture:'))
  .map((d) => (d as unknown as { item: StoredItem }).item))

const closeTo = (hex: string, target: string, limit: number) => {
  const lab = (h: string) => srgbToLab(...hexToRgb(h))
  return deltaE2000(lab(hex), lab(target)) < limit
}

test('대표 사진과 확정 치수로 부품을 제안받아 사진과 나란히 비교하고, 고른 부품·추정 치수·대표색을 양식에 넣는다', async ({ page }) => {
  const problems = watch(page)
  await signIn(page, 'ai-parts')
  await openNewForm(page)

  // 사진이 없으면 시작할 수 없고 까닭을 보인다.
  const start = form(page).getByRole('button', { name: '사진으로 3D 부품 제안' })
  await expect(start).toBeDisabled()
  await expect(form(page).getByText('가구 사진을 먼저 넣어 주세요. 대표 사진으로 부품을 제안합니다.')).toBeVisible()

  await form(page).getByLabel('이름', { exact: true }).fill('갈색 책상')
  await form(page).getByLabel('종류', { exact: true }).selectOption('desk')
  await form(page).getByLabel('너비(mm)').fill('1200')
  await form(page).getByLabel('높이(mm)').fill('750')
  await choose(page, () => form(page).getByRole('button', { name: '사진 더하기' }).click(), await productPhoto(page))
  await expect(form(page).getByText('1/20장')).toBeVisible()
  await expect(start).toBeEnabled()
  // 깊이가 없어 아직 미리보기를 그릴 수 없다.
  await expect(form(page).locator('[data-part=preview-empty]')).toBeVisible()
  // AI 없이도 색 찍기 창에 사진의 대표색(배경을 뺀 가구 색)이 제안된다(기준 3).
  await form(page).getByRole('button', { name: '사진에서 색 찍기' }).click()
  const picker = modal(page, '사진에서 색 고르기')
  const suggested = picker.getByRole('button', { name: /^사진으로 제안한 색 #[0-9a-f]{6}$/ })
  await expect(suggested).toBeVisible()
  expect(closeTo((await suggested.textContent())!.match(/#[0-9a-f]{6}/)![0], PRODUCT, 3)).toBe(true)
  await picker.getByRole('button', { name: '취소' }).click()
  await expect(picker).toHaveCount(0)

  await start.click()
  const send = modal(page, SEND)
  await expect(send.getByRole('heading', { name: '보낼 이미지 1장' })).toBeVisible()
  await expect(send.getByText(/가구 사진이\(가\) 분석에 쓰도록/).first()).toBeVisible()
  await send.getByLabel('이 기능에서 이미지를 보내는 데 동의합니다').check()
  await button(page, '동의하고 비용 보기').click()
  await expect(send.getByText(/^최대 \$0\.\d\d/)).toBeVisible()
  await button(page, '분석 시작').click()

  // 결과: 사진, 지금 모양, 제안 모양을 나란히(기준 1)
  const result = modal(page, RESULT)
  await expect(result).toBeVisible({ timeout: 15_000 })
  const compare = result.getByRole('region', { name: '사진과 모양 비교' })
  await expect(compare.getByRole('img', { name: '가구 사진' })).toBeVisible()
  const now = compare.getByRole('figure', { name: '지금 모양' })
  const next = compare.getByRole('figure', { name: '제안 모양' })
  // 지금은 깊이가 없어 모양을 그릴 수 없고, 제안은 짐작한 깊이로 그린다. 추정 치수는 '(추정)'으로 보인다.
  await expect(now.locator('[data-part=preview-empty]')).toBeVisible()
  await expect(next.locator('[data-part=preview]')).toHaveAttribute('data-size', '1200x600x750')
  await expect(next.getByRole('img', { name: /평면: 너비 1,200mm, 깊이 600mm \(추정\)/ })).toBeVisible()
  await expect(next.locator('[data-solid="가운데 서랍"]')).toHaveCount(2)
  await expect(next.locator('[data-solid="다리"]').first()).toHaveAttribute('fill', '#202020')
  await expect(compare.getByText(/대표색/)).toContainText('#')

  const rows = result.getByRole('list', { name: '양식 제안' }).getByRole('listitem')
  const row = (name: string) => rows.filter({ has: page.getByText(name, { exact: true }) })
  await expect(rows).toHaveCount(3)
  await expect(row('부품')).toContainText('부품 6개(상판, 다리, 가운데 서랍)')
  await expect(row('부품')).toContainText('지금 기본 모양')
  await expect(row('깊이')).toContainText('600mm (추정)')
  await expect(row('깊이')).toContainText('추정(사진만 보고 짐작)')
  await expect(row('깊이')).toContainText('넣어도 ‘확인 필요’로 남음')
  // 대표색은 흰 배경을 빼고 잰 가구 색이다(기준 3).
  const color = (await row('대표 색').locator('.ai-value').last().textContent())!.trim()
  expect(color).toMatch(/^#[0-9a-f]{6}$/)
  expect(closeTo(color, PRODUCT, 3)).toBe(true)
  for (const name of ['부품', '깊이', '대표 색']) await expect(row(name).getByRole('checkbox')).toBeChecked()
  // 부품을 빼면 제안 모양이 기본 모양으로 돌아가고, 다시 고르면 제안 부품이다.
  await row('부품').getByRole('checkbox').uncheck()
  await expect(next.locator('[data-solid="가운데 서랍"]')).toHaveCount(0)
  await row('부품').getByRole('checkbox').check()
  await expect(next.locator('[data-solid="가운데 서랍"]')).toHaveCount(2)
  await shot(page, 'parts-review')
  await result.getByRole('button', { name: '고른 것 양식에 넣기(3)' }).click()
  await expect(result).toHaveCount(0)
  await expect(page.getByText('양식에 넣었습니다: 제안 3개. 확인하고 저장해 주세요.')).toBeVisible()

  // 양식: 부품은 AI가 채운 값, 깊이는 추정·확인 필요, 미리보기는 대표색의 부품 모양(기준 4)
  await expect(form(page).getByText('직접 정한 부품 6개로 그립니다.')).toBeVisible()
  await expect(form(page).locator('[data-part=ai-notice]')).toContainText('부품')
  await expect(form(page).getByLabel('깊이(mm)')).toHaveValue('600')
  await expect(form(page).locator('[data-axis=depth]')).toHaveAttribute('data-estimated', 'true')
  await expect(form(page).locator('[data-axis=depth]').getByRole('checkbox', { name: /추정/ })).toBeChecked()
  await expect(form(page).locator('[data-axis=depth]')).toContainText('확인 필요')
  await expect(form(page).getByRole('img', { name: /깊이 600mm \(추정\) \(확인 필요\)/ })).toBeVisible()
  await expect(form(page).locator('[data-part=preview] [data-solid="상판"]').first()).toHaveAttribute('fill', color)
  await form(page).getByRole('button', { name: '등록' }).click()
  await expect(furniture(page).getByRole('button', { name: '놓을 자리 고르기' })).toBeVisible()

  const [item] = await storedLibrary(page)
  expect(item!.parts?.map((p) => p.name)).toEqual(['상판', '다리', '다리', '다리', '다리', '가운데 서랍'])
  expect(item!.provenance?.parts).toEqual({ source: 'ai', confidence: 0.8 })
  expect(item!.color).toBe(color)
  expect(item!.provenance?.color?.source).toBe('ai')
  expect(item!.size).toMatchObject({ width: { mm: 1200, source: 'user' }, depth: { mm: 600, source: 'ai', estimated: true }, height: { mm: 750, source: 'user' } })
  expect(problems).toEqual([])
})

test('휴대폰 크기에서 키보드로: 너비에 맞지 않는 부품 제안은 버리고 기본 모양을 두며, 같은 사진·치수는 비용 없이 다시 받는다', async ({ page }) => {
  const problems = watch(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await signIn(page, 'ai-parts')
  await openNewForm(page)
  await form(page).getByLabel('이름', { exact: true }).fill('좁은 협탁')
  // 너비 500mm: 시험 부품의 가운데 서랍(700mm 고정)이 가구 밖으로 나간다(기준 2).
  await form(page).getByLabel('너비(mm)').fill('500')
  await form(page).getByLabel('깊이(mm)').fill('400')
  await form(page).getByLabel('높이(mm)').fill('600')
  await choose(page, () => form(page).getByRole('button', { name: '사진 더하기' }).press('Enter'), await productPhoto(page))
  const start = form(page).getByRole('button', { name: '사진으로 3D 부품 제안' })
  await expect(start).toBeEnabled()

  const run = async (reuse: boolean) => {
    await start.focus()
    await page.keyboard.press('Enter')
    const send = modal(page, SEND)
    if (!reuse) {
      await send.getByLabel('이 기능에서 이미지를 보내는 데 동의합니다').press('Space')
      await button(page, '동의하고 비용 보기').press('Enter')
    }
    const go = button(page, reuse ? '이전 결과 받기' : '분석 시작')
    if (reuse) await expect(send.getByText('같은 입력의 이전 결과를 다시 씁니다. 비용 없음')).toBeVisible()
    await expect(go).toBeEnabled()
    await go.press('Enter')
    const result = modal(page, RESULT)
    await expect(result).toBeVisible({ timeout: 15_000 })
    return result
  }

  const result = await run(false)
  const next = result.getByRole('figure', { name: '제안 모양' })
  await expect(next.getByRole('status')).toContainText('제안받은 부품이 치수에 맞지 않아 버렸습니다. 기본 모양을 그대로 둡니다.')
  await expect(next).toContainText('‘가운데 서랍’이(가) 가구 밖으로 나갑니다(너비 방향, 크기 500mm × 400mm × 600mm)')
  const rows = result.getByRole('list', { name: '양식 제안' }).getByRole('listitem')
  // 부품 제안은 없고 대표색만 남는다(치수는 모두 정해져 짐작하지 않는다).
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('대표 색')
  // 창이 화면 너비 안에 든다.
  const box = (await result.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  await shot(page, 'parts-rejected-phone')
  await rows.first().getByRole('checkbox').press('Space')
  await expect(rows.first().getByRole('checkbox')).not.toBeChecked()
  await result.getByRole('button', { name: '닫기', exact: true }).press('Enter')
  await expect(result).toHaveCount(0)
  // 기본 모양 그대로다.
  await expect(form(page).getByText(/직접 정한 부품/)).toHaveCount(0)

  // 같은 사진·같은 치수면 이전 결과를 비용 없이 받는다.
  const again = await run(true)
  await expect(again.getByRole('figure', { name: '제안 모양' }).getByRole('status')).toContainText('기본 모양을 그대로 둡니다')
  await again.getByRole('button', { name: '닫기', exact: true }).press('Enter')
  expect(problems).toEqual([])
})

test('로그인하지 않았으면 까닭과 기본 모양을 직접 고르는 길을 보인다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  await openNewForm(page)
  const parts = form(page).locator('.parts-start')
  await expect(parts.getByRole('button', { name: '사진으로 3D 부품 제안' })).toBeDisabled()
  await expect(parts.getByText(/로그인해야 쓸 수 있습니다\. ‘기본 모양 직접 고르기’으로 직접 할 수 있습니다\./)).toBeVisible()
  await parts.getByRole('button', { name: '기본 모양 직접 고르기' }).click()
  await expect(form(page).getByLabel('기본 모양')).toBeFocused()
  expect(problems).toEqual([])
})

test('서버 집: 서버 라이브러리의 가구 사진을 분석 입력으로만 올리고, 작업 목록은 양식에서 본다고 알린다', async ({ page }) => {
  const problems = watch(page)
  const title = `부품 시험 집 ${Date.now()}`
  await page.goto('/')
  await button(page, 'Google로 로그인').click()
  await login(page, 'ai-parts-server')
  await expect(page.getByText('로그인했습니다.')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await startExample(page)
  await page.getByLabel('집 이름').fill(title)
  await page.getByLabel('집 이름').press('Enter')
  await button(page, '내 집 목록으로').click()
  await button(page, `${title} 서버로 옮기기`).click()
  await page.getByRole('dialog').getByRole('button', { name: '옮기기', exact: true }).click()
  await expect(page.getByText('서버로 옮겼습니다.')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
  await expect(page.locator('.save.live')).toHaveText('실시간 연결됨', { timeout: 15_000 })
  const uploads: string[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/(ai\/inputs|library\/images|spaces\/[^/]+\/images)$/.test(new URL(r.url()).pathname)) uploads.push(new URL(r.url()).pathname.replace(/spaces\/[^/]+/, 'spaces/*')) })

  await openNewForm(page)
  await form(page).getByLabel('이름', { exact: true }).fill('서버 책상')
  await form(page).getByLabel('너비(mm)').fill('1400')
  await form(page).getByLabel('깊이(mm)').fill('700')
  await form(page).getByLabel('높이(mm)').fill('740')
  await choose(page, () => form(page).getByRole('button', { name: '사진 더하기' }).click(), await productPhoto(page))
  await expect(form(page).getByText('1/20장')).toBeVisible()
  expect(uploads).toEqual(['/api/library/images'])
  await form(page).getByRole('button', { name: '사진으로 3D 부품 제안' }).click()
  const send = modal(page, SEND)
  await send.getByLabel('이 기능에서 이미지를 보내는 데 동의합니다').check()
  await button(page, '동의하고 비용 보기').click()
  await expect(send.getByText(/^최대 \$0\.\d\d/)).toBeVisible()
  // 서버 집이어도 공간 이미지로 저장하지 않고 분석 입력으로만 올린다.
  expect(uploads).toEqual(['/api/library/images', '/api/ai/inputs'])
  await button(page, '분석 시작').click()
  const result = modal(page, RESULT)
  await expect(result).toBeVisible({ timeout: 15_000 })
  await expect(result.getByRole('figure', { name: '제안 모양' }).locator('[data-part=preview]')).toHaveAttribute('data-size', '1400x700x740')
  await result.getByRole('button', { name: /^고른 것 양식에 넣기/ }).click()
  await expect(result).toHaveCount(0)
  await expect(form(page).getByText('직접 정한 부품 6개로 그립니다.')).toBeVisible()
  await furniture(page).locator('.modal-actions').getByRole('button', { name: '닫기', exact: true }).click()
  await expect(furniture(page)).toHaveCount(0)

  await page.getByRole('button', { name: '메뉴' }).click()
  await page.getByRole('button', { name: 'AI 작업과 사용량' }).click()
  const jobs = page.getByRole('dialog', { name: 'AI 작업과 사용량' }).getByRole('listitem').filter({ hasText: '사진으로 3D 부품 제안' })
  await expect(jobs).toHaveCount(1)
  await expect(jobs.first()).toContainText('결과는 가구 등록 양식의 ‘사진으로 3D 부품 제안’에서 봅니다.')
  await expect(jobs.getByRole('button', { name: /제안 보기|다시 시도/ })).toHaveCount(0)
  expect(problems).toEqual([])
})
