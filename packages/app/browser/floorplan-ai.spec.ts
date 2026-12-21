import { expect, test, type Page } from '@playwright/test'
import { button, choose, planImage, saved, shot, side, storedScene, watch } from './support.ts'

/**
 * 평면도 자동 인식(M4-7). 시험 서버는 개발 설정의 가짜 AI(HOME_RENDERER_AI_FAKE)라 바깥으로 요청하지 않는다.
 * 가짜 전송은 FLOORPLAN에 보낸 이미지 크기에 맞춘 시험 평면도(floorplan/testing의 syntheticFloorplanResponse)를 답한다:
 * 9000×6000mm 집, 방 3개(거실, 침실, 욕실), 치수 5개(아래쪽 8500은 맞지 않음), 신뢰도가 낮은 벽 하나(0.4)와 미닫이문 하나(0.3). 설비(변기)는 신뢰도와 관계없이 늘 '확인 필요'로 표시한다.
 */

const dialog = (page: Page) => page.getByRole('dialog')
const mainPlan = (page: Page) => page.locator('.pane.plan').getByRole('application', { name: '평면도' })
const suggestionRow = (page: Page, name: string | RegExp) => dialog(page).getByRole('list', { name: '제안 목록' }).getByRole('listitem').filter({ hasText: name })
const WARNING = '축척 제안을 빼면 초안이 평면도 그림과 어긋납니다'

async function login(page: Page, sub: string) {
  await expect(page.getByRole('heading', { name: '가짜 로그인(시험용)' })).toBeVisible()
  await page.getByLabel('sub').fill(sub)
  await page.getByLabel('이름').fill(sub)
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
}

