import { expect, test, type Locator, type Page } from '@playwright/test'
import type { FurnitureItem, ItemUpdate, UpdateOrigin } from '../src/index.ts'

interface Demo {
  demo: {
    store: { load(id: string): Promise<{ item: FurnitureItem; revision: string } | undefined>; list(): Promise<{ id: string }[]> }
    external(id: string, update: ItemUpdate, origin?: UpdateOrigin): Promise<void>
    silent(id: string, update: ItemUpdate, origin?: UpdateOrigin): Promise<void>
    remove(id: string): Promise<void>
    bulk(count: number): Promise<void>
    slow(ms: number): void
    picked: { version: { name: string; size: unknown; furnitureId: string }; variant: { selection: unknown } }[]
    spaces: { name: string; size: unknown }[]
  }
}
type W = Window & Demo

const open = async (page: Page) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto('/')
  await expect(page.getByText('전체 5개')).toBeVisible()
  return errors
}
const load = (page: Page, id: string) => page.evaluate((id) => (window as unknown as W).demo.store.load(id).then((s) => s?.item), id)
const item = (page: Page, name: string | RegExp) => page.getByRole('list', { name: '찾은 가구' }).getByRole('button', { name })
const edit = async (page: Page, name: string | RegExp) => {
  await item(page, name).click()
  await page.getByRole('button', { name: '이 가구 고치기' }).click()
  await expect(page.getByRole('heading', { name: /고치기$/ })).toBeVisible()
}
const form = (page: Page) => page.locator('form.hrf-form')
const save = (page: Page) => form(page).getByRole('button', { name: /^(저장|등록)$/ })
const saved = (page: Page) => form(page).locator('[data-part=saved]')

/**
 * 다음 칸으로 옮기는 키. Safari(WebKit)는 기본 설정에서 Tab이 입력 칸만 옮겨 다니고,
 * 단추까지 가려면 Option+Tab을 쓴다. Option+Tab은 입력 칸에도 가므로 같은 순서를 모두 본다.
 */
const tabKey = (page: Page) => page.context().browser()?.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab'
/** 키보드만으로 대상까지 옮겨 간다. */
const tabTo = async (page: Page, target: Locator, max = 120) => {
  const key = tabKey(page)
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return
    await page.keyboard.press(key)
  }
  throw new Error('키보드로 닿지 못했습니다')
}

test('이름, 종류, 치수 범위, 색으로 찾는다. 치수와 색은 한 조합이 모두 만족해야 한다', async ({ page }) => {
  const errors = await open(page)
  await page.getByLabel('이름으로 찾기').fill('소 파')
  await expect(page.getByText('2개 찾음 (전체 5개)')).toBeVisible()
  await page.getByLabel('이름으로 찾기').fill('')
  await page.getByLabel('종류').selectOption({ label: '책장' })
  await expect(page.getByText('1개 찾음')).toBeVisible()
  await expect(item(page, /에이전트 책장/)).toBeVisible()
  await page.getByLabel('종류').selectOption({ label: '모든 종류' })
  await page.getByText('치수와 색으로 찾기').click()
  const width = page.getByRole('group', { name: '너비' })
  await width.getByLabel('최소(mm)').fill('2100')
  await page.getByLabel('색 (이름 또는 #rrggbb)').fill('그레이')
  // 카이 소파의 2190 그레이 조합만. 모듈 소파는 너비가 맞지만 그레이가 없다.
  await expect(page.getByText('1개 찾음')).toBeVisible()
  await expect(item(page, /카이 3인 소파/)).toContainText('너비 2190 · 색상 그레이')
  await page.getByLabel('색 (이름 또는 #rrggbb)').fill('블루')
  await expect(page.getByText('0개 찾음')).toBeVisible()
  expect(errors).toEqual([])
})

test('목록에 초안, 확인 필요, 추정 표시가 보인다', async ({ page }) => {
  await open(page)
  await expect(item(page, /이름만 적은 의자/)).toContainText('초안')
  await expect(item(page, /에이전트 책장/)).toContainText('확인 필요')
  await expect(item(page, /카이 3인 소파/)).toContainText('추정 치수')
})

