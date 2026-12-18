import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

/**
 * 브라우저 API(IndexedDB, Web Locks, BroadcastChannel, WebSocket)를 쓰는 부분의 시험.
 * 데모 서버가 /collab에 시험용 방을 열고, /__room으로 끊기·되돌리기·회수 등을 흉내 낸다.
 * 상태와 사건은 window.collab으로 읽는다(화면 문구는 M3-14).
 */

interface RoomState { seq: number; epoch: number; name: string; confirmed: Record<string, number>; connections: number }
interface ClientState { status: string; ready: boolean; canEdit: boolean; pending: number; stranded: number; storage: string; adopted: string[] }

const room = async (request: APIRequestContext, action: string): Promise<RoomState> =>
  (await request.get(`/__room/${action}`)).json() as Promise<RoomState>

const open = async (page: Page) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await expect(page.locator('body[data-ready=true]')).toBeAttached()
  return errors
}
const state = (page: Page) => page.evaluate(() => (globalThis as unknown as { collab: { state(): ClientState } }).collab.state())
const clientId = (page: Page) => page.evaluate(() => (globalThis as unknown as { collab: { client: { clientId: string } } }).collab.client.clientId)
const nameOf = (page: Page) => page.evaluate(() => (globalThis as unknown as { collab: { name(): string | null } }).collab.name())
const rename = (page: Page, name: string) =>
  page.evaluate((n) => (globalThis as unknown as { collab: { rename(n: string): { ok: boolean; batchId?: string } } }).collab.rename(n), name)
const events = (page: Page, type: string) =>
  page.evaluate((t) => (globalThis as unknown as { collab: { events: { type: string }[] } }).collab.events.filter((e) => e.type === t), type)
const until = async (page: Page, check: (s: ClientState) => boolean) =>
  expect.poll(async () => check(await state(page)), { timeout: 10_000 }).toBe(true)

test.beforeEach(async ({ request }) => {
  await room(request, 'fresh')
})

test('편집이 바로 보이고 확정 뒤 서버와 같아진다', async ({ page, request }) => {
  const errors = await open(page)
  await until(page, (s) => s.status === 'online' && s.ready)
  const result = await rename(page, '큰 거실')
  expect(result.ok).toBe(true)
  expect(await nameOf(page)).toBe('큰 거실')
  await until(page, (s) => s.pending === 0)
  const server = await room(request, 'state')
  expect(server.name).toBe('큰 거실')
  expect(server.confirmed[result.batchId!]).toBe(1)
  expect(errors).toEqual([])
})

test('끊긴 동안 편집하고 새로고침해도 남고, 다시 연결되면 한 번만 적용된다', async ({ page, request }) => {
  const errors = await open(page)
  await until(page, (s) => s.status === 'online')
  await page.waitForTimeout(200) // 확정 장면이 IndexedDB에 저장된다
  await room(request, 'block')
  await until(page, (s) => s.status !== 'online')
  const result = await rename(page, '끊긴 동안')
  const before = await clientId(page)
  await page.reload()
  await expect(page.locator('body[data-ready=true]')).toBeAttached()
  // 새로고침한 탭은 새 id로 열리고, 저장된 장면과 이전 탭의 대기 묶음을 이어받아 보여준다.
  await until(page, (s) => s.ready && s.adopted.includes(before))
  expect(await clientId(page)).not.toBe(before)
  expect(await nameOf(page)).toBe('끊긴 동안')
  expect((await state(page)).pending).toBe(1)
  await room(request, 'unblock')
  await until(page, (s) => s.status === 'online' && s.pending === 0 && s.adopted.length === 0)
  const server = await room(request, 'state')
  expect(server.name).toBe('끊긴 동안')
  expect(server.confirmed[result.batchId!]).toBe(1)
  expect(errors).toEqual([])
})

test('닫힌 탭의 대기 묶음은 남은 탭 하나만 이어받는다', async ({ page, context, request }) => {
  const others = [await context.newPage(), await context.newPage()]
  await open(page)
  for (const p of others) await open(p)
  for (const p of [page, ...others]) await until(p, (s) => s.status === 'online')
  await room(request, 'block')
  for (const p of [page, ...others]) await until(p, (s) => s.status !== 'online')
  const result = await rename(page, '닫힌 탭')
  const closed = await clientId(page)
  await page.close()
  await expect.poll(async () => {
    const adopted = await Promise.all(others.map(async (p) => (await state(p)).adopted.includes(closed)))
    return adopted.filter(Boolean).length
  }, { timeout: 10_000 }).toBe(1)
  // 이어받지 않은 탭은 계속 기다리기만 한다.
  await others[0]!.waitForTimeout(300)
  const adopted = await Promise.all(others.map(async (p) => (await state(p)).adopted.includes(closed)))
  expect(adopted.filter(Boolean)).toHaveLength(1)
  const adopter = others[adopted.indexOf(true)]!
  expect(await nameOf(adopter)).toBe('닫힌 탭')
  await room(request, 'unblock')
  await until(adopter, (s) => s.status === 'online' && s.adopted.length === 0 && s.pending === 0)
  expect((await room(request, 'state')).confirmed[result.batchId!]).toBe(1)
  // 이어받지 않은 탭은 대기 묶음이 원래 없으므로 다시 연결되어 확정을 받을 때까지 이름으로 기다린다.
  for (const p of others) await expect.poll(() => nameOf(p), { timeout: 10_000 }).toBe('닫힌 탭')
})

