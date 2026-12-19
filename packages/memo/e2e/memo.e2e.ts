import { expect, test, type Page } from '@playwright/test'

const open = async (page: Page) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto('/')
  await expect(page.getByLabel('메모 목록')).toBeVisible()
  return errors
}
const composer = (page: Page) => page.getByRole('form', { name: '메모 쓰기' })
const board = (page: Page) => page.getByLabel('메모 목록')
const items = (page: Page) => board(page).locator('[data-part=memo]')
const item = (page: Page, text: string) => items(page).filter({ hasText: text })
const target = (page: Page, label: string) => page.getByLabel('메모 대상 고르기').selectOption({ label })
/** 고치는 동안에는 글이 입력란에 있어 글로 찾을 수 없으므로 id로 고정한다. */
const fixed = async (page: Page, text: string) =>
  board(page).locator(`[data-memo-id="${await item(page, text).getAttribute('data-memo-id')}"]`)
const write = async (page: Page, text: string) => {
  await composer(page).getByPlaceholder('메모 내용').fill(text)
  await composer(page).getByRole('button', { name: '메모 저장' }).click()
  await expect(item(page, text)).toHaveCount(1)
}
const filter = (page: Page, label: string, option: string) =>
  page.getByRole('group', { name: '메모 거르기' }).getByLabel(label, { exact: true }).selectOption({ label: option })

test('가구, 빈 공간, 방, 벽, 좌표, 집 전체에 쓰고 고치고 완료하고 지운다', async ({ page }) => {
  const errors = await open(page)
  await target(page, '배치: 소파')
  await write(page, '소파 앞 러그')
  await target(page, '방: 욕실')
  await write(page, '욕실 환풍기')
  await target(page, '벽: wall-bath-utility')
  await write(page, '벽 콘센트')
  await target(page, '좌표')
  await page.getByLabel('x').fill('1700')
  await page.getByLabel('y').fill('4700')
  await write(page, '여기 조명')
  await target(page, '집 전체')
  await write(page, '이사 날짜 확인')

  await expect(item(page, '소파 앞 러그').locator('[data-part=memo-target]')).toHaveText('빈 공간: 소파')
  await expect(item(page, '소파 앞 러그').locator('[data-part=memo-rooms]')).toHaveText('거실')
  await expect(item(page, '벽 콘센트').locator('[data-part=memo-rooms]')).toHaveText('다용도실, 욕실')
  await expect(item(page, '여기 조명').locator('[data-part=memo-rooms]')).toHaveText('침실')
  await expect(item(page, '이사 날짜 확인').locator('[data-part=memo-target]')).toHaveText('집 전체')

  // 고치기
  const lamp = await fixed(page, '여기 조명')
  await lamp.getByRole('button', { name: '고치기' }).click()
  await lamp.getByLabel('메모 고치기').fill('여기 펜던트 조명')
  await lamp.getByRole('button', { name: '저장', exact: true }).click()
  await expect(item(page, '여기 펜던트 조명')).toHaveCount(1)

  // 완료
  await item(page, '욕실 환풍기').getByLabel('완료').check()
  await expect(item(page, '욕실 환풍기')).toHaveAttribute('data-done', 'true')

  // 지우기는 한 번 더 확인한다.
  const rug = item(page, '소파 앞 러그')
  await rug.getByRole('button', { name: '지우기' }).click()
  await expect(items(page)).toHaveCount(5)
  await rug.getByRole('button', { name: '정말 지우기' }).click()
  await expect(items(page)).toHaveCount(4)

  // 새로 고쳐도 남는다.
  await page.reload()
  await expect(items(page)).toHaveCount(4)
  await expect(item(page, '욕실 환풍기')).toHaveAttribute('data-done', 'true')
  expect(errors).toEqual([])
})