test('휴대폰 크기에서 키보드만으로 가구를 등록한다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const errors = await open(page)
  await tabTo(page, page.getByRole('button', { name: '새 가구 등록' }))
  await page.keyboard.press('Enter')
  const f = form(page)
  await tabTo(page, f.getByLabel('이름', { exact: true }))
  await page.keyboard.type('키보드 책상')
  await tabTo(page, f.getByLabel('종류'))
  // 소파, 의자, 테이블·식탁, 책상 순서다.
  // 기본 select는 브라우저가 키보드로 고르게 해 준다. headless Chromium(macOS)은 펼친 목록에 키 입력을 보내지 못해
  // 키보드로 닿는 것까지만 확인하고 값은 직접 고른다.
  await f.getByLabel('종류').selectOption('desk')
  await expect(f.getByLabel('종류')).toHaveValue('desk')
  await tabTo(page, f.getByLabel('너비(mm)'))
  await page.keyboard.type('1200')
  await page.keyboard.press(tabKey(page))
  await tabTo(page, f.getByLabel('깊이(mm)'))
  await page.keyboard.type('600')
  await tabTo(page, f.getByLabel('높이(mm)'))
  await page.keyboard.type('740')
  await expect(f.locator('[data-part=preview]')).toHaveAttribute('data-size', '1200x600x740')
  await page.keyboard.press('Enter')
  await expect(saved(page)).toHaveText('저장했습니다')
  const list = await page.evaluate(() => (window as unknown as W).demo.store.list())
  const ids = list.map((e) => e.id).filter((id) => !['kai', 'table', 'modular', 'shelf', 'chair'].includes(id))
  expect(ids).toHaveLength(1)
  const created = await load(page, ids[0]!)
  expect(created).toMatchObject({ name: '키보드 책상', category: 'desk', size: { width: { mm: 1200 }, depth: { mm: 600 }, height: { mm: 740 } } })
  // 가로로 넘치지 않는다.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(errors).toEqual([])
})

test('이름만으로 초안을 저장하고 빠진 치수를 알린다', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '새 가구 등록' }).click()
  await form(page).getByLabel('이름', { exact: true }).fill('초안 장')
  await expect(form(page).locator('[data-part=draft-note]')).toContainText('너비, 깊이, 높이가 없어')
  await save(page).click()
  await expect(saved(page)).toContainText('초안으로 저장했습니다')
  await expect(item(page, /초안 장/)).toContainText('초안')
})

test('단위를 고르고, 종류에 비해 이상한 값은 되묻고 답하기 전에는 저장하지 않는다', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '새 가구 등록' }).click()
  const f = form(page)
  await f.getByLabel('이름', { exact: true }).fill('소파 단위')
  await f.getByLabel('종류').selectOption({ label: '소파' })
  await f.getByLabel('너비(mm)').fill('206')
  await f.getByLabel('깊이(mm)').fill('980')
  await f.getByLabel('높이(mm)').fill('800')
  const question = f.locator('[data-part=unit-question]')
  await expect(question).toContainText('너비 206mm는 너무 작습니다. 2060mm(206cm)인가요?')
  await expect(save(page)).toBeDisabled()
  // 조용히 바꾸지 않는다.
  await expect(f.getByLabel('너비(mm)')).toHaveValue('206')
  await question.getByRole('button', { name: '2,060mm로 바꾸기' }).click()
  await expect(f.getByLabel('너비(mm)')).toHaveValue('2060')
  await expect(question).toHaveCount(0)
  // cm로 바꾸면 이미 적은 값의 길이는 그대로이고, 새로 적는 값은 cm다.
  await f.getByLabel('적는 단위').selectOption('cm')
  await expect(f.getByLabel('너비(cm)')).toHaveValue('206')
  await f.getByLabel('깊이(cm)').fill('95.5')
  await expect(f.locator('[data-part=preview]')).toHaveAttribute('data-size', '2060x955x800')
  await f.getByLabel('높이(cm)').fill('8')
  await expect(question).toContainText('높이 80mm는 너무 작습니다')
  await question.getByRole('button', { name: '80mm가 맞습니다' }).click()
  await expect(save(page)).toBeEnabled()
  await f.getByLabel('높이(cm)').fill('8.25')
  await expect(f.getByRole('alert').filter({ hasText: '1mm보다 작은 자리' })).toBeVisible()
  await expect(save(page)).toBeDisabled()
})