test('두 탭의 실행 취소가 섞이지 않는다', async ({ page, context, request }) => {
  const other = await context.newPage()
  await open(page)
  await open(other)
  for (const p of [page, other]) await until(p, (s) => s.status === 'online')
  await rename(page, 'A가 바꿈')
  await until(page, (s) => s.pending === 0)
  // 다른 탭에는 실행 취소할 것이 없다.
  expect(await other.evaluate(() => (globalThis as unknown as { collab: { client: { undo(): unknown } } }).collab.client.undo())).toEqual({ ok: false, reason: 'nothing' })
  expect((await page.evaluate(() => (globalThis as unknown as { collab: { client: { undo(): { ok: boolean } } } }).collab.client.undo())).ok).toBe(true)
  await until(page, (s) => s.pending === 0)
  expect((await room(request, 'state')).name).not.toBe('A가 바꿈')
})

test('앱 버전이 맞지 않으면 편집을 막고 대기 묶음을 보존한다', async ({ page, request }) => {
  await open(page)
  await until(page, (s) => s.status === 'online')
  await room(request, 'block')
  await until(page, (s) => s.status !== 'online')
  const result = await rename(page, '버전 전')
  await room(request, 'protocol?v=999')
  await room(request, 'unblock')
  await until(page, (s) => s.status === 'outdated' && !s.canEdit && s.pending === 1)
  expect((await rename(page, '막힘')).ok).toBe(false)
  // 새 버전으로 새로고침하면(여기서는 서버를 되돌려 흉내 낸다) 보존한 묶음을 보낸다.
  await room(request, 'protocol?v=1')
  await page.reload()
  await expect(page.locator('body[data-ready=true]')).toBeAttached()
  // 새 탭은 연결된 뒤에 이전 탭의 묶음을 이어받을 수 있으므로, 대기가 0인 것만으로는 끝났다고 볼 수 없다. 방에서 확인한다.
  await expect.poll(async () => (await room(request, 'state')).confirmed[result.batchId!], { timeout: 10_000 }).toBe(1)
  await until(page, (s) => s.status === 'online' && s.pending === 0 && s.adopted.length === 0)
})

test('끊긴 사이 되돌리기가 있었으면 묶음을 파일로 내보낼 수 있게 남기고, 권한이 회수되면 파일만 준다', async ({ page, request }) => {
  await open(page)
  await until(page, (s) => s.status === 'online')
  await room(request, 'block')
  await until(page, (s) => s.status !== 'online')
  await rename(page, '되돌리기 전')
  await room(request, 'reset?branch=auto-1')
  await room(request, 'unblock')
  await until(page, (s) => s.status === 'online' && s.stranded === 1 && s.pending === 0)
  const file = await page.evaluate(() => (globalThis as unknown as { collab: { stranded(): unknown } }).collab.stranded())
  expect(file).toMatchObject({ format: 'home-renderer-unsent', batches: [{ reason: 'epoch', canMove: true }] })

  await rename(page, '회수 전')
  await room(request, 'block')
  await until(page, (s) => s.status !== 'online')
  await rename(page, '회수 뒤')
  await room(request, 'revoke')
  await room(request, 'unblock')
  await until(page, (s) => s.status === 'forbidden' && !s.canEdit)
  const after = await page.evaluate(() => (globalThis as unknown as { collab: { stranded(): { batches: { reason: string; canMove: boolean }[] } } }).collab.stranded())
  expect(after.batches.filter((b) => b.reason === 'forbidden').every((b) => !b.canMove)).toBe(true)
  expect(after.batches.some((b) => b.reason === 'forbidden')).toBe(true)
})

test('저장 공간이 가득 차면 알리고, 풀리면 다시 저장한다', async ({ page }) => {
  await open(page)
  await until(page, (s) => s.status === 'online')
  await page.evaluate(() => (globalThis as unknown as { collab: { setFull(v: boolean): void } }).collab.setFull(true))
  await rename(page, '저장 못함')
  await until(page, (s) => s.storage === 'failed')
  expect(await events(page, 'storage')).toEqual([expect.objectContaining({ ok: false, quota: true })])
  await page.evaluate(() => (globalThis as unknown as { collab: { setFull(v: boolean): void } }).collab.setFull(false))
  await until(page, (s) => s.storage === 'ok')
})
