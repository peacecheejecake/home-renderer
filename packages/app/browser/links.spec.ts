import { expect, test, type Page } from '@playwright/test'
import { button, startExample } from './support.ts'

/**
 * 앱 밖으로 여는 링크는 platform.links.openExternal을 거친다(M5-12 기준 1). 웹 구현은 window.open이므로 그것을 바꿔 끼워
 * 부른 값을 남기고, 새 창도 이 페이지 이동도 없는지 본다. 웹뷰 앱은 같은 자리에서 시스템 브라우저로 연다.
 */
async function recordOpens(page: Page) {
  await page.evaluate(() => {
    const calls: unknown[][] = []
    ;(window as unknown as { opened: unknown[][] }).opened = calls
    window.open = (...args: unknown[]) => { calls.push(args); return null }
  })
  return () => page.evaluate(() => (window as unknown as { opened: unknown[][] }).opened)
}

async function menu(page: Page, item: string) {
  await button(page, '메뉴').click()
  await page.getByRole('group', { name: '메뉴' }).getByRole('button', { name: item, exact: true }).click()
}

test('메모 속 주소를 누르면 platform으로 열고 이 페이지는 그대로다', async ({ page }) => {
  await startExample(page)
  const opened = await recordOpens(page)
  const url = page.url()
  await menu(page, '메모')
  const memos = page.locator('dialog.memos')
  await memos.getByPlaceholder('메모 내용').fill('참고 https://shop.example/desk?c=1 끝')
  await memos.getByRole('button', { name: '메모 저장' }).click()
  const link = memos.getByRole('region', { name: '메모 목록' }).getByRole('link', { name: 'https://shop.example/desk?c=1' })
  await link.click()
  expect(await opened()).toEqual([['https://shop.example/desk?c=1', '_blank', 'noopener,noreferrer']])
  expect(page.context().pages()).toHaveLength(1)
  expect(page.url()).toBe(url)

  // 모든 메모 화면도 같다.
  await memos.getByRole('button', { name: '닫기' }).last().click()
  await page.goto('/#/memos')
  const again = await recordOpens(page)
  await page.getByRole('region', { name: '메모 목록' }).getByRole('link', { name: 'https://shop.example/desk?c=1' }).click()
  expect(await again()).toEqual([['https://shop.example/desk?c=1', '_blank', 'noopener,noreferrer']])
  expect(page.context().pages()).toHaveLength(1)
})

test('가구 양식의 상품 링크를 누르면 platform으로 연다', async ({ page }) => {
  await startExample(page)
  const opened = await recordOpens(page)
  await page.getByRole('button', { name: '가구', exact: true }).click()
  const dialog = page.locator('dialog.furniture-dialog')
  await dialog.getByRole('button', { name: '새 가구 등록' }).click()
  await dialog.getByLabel('상품 링크 (http, https)').fill('https://shop.example/sofa')
  await dialog.getByRole('link', { name: '새 창으로 열기' }).click()
  expect(await opened()).toEqual([['https://shop.example/sofa', '_blank', 'noopener,noreferrer']])
  expect(page.context().pages()).toHaveLength(1)
})