test('배경을 깐 빈 집에서 인식하고, 제안 층을 보며 골라 적용하면 신뢰도 낮음 표시가 남고 고치면 사라진다', async ({ page }) => {
  const problems = watch(page)
  await page.goto('/')
  await page.getByRole('button', { name: /빈 집에서/ }).click()
  // 빈 집에서는 '다음 할 일' 안내에도 같은 단추가 있다.
  await choose(page, () => page.getByRole('region', { name: '다음 할 일' }).getByRole('button', { name: '평면도 올리기' }).click(), await planImage(page))
  await button(page, '적용').click()
  await expect.poll(async () => Object.values((await storedScene(page)).levels)[0]!.underlay, { timeout: 15_000 }).toBeDefined()
  await saved(page)

  // 배경이 있는 층의 화면에 단추가 있다. 로그인하지 않았으면 이유와 수동으로 하는 길을 보인다.
  const start = side(page).getByRole('region', { name: '평면도 자동 인식' })
  await expect(start.getByRole('button', { name: '평면도 자동 인식' })).toBeDisabled()
  await expect(start.getByText(/로그인해야 쓸 수 있습니다/)).toBeVisible()
  await expect(start.getByRole('button', { name: '벽 직접 그리기' })).toBeVisible()
  await start.getByRole('button', { name: '로그인' }).click()
  await login(page, 'ai-plan')
  await expect(mainPlan(page).locator('> g').first()).toBeAttached()

  await start.getByRole('button', { name: '평면도 자동 인식' }).click()
  await expect(dialog(page).getByRole('heading', { name: '평면도 자동 인식: 보내기 전 확인' })).toBeVisible()
  await expect(dialog(page).getByText(/평면도 그림이\(가\) 분석에 쓰도록/).first()).toBeVisible()
  await dialog(page).getByLabel('이 기능에서 이미지를 보내는 데 동의합니다').check()
  await button(page, '동의하고 비용 보기').click()
  await expect(dialog(page).getByText(/^최대 \$0\.\d\d/)).toBeVisible()
  await button(page, '분석 시작').click()
  await dialog(page).getByRole('button', { name: '평면도 자동 인식 제안 보기' }).click({ timeout: 15_000 })
  await expect(dialog(page).getByRole('heading', { name: '평면도 자동 인식 제안' })).toBeVisible()

  // 축척 제안과 치수(기준 2)
  const result = dialog(page).getByRole('region', { name: '평면도 인식 결과' })
  await expect(result.getByText(/읽은 치수로 축척 [\d.]+mm\/픽셀을 제안합니다/)).toBeVisible()
  await result.getByText('읽은 치수 5개, 맞지 않는 치수 1개').click()
  await expect(result.getByText('축척에 씀')).toHaveCount(4)
  await expect(result.getByText('다른 치수와 맞지 않음')).toHaveCount(1)
  await expect(result.getByRole('list', { name: '맞지 않는 치수' })).toContainText("치수 '8,500'가 다른 치수와 맞지 않습니다(도면 길이로는 약 9000mm).")
  // 문·창 행은 종류와 폭으로 구분된다.
  await expect(suggestionRow(page, '새 여닫이문: 폭 900mm')).toHaveCount(1)
  await expect(suggestionRow(page, '새 창: 폭 1,500mm')).toHaveCount(1)
  await expect(suggestionRow(page, '새 미닫이문: 폭 800mm')).toContainText('(낮음)')
  // 초안이 제안 층으로 보인다. 신뢰도 낮음은 다른 색과 무늬(기준 1)
  const preview = result.getByRole('application', { name: '평면도' })
  await expect(preview.locator('[data-part=emphasis][data-tone=added]').first()).toBeAttached()
  // 벽 0.4(기준 0.7), 미닫이문 0.3(기준 0.4), 변기(설비는 늘). 여닫이문 0.85와 창 0.9는 아니다.
  await expect(preview.locator('[data-part=emphasis][data-tone=uncertain]')).toHaveCount(3)
  await expect(suggestionRow(page, /신뢰도 \d+%\(낮음\)/)).toHaveCount(2)
  // 설비는 높은 신뢰도 옆에 '낮음'이 붙어 모순으로 읽히지 않게 '확인 필요'로 적는다.
  await expect(suggestionRow(page, '새 설비: 변기')).toContainText(/신뢰도 \d+%\(확인 필요\)/)
  await expect(suggestionRow(page, '새 여닫이문: 폭 900mm')).not.toContainText('(낮음)')
  await expect(result.getByText('벽 70%·방 50%·문·창 40% 미만', { exact: false })).toBeVisible()
  await shot(page, 'floorplan-suggestions')

  // 축척 항목을 빼면 경고한다(M4-6에서 넘어온 것).
  const scale = suggestionRow(page, '평면도 그림')
  await expect(scale.getByRole('checkbox')).toBeChecked()
  await expect(scale).toContainText(/제안 축척 [\d.]+mm\/픽셀/)
  await scale.getByRole('checkbox').uncheck()
  await expect(dialog(page).getByRole('alert').filter({ hasText: WARNING })).toBeVisible()
  await scale.getByRole('checkbox').check()
  await expect(dialog(page).getByText(WARNING)).toHaveCount(0)

  // 일부만 수락해도 방 영역이 계산된다(기준 3): 설비 하나를 빼고 적용한다.
  const toilet = suggestionRow(page, '새 설비: 변기')
  await toilet.getByRole('checkbox').uncheck()
  await expect(preview.locator('[data-part=emphasis][data-kind=fixtures]')).toHaveCount(0)
  await dialog(page).getByRole('button', { name: /^고른 제안 \d+개 적용$/ }).click()
  await expect(page.getByText(/^제안 \d+개를 적용했습니다\.$/)).toBeVisible()
  await button(page, '닫기').click()
  await saved(page)
  const scene = await storedScene(page)
  expect(Object.values(scene.rooms).map((r) => r.name).sort()).toEqual(['거실', '욕실', '침실'])
  expect(Object.values(scene.fixtures)).toEqual([])
  expect(Object.values(scene.levels)[0]!.underlay!.mmPerPixel).not.toBe(10_000 / 800)

  // 수락한 요소의 신뢰도 낮음 표시(기준 4)
  const marks = mainPlan(page).locator('[data-part=emphasis][data-tone=uncertain]')
  await expect(marks).toHaveCount(2)
  await shot(page, 'floorplan-applied')
  await expect(side(page).getByText('자주색 점무늬 2개는 AI가 넣은 것 가운데 확인이 필요한 것(신뢰도가 낮거나 설비)입니다.', { exact: false })).toBeVisible()
  // 3D는 같은 장면을 그리며 표시를 받지 않는다.
  await expect(page.locator('.pane:not(.plan) [data-part=emphasis]')).toHaveCount(0)

  // 신뢰도 낮은 벽을 골라 두께를 고치면 그 벽의 표시가 사라진다.
  const wall = mainPlan(page).locator('[data-part=emphasis][data-kind=walls]')
  const box = (await wall.boundingBox())!
  await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2)
  await expect(side(page).getByLabel('두께')).toBeVisible()
  await side(page).getByLabel('두께').fill('150')
  await side(page).getByLabel('두께').press('Enter')
  await expect(marks).toHaveCount(1)
  await expect(mainPlan(page).locator('[data-part=emphasis][data-kind=openings]')).toHaveCount(1)
  await saved(page)
  const after = await storedScene(page)
  expect(Object.values(after.walls).filter((w) => w.thickness === 150)).toHaveLength(1)

  // 같은 그림을 다시 인식하면(이전 결과를 비용 없이 받는다) 맞춘 축척은 비교만 보이고, 받아 둔 벽은 '이미 있음'으로 고르지 않는다(기준 2, 3).
  await mainPlan(page).focus()
  await page.keyboard.press('Escape')
  await start.getByRole('button', { name: '평면도 자동 인식' }).click()
  await button(page, '이전 결과 받기').click()
  await expect(dialog(page).getByRole('heading', { name: '평면도 자동 인식 제안' })).toBeVisible()
  const again = dialog(page).getByRole('region', { name: '평면도 인식 결과' })
  await expect(again.getByText(/직접 맞춘 축척\([\d.]+mm\/픽셀\)을 그대로 씁니다\. 치수로 낸 축척은 [\d.]+mm\/픽셀입니다\(비교만 하고 바꾸지 않습니다\)\./)).toBeVisible()
  await expect(suggestionRow(page, '평면도 그림')).toHaveCount(0)
  const kept = suggestionRow(page, /^새 벽/).filter({ hasText: '이미 있음' })
  await expect(kept).toHaveCount(6)
  for (const row of await kept.all()) await expect(row.getByRole('checkbox')).not.toBeChecked()
  // 빼고 적용했던 변기는 새로 고를 수 있다.
  await expect(suggestionRow(page, '새 설비: 변기').getByRole('checkbox')).toBeChecked()
  await button(page, '닫기').click()
  expect(problems).toEqual([])
})