test('옵션 값, 모듈 너비, 규칙 값도 종류에 비해 이상하면 되묻고 답하기 전에는 저장하지 않는다', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '새 가구 등록' }).click()
  const f = form(page)
  await f.getByLabel('이름', { exact: true }).fill('옵션 소파')
  await f.getByLabel('종류').selectOption({ label: '소파' })
  await f.getByLabel('깊이(mm)').fill('980')
  await f.getByLabel('높이(mm)').fill('800')
  await f.getByLabel('더할 옵션').selectOption({ label: '치수 (값 목록)' })
  await f.getByRole('button', { name: '옵션 더하기' }).click()
  const widths = f.locator('[data-option-editor=o1]')
  await widths.getByLabel(/값\(mm\)/).fill('206')
  await widths.getByRole('button', { name: '더하기' }).click()
  const question = f.locator('[data-part=unit-question]')
  await expect(question).toContainText('옵션 너비의 값: 너비 206mm는 너무 작습니다')
  await expect(save(page)).toBeDisabled()
  await question.getByRole('button', { name: '2,060mm로 바꾸기' }).click()
  await expect(widths.getByRole('list')).toContainText('2,060mm')
  await expect(question).toHaveCount(0)
  await expect(save(page)).toBeEnabled()
  // set 규칙의 값
  await f.getByLabel('더할 옵션').selectOption({ label: '선택 (색상, 재질 등)' })
  await f.getByRole('button', { name: '옵션 더하기' }).click()
  await f.locator('[data-option-editor=o2]').getByLabel('값 이름').fill('패브릭')
  await f.getByRole('button', { name: '규칙 더하기' }).click()
  await f.locator('[data-rule="1"]').getByLabel('값(mm)').fill('80')
  await expect(question).toContainText('규칙 1의 값: 높이 80mm는 너무 작습니다')
  await expect(save(page)).toBeDisabled()
  await question.getByRole('button', { name: '80mm가 맞습니다' }).click()
  await expect(save(page)).toBeEnabled()
  await save(page).click()
  await expect(saved(page)).toHaveText('저장했습니다')
})

test('모듈 하나의 너비를 cm로 적은 것 같으면 되묻는다', async ({ page }) => {
  await open(page)
  await edit(page, /모듈 소파/)
  const f = form(page)
  await f.getByLabel('모듈 하나의 너비(mm)').fill('90')
  const question = f.locator('[data-part=unit-question]')
  await expect(question).toContainText('옵션 모듈: 2개면 너비가 180mm라 너무 작습니다. 모듈 하나가 900mm인가요?')
  await expect(save(page)).toBeDisabled()
  await question.getByRole('button', { name: '900mm로 바꾸기' }).click()
  await expect(f.getByLabel('모듈 하나의 너비(mm)')).toHaveValue('900')
})

test('되묻기 알림은 칠 때마다 떴다 사라지지 않는다', async ({ page }) => {
  await open(page)
  await edit(page, /카이 3인 소파/)
  const f = form(page)
  await f.getByLabel('깊이(mm)').fill('')
  const seen: number[] = []
  for (const ch of '1000') {
    await f.getByLabel('깊이(mm)').press(ch)
    seen.push(await f.locator('[data-part=unit-question]').count())
  }
  expect(seen).toEqual([0, 0, 0, 0])
  await page.waitForTimeout(800)
  await expect(f.locator('[data-part=unit-question]')).toHaveCount(0)
  await expect(f.locator('[data-part=unit-question][role=alert]')).toHaveCount(0)
})

test('저장하는 동안 더 적은 것은 사라지지 않는다', async ({ page }) => {
  await open(page)
  await edit(page, /원목 식탁/)
  const f = form(page)
  await page.evaluate(() => (window as unknown as W).demo.slow(800))
  await f.getByLabel('이름', { exact: true }).fill('천천히 저장한 식탁')
  await save(page).click()
  await expect(f.getByRole('button', { name: '저장하는 중' })).toBeDisabled()
  await f.getByLabel('비고').fill('저장 중에 적은 비고')
  await expect(saved(page)).toHaveText('저장했습니다')
  await expect(f.getByLabel('비고')).toHaveValue('저장 중에 적은 비고')
  await expect(f.getByLabel('이름', { exact: true })).toHaveValue('천천히 저장한 식탁')
  expect(await load(page, 'table')).toMatchObject({ name: '천천히 저장한 식탁' })
  expect((await load(page, 'table'))!.note).toBeUndefined()
  // 남은 것이 고친 것으로 잡혀 다시 저장할 수 있다.
  await expect(save(page)).toBeEnabled()
  await page.evaluate(() => (window as unknown as W).demo.slow(0))
  await save(page).click()
  await expect(saved(page)).toHaveText('저장했습니다')
  expect(await load(page, 'table')).toMatchObject({ note: '저장 중에 적은 비고' })
})

