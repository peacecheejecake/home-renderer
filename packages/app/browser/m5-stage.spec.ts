import { shortId } from '@home-renderer/history/core'
import type { Scene } from '@home-renderer/scene-core'
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { importHome, pairScenes } from './pair-support.ts'
import { button, click, plan, shot, side, watch } from './support.ts'

/**
 * M5 단계 전체 시험(M5-10): 서버 집에서 브랜치 둘로 다른 배치안을 만들고 → 나란히 비교하고 → 충돌 하나를 고르며 구조 문제
 * 알림을 확인하고 → main에 병합한다. main을 편집하던 다른 브라우저(쓰기 링크 손님)의 화면에 바로 반영되고 그 사람의 편집이
 * 남으며, 이력에 부모 둘인 커밋이 보인다. 병합 전 커밋으로 되돌리면 원래 main으로 돌아간다.
 * 서버 응답을 가로채지 않는다. 충돌(방 이름 바꾸기 ↔ 방 지우기)과 구조 문제(경계선을 지운 공간에 방 둘)는 실제 서버의
 * 실제 병합 계산이 만든다. 장면은 화면 글자가 아니라 평면도의 요소 id와 위치, 서버 커밋의 장면으로 확인한다.
 */

const status = (page: Page) => page.locator('.save.live')
const dialog = (page: Page) => page.getByRole('dialog')
const historyDialog = (page: Page) => page.getByRole('dialog', { name: '이력' })
const mergePanel = (page: Page) => page.getByRole('dialog', { name: /에 병합$/ })
const roomLabel = (scope: Page | Locator, name: string) =>
  ('mouse' in scope ? plan(scope) : scope).locator('[data-label^="room:"]').filter({ hasText: name })
/** 장면의 요소 그림. 칠하기(data-part)는 뺀다. */
const element = (scope: Locator, kind: string, id: string) => scope.locator(`[data-kind="${kind}"][data-id="${id}"]:not([data-part])`)
test.use({ actionTimeout: 20_000 })

const A = '배치 A'
const B = '배치 B'

/** 시험용 집: 예시 집(방 9개)에 부품 가구 50개(pair-0 … pair-49). 거실과 주방/식당 사이에 경계선이 있다. */
const BASE = pairScenes().before
const DIVIDER = 'divider-living-kitchen'
const KITCHEN = 'room-kitchen'
const original = (id: string) => ({ x: BASE.placements[id]!.position.x, y: BASE.placements[id]!.position.y })
// 배치안과 main의 가구 자리(mm)
const PLAN_A = { 'pair-0': { x: 1500, y: 1500 }, 'pair-1': { x: 2000, y: 2500 } }
const PLAN_B = { 'pair-0': { x: 3500, y: 1300 } }
const MAIN_MOVE = { 'pair-30': { x: 2000, y: 4800 } }

async function fakeLogin(page: Page, sub: string, name: string) {
  await expect(page.getByRole('heading', { name: '가짜 로그인(시험용)' })).toBeVisible()
  await page.getByLabel('sub').fill(sub)
  await page.getByLabel('이름').fill(name)
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
}

async function login(page: Page, sub: string, name: string) {
  await button(page, 'Google로 로그인').click()
  await fakeLogin(page, sub, name)
  await expect(page.getByText('로그인했습니다.')).toBeVisible()
}

