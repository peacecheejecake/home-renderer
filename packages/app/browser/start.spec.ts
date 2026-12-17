import { expect, test, type Page } from '@playwright/test'
import { buildWithFaults, holdList, releaseList, serveFaults, setFault } from './faults.ts'
import { button, plan, saved, shot, startExample, storedHomes } from './support.ts'

test.beforeAll(async () => { await buildWithFaults() })

const choices = (page: Page) => page.getByRole('button', { name: /평면도로 시작|빈 집에서 시작|예시 집 둘러보기/ })

test('저장된 집을 읽기 전에는 처음 화면을 보이지 않고 새 집을 만들 수 없다', async ({ page }) => {
  await serveFaults(page)
  await startExample(page)
  await holdList(page)
  await page.goto('/')
  await page.reload()
  await expect(page.getByText('저장된 집을 확인하는 중입니다…')).toBeVisible()
  await expect(choices(page)).toHaveCount(0)
  await expect(page.getByText('어떻게 시작할까요?')).toHaveCount(0)
  await expect(button(page, '백업 파일 불러오기')).toBeDisabled()
  await shot(page, 'start-waiting')
  await releaseList(page)
  await expect(page.getByRole('heading', { name: '이어서 하기' })).toBeVisible()
  await expect(choices(page)).toHaveCount(3)
  await expect(page.getByText('어떻게 시작할까요?')).toHaveCount(0)
  expect(await storedHomes(page)).toHaveLength(1)
})

test('목록을 읽지 못하면 이유를 알리고, 다시 읽으면 집이 나온다', async ({ page }) => {
  await serveFaults(page)
  await startExample(page)
  await setFault(page, 'listHomes')
  await button(page, '내 집 목록으로').click()
  await expect(page.getByRole('alert')).toContainText('저장된 집의 목록을 읽지 못했습니다')
  await expect(choices(page)).toHaveCount(0)
  await shot(page, 'start-unreadable')
  await button(page, '다시 읽기').click()
  await expect(page.getByRole('alert')).toBeVisible()
  await setFault(page, null)
  await button(page, '다시 읽기').click()
  await expect(page.getByRole('heading', { name: '이어서 하기' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

for (const name of ['빈 집에서 시작', '예시 집 둘러보기']) {
  test(`‘${name}’을 빠르게 두 번 눌러도 집은 하나만 생긴다`, async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: new RegExp(name) }).dblclick()
    await expect(plan(page)).toBeVisible()
    await saved(page)
    expect(await storedHomes(page)).toHaveLength(1)
    // 화면이 바뀌기 전에 두 번 들어온 경우
    await button(page, '내 집 목록으로').click()
    await page.getByRole('button', { name: new RegExp(name) }).evaluate((element: HTMLElement) => { element.click(); element.click() })
    await expect(plan(page)).toBeVisible()
    await saved(page)
    expect(await storedHomes(page)).toHaveLength(2)
  })
}

test('‘평면도로 시작’을 빠르게 두 번 눌러도 파일 선택은 한 번만 뜨고, 취소 뒤에는 다시 열린다', async ({ page }) => {
  let opened = 0
  page.on('filechooser', () => { opened += 1 })
  await page.goto('/')
  const start = page.getByRole('button', { name: /평면도로 시작/ })
  await start.dblclick()
  await expect.poll(() => opened).toBe(1)
  await page.waitForTimeout(800)
  expect(opened).toBe(1)
  await start.click()
  await expect.poll(() => opened).toBe(2)
})
