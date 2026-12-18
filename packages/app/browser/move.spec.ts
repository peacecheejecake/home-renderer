import { expect, test, type Page } from '@playwright/test'
import { button, choose, planImage, saved, shot, storedHomes, watch } from './support.ts'

/** 가짜 로그인(개발 설정의 서버)으로 끝까지 로그인한다. */
async function login(page: Page, sub: string) {
  await button(page, 'Google로 로그인').click()
  await expect(page.getByRole('heading', { name: '가짜 로그인(시험용)' })).toBeVisible()
  await page.getByLabel('sub').fill(sub)
  await page.getByLabel('이름').fill(sub)
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
  await expect(page.getByText(`${sub} (${sub}@example.com)로 로그인했습니다.`)).toBeVisible()
}

/** 평면도로 시작한 집 하나(이미지 한 장)를 만들고 목록으로 돌아온다. */
async function homeWithPlan(page: Page) {
  await choose(page, () => page.getByRole('button', { name: /평면도로 시작/ }).click(), await planImage(page))
  await button(page, '적용').click()
  await saved(page)
  await button(page, '내 집 목록으로').click()
  await expect(page.getByRole('heading', { name: '이어서 하기' })).toBeVisible()
}

test('로그인하지 않으면 로그인 안내만 나오고, 오류 없이 이 기기의 집을 쓴다', async ({ page }) => {
  const problems = watch(page)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '서버의 집' })).toBeVisible()
  await expect(page.getByText('서울에 있는 서버로 옮겨')).toBeVisible()
  await expect(page.getByRole('button', { name: /서버로 옮기기$/ })).toHaveCount(0)
  await shot(page, 'server-signed-out')
  expect(problems).toEqual([])
})

test('로그인해 집을 서버로 옮기면 서버 목록에 나오고, 이 기기의 집은 그대로 열린다', async ({ page }) => {
  const problems = watch(page)
  await page.goto('/')
  await homeWithPlan(page)
  await login(page, 'mover')
  const local = (await storedHomes(page)).find((h) => h.name.startsWith('home:'))!

  await page.getByRole('button', { name: '우리 집 서버로 옮기기' }).click()
  const dialog = page.getByRole('dialog', { name: '‘우리 집’을(를) 서버로 옮기기' })
  // 무엇이 어느 지역의 서버로 가는지 먼저 알린다(기준 6).
  await expect(dialog).toContainText('서울에 있는 서버로 보내 mover@example.com 계정의 집으로 만듭니다')
  await expect(dialog).toContainText('평면도 배경 1장, 방 사진 0장, 가구 대표 사진 0장')
  await shot(page, 'server-move-confirm')
  await dialog.getByRole('button', { name: '옮기기', exact: true }).click()
  await expect(page.getByText('‘우리 집’을(를) 서버로 옮겼습니다.')).toBeVisible()
  await expect(dialog).toHaveCount(0)

  const servers = page.getByRole('list', { name: '서버의 집 목록' })
  await expect(servers.getByRole('listitem')).toHaveCount(1)
  await expect(servers).toContainText('우리 집')
  await expect(servers.getByRole('button', { name: '우리 집 열기' })).toContainText('눌러서 함께 편집')
  await expect(page.locator('.homes li', { hasText: '서버로 옮김' })).toHaveCount(1)
  await shot(page, 'server-moved')
  // 이미 옮긴 집은 옮겼다고 알리지 않고, 다시 옮기면 서버에 집을 하나 더 만든다고 먼저 묻는다.
  await page.getByRole('button', { name: '우리 집 서버로 다시 옮기기' }).click()
  await expect(dialog).toContainText('이미 서버로 옮겼습니다')
  await expect(dialog.getByRole('button', { name: '새로 옮기기' })).toBeVisible()
  await dialog.getByRole('button', { name: '취소' }).click()
  await expect(dialog).toHaveCount(0)

  // 서버의 첫 커밋에 같은 장면과 평면도 이미지가 있다.
  const { moves } = await (await page.request.get('/api/moves')).json() as { moves: { spaceId: string; commitId: string; state: string }[] }
  expect(moves).toHaveLength(1)
  expect(moves[0]!.state).toBe('done')
  const commit = await (await page.request.get(`/api/spaces/${moves[0]!.spaceId}/commits/${moves[0]!.commitId}`)).json() as { scene: typeof local.scene }
  expect(commit.scene).toEqual(local.scene)
  const imageId = Object.values(local.scene.levels)[0]!.underlay!.imageId
  const urls = await (await page.request.post(`/api/spaces/${moves[0]!.spaceId}/images/urls`, {
    data: { ids: [imageId] }, headers: { origin: new URL(page.url()).origin },
  })).json() as { images: Record<string, { status: string }> }
  expect(urls.images[imageId]!.status).toBe('ok')

  // 로그아웃해도 이 기기의 집은 열린다(기준 5).
  await button(page, '로그아웃').click()
  await expect(button(page, 'Google로 로그인')).toBeVisible()
  await page.locator('.home-open').first().click()
  await expect(page.locator('.save')).toBeVisible()
  expect(problems).toEqual([])
})

test('서버에 닿지 않아도 이 기기의 집 목록과 집은 그대로다(기준 5)', async ({ page }) => {
  await page.goto('/')
  await homeWithPlan(page)
  await page.route('**/api/session', (route) => route.abort('connectionrefused'))
  await page.reload()
  await expect(page.getByText('서버에 닿지 않습니다.')).toBeVisible()
  await expect(page.locator('.homes li')).toHaveCount(1)
  await page.unroute('**/api/session')
  await button(page, '다시 확인').click()
  await expect(button(page, 'Google로 로그인')).toBeVisible()
  await page.locator('.home-open').first().click()
  await expect(page.locator('.save')).toBeVisible()
})