test('모든 집의 메모를 방, 대상, 작성자, 완료 여부, 집으로 거른다', async ({ page }) => {
  await open(page)
  await target(page, '방: 욕실')
  await write(page, '욕실 메모')
  await target(page, '벽: wall-bath-utility')
  await write(page, '벽 메모')
  await target(page, '배치: 책상 자리')
  await write(page, '책상 메모')
  await page.getByRole('button', { name: '다른 집 메모 추가' }).click()
  await expect(items(page)).toHaveCount(4)
  // 집마다 묶어 보인다. 이름순이다.
  const groups = board(page).locator('[data-part=memo-home]')
  await expect(groups).toHaveCount(2)
  await expect(groups.locator('h3')).toHaveText(['부모님 댁 1개', '우리 집 3개'])
  await expect(page.getByRole('region', { name: '부모님 댁' }).locator('[data-part=memo]')).toHaveText([/부모님 댁 안방/])
  await expect(page.getByRole('region', { name: '우리 집' }).locator('[data-part=memo]')).toHaveCount(3)

  await filter(page, '방', '우리 집 · 욕실')
  await expect(items(page)).toHaveText([/욕실 메모/, /벽 메모/])
  await filter(page, '방', '우리 집 · 다용도실')
  await expect(items(page)).toHaveText([/벽 메모/])
  await filter(page, '방', '전체')
  await filter(page, '대상', '빈 공간')
  await expect(items(page)).toHaveText([/책상 메모/])
  await filter(page, '대상', '전체')
  await filter(page, '작성자', '엄마')
  await expect(items(page)).toHaveText([/부모님 댁 안방/])
  await filter(page, '작성자', '작성자 없음')
  await expect(items(page)).toHaveCount(3)
  await filter(page, '작성자', '전체')
  await item(page, '책상 메모').getByLabel('완료').check()
  await filter(page, '완료', '완료')
  await expect(items(page)).toHaveText([/책상 메모/])
  await filter(page, '완료', '할 일')
  await expect(items(page)).toHaveCount(3)
  await filter(page, '완료', '전체')
  await page.getByRole('button', { name: '소파의 메모만 보기' }).click()
  await expect(items(page)).toHaveCount(0)
  await page.getByRole('button', { name: '대상 하나만 보는 중 · 해제' }).click()
  await expect(items(page)).toHaveCount(4)
  await filter(page, '집', '부모님 댁')
  await expect(items(page)).toHaveText([/부모님 댁 안방/])
  await filter(page, '방', '안방')
  await expect(items(page)).toHaveCount(1)
})

test('누르면 위치를 알리고, 대상이 없으면 마지막 위치와 "대상 없음", 되살리면 다시 연결된다', async ({ page }) => {
  await open(page)
  await target(page, '배치: 소파')
  await write(page, '소파 메모')
  const memo = item(page, '소파 메모')
  const sizeBefore = await page.getByTestId('scene-size').textContent()
  await memo.getByRole('button', { name: '위치로 이동' }).click()
  await expect(page.getByTestId('navigation')).toHaveText('home-a level-1 1300,2400')

  await page.getByRole('button', { name: '소파 지우기' }).click()
  await expect(memo.locator('[data-part=memo-missing]')).toHaveText('대상 없음')
  await memo.getByRole('button', { name: '위치로 이동' }).click()
  await expect(page.getByTestId('navigation')).toHaveText('home-a level-1 1300,2400 대상 없음')

  // 장면의 실행 취소는 메모를 건드리지 않고, 대상이 돌아오면 다시 연결된다.
  await page.getByRole('button', { name: '장면 되돌리기' }).click()
  await expect(memo.locator('[data-part=memo-missing]')).toHaveCount(0)
  await expect(memo).toHaveCount(1)
  await expect(page.getByTestId('scene-size')).toHaveText(sizeBefore!)
  const scene = await page.evaluate(() => JSON.stringify((window as unknown as { demo: { scene: unknown } }).demo.scene))
  expect(scene).not.toContain('소파 메모')

  await target(page, '집 전체')
  await write(page, '집 메모')
  await item(page, '집 메모').getByRole('button', { name: '위치로 이동' }).click()
  await expect(page.getByTestId('navigation')).toHaveText('home-a 위치 없음')
})

test('두 탭에서 동시에 써도 둘 다 남고 서로 보인다', async ({ page, context }) => {
  await open(page)
  const other = await context.newPage()
  await open(other)
  await composer(page).getByPlaceholder('메모 내용').fill('첫째 탭')
  await composer(other).getByPlaceholder('메모 내용').fill('둘째 탭')
  await Promise.all([
    composer(page).getByRole('button', { name: '메모 저장' }).click(),
    composer(other).getByRole('button', { name: '메모 저장' }).click(),
  ])
  for (const p of [page, other]) {
    await expect(item(p, '첫째 탭')).toHaveCount(1)
    await expect(item(p, '둘째 탭')).toHaveCount(1)
  }
  // 다른 탭의 완료 처리가 바로 보인다.
  await item(other, '첫째 탭').getByLabel('완료').check()
  await expect(item(page, '첫째 탭')).toHaveAttribute('data-done', 'true')
})