test('입력란에 커서가 있어도 다른 곳에서 불러온 값을 보여준다', async ({ page }) => {
  await open(page)
  await edit(page, /원목 식탁/)
  const f = form(page)
  await f.getByLabel('너비(mm)').focus()
  await page.evaluate(() => (window as unknown as W).demo.external('table', { size: { width: { mm: 1700 } } }))
  await expect(saved(page)).toHaveText('다른 곳에서 바뀐 내용을 불러왔습니다')
  await expect(f.getByLabel('너비(mm)')).toHaveValue('1700')
  await expect(f.getByLabel('너비(mm)')).toBeFocused()
  // 잘못 적은 글은 적는 동안 지워지지 않는다.
  await f.getByLabel('너비(mm)').fill('17a')
  await expect(f.getByLabel('너비(mm)')).toHaveValue('17a')
})

test('치수를 바꾸면 평면과 정면 미리보기가 바로 바뀌고, 추정값은 표시가 다르다', async ({ page }) => {
  await open(page)
  await edit(page, /카이 3인 소파/)
  const f = form(page)
  const preview = f.locator('[data-part=preview]')
  await expect(preview).toHaveAttribute('data-size', '1890x980x800')
  await expect(preview.getByRole('img', { name: /정면: .*높이 800mm \(추정\)/ })).toBeVisible()
  await expect(preview.locator('[data-dashed]')).toHaveCount(1)
  // 기본 조합의 너비는 옵션이 정하므로 깊이를 바꿔 본다.
  await f.getByLabel('깊이(mm)').fill('')
  await expect(form(page).locator('[data-part=preview-empty]')).toBeVisible()
  await f.getByLabel('깊이(mm)').pressSequentially('95')
  await expect(preview).toHaveAttribute('data-size', '1890x95x800')
  await f.getByLabel('깊이(mm)').pressSequentially('0')
  await expect(preview).toHaveAttribute('data-size', '1890x950x800')
  await f.getByLabel('깊이(mm)').fill('1000')
  await expect(preview).toHaveAttribute('data-size', '1890x1000x800')
  await f.getByLabel('추정 (사진만 보고 짐작)').nth(2).uncheck()
  await expect(preview.locator('[data-dashed]')).toHaveCount(0)
})

test('에이전트가 채운 값은 확인 필요로 보이고 확인하면 사용자 값이 된다', async ({ page }) => {
  await open(page)
  await edit(page, /에이전트 책장/)
  const f = form(page)
  await expect(f.locator('[data-part=ai-notice]')).toContainText('이름')
  await expect(f.locator('[data-axis=width]')).toContainText('확인 필요')
  await f.getByRole('button', { name: '너비 확인' }).click()
  await expect(f.locator('[data-axis=width]')).not.toContainText('확인 필요')
  await save(page).click()
  await expect(saved(page)).toHaveText('저장했습니다')
  const stored = await load(page, 'shelf')
  expect(stored!.size.width?.source).toBe('user')
  expect(stored!.size.depth?.source).toBe('ai')
  expect(stored!.provenance?.note?.source).toBe('ai')
  await f.getByRole('button', { name: '모두 확인' }).click()
  await save(page).click()
  await expect(saved(page)).toHaveText('저장했습니다')
  const all = await load(page, 'shelf')
  expect(all!.provenance).toMatchObject({ mount: { source: 'document' } })
  expect(Object.values(all!.provenance ?? {}).some((p) => p?.source === 'ai')).toBe(false)
  expect(['width', 'depth', 'height'].map((a) => all!.size[a as 'width']?.source)).toEqual(['user', 'user', 'user'])
})

