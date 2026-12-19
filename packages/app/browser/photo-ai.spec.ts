import { deltaE2000, hexToRgb, srgbToLab } from '@home-renderer/photo-analysis'
import { SAMPLE_ROOM, synthesizeRoomPhoto } from '@home-renderer/photo-analysis/testing'
import { expect, test, type Page } from '@playwright/test'
import { button, choose, plan, saved, shot, side, startExample, storedScene, watch } from './support.ts'

/**
 * 사진 색 제안(M4-9). 시험 서버는 개발 설정의 가짜 AI(HOME_RENDERER_AI_FAKE)라 바깥으로 요청하지 않는다.
 * 가짜 전송은 PHOTO에 보낸 크기에 맞춘 합성 방 사진의 참 영역(photo-analysis/testing의 syntheticRoomRegions)을 답하고,
 * 시험은 같은 모양의 합성 방 사진(synthesizeRoomPhoto)을 올린다. 그래서 계산한 색이 그 사진의 참 색에 가깝다.
 */

const dialog = (page: Page) => page.getByRole('dialog')
const suggestionRow = (page: Page, name: string | RegExp) => dialog(page).getByRole('list', { name: '제안 목록' }).getByRole('listitem').filter({ hasText: name })
const WALL_2 = '#5a7fa8'

/** 합성 방 사진을 PNG 파일로 만든다(samples/의 실제 사진을 쓰지 않는다). */
async function roomPhoto(page: Page, seed: number, colors: { floor: string; wall: string; ceiling: string } = SAMPLE_ROOM) {
  const { pixels } = synthesizeRoomPhoto({ ...colors, width: 480, height: 360, seed })
  const bytes = await page.evaluate(async ([data, width, height]) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const raw = Uint8ClampedArray.from(atob(data), (c) => c.charCodeAt(0))
    canvas.getContext('2d')!.putImageData(new ImageData(raw, width, height), 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    return [...new Uint8Array(await blob!.arrayBuffer())]
  }, [Buffer.from(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength).toString('base64'), pixels.width, pixels.height] as const)
  return { name: `room-${seed}.png`, mimeType: 'image/png', buffer: Buffer.from(bytes) }
}