let runs = 0
/** 시험용 집을 백업 파일로 불러와 서버로 옮기고 연다. 서버 집의 id를 돌려준다. */
async function ownerOpens(page: Page): Promise<string> {
  const title = `M5 단계 ${Date.now()}-${++runs}`
  await page.goto('/')
  await importHome(page, title, BASE)
  await button(page, '내 집 목록으로').click()
  await login(page, 'stage5-owner', '집주인')
  await button(page, `${title} 서버로 옮기기`).click()
  await dialog(page).getByRole('button', { name: '옮기기', exact: true }).click()
  await expect(page.getByText('서버로 옮겼습니다.')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  return decodeURIComponent(new URL(page.url()).hash.split('/')[2]!)
}

/** 소유자가 쓰기 링크를 만들고, 손님이 다른 브라우저 문맥에서 로그인해 main을 연다. */
async function guestJoins(browser: Browser, page: Page) {
  await menu(page, /^공유/)
  const share = dialog(page)
  await share.getByRole('radio', { name: /^쓰기:/ }).check()
  await share.getByRole('button', { name: '쓰기 링크 만들기' }).click()
  const url = await share.getByLabel(/링크를 만들었습니다/).inputValue()
  await share.getByRole('button', { name: '확인' }).click()
  await share.getByRole('button', { name: '닫기', exact: true }).click()
  const context = await browser.newContext()
  const guest = await context.newPage()
  await guest.goto('/')
  await login(guest, `stage5-guest-${runs}`, '손님')
  await guest.goto(url)
  await expect(status(guest)).toHaveText('실시간 연결됨', { timeout: 20_000 })
  expect(decodeURIComponent(new URL(guest.url()).hash)).toMatch(/\/main$/)
  return { context, guest }
}

async function menu(page: Page, item: string | RegExp) {
  await button(page, '메뉴').click()
  await page.getByRole('group', { name: '메뉴' }).getByRole('button', { name: item }).click()
}

/** 평면도 위 요소를 눌러 고른다. 브랜치를 옮긴 직후 다시 그려질 수 있어 자리를 얻을 때까지 다시 찾는다. */
async function pressOn(target: Locator) {
  let box: { x: number; y: number; width: number; height: number } | null = null
  await expect.poll(async () => (box = await target.boundingBox()) !== null, { timeout: 15_000 }).toBe(true)
  box = box!
  await target.page().mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

async function renameRoom(page: Page, from: string, to: string) {
  await pressOn(roomLabel(page, from))
  await expect(side(page).getByLabel('이름')).toHaveValue(from)
  await side(page).getByLabel('이름').fill(to)
  await side(page).getByLabel('이름').press('Enter')
  await expect(roomLabel(page, to)).toBeVisible()
}

/** 평면도에 그린 가구의 가운데(mm). 바닥 윤곽(네 꼭짓점)의 평균이라 회전과 상관없다. */
async function placedAt(scope: Locator, id: string) {
  const d = await element(scope, 'placements', id).locator('path').first().getAttribute('d')
  const n = d!.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number).slice(0, 8)
  return { x: Math.round((n[0]! + n[2]! + n[4]! + n[6]!) / 4), y: Math.round((n[1]! + n[3]! + n[5]! + n[7]!) / 4) }
}
const expectPlaced = (scope: Locator, id: string, at: { x: number; y: number }) =>
  expect.poll(() => placedAt(scope, id), { timeout: 15_000 }).toEqual(at)

/** 속성의 숫자 칸으로 가구를 옮긴다. */
async function moveFurniture(page: Page, moves: Record<string, { x: number; y: number }>) {
  for (const [id, at] of Object.entries(moves)) {
    await pressOn(element(plan(page), 'placements', id))
    await expect(side(page).getByLabel('가로 위치(x)')).toBeVisible()
    for (const [label, value] of [['가로 위치(x)', at.x], ['세로 위치(y)', at.y]] as const) {
      await side(page).getByLabel(label).fill(String(value))
      await side(page).getByLabel(label).press('Enter')
    }
    await expectPlaced(plan(page), id, at)
  }
  await page.keyboard.press('Escape')
}

async function commit(page: Page, message: string) {
  await menu(page, /^이력/)
  const history = historyDialog(page)
  await history.getByLabel('커밋 메시지').fill(message)
  await history.getByRole('button', { name: '커밋', exact: true }).click()
  await expect(history.getByRole('region', { name: '커밋 목록' })).toContainText(message, { timeout: 15_000 })
  await history.getByRole('button', { name: '닫기', exact: true }).click()
}

/** main의 마지막 커밋에서 브랜치를 만들고 그 브랜치로 옮긴다. */
async function branchFromMain(page: Page, name: string) {
  await menu(page, /^이력/)
  const history = historyDialog(page)
  await history.getByRole('combobox', { name: '커밋 목록' }).selectOption({ label: 'main' })
  const list = history.getByRole('region', { name: '커밋 목록' })
  await expect(list.getByRole('button').first()).toContainText('최신')
  await list.getByRole('button').first().click()
  await history.getByRole('button', { name: '여기서 브랜치 만들기' }).click()
  await history.getByLabel('새 브랜치 이름').fill(name)
  await history.getByRole('button', { name: '만들기', exact: true }).click()
  await expect(page.getByText(`브랜치 ‘${name}’을(를) 만들었습니다.`)).toBeVisible()
  await history.getByLabel('편집 중인 브랜치').selectOption({ label: name })
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  expect(decodeURIComponent(new URL(page.url()).hash)).not.toMatch(/\/main$/)
  // 브랜치를 옮기면 이력 창이 닫힌다.
  await expect(history).toHaveCount(0)
}

interface Branch { id: string; name: string; head: string }
interface Commit { id: string; kind: string; parents: string[]; message: string }

async function api<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(path)
  expect(response.ok(), await response.text()).toBe(true)
  return await response.json() as T
}
const branchList = async (page: Page, space: string) =>
  (await api<{ branches: Branch[] }>(page, `/api/spaces/${encodeURIComponent(space)}/branches`)).branches