test('옵션 값을 지울 때 쓰는 규칙과 저장한 변형을 알리고, 확인하면 함께 고친다', async ({ page }) => {
  await open(page)
  await page.evaluate(() => (window as unknown as W).demo.external('kai', {
    rules: [
      { id: '1', when: [{ option: 'w', values: [2190] }], type: 'set', axis: 'depth', value: 1000 },
      { id: '2', when: [{ option: 'w', values: [1890, 2190] }, { option: 'c', values: ['gray'] }], type: 'add', axis: 'height', value: 10 },
    ],
  }))
  await edit(page, /카이 3인 소파/)
  const f = form(page)
  await f.getByRole('button', { name: '너비 2,190mm 지우기' }).click()
  const confirm = f.locator('[data-part=remove-confirm]')
  await expect(confirm).toContainText('규칙 1, 규칙 2')
  await expect(confirm).toContainText('넓은 그레이')
  await confirm.getByRole('button', { name: '취소' }).click()
  await expect(f.getByRole('button', { name: '너비 2,190mm 지우기' })).toBeVisible()
  await f.getByRole('button', { name: '너비 2,190mm 지우기' }).click()
  await confirm.getByRole('button', { name: '함께 고치고 지우기' }).click()
  await expect(f.getByRole('button', { name: '너비 2,190mm 지우기' })).toHaveCount(0)
  await save(page).click()
  await expect(saved(page)).toHaveText('저장했습니다')
  const stored = await load(page, 'kai')
  expect(stored!.rules.map((r) => r.id)).toEqual(['2'])
  expect(stored!.rules[0]!.when[0]).toEqual({ option: 'w', values: [1890] })
  expect(stored!.variants).toEqual([])
  // 쓰는 것이 없으면 묻지 않고 지운다.
  await f.getByRole('button', { name: '색상 화이트 지우기' }).click()
  await expect(confirm).toHaveCount(0)
})

test('옵션과 규칙을 만들어 높이가 바뀌는 가구를 등록하고 변형을 고른다', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '새 가구 등록' }).click()
  const f = form(page)
  await f.getByLabel('이름', { exact: true }).fill('규칙 식탁')
  await f.getByLabel('종류').selectOption({ label: '테이블·식탁' })
  await f.getByLabel('너비(mm)').fill('1600')
  await f.getByLabel('깊이(mm)').fill('800')
  await f.getByLabel('높이(mm)').fill('750')
  await f.getByLabel('더할 옵션').selectOption({ label: '선택 (색상, 재질 등)' })
  await f.getByRole('button', { name: '옵션 더하기' }).click()
  const option = f.locator('[data-option-editor=o1]')
  await option.getByLabel('선택 (색상, 재질 등) 이름').fill('상판')
  await option.getByLabel('값 이름').fill('원목')
  await option.getByRole('button', { name: '값 더하기' }).click()
  await option.getByLabel('값 이름').nth(1).fill('세라믹')
  await f.getByRole('button', { name: '규칙 더하기' }).click()
  const rule = f.locator('[data-rule="1"]')
  await rule.getByLabel('세라믹').check()
  await rule.getByLabel('원목').uncheck()
  await rule.getByLabel('값(mm)').fill('740')
  // 너비 목록 옵션
  await f.getByLabel('더할 옵션').selectOption({ label: '치수 (값 목록)' })
  await f.getByRole('button', { name: '옵션 더하기' }).click()
  const widths = f.locator('[data-option-editor=o2]')
  await widths.getByLabel('정하는 치수').selectOption({ label: '너비' })
  await widths.getByLabel(/값\(mm\)/).fill('1400')
  await widths.getByLabel(/값\(mm\)/).press('Enter')
  await widths.getByLabel(/값\(mm\)/).fill('1800')
  await widths.getByRole('button', { name: '더하기' }).click()
  await expect(widths.getByRole('list')).toContainText('1,400mm')
  await save(page).click()
  await expect(saved(page)).toHaveText('저장했습니다')
  await item(page, /규칙 식탁/).click()
  const picker = page.locator('.hrf-picker')
  await expect(picker.locator('[data-part=result]')).toContainText('1400 × 800 × 750mm')
  await picker.getByLabel('세라믹').check()
  await picker.getByRole('combobox', { name: '너비' }).selectOption('1800')
  await expect(picker.locator('[data-part=result]')).toContainText('1800 × 800 × 740mm')
  await expect(picker.locator('[data-part=preview]')).toHaveAttribute('data-size', '1800x800x740')
  await picker.getByRole('button', { name: '이 변형으로 고르기' }).click()
  const picked = await page.evaluate(() => (window as unknown as W).demo.picked.at(-1)!.version)
  expect(picked).toMatchObject({ name: '규칙 식탁 (상판 세라믹 · 너비 1800)', size: { width: 1800, depth: 800, height: 740 } })
})

