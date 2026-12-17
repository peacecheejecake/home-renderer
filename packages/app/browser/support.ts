import type { Scene } from '@home-renderer/scene-core'
import { expect, type Page } from '@playwright/test'

export const plan = (page: Page) => page.getByRole('application', { name: '평면도' })
export const three = (page: Page) => page.getByRole('application', { name: /^3D 공간/ })
export const side = (page: Page) => page.getByRole('complementary')
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
export const saved = (page: Page) => expect(page.locator('.save')).toHaveText('저장됨', { timeout: 15_000 })

/** 오류와 외부 요청을 모은다. 시험 끝에 비어 있는지 본다. */
export function watch(page: Page): string[] {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
  page.on('request', (r) => { if (!/^(http:\/\/localhost:|data:|blob:)/.test(r.url())) problems.push(`외부 요청 ${r.url()}`) })
  return problems
}

export interface StoredHome { name: string; title: string; scene: Scene }

/** 저장소에 실제로 남은 집들. 화면이 보여주는 값에 기대지 않는다. */
export const storedHomes = (page: Page): Promise<StoredHome[]> => page.evaluate(() => new Promise<StoredHome[]>((resolve, reject) => {
  const request = indexedDB.open('home-renderer')
  request.onerror = () => reject(request.error)
  request.onsuccess = () => {
    const store = request.result.transaction('documentBody').objectStore('documentBody')
    const keys = store.getAllKeys()
    const bodies = store.getAll()
    bodies.onsuccess = () => {
      request.result.close()
      resolve(bodies.result.map((body: string, i) => ({ name: String(keys.result[i]), ...JSON.parse(body) as Omit<StoredHome, 'name'> })))
    }
  }
}))
export const storedScene = async (page: Page): Promise<Scene> => {
  const id = new URL(page.url()).hash.replace('#/home/', '')
  return (await storedHomes(page)).find((h) => h.name === `home:${id}`)!.scene
}

/** 평면 좌표(mm)의 페이지 위치. 매번 지금의 변환을 읽는다. */
export async function at(page: Page, x: number, y: number) {
  const box = (await plan(page).boundingBox())!
  const text = (await plan(page).locator('> g').first().getAttribute('transform'))!
  const [scale, , , , left, top] = text.match(/-?[\d.e-]+/g)!.map(Number) as [number, number, number, number, number, number]
  return { x: box.x + left + x * scale, y: box.y + top + y * scale }
}
export async function click(page: Page, x: number, y: number) {
  const p = await at(page, x, y)
  await page.mouse.move(p.x, p.y, { steps: 3 })
  await page.mouse.down()
  await page.mouse.up()
}
export async function drawWalls(page: Page, ...points: [number, number][]) {
  for (const [x, y] of points) await click(page, x, y)
}

/** 색칠한 네모와 선이 있는 그림 파일을 만든다. */
export async function image(page: Page, width: number, height: number, shapes: [color: string, x: number, y: number, w: number, h: number][], type = 'image/png') {
  const bytes = await page.evaluate(async ([w, h, list, mime]) => {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const c = canvas.getContext('2d')!
    c.fillStyle = '#fff'
    c.fillRect(0, 0, w, h)
    for (const [color, x, y, width, height] of list) {
      c.fillStyle = color
      c.fillRect(x, y, width, height)
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, 0.95))
    return [...new Uint8Array(await blob!.arrayBuffer())]
  }, [width, height, shapes, type] as const)
  return { name: type === 'image/png' ? 'image.png' : 'image.jpg', mimeType: type, buffer: Buffer.from(bytes) }
}
type FileData = Awaited<ReturnType<typeof image>>

export async function choose(page: Page, open: () => Promise<void>, files: FileData | FileData[] | string) {
  const waiting = page.waitForEvent('filechooser')
  await open()
  await (await waiting).setFiles(files)
}

/** 800 x 600 그림. 벽이 (100, 100)-(700, 500)과 가운데 세로선 x=400에 있다. 1px이 10mm면 6m x 4m 집이다. */
export const planImage = (page: Page) => image(page, 800, 600, [
  ['#222', 95, 95, 610, 10], ['#222', 95, 495, 610, 10], ['#222', 95, 95, 10, 410], ['#222', 695, 95, 10, 410], ['#222', 395, 95, 10, 410],
])

/** 화면 가운데가 아니라 원하는 곳의 색을 읽는다. */
export async function pixel(page: Page, x: number, y: number): Promise<number[]> {
  const shot = (await page.screenshot()).toString('base64')
  return page.evaluate(async ([data, px, py]) => {
    const image = new Image()
    image.src = `data:image/png;base64,${data}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const c = canvas.getContext('2d')!
    c.drawImage(image, 0, 0)
    return [...c.getImageData(px, py, 1, 1).data.slice(0, 3)]
  }, [shot, Math.round(x), Math.round(y)] as const)
}

export async function startExample(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: /예시 집/ }).click()
  await expect(plan(page).locator('> g').first()).toBeAttached()
  await saved(page)
}

const folder = process.env.SHOTS
/** SHOTS에 폴더를 주면 화면을 남긴다. */
export const shot = async (page: Page, name: string) => { if (folder) await page.screenshot({ path: `${folder}/${name}.png` }) }

/** 저장 공간이 찬 것처럼 저장소에 쓰는 일을 실패시킬 수 있게 한다. setFull로 켜고 끈다. */
export const failWrites = (page: Page) => page.addInitScript(() => {
  for (const method of ['put', 'delete'] as const) {
    const original = IDBObjectStore.prototype[method] as (...args: unknown[]) => IDBRequest
    IDBObjectStore.prototype[method] = function (this: IDBObjectStore, ...args: unknown[]) {
      if ((window as { full?: boolean }).full) throw new DOMException('가득 참', 'QuotaExceededError')
      return original.apply(this, args)
    } as never
  }
})
export const setFull = (page: Page, full: boolean) => page.evaluate((value) => { (window as { full?: boolean }).full = value }, full)