async function selectRoom(page: Page, name: string) {
  const label = plan(page).locator('[data-label^="room:"]').filter({ hasText: name })
  const box = (await label.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(side(page).getByLabel('이름')).toHaveValue(name)
}

async function login(page: Page, sub: string) {
  await expect(page.getByRole('heading', { name: '가짜 로그인(시험용)' })).toBeVisible()
  await page.getByLabel('sub').fill(sub)
  await page.getByLabel('이름').fill(sub)
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
}

/** 제안 행의 '제안 #rrggbb' */
async function suggested(page: Page, name: string): Promise<string> {
  const text = await suggestionRow(page, name).locator('.ai-values').textContent()
  return /제안\s*(#[0-9a-f]{6})/i.exec(text ?? '')![1]!
}
const near = (hex: string, truth: string) => deltaE2000(srgbToLab(...hexToRgb(hex)), srgbToLab(...hexToRgb(truth)))

test('방 사진으로 색 제안을 받고, 사진을 더 붙이면 같은 방의 제안이 갱신되며, 점 찍기 화면에서도 쓴다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  await selectRoom(page, '거실')
  const colors = side(page).getByRole('region', { name: '색' })

  // 사진이 없으면 단추 대신 안내를 보인다.
  await expect(colors.getByText('사진을 붙이면 사진으로 바닥·벽·천장 색을 제안받을 수 있습니다.')).toBeVisible()
  await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), await roomPhoto(page, 1))
  await expect(side(page).locator('.photo-grid img')).toHaveCount(1)
  // 벽 색은 사용자가 먼저 정해 둔다.
  await colors.getByRole('button', { name: '벽' }).click()
  await colors.getByRole('button', { name: '짙은 회색' }).click()
  await saved(page)

  // 로그인하지 않았으면 이유와 수동으로 하는 길(사진에서 고르기)을 보인다.
  const start = colors.getByRole('button', { name: '사진으로 색 제안' })
  await expect(start).toBeDisabled()
  await expect(colors.getByText(/로그인해야 쓸 수 있습니다\. ‘사진에서 고르기’으로 직접 할 수 있습니다\./)).toBeVisible()
  await colors.getByRole('button', { name: '로그인' }).click()
  await login(page, 'ai-photo')
  await expect(plan(page).locator('> g').first()).toBeAttached()
  await selectRoom(page, '거실')

  await start.click()
  await expect(dialog(page).getByRole('heading', { name: '사진 색 분석: 보내기 전 확인' })).toBeVisible()
  await expect(dialog(page).getByText(/방 사진이\(가\) 분석에 쓰도록/).first()).toBeVisible()
  await dialog(page).getByLabel('이 기능에서 이미지를 보내는 데 동의합니다').check()
  await button(page, '동의하고 비용 보기').click()
  await expect(dialog(page).getByText(/^최대 \$0\.\d\d/)).toBeVisible()
  await button(page, '분석 시작').click()
  await dialog(page).getByRole('button', { name: '사진 색 분석 제안 보기' }).click({ timeout: 15_000 })
  await expect(dialog(page).getByRole('heading', { name: '사진 색 분석 제안' })).toBeVisible()

  // 바닥·벽·천장 제안(기준 1). 계산한 색은 사진의 참 색에 가깝다.
  const result = dialog(page).getByRole('region', { name: '사진 색 분석 결과' })
  await expect(result).toContainText('이 방 사진 1장 중 1장으로 계산했습니다.')
  expect(near(await suggested(page, '거실 바닥 색'), SAMPLE_ROOM.floor)).toBeLessThan(2)
  expect(near(await suggested(page, '거실 천장 색'), SAMPLE_ROOM.ceiling)).toBeLessThan(2)
  expect(near(await suggested(page, '거실 벽 색'), SAMPLE_ROOM.wall)).toBeLessThan(2)
  // 사용자가 정한 벽 색은 고르지 않은 상태(기준 3)
  const wall = suggestionRow(page, '거실 벽 색')
  await expect(wall).toContainText('직접 정한 값')
  await expect(wall.getByRole('checkbox')).not.toBeChecked()
  await expect(suggestionRow(page, '거실 바닥 색').getByRole('checkbox')).toBeChecked()
  // 제안을 누르면 사진 위에 근거 영역이 보인다(기준 1).
  const floor = suggestionRow(page, '거실 바닥 색')
  await floor.getByRole('button', { name: '근거 보기' }).click()
  await expect(floor.getByRole('img', { name: '근거 영역' })).toBeVisible()
  await expect(floor.locator('polygon')).toHaveCount(1)
  await shot(page, 'photo-suggestions')
  const floorColor = await suggested(page, '거실 바닥 색')
  await button(page, '고른 제안 2개 적용').click()
  await expect(page.getByText('제안 2개를 적용했습니다.')).toBeVisible()
  await button(page, '닫기').click()
  await saved(page)
  let scene = await storedScene(page)
  const living = () => scene.rooms['room-living']!
  expect(living().floorColor).toBe(floorColor)
  expect(living().wallColor).toBe('#4a4d52')
  expect(living().provenance?.floorColor).toMatchObject({ source: 'ai' })
  const rooms = Object.keys(scene.rooms).length

  // 사진을 더 붙이고 다시 제안한다(기준 2). 앞 사진은 이전 결과를 비용 없이 다시 쓴다.
  await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), await roomPhoto(page, 2, { ...SAMPLE_ROOM, wall: WALL_2 }))
  await expect(side(page).locator('.photo-grid img')).toHaveCount(2)
  await saved(page)
  await start.click()
  await expect(dialog(page).getByRole('heading', { name: '보낼 이미지 2장' })).toBeVisible()
  await expect(dialog(page).getByText('2장 중 1장은 이전 결과를 다시 씁니다(비용 없음).')).toBeVisible()
  await button(page, '분석 시작').click()
  const jobs = dialog(page).getByRole('listitem').filter({ hasText: '사진 색 분석' })
  await expect(jobs.filter({ hasText: '이전 결과를 다시 씀(비용 없음)' })).toHaveCount(1)
  await expect(jobs.getByText(/^끝남 · \$/)).toHaveCount(2, { timeout: 15_000 })
  // 작업마다 어느 방의 몇 번째 사진인지 보인다.
  await expect(jobs.filter({ hasText: '거실 사진 2' })).toHaveCount(1)
  await expect(jobs.filter({ hasText: '거실 사진 1' })).toHaveCount(2)
  await jobs.first().getByRole('button', { name: '사진 색 분석 제안 보기' }).click()
  await expect(result).toContainText('이 방 사진 2장 중 2장으로 계산했습니다.')
  // 두 사진의 벽 색이 크게 달라 사진별 값을 함께 보인다.
  const surfaces = result.getByRole('list', { name: '면별 색' })
  await expect(surfaces.getByRole('listitem').filter({ hasText: '벽' })).toContainText('사진마다 다름')
  await expect(result.getByLabel('벽 사진별 색')).toContainText('사진 1')
  await expect(result.getByLabel('벽 사진별 색')).toContainText('사진 2')
  await shot(page, 'photo-suggestions-2')
  // 새 방을 만들지 않고 같은 방의 제안만 있다.
  await expect(dialog(page).getByRole('list', { name: '제안 목록' }).getByRole('listitem').filter({ hasNotText: '거실' })).toHaveCount(0)
  await button(page, '닫기').click()
  scene = await storedScene(page)
  expect(Object.keys(scene.rooms)).toHaveLength(rooms)

  // 점 찍기(PH-2) 화면에서 제안한 색과 근거 영역을 보고 쓴다(기준 3).
  await colors.getByRole('button', { name: '천장' }).click()
  await colors.getByRole('button', { name: '사진에서 고르기' }).first().click()
  await expect(dialog(page).getByRole('heading', { name: '사진에서 천장 색 고르기' })).toBeVisible()
  const suggestion = dialog(page).getByRole('button', { name: /^사진으로 제안한 색 #[0-9a-f]{6}$/ })
  await suggestion.click()
  await expect(dialog(page).getByRole('img', { name: '제안한 색의 근거 영역' })).toBeVisible()
  const ceiling = /#[0-9a-f]{6}/.exec((await suggestion.textContent())!)![0]
  await expect(dialog(page).locator('.pick-result b')).toHaveText(ceiling)
  await shot(page, 'photo-pick-suggestion')
  // 사진을 누르면 보통의 점 찍기로 돌아간다.
  const photo = dialog(page).getByRole('application', { name: /색을 고를 사진/ })
  await photo.click({ position: { x: 20, y: 20 } })
  await expect(dialog(page).getByRole('img', { name: '제안한 색의 근거 영역' })).toHaveCount(0)
  await suggestion.click()
  await button(page, '이 색을 천장에 쓰기').click()
  await saved(page)
  scene = await storedScene(page)
  expect(living().ceilingColor).toBe(ceiling)
  expect(problems).toEqual([])
})