test('범위 옵션의 칸을 지우고 새 값을 적을 수 있다', async ({ page }) => {
  await open(page)
  await page.evaluate(() => (window as unknown as W).demo.bulk(1))
  await item(page, /가구 0 sofa/).click()
  const picker = page.locator('.hrf-picker')
  const height = picker.getByLabel('높이(mm)')
  await expect(height).toHaveAttribute('placeholder', '기본 600')
  await expect(picker.locator('[data-part=result]')).toContainText('× 600mm')
  await height.fill('700')
  await expect(picker.locator('[data-part=result]')).toContainText('× 700mm')
  await height.press('Backspace')
  await height.press('Backspace')
  await height.press('Backspace')
  await expect(height).toHaveValue('')
  await height.pressSequentially('900')
  await expect(height).toHaveValue('900')
  await expect(picker.locator('[data-part=result]')).toContainText('× 900mm')
  await height.fill('905')
  await expect(picker.getByText('600mm부터 1,200mm까지 10mm 간격')).toHaveClass('hrf-problem')
})

test('놓을 수 없는 조합은 이유를 보여주고 고르지 못한다. 모듈 개수는 너비를 정한다', async ({ page }) => {
  await open(page)
  await item(page, /모듈 소파/).click()
  const picker = page.locator('.hrf-picker')
  await picker.getByLabel('모듈').selectOption('3')
  await expect(picker.locator('[data-part=result]')).toContainText('2700 × 1000 × 750mm')
  await item(page, /이름만 적은 의자/).click()
  await expect(picker.locator('[data-part=error]')).toContainText('너비, 깊이, 높이가 없어 놓을 수 없습니다')
  await expect(picker.getByRole('button', { name: '이 변형으로 고르기' })).toBeDisabled()
})

test('입력 중 다른 탭이나 에이전트가 같은 가구를 바꾸면 덮어쓰지 않고 고르게 한다', async ({ page }) => {
  const errors = await open(page)
  await edit(page, /원목 식탁/)
  const f = form(page)
  await f.getByLabel('이름', { exact: true }).fill('내가 고친 식탁')
  await page.evaluate(() => (window as unknown as W).demo.external('table', { note: '다른 탭 비고', name: '다른 탭 이름' }))
  const conflict = f.locator('[data-part=conflict]')
  await expect(conflict).toContainText('다른 곳에서 바꾼 항목: 이름, 비고')
  await expect(conflict).toContainText('내가 고친 항목: 이름')
  await expect(save(page)).toBeDisabled()
  await conflict.getByRole('button', { name: '바뀐 내용에 내 수정 얹기' }).click()
  await expect(f.getByText('양쪽이 모두 고친 항목은 내 값이 됩니다: 이름')).toBeVisible()
  await expect(f.getByLabel('비고')).toHaveValue('다른 탭 비고')
  await save(page).click()
  await expect(saved(page)).toHaveText('저장했습니다')
  expect(await load(page, 'table')).toMatchObject({ name: '내가 고친 식탁', note: '다른 탭 비고' })

  // 알림 없이 바뀐 것은 저장할 때 알아챈다. 이번에는 바뀐 내용을 고른다.
  await f.getByLabel('비고').fill('내 비고')
  await page.evaluate(() => (window as unknown as W).demo.silent('table', { link: 'https://agent.example' }, { source: 'ai' }))
  await save(page).click()
  await expect(conflict).toContainText('다른 곳에서 바꾼 항목: 상품 링크')
  await conflict.getByRole('button', { name: '내 수정 버리고 바뀐 내용 보기' }).click()
  await expect(f.getByLabel('비고')).toHaveValue('다른 탭 비고')
  await expect(f.getByLabel('상품 링크 (http, https)')).toHaveValue('https://agent.example')
  expect(await load(page, 'table')).toMatchObject({ note: '다른 탭 비고' })

  // 고친 것이 없으면 새 내용을 그대로 불러온다.
  await page.evaluate(() => (window as unknown as W).demo.external('table', { note: '세 번째' }))
  await expect(saved(page)).toHaveText('다른 곳에서 바뀐 내용을 불러왔습니다')
  await expect(f.getByLabel('비고')).toHaveValue('세 번째')

  // 적는 동안 지워지면 다시 만들지 고른다.
  await f.getByLabel('비고').fill('지워지기 전')
  await page.evaluate(() => (window as unknown as W).demo.remove('table'))
  await expect(conflict).toContainText('다른 곳에서 이 가구를 지웠습니다')
  await conflict.getByRole('button', { name: '내 입력으로 다시 만들기' }).click()
  await save(page).click()
  await expect(saved(page)).toHaveText('저장했습니다')
  expect(await load(page, 'table')).toMatchObject({ name: '내가 고친 식탁', note: '지워지기 전' })
  expect(errors).toEqual([])
})