const branchHead = async (page: Page, space: string, name: string) => (await branchList(page, space)).find((b) => b.name === name)!.head
const commitAt = (page: Page, space: string, id: string) =>
  api<{ commit: Commit; scene: Scene }>(page, `/api/spaces/${encodeURIComponent(space)}/commits/${id}`)

/** 서버에 저장된 장면의 가구 자리 */
const position = (scene: Scene, id: string) => ({ x: scene.placements[id]!.position.x, y: scene.placements[id]!.position.y })

test('두 배치안을 나란히 비교하고 충돌을 골라 main에 병합하면 편집 중인 손님 화면에 반영되고, 병합 전 커밋으로 되돌리면 원래 main이다', async ({ browser, page }) => {
  test.setTimeout(240_000)
  const problems = watch(page)
  const space = await ownerOpens(page)
  const { context, guest } = await guestJoins(browser, page)
  const guestProblems = watch(guest)
  const start = await branchHead(page, space, 'main')

  // 1. 배치안 A: 거실 가구 둘을 옮긴다.
  await branchFromMain(page, A)
  await moveFurniture(page, PLAN_A)
  await commit(page, '배치 A: 거실 가구 옮김')

  // 2. 배치안 B: main의 같은 커밋에서 갈라져 거실과 주방을 튼다(경계선과 주방 방을 지움). 의자는 트인 자리로 옮긴다.
  await branchFromMain(page, B)
  // A에서 옮긴 것은 B에 없다(main의 커밋에서 갈라졌다).
  await expectPlaced(plan(page), 'pair-0', original('pair-0'))
  await click(page, 2620, 1300)
  await side(page).getByRole('button', { name: '경계선 지우기' }).click()
  await expect(element(plan(page), 'dividers', DIVIDER)).toHaveCount(0)
  await pressOn(roomLabel(page, '주방/식당'))
  await side(page).getByRole('button', { name: '방 지우기' }).click()
  await expect(roomLabel(page, '주방/식당')).toHaveCount(0)
  await moveFurniture(page, PLAN_B)
  await commit(page, '배치 B: 거실·주방 트기')

  // 3. 그사이 main에서 손님이 주방 이름을 바꾸고(B는 그 방을 지웠다) 침실 가구 하나를 옮겨 커밋한다.
  await renameRoom(guest, '주방/식당', '부엌')
  await moveFurniture(guest, MAIN_MOVE)
  await commit(guest, '메인: 부엌 이름, 침실 가구')
  const before = await branchHead(page, space, 'main')
  const sourceHead = await branchHead(page, space, B)
  expect(before).not.toBe(start)
  // 두 배치안은 main의 같은 커밋에서 갈라졌다.
  for (const name of [A, B]) {
    expect((await commitAt(page, space, await branchHead(page, space, name))).commit.parents).toEqual([start])
  }

  // 4. 나란히 비교: 이전은 배치 A의 마지막 커밋, 이후는 배치 B의 마지막 커밋
  await menu(page, '비교: 두 시점의 차이')
  const setup = dialog(page)
  for (const [legend, name] of [['이전', A], ['이후', B]] as const) {
    const group = setup.getByRole('group', { name: legend })
    await group.getByLabel('브랜치').selectOption({ label: name })
    await group.getByLabel('시점').selectOption('head')
  }
  await setup.getByRole('button', { name: '비교', exact: true }).click()
  await expect(page.getByText('비교 중 (읽기 전용)')).toBeVisible()
  await expect(page.locator('.notice.compare')).toContainText(`${A} · 마지막 커밋 ‘배치 A: 거실 가구 옮김’`)
  await expect(page.locator('.notice.compare')).toContainText(`${B} · 마지막 커밋 ‘배치 B: 거실·주방 트기’`)
  await button(page, '나란히 보기').click()
  const left = page.locator('.pair-side[data-side=before]')
  const right = page.locator('.pair-side[data-side=after]')
  await expect(left.locator('.pair-label')).toContainText(A)
  await expect(right.locator('.pair-label')).toContainText(B)
  // 같은 가구가 양쪽에서 각 배치안의 자리에 있다.
  await expectPlaced(left, 'pair-0', PLAN_A['pair-0'])
  await expectPlaced(right, 'pair-0', PLAN_B['pair-0'])
  await expectPlaced(left, 'pair-1', PLAN_A['pair-1'])
  await expectPlaced(right, 'pair-1', original('pair-1'))
  // 경계선과 주방은 A에만 있다. 지운 것은 이전 쪽에서 삭제로 칠한다.
  await expect(element(left, 'dividers', DIVIDER)).toHaveCount(1)
  await expect(element(right, 'dividers', DIVIDER)).toHaveCount(0)
  await expect(roomLabel(left, '주방/식당')).toBeVisible()
  await expect(roomLabel(right, '주방/식당')).toHaveCount(0)
  await expect(left.locator(`[data-part="emphasis"][data-kind="dividers"][data-id="${DIVIDER}"][data-tone="removed"]`)).toHaveCount(1)
  await expect(right.locator('[data-part="emphasis"][data-kind="placements"][data-id="pair-0"]')).toHaveCount(1)
  await shot(page, 'm5-stage-pair')
  await button(page, '비교 닫기').click()
  await expect(page.getByText('비교 중 (읽기 전용)')).toHaveCount(0)
  await expect(page.locator('.pair')).toHaveCount(0)

  // 5. 배치 B를 main에 병합한다. 충돌은 손님이 이름을 바꾼 주방을 B가 지운 것 하나다.
  await menu(page, /^이력/)
  await historyDialog(page).getByRole('region', { name: '병합' }).getByRole('button', { name: '이 브랜치를 main에 병합' }).click()
  const panel = mergePanel(page)
  await expect(panel).toBeVisible({ timeout: 15_000 })
  await expect(panel.getByTestId('merge-summary')).toContainText('충돌 1개')
  const conflict = panel.getByRole('region', { name: '충돌' }).getByRole('listitem')
  await expect(conflict).toHaveCount(1)
  await expect(conflict).toContainText('부엌')
  // 기본은 살리기(main의 부엌)다. 그러면 경계선이 없는 공간에 거실과 부엌 두 방이 남아 구조 문제가 생긴다.
  await expect(conflict.getByRole('radio').nth(0)).toBeChecked()
  const structural = panel.getByRole('region', { name: '구조 문제' })
  await expect(structural).toContainText('한 공간에 방이 둘 이상 있습니다.', { timeout: 15_000 })
  await expect(panel.getByRole('alert')).toContainText('병합하면 구조 문제가 1개 생깁니다.')
  await expect(panel.getByRole('button', { name: '병합하지 않기' })).toBeVisible()
  await expect(panel.getByRole('button', { name: '그래도 병합' })).toBeVisible()
  // 문제를 누르면 그 방들을 평면도에 칠한다.
  await structural.getByRole('button').first().click()
  for (const room of ['room-living', KITCHEN]) {
    await expect(plan(page).locator(`[data-part^="emphasis"][data-kind="rooms"][data-id="${room}"]`).first()).toBeAttached()
  }
  await shot(page, 'm5-stage-structural')
  // B 쪽(지우기)을 고르면 구조 문제가 없어진다.
  await conflict.getByRole('radio').nth(1).check()
  await expect(panel.getByText('병합해도 새로 생기는 문제가 없습니다.')).toBeVisible({ timeout: 15_000 })
  await expect(structural).toHaveCount(0)
  await expect(panel.getByRole('button', { name: '병합', exact: true })).toBeEnabled()

  // 병합 화면을 보는 동안 손님은 main에서 계속 편집한다(커밋하지 않음).
  await renameRoom(guest, '침실', '안방')
  await expect(status(guest)).toHaveText('실시간 연결됨', { timeout: 15_000 })

  await panel.getByRole('button', { name: '병합', exact: true }).click()
  await expect(page.getByText(`‘${B}’을(를) main에 병합했습니다.`)).toBeVisible({ timeout: 20_000 })
  const question = page.getByRole('dialog', { name: `브랜치 ‘${B}’을(를) 지울까요?` })
  await question.getByRole('button', { name: '브랜치 두기' }).click()
  await expect(question).toHaveCount(0)

  // 6. 손님 화면: 병합이 바로 반영되고 손님이 병합 중에 한 편집(안방)과 앞서 옮긴 가구가 남는다.
  await expect(guest.getByText(`‘${B}’ 브랜치가 이 브랜치에 병합되었습니다. 화면을 병합한 내용으로 바꿨습니다. 병합한 사람: 집주인.`)).toBeVisible({ timeout: 15_000 })
  await expect(element(plan(guest), 'dividers', DIVIDER)).toHaveCount(0)
  await expect(roomLabel(guest, '부엌')).toHaveCount(0)
  await expect(roomLabel(guest, '안방')).toBeVisible()
  await expectPlaced(plan(guest), 'pair-0', PLAN_B['pair-0'])
  await expectPlaced(plan(guest), 'pair-30', MAIN_MOVE['pair-30'])
  await expectPlaced(plan(guest), 'pair-1', original('pair-1'))
  await expect(status(guest)).toHaveText('실시간 연결됨')
  await shot(guest, 'm5-stage-guest')

  // 7. 이력: main의 마지막 커밋이 부모 둘(병합 전 main, 배치 B)인 병합 커밋이다.
  const merged = await branchHead(page, space, 'main')
  const { commit: mergeCommit, scene: mergedScene } = await commitAt(page, space, merged)
  expect(mergeCommit.kind).toBe('merge')
  expect(mergeCommit.parents).toEqual([before, sourceHead])
  expect(mergedScene.dividers[DIVIDER]).toBeUndefined()
  expect(mergedScene.rooms[KITCHEN]).toBeUndefined()
  expect(mergedScene.rooms['room-bedroom']!.name).toBe('안방')
  expect(position(mergedScene, 'pair-0')).toEqual(PLAN_B['pair-0'])
  expect(position(mergedScene, 'pair-30')).toEqual(MAIN_MOVE['pair-30'])
  expect(position(mergedScene, 'pair-1')).toEqual(original('pair-1'))
  await menu(page, /^이력/)
  const history = historyDialog(page)
  await history.getByRole('combobox', { name: '커밋 목록' }).selectOption({ label: 'main' })
  const top = history.getByRole('region', { name: '커밋 목록' }).locator(`[data-commit="${merged}"]`)
  await expect(top).toContainText(`${B}을(를) main에 병합`)
  await expect(top).toContainText('병합')
  await expect(top.locator('code')).toHaveText([shortId(merged), shortId(before), shortId(sourceHead)])
  await shot(page, 'm5-stage-history')

  // 8. main으로 옮겨 병합 전 커밋으로 되돌린다.
  await history.getByLabel('편집 중인 브랜치').selectOption({ label: 'main' })
  await expect(page).toHaveURL(/\/main$/)
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  await expect(history).toHaveCount(0)
  await menu(page, /^이력/)
  await history.getByRole('region', { name: '커밋 목록' }).locator(`[data-commit="${before}"]`).click()
  await history.getByRole('button', { name: 'main을(를) 이 시점으로 되돌리기' }).click()
  await history.getByRole('alertdialog', { name: '되돌리기 확인' }).getByRole('button', { name: '실행' }).click()
  await expect.poll(async () => (await branchHead(page, space, 'main')) !== merged, { timeout: 30_000 }).toBe(true)
  const reverted = await commitAt(page, space, await branchHead(page, space, 'main'))
  expect(reverted.commit.kind).toBe('revert')
  const original_ = await commitAt(page, space, before)
  // 되돌린 장면이 병합 전 main의 커밋과 같다(필드 순서는 보지 않는다).
  expect(reverted.scene).toEqual(original_.scene)
  for (const screen of [page, guest]) {
    await expect(element(plan(screen), 'dividers', DIVIDER)).toHaveCount(1, { timeout: 20_000 })
    await expect(roomLabel(screen, '부엌')).toBeVisible()
    await expect(roomLabel(screen, '침실')).toBeVisible()
    await expect(roomLabel(screen, '안방')).toHaveCount(0)
    await expectPlaced(plan(screen), 'pair-0', original('pair-0'))
    await expectPlaced(plan(screen), 'pair-30', MAIN_MOVE['pair-30'])
  }
  await context.close()
  expect(problems).toEqual([])
  expect(guestProblems).toEqual([])
})