test('같은 메모를 다른 탭에서 먼저 고쳤으면 알리고 쓰던 글을 지킨다', async ({ page, context }) => {
  await open(page)
  await write(page, '처음 글')
  const other = await context.newPage()
  await open(other)
  const mine = await fixed(page, '처음 글')
  await mine.getByRole('button', { name: '고치기' }).click()
  await mine.getByLabel('메모 고치기').fill('내 글')

  const theirs = await fixed(other, '처음 글')
  await theirs.getByRole('button', { name: '고치기' }).click()
  await theirs.getByLabel('메모 고치기').fill('남의 글')
  await theirs.getByRole('button', { name: '저장', exact: true }).click()
  await expect(item(other, '남의 글')).toHaveCount(1)

  const editing = mine
  await editing.getByRole('button', { name: '저장', exact: true }).click()
  await expect(editing.getByRole('alert')).toContainText('다른 곳에서')
  await expect(editing.getByLabel('메모 고치기')).toHaveValue('내 글')
  await expect(editing.locator('[data-part=memo-theirs]')).toContainText('남의 글')
  await editing.getByRole('button', { name: '내 글로 저장' }).click()
  await expect(item(page, '내 글')).toHaveCount(1)
  await expect(item(other, '내 글')).toHaveCount(1)
})

test('고치는 사이 다른 탭에서 지우거나 완료해 목록에서 빠져도 쓰던 글이 남는다', async ({ page, context }) => {
  await open(page)
  await write(page, '지워질 메모')
  await write(page, '완료될 메모')
  const other = await context.newPage()
  await open(other)

  const gone = await fixed(page, '지워질 메모')
  await gone.getByRole('button', { name: '고치기' }).click()
  await gone.getByLabel('메모 고치기').fill('지켜야 할 글')
  const theirs = item(other, '지워질 메모')
  await theirs.getByRole('button', { name: '지우기' }).click()
  await theirs.getByRole('button', { name: '정말 지우기' }).click()
  await expect(gone.locator('[data-part=memo-deleted]')).toBeVisible()
  await expect(gone.getByLabel('메모 고치기')).toHaveValue('지켜야 할 글')
  await gone.getByRole('button', { name: '새 메모로 저장' }).click()
  await expect(item(page, '지켜야 할 글')).toHaveCount(1)
  await expect(item(other, '지켜야 할 글')).toHaveCount(1)
  await expect(board(page).locator('[data-deleted]')).toHaveCount(0)

  await filter(page, '완료', '할 일')
  const done = await fixed(page, '완료될 메모')
  await done.getByRole('button', { name: '고치기' }).click()
  await done.getByLabel('메모 고치기').fill('완료돼도 남는 글')
  await item(other, '완료될 메모').getByLabel('완료').check()
  await expect(done).toHaveAttribute('data-done', 'true')
  await expect(done.getByLabel('메모 고치기')).toHaveValue('완료돼도 남는 글')
  await done.getByRole('button', { name: '저장', exact: true }).click()
  // 저장을 마치면 거르기대로 목록에서 빠진다.
  await expect(done).toHaveCount(0)
  await filter(page, '완료', '전체')
  await expect(item(page, '완료돼도 남는 글')).toHaveCount(1)
})

test('보는 집을 바꾸는 동안 고치던 메모를 지워졌다고 하지 않고, 돌아오면 쓰던 글이 그대로다', async ({ page }) => {
  await open(page)
  await write(page, '우리 집 메모')
  await page.getByRole('button', { name: '다른 집 메모 추가' }).click()
  await expect(items(page)).toHaveCount(2)
  const mine = await fixed(page, '우리 집 메모')
  await mine.getByRole('button', { name: '고치기' }).click()
  await mine.getByLabel('메모 고치기').fill('고치던 글')

  const scope = page.getByLabel('목록 범위')
  await scope.selectOption({ label: '부모님 댁' })
  await expect(items(page)).toHaveText([/부모님 댁 안방/])
  await expect(board(page).locator('[data-part=memo-deleted]')).toHaveCount(0)
  await scope.selectOption({ label: '우리 집' })
  await expect(mine.getByLabel('메모 고치기')).toHaveValue('고치던 글')
  await scope.selectOption({ label: '모든 집' })
  await expect(mine.getByLabel('메모 고치기')).toHaveValue('고치던 글')
  // 확인이 끝날 시간을 준 뒤에도 지워졌다고 하지 않는다.
  await page.waitForTimeout(300)
  await expect(board(page).locator('[data-part=memo-deleted], [data-deleted]')).toHaveCount(0)
  await mine.getByRole('button', { name: '저장', exact: true }).click()
  await expect(items(page)).toHaveCount(2)
  await expect(item(page, '고치던 글')).toHaveCount(1)
})