test('상품 링크는 http와 https만 받고 새 창으로 연다', async ({ page }) => {
  await open(page)
  await edit(page, /카이 3인 소파/)
  const f = form(page)
  const link = f.getByRole('link', { name: '새 창으로 열기' })
  await expect(link).toHaveAttribute('href', 'https://example.com/kai')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'example.com']) {
    await f.getByLabel('상품 링크 (http, https)').fill(bad)
    await expect(f.getByText('http:// 또는 https://로 시작하는 주소만 됩니다')).toBeVisible()
    await expect(link).toHaveCount(0)
    await expect(save(page)).toBeDisabled()
  }
  await page.context().route('http://shop.example/**', (route) => route.fulfill({ body: 'shop', contentType: 'text/plain' }))
  await f.getByLabel('상품 링크 (http, https)').fill('http://shop.example/a')
  await expect(link).toHaveAttribute('href', 'http://shop.example/a')
  const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()])
  expect(popup.url()).toContain('shop.example')
  await popup.close()
})

test('사진 여러 장을 묶고 대표를 고르고, 사진을 보면서 치수를 적고, 잘라 쓴다', async ({ page }) => {
  const errors = await open(page)
  await page.getByRole('button', { name: '새 가구 등록' }).click()
  const f = form(page)
  await f.getByLabel('이름', { exact: true }).fill('사진 장')
  await f.getByRole('button', { name: '사진 더하기' }).click()
  const photos = f.getByRole('list', { name: '이 가구의 사진' })
  await expect(photos.getByRole('listitem')).toHaveCount(2)
  // 처음 넣은 사진이 대표이고, 하나를 크게 띄워 둔다.
  await expect(photos.getByRole('radio', { name: '대표 사진' }).first()).toBeChecked()
  const viewer = f.locator('[data-part=viewer]')
  await expect(viewer.getByRole('img')).toBeVisible()
  await photos.getByRole('radio', { name: '대표 사진' }).nth(1).check()
  // 사진을 보는 채로 치수 입력란이 함께 보인다.
  await f.getByLabel('너비(mm)').fill('900')
  await expect(viewer.getByRole('img')).toBeInViewport()
  await expect(f.getByLabel('너비(mm)')).toBeInViewport()
  // 자르기: 키보드로 영역을 적는다.
  await photos.getByRole('button', { name: '사진 1 자르기' }).click()
  const dialog = page.getByRole('dialog', { name: '사진 자르기' })
  await expect(dialog.getByLabel('왼쪽(px)')).toBeFocused()
  await dialog.getByLabel('위(px)').fill('24')
  await dialog.getByLabel('높이(px)').fill('276')
  // 초점이 대화상자 밖으로 빠지지 않는다.
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press(tabKey(page))
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  }
  await dialog.getByRole('button', { name: '자르기' }).click()
  await expect(dialog).toHaveCount(0)
  // 닫히면 연 버튼으로 초점이 돌아간다(자른 사진은 끝에 붙으므로 Escape로 닫는 경우를 본다).
  await photos.getByRole('button', { name: '사진 1 자르기' }).click()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(photos.getByRole('button', { name: '사진 1 자르기' })).toBeFocused()
  await expect(photos.getByRole('listitem')).toHaveCount(2)
  await save(page).click()
  await expect(saved(page)).toContainText('저장했습니다')
  const list = await page.evaluate(() => (window as unknown as W).demo.store.list())
  const id = list.map((e) => e.id).find((i) => !['kai', 'table', 'modular', 'shelf', 'chair'].includes(i))!
  const stored = await load(page, id)
  expect(stored!.photos).toHaveLength(2)
  expect(stored!.photos.some((p) => p.width === 400 && p.height === 276)).toBe(true)
  // 대표로 고른 두 번째 사진은 자르지 않았으므로 그대로다.
  expect(stored!.primaryPhoto).toBe(stored!.photos[0]!.imageId)
  // 빼기
  await f.getByRole('button', { name: '사진 1 빼기' }).click()
  await expect(photos.getByRole('listitem')).toHaveCount(1)
  await expect(photos.getByRole('radio', { name: '대표 사진' })).toBeChecked()
  expect(errors).toEqual([])
})

