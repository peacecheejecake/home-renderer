import { deltaE2000, hexToRgb, srgbToLab } from '@home-renderer/photo-analysis'
import { SAMPLE_ROOM, synthesizeRoomPhoto } from '@home-renderer/photo-analysis/testing'
import type { Scene } from '@home-renderer/scene-core'
import { expect, test, type Page } from '@playwright/test'
import { button, choose, image, plan, planImage, saved, shot, side, storedHomes, storedScene, watch } from './support.ts'

/**
 * M4 단계 완료(M4-13 2번): 평면도 초안 수락 → 색 제안 수락 → 스크린샷 등록과 부품 수락 → 링크 등록을 한 흐름으로,
 * 이 기기의 집과 서버 집에서 각각 돈다. 시험 서버는 개발 설정의 가짜 AI(echoTransport)와 가짜 쇼핑몰(fakeShopFetcher)이라
 * 바깥으로 요청하지 않는다. 그림은 모두 코드로 만든 합성 이미지다(samples/를 쓰지 않는다).
 * 단계마다 화면이 아니라 저장된 장면(이 기기의 저장소 또는 서버 커밋)과 라이브러리를 읽어 확인한다.
 * 서버 전체 월 상한을 다른 시험과 함께 쓴다. ai.spec.ts가 처음 남은 금액($10.00)을 보므로 파일 이름이 그보다 뒤에 오게 했다.
 */

const dialog = (page: Page) => page.getByRole('dialog')
const modal = (page: Page, name: string) => page.getByRole('dialog', { name })
const furniture = (page: Page) => page.locator('dialog.furniture-dialog')
const form = (page: Page) => furniture(page).locator('form.hrf-form')
const suggestionRow = (page: Page, name: string | RegExp) => dialog(page).getByRole('list', { name: '제안 목록' }).getByRole('listitem').filter({ hasText: name })
const near = (hex: string, truth: string) => deltaE2000(srgbToLab(...hexToRgb(hex)), srgbToLab(...hexToRgb(truth)))

type StoredItem = {
  name: string; color?: string; link?: string; category: string; parts?: { type: string; name?: string }[]
  photos: { imageId: string; width: number; height: number }[]; primaryPhoto?: string
  size: Record<string, { mm: number; source: string; estimated?: boolean } | undefined>; provenance?: Record<string, { source: string } | undefined>
}

/** 장면과 라이브러리를 화면이 아닌 저장된 곳에서 읽는다 */
interface Home {
  scene(): Promise<Scene>
  library(): Promise<StoredItem[]>
  /** 이 기기의 집은 저장을 기다린다. 서버 집은 서버가 확정한 뒤에 성공 알림이 나오므로 따로 기다리지 않는다 */
  settle(): Promise<void>
}

function localHome(page: Page): Home {
  return {
    scene: () => storedScene(page),
    library: () => storedHomes(page).then((docs) => docs.filter((d) => d.name.startsWith('furniture:')).map((d) => (d as unknown as { item: StoredItem }).item)),
    settle: () => saved(page),
  }
}

function serverHome(page: Page, spaceId: string): Home {
  let count = 0
  return {
    // 서버가 들고 있는 지금 장면을 커밋으로 남겨 읽는다(서버 방의 장면에서 커밋을 만든다).
    async scene() {
      const origin = new URL(page.url()).origin
      const made = await page.request.post(`/api/spaces/${spaceId}/branches/main/commits`, {
        data: { message: `흐름 확인 ${++count}`, requestId: `ai-flow-${Date.now()}-${count}` }, headers: { origin },
      })
      expect(made.ok(), await made.text()).toBe(true)
      const { branches } = await (await page.request.get(`/api/spaces/${spaceId}/branches`)).json() as { branches: { id: string; head: string }[] }
      const head = branches.find((b) => b.id === 'main')!.head
      return (await (await page.request.get(`/api/spaces/${spaceId}/commits/${head}`)).json() as { scene: Scene }).scene
    },
    async library() {
      const { items } = await (await page.request.get('/api/library')).json() as { items: { id: string }[] }
      return Promise.all(items.map(async ({ id }) => {
        const body = await (await page.request.get(`/api/library/item?id=${encodeURIComponent(id)}`)).json() as { document: { item: StoredItem } }
        return body.document.item
      }))
    },
    settle: async () => {},
  }
}

async function login(page: Page, sub: string) {
  await expect(page.getByRole('heading', { name: '가짜 로그인(시험용)' })).toBeVisible()
  await page.getByLabel('sub').fill(sub)
  await page.getByLabel('이름').fill(sub)
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
}