test('완료 저장이 끝나고 목록이 늦게 따라와도 체크 상자가 이전 값으로 되돌아가지 않는다', async ({ page }) => {
  const errors = await open(page)
  await write(page, '늦게 읽히는 메모')
  const memo = await fixed(page, '늦게 읽히는 메모')
  const box = memo.getByLabel('완료')
  await page.getByLabel('목록 읽기 느리게').check()
  for (const done of [true, false]) {
    // 저장이 끝날 때까지 프레임마다 상자 값을 적어 둔다. 잠깐이라도 이전 값으로 돌아가면 잡는다.
    await box.evaluate((el: HTMLInputElement) => {
      const seen: boolean[] = []
      Object.assign(window, { seen })
      const tick = () => { seen.push(el.checked); if (seen.length < 600) requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    })
    await box.click()
    // 저장은 끝났지만(상자가 다시 눌린다) 목록은 아직 이전 값이다. 이 사이에도 누른 값이 보여야 한다.
    await expect(box).toBeEnabled()
    expect(await memo.getAttribute('data-done')).toBe(done ? null : 'true')
    expect(await box.isChecked()).toBe(done)
    if (done) await expect(memo).toHaveAttribute('data-done', 'true')
    else await expect(memo).not.toHaveAttribute('data-done')
    await expect(box).toBeChecked({ checked: done })
    const seen = await page.evaluate(() => (window as unknown as { seen: boolean[] }).seen)
    expect(seen.slice(seen.indexOf(done))).not.toContain(!done)
  }
  expect(errors).toEqual([])
})

test('저장에 실패하면 쓰던 글이 남고, 다시 저장하면 한 번만 저장된다', async ({ page }) => {
  await open(page)
  await page.getByLabel('저장 실패 흉내').check()
  const field = composer(page).getByPlaceholder('메모 내용')
  await field.fill('잃으면 안 되는 글')
  await composer(page).getByRole('button', { name: '메모 저장' }).click()
  await expect(composer(page).getByRole('alert')).toContainText('쓰던 글은 남아')
  await expect(field).toHaveValue('잃으면 안 되는 글')
  await expect(items(page)).toHaveCount(0)

  await page.getByLabel('저장 실패 흉내').uncheck()
  await composer(page).getByRole('button', { name: '메모 저장' }).click()
  await expect(item(page, '잃으면 안 되는 글')).toHaveCount(1)
  await expect(field).toHaveValue('')
  await expect(composer(page).getByRole('alert')).toHaveCount(0)

  // 고치기도 실패하면 고치던 글이 남는다.
  await page.getByLabel('저장 실패 흉내').check()
  const memo = await fixed(page, '잃으면 안 되는 글')
  await memo.getByRole('button', { name: '고치기' }).click()
  await memo.getByLabel('메모 고치기').fill('고친 글')
  await memo.getByRole('button', { name: '저장', exact: true }).click()
  await expect(memo.getByRole('alert')).toBeVisible()
  await expect(memo.getByLabel('메모 고치기')).toHaveValue('고친 글')
})

test('저장은 되었는데 응답을 잃으면, 글을 고쳐 다시 저장해도 메모는 하나이고 고친 글이 남는다', async ({ page }) => {
  await open(page)
  await page.getByLabel('응답 잃음 흉내').check()
  const field = composer(page).getByPlaceholder('메모 내용')
  await field.fill('첫 글')
  await composer(page).getByRole('button', { name: '메모 저장' }).click()
  await expect(composer(page).getByRole('alert')).toBeVisible()
  await expect(field).toHaveValue('첫 글')
  await page.getByLabel('응답 잃음 흉내').uncheck()
  await field.fill('고친 첫 글')
  await composer(page).getByRole('button', { name: '메모 저장' }).click()
  await expect(field).toHaveValue('')
  await expect(items(page)).toHaveCount(1)
  await expect(item(page, '고친 첫 글')).toHaveCount(1)
})

test('글과 주소를 안전하게 보인다', async ({ page }) => {
  const errors = await open(page)
  const text = '<img src=x onerror="window.__hacked=1"> javascript:window.__hacked=2 <script>window.__hacked=3</script> '
    + 'https://example.com/a?b=1. data:text/html,hi'
  await write(page, text)
  const memo = items(page).first()
  await expect(memo.locator('[data-part=memo-text]')).toHaveText(text)
  await expect(memo.locator('img, script')).toHaveCount(0)
  const links = memo.locator('a')
  await expect(links).toHaveCount(1)
  await expect(links).toHaveAttribute('href', 'https://example.com/a?b=1')
  await expect(links).toHaveAttribute('rel', /noopener/)
  await expect(links).toHaveAttribute('target', '_blank')
  expect(await page.evaluate(() => (window as unknown as { __hacked?: number }).__hacked)).toBeUndefined()
  expect(errors).toEqual([])
})

test('휴대폰 크기와 키보드로 쓸 수 있다', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 })
  await open(page)
  const field = composer(page).getByPlaceholder('메모 내용')
  await field.focus()
  await page.keyboard.type('키보드 메모')
  await page.keyboard.press('Control+Enter')
  await expect(item(page, '키보드 메모')).toHaveCount(1)
  await item(page, '키보드 메모').getByLabel('완료').focus()
  await page.keyboard.press('Space')
  await expect(item(page, '키보드 메모')).toHaveAttribute('data-done', 'true')
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
})