test('휴대폰에서도 사진을 띄운 채 아래쪽 치수를 적을 수 있다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  await edit(page, /카이 3인 소파/)
  const f = form(page)
  await f.getByRole('button', { name: '사진 1 보며 적기' }).click()
  const viewer = f.locator('[data-part=viewer]').getByRole('img')
  for (const label of ['높이(mm)', '참고 치수 더하기']) {
    const target = label.endsWith('(mm)') ? f.getByLabel(label) : f.getByRole('button', { name: label })
    await target.scrollIntoViewIfNeeded()
    await expect(target).toBeInViewport()
    await expect(viewer).toBeInViewport()
    // 사진이 입력란을 가리지 않는다.
    const [a, b] = [await viewer.boundingBox(), await target.boundingBox()]
    expect(a!.y + a!.height).toBeLessThanOrEqual(b!.y + 1)
  }
  expect((await viewer.boundingBox())!.height).toBeLessThanOrEqual(844 / 3 + 1)
})

test('빈 공간을 만들고 들어가는 가구를 찾는다. 90도 돌려야 들어가면 알린다', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '빈 공간 만들기' }).click()
  const space = page.locator('form.hrf-space')
  await space.getByLabel('이름').fill('창가 자리')
  await space.getByLabel('너비(mm)').fill('1000')
  await space.getByLabel('깊이(mm)').fill('2000')
  await space.getByLabel('높이(mm)').fill('2400')
  await space.getByRole('button', { name: '빈 공간 만들기' }).click()
  expect(await page.evaluate(() => (window as unknown as W).demo.spaces.at(-1))).toEqual({ name: '창가 자리', size: { width: 1000, depth: 2000, height: 2400 } })
  const fits = page.locator('.hrf-fits')
  await expect(fits.locator('[data-part=fit-count]')).toContainText('치수가 없어 뺀 가구 1개')
  await expect(fits.getByRole('button', { name: /1890 × 980 × 800.*90도 돌려서/ }).first()).toBeVisible()
  await fits.getByText('여유 두기').click()
  await fits.getByLabel('깊이 여유(mm)').fill('200')
  await expect(fits.getByRole('button', { name: /2190 × 980/ })).toHaveCount(0)
})

test('가구 300개에서도 검색이 끊기지 않는다', async ({ page }) => {
  await open(page)
  await page.evaluate(() => (window as unknown as W).demo.bulk(300))
  await expect(page.getByText('전체 305개')).toBeVisible()
  await page.getByText('치수와 색으로 찾기').click()
  // 치수와 색을 함께 걸면 가구마다 조합을 늘어놓는다. 가장 무거운 검색이다.
  await page.getByLabel('색 (이름 또는 #rrggbb)').fill('오크')
  const box = page.getByLabel('이름으로 찾기')
  const longest = await page.evaluate(async () => {
    // 한 글자를 칠 때마다 다음 프레임까지 걸린 시간 중 가장 긴 것
    const input = document.querySelector<HTMLInputElement>('input[type=search]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    let worst = 0
    for (const text of ['가', '가구', '가구 ', '가구 1', '가구 12']) {
      const start = performance.now()
      setter.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(requestAnimationFrame)
      worst = Math.max(worst, performance.now() - start)
    }
    return worst
  })
  await expect(box).toHaveValue('가구 12')
  await expect(page.getByText(/^\d+개 찾음/)).toBeVisible()
  const sized = await page.evaluate(async () => {
    const input = [...document.querySelectorAll<HTMLInputElement>('input')].find((i) => i.labels?.[0]?.textContent === '최소(mm)')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    const start = performance.now()
    setter.call(input, '1000')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(requestAnimationFrame)
    return performance.now() - start
  })
  console.log(`300개 검색: 글자 하나 최대 ${longest.toFixed(1)}ms, 치수 조건 ${sized.toFixed(1)}ms`)
  expect(longest).toBeLessThan(100)
  expect(sized).toBeLessThan(100)
})