/** 기능마다 처음 한 번은 전송 동의를 받고 비용을 본 뒤 시작한다 */
async function consentAndStart(page: Page, scope: ReturnType<typeof modal> | ReturnType<typeof dialog>) {
  await scope.getByLabel('이 기능에서 이미지를 보내는 데 동의합니다').check()
  await button(page, '동의하고 비용 보기').click()
  await expect(scope.getByText(/^최대 \$0\.\d\d/)).toBeVisible()
  await button(page, '분석 시작').click()
}

/** 빈 집을 만들고 평면도 그림을 배경으로 깐다 */
async function emptyHomeWithPlan(page: Page) {
  await page.getByRole('button', { name: /빈 집에서/ }).click()
  await choose(page, () => page.getByRole('region', { name: '다음 할 일' }).getByRole('button', { name: '평면도 올리기' }).click(), await planImage(page))
  await button(page, '적용').click()
  await expect.poll(async () => Object.values((await storedScene(page)).levels)[0]!.underlay, { timeout: 15_000 }).toBeDefined()
  await saved(page)
}

/** 합성 방 사진(photo-analysis/testing). 가짜 AI가 같은 모양의 참 영역을 답한다 */
async function roomPhoto(page: Page) {
  const { pixels } = synthesizeRoomPhoto({ ...SAMPLE_ROOM, width: 480, height: 360, seed: 7 })
  const bytes = await page.evaluate(async ([data, width, height]) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const raw = Uint8ClampedArray.from(atob(data), (c) => c.charCodeAt(0))
    canvas.getContext('2d')!.putImageData(new ImageData(raw, width, height), 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    return [...new Uint8Array(await blob!.arrayBuffer())]
  }, [Buffer.from(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength).toString('base64'), pixels.width, pixels.height] as const)
  return { name: 'room.png', mimeType: 'image/png', buffer: Buffer.from(bytes) }
}

/** 휴대폰 세로 스크린샷 모양의 합성 PNG(가운데 색 네모가 상품 사진) */
async function screenshot(page: Page, color: string) {
  const file = await image(page, 390, 844, [['#111', 0, 0, 390, 48], [color, 40, 140, 310, 300], ['#333', 30, 480, 200, 20], ['#999', 30, 520, 260, 16]])
  return { ...file, name: 'shot.png' }
}

/** 1단계: 평면도 초안을 기본 선택 그대로 수락한다. 서버 시험 평면도(floorplan/testing)는 방 3개와 설비가 있는 9000×6000mm 집이다 */
async function acceptFloorplan(page: Page, home: Home) {
  const start = side(page).getByRole('region', { name: '평면도 자동 인식' })
  await start.getByRole('button', { name: '평면도 자동 인식' }).click()
  await expect(dialog(page).getByRole('heading', { name: '평면도 자동 인식: 보내기 전 확인' })).toBeVisible()
  await consentAndStart(page, dialog(page))
  await dialog(page).getByRole('button', { name: '평면도 자동 인식 제안 보기' }).click({ timeout: 15_000 })
  await expect(dialog(page).getByRole('heading', { name: '평면도 자동 인식 제안' })).toBeVisible()
  await expect(suggestionRow(page, '평면도 그림').getByRole('checkbox')).toBeChecked()
  const apply = dialog(page).getByRole('button', { name: /^고른 제안 \d+개 적용$/ })
  const chosen = Number(/(\d+)개/.exec((await apply.textContent())!)![1])
  await apply.click()
  await expect(page.getByText(`제안 ${chosen}개를 적용했습니다.`)).toBeVisible({ timeout: 15_000 })
  await button(page, '닫기').click()
  await home.settle()

  const scene = await home.scene()
  expect(Object.values(scene.rooms).map((r) => r.name).sort()).toEqual(['거실', '욕실', '침실'])
  const walls = Object.values(scene.walls)
  expect(walls.length).toBeGreaterThanOrEqual(6)
  // 받아들인 벽은 AI 출처로 기록된다(사용자 값과 구분, M4-4).
  expect(walls.every((w) => w.provenance?.start?.source === 'ai' && w.provenance?.thickness?.source === 'ai')).toBe(true)
  expect(Object.values(scene.openings).length).toBeGreaterThan(0)
  expect(Object.values(scene.fixtures).length).toBeGreaterThan(0)
  // 축척 제안을 받아 배경의 축척이 처음(기본 10mm/픽셀이 아님)과 달라졌다.
  const underlay = Object.values(scene.levels)[0]!.underlay!
  expect(underlay.mmPerPixel).not.toBe(10_000 / 800)
  // 신뢰도 낮음 표시가 2D 평면도에 남는다(벽 0.4, 미닫이문 0.3, 늘 표시하는 설비 하나).
  await expect(page.locator('.pane.plan').getByRole('application', { name: '평면도' }).locator('[data-part=emphasis][data-tone=uncertain]')).toHaveCount(3)
  await shot(page, 'flow-floorplan')
  return scene
}

/** 2단계: 거실 사진으로 색 제안을 받아 수락한다 */
async function acceptColors(page: Page, home: Home) {
  const label = page.locator('.pane.plan').getByRole('application', { name: '평면도' }).locator('[data-label^="room:"]').filter({ hasText: '거실' })
  const box = (await label.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(side(page).getByLabel('이름')).toHaveValue('거실')
  await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), await roomPhoto(page))
  await expect(side(page).locator('.photo-grid img')).toHaveCount(1)
  await home.settle()
  const colors = side(page).getByRole('region', { name: '색' })
  await colors.getByRole('button', { name: '사진으로 색 제안' }).click()
  await expect(dialog(page).getByRole('heading', { name: '사진 색 분석: 보내기 전 확인' })).toBeVisible()
  await consentAndStart(page, dialog(page))
  await dialog(page).getByRole('button', { name: '사진 색 분석 제안 보기' }).click({ timeout: 15_000 })
  await expect(dialog(page).getByRole('region', { name: '사진 색 분석 결과' })).toContainText('이 방 사진 1장 중 1장으로 계산했습니다.')
  for (const name of ['거실 바닥 색', '거실 벽 색', '거실 천장 색']) await expect(suggestionRow(page, name).getByRole('checkbox')).toBeChecked()
  await button(page, '고른 제안 3개 적용').click()
  await expect(page.getByText('제안 3개를 적용했습니다.')).toBeVisible({ timeout: 15_000 })
  await button(page, '닫기').click()
  await home.settle()

  const scene = await home.scene()
  const living = Object.values(scene.rooms).find((r) => r.name === '거실')!
  expect(near(living.floorColor!, SAMPLE_ROOM.floor)).toBeLessThan(2)
  expect(near(living.wallColor!, SAMPLE_ROOM.wall)).toBeLessThan(2)
  expect(near(living.ceilingColor!, SAMPLE_ROOM.ceiling)).toBeLessThan(2)
  expect(living.provenance).toMatchObject({ floorColor: { source: 'ai' }, wallColor: { source: 'ai' }, ceilingColor: { source: 'ai' } })
  // 다른 방은 그대로다.
  expect(Object.values(scene.rooms).filter((r) => r.name !== '거실').every((r) => r.floorColor === undefined)).toBe(true)
  // 사진은 거실에 붙은 요소로 남는다.
  const photos = Object.values(scene.photos)
  expect(photos).toEqual([expect.objectContaining({ roomId: living.id, width: 480, height: 360 })])
  await shot(page, 'flow-colors')
  return scene
}

async function openNewForm(page: Page) {
  await page.getByRole('button', { name: '가구', exact: true }).click()
  await furniture(page).getByRole('button', { name: '새 가구 등록' }).click()
  await expect(form(page)).toBeVisible()
}

/** 3단계: 스크린샷 한 장으로 양식을 채우고, 그 상품 사진으로 부품 제안을 받아 넣은 뒤 등록한다 */
async function registerFromScreenshot(page: Page, home: Home) {
  await openNewForm(page)
  await choose(page, () => form(page).getByRole('button', { name: '스크린샷으로 채우기' }).click(), [await screenshot(page, '#8a6f5a')])
  await modal(page, '스크린샷으로 채우기: 보낼 부분 자르기').getByRole('button', { name: '다음: 보내기 전 확인' }).click()
  await consentAndStart(page, modal(page, '상품 스크린샷 읽기: 보내기 전 확인'))
  const read = modal(page, '스크린샷 읽기 결과')
  await expect(read).toBeVisible({ timeout: 15_000 })
  // 단위 없는 깊이와 모르는 단위의 참고 치수에 답한다.
  const questions = read.getByRole('group', { name: '확인할 치수' })
  await questions.getByRole('group', { name: /깊이의 단위가 보이지 않습니다/ }).getByRole('button', { name: '900mm', exact: true }).click()
  await questions.getByLabel('참고 치수 등받이 높이 직접 입력(mm)').fill('910')
  await questions.getByLabel('참고 치수 등받이 높이 직접 입력(mm)').press('Enter')
  await read.getByRole('button', { name: /^고른 것 양식에 넣기/ }).click()
  await expect(read).toHaveCount(0)
  await expect(form(page).getByText('1/20장')).toBeVisible()
  await expect(form(page).getByLabel('너비(mm)')).toHaveValue('2000')
  await expect(form(page).getByLabel('깊이(mm)')).toHaveValue('900')
  await expect(form(page).getByLabel('높이(mm)')).toHaveValue('850')

  // 스크린샷에서 잘라 넣은 상품 사진으로 부품을 제안받는다.
  await form(page).getByRole('button', { name: '사진으로 3D 부품 제안' }).click()
  await consentAndStart(page, modal(page, '사진으로 3D 부품 제안: 보내기 전 확인'))
  const parts = modal(page, '부품 제안 결과')
  await expect(parts).toBeVisible({ timeout: 15_000 })
  const next = parts.getByRole('figure', { name: '제안 모양' })
  await expect(next.locator('[data-part=preview]')).toHaveAttribute('data-size', '2000x900x850')
  const partsRow = parts.getByRole('list', { name: '양식 제안' }).getByRole('listitem').filter({ has: page.getByText('부품', { exact: true }) })
  await expect(partsRow.getByRole('checkbox')).toBeChecked()
  await parts.getByRole('button', { name: /^고른 것 양식에 넣기/ }).click()
  await expect(parts).toHaveCount(0)
  await expect(form(page).getByText('직접 정한 부품 6개로 그립니다.')).toBeVisible()
  await form(page).getByRole('button', { name: /^(저장|등록)$/ }).click()
  await expect(furniture(page).getByRole('button', { name: '놓을 자리 고르기' })).toBeVisible()
  await furniture(page).locator('.modal-actions').getByRole('button', { name: '닫기', exact: true }).click()
  await expect(furniture(page)).toHaveCount(0)

  const items = await home.library()
  expect(items).toHaveLength(1)
  const [sofa] = items
  expect(sofa).toMatchObject({ category: 'sofa' })
  expect(sofa!.name).toContain('시험 소파')
  expect(sofa!.size).toMatchObject({ width: { mm: 2000, source: 'ai' }, depth: { mm: 900, source: 'ai' }, height: { mm: 850, source: 'ai' } })
  expect(sofa!.parts?.map((p) => p.name)).toEqual(['상판', '다리', '다리', '다리', '다리', '가운데 서랍'])
  expect(sofa!.provenance?.parts?.source).toBe('ai')
  expect(sofa!.photos).toHaveLength(1)
  expect(sofa!.primaryPhoto).toBe(sofa!.photos[0]!.imageId)
  expect(near(sofa!.color!, '#8a6f5a')).toBeLessThan(3)
  await shot(page, 'flow-screenshot-parts')
}

/** 4단계: 가짜 쇼핑몰의 상품 링크로 양식을 채워 등록한다 */
async function registerFromLink(page: Page, home: Home) {
  await openNewForm(page)
  await form(page).getByRole('button', { name: '링크로 채우기', exact: true }).click()
  const link = modal(page, '링크로 채우기')
  await link.getByLabel('상품 페이지 주소').fill('https://shop.example/desk')
  await link.getByRole('button', { name: '가져오기', exact: true }).click()
  const result = modal(page, '링크로 채우기: 가져온 것')
  await expect(result).toBeVisible({ timeout: 15_000 })
  await expect(result).toContainText('shop.example의 상품 정보 표시(JSON-LD)에서 읽었습니다.')
  await result.getByRole('button', { name: /^고른 것 양식에 넣기/ }).click()
  await expect(result).toHaveCount(0)
  await expect(form(page).getByLabel('이름', { exact: true })).toHaveValue('시험 원목 책상')
  await expect(form(page).getByText('2/20장')).toBeVisible()
  await form(page).getByRole('button', { name: /^(저장|등록)$/ }).click()
  await expect(furniture(page).getByRole('button', { name: '놓을 자리 고르기' })).toBeVisible()
  await furniture(page).locator('.modal-actions').getByRole('button', { name: '닫기', exact: true }).click()
  await expect(furniture(page)).toHaveCount(0)

  const items = await home.library()
  expect(items).toHaveLength(2)
  const desk = items.find((i) => i.link === 'https://shop.example/desk')!
  expect(desk).toMatchObject({ name: '시험 원목 책상' })
  expect(desk.size).toMatchObject({ width: { mm: 1200, source: 'document' }, depth: { mm: 600, source: 'document' }, height: { mm: 750, source: 'document' } })
  expect(desk.photos).toHaveLength(2)
  expect(near(desk.color!, '#8b5a2b')).toBeLessThan(3)
  // 앞에서 등록한 소파는 그대로다.
  expect(items.find((i) => i !== desk)!.parts).toHaveLength(6)
  await shot(page, 'flow-link')
}

test('이 기기의 집: 평면도 초안 → 사진 색 → 스크린샷과 부품 → 링크를 한 흐름으로 수락하고, 다시 열어도 남는다', async ({ page }) => {
  const problems = watch(page)
  await page.goto('/')
  await emptyHomeWithPlan(page)
  await side(page).getByRole('region', { name: '평면도 자동 인식' }).getByRole('button', { name: '로그인' }).click()
  await login(page, 'ai-flow')
  await expect(page.locator('.pane.plan').getByRole('application', { name: '평면도' }).locator('> g').first()).toBeAttached()
  const home = localHome(page)

  const drafted = await acceptFloorplan(page, home)
  await acceptColors(page, home)
  await registerFromScreenshot(page, home)
  await registerFromLink(page, home)

  // 다시 열어도 장면(평면도·색)과 라이브러리가 그대로다.
  await page.reload()
  await expect(plan(page).locator('> g').first()).toBeAttached()
  const scene = await home.scene()
  expect(Object.keys(scene.walls).sort()).toEqual(Object.keys(drafted.walls).sort())
  expect(Object.values(scene.rooms).find((r) => r.name === '거실')!.provenance?.floorColor?.source).toBe('ai')
  expect((await home.library()).map((i) => i.name).sort()).toEqual([expect.stringContaining('시험 소파'), '시험 원목 책상'].sort())
  expect(problems).toEqual([])
})

test('서버 집: 평면도 초안 → 사진 색 → 스크린샷과 부품 → 링크를 한 흐름으로 수락하면 서버의 장면과 라이브러리에 남는다', async ({ page }) => {
  const problems = watch(page)
  const title = `흐름 시험 집 ${Date.now()}`
  await page.goto('/')
  await button(page, 'Google로 로그인').click()
  await login(page, 'ai-flow-server')
  await expect(page.getByText('로그인했습니다.')).toBeVisible()
  await page.waitForLoadState('networkidle')
  // 평면도 그림을 깐 빈 집을 서버로 옮긴다(배경 그림도 서버 이미지가 된다).
  await emptyHomeWithPlan(page)
  await page.getByLabel('집 이름').fill(title)
  await page.getByLabel('집 이름').press('Enter')
  await button(page, '내 집 목록으로').click()
  await button(page, `${title} 서버로 옮기기`).click()
  await page.getByRole('dialog').getByRole('button', { name: '옮기기', exact: true }).click()
  await expect(page.getByText('서버로 옮겼습니다.')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
  await expect(page.locator('.save.live')).toHaveText('실시간 연결됨', { timeout: 15_000 })
  const spaceId = decodeURIComponent(new URL(page.url()).hash.split('/')[2]!)
  const home = serverHome(page, spaceId)
  expect(Object.values((await home.scene()).walls)).toEqual([])

  const drafted = await acceptFloorplan(page, home)
  const colored = await acceptColors(page, home)
  await registerFromScreenshot(page, home)
  await registerFromLink(page, home)
  // 배경 그림과 방 사진은 서버 공간 이미지, 가구 사진은 서버 라이브러리 이미지로 실제로 받을 수 있다(서명한 주소를 받아 연다).
  const origin = new URL(page.url()).origin
  const fetchAll = async (path: string, ids: string[]) => {
    const { images } = await (await page.request.post(path, { data: { ids }, headers: { origin } })).json() as { images: Record<string, { status: string; url?: string }> }
    for (const id of ids) {
      expect(images[id]?.status, id).toBe('ok')
      const got = await page.request.get(images[id]!.url!)
      expect(got.status(), id).toBe(200)
      expect(got.headers()['content-type']).toMatch(/^image\//)
    }
  }
  await fetchAll(`/api/spaces/${spaceId}/images/urls`, [Object.values(drafted.levels)[0]!.underlay!.imageId, ...Object.values(colored.photos).map((p) => p.imageId)])
  const furniturePhotos = (await home.library()).flatMap((i) => i.photos.map((p) => p.imageId))
  expect(furniturePhotos).toHaveLength(3)
  await fetchAll('/api/library/images/urls', furniturePhotos)
  // 새로 열어도 서버의 장면이 그대로 보인다.
  await page.reload()
  await expect(page.locator('.save.live')).toHaveText('실시간 연결됨', { timeout: 15_000 })
  await expect(page.locator('.pane.plan').getByRole('application', { name: '평면도' }).locator('[data-label^="room:"]')).toHaveCount(3)
  expect(problems).toEqual([])
})
