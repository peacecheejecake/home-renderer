import type { Scene, Viewpoint } from '@home-renderer/scene-core'
import { expect, type Page } from '@playwright/test'

export interface Gpu {
  draws: number
  buffers: number
  /** 지금까지 만든 버퍼 수. 해제해도 줄지 않는다. */
  created: number
  context: WebGL2RenderingContext | null
}
declare global {
  interface Window { gpu: Gpu }
}

/** 그리기 횟수와 살아 있는 버퍼 수를 센다. 렌더러가 스스로 보고하는 값에 기대지 않는다. path로 데모의 선택(?pair 등)을 준다. */
export async function open(page: Page, path = '/') {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
  page.on('request', (r) => {
    if (!/^(http:\/\/127\.0\.0\.1:|data:|blob:)/.test(r.url())) problems.push(`외부 요청 ${r.url()}`)
  })
  await page.addInitScript(() => {
    window.gpu = { draws: 0, buffers: 0, created: 0, context: null }
    const proto = WebGL2RenderingContext.prototype
    const { drawArrays, drawElements, createBuffer, deleteBuffer } = proto
    proto.drawArrays = function (...args) {
      window.gpu.draws++
      window.gpu.context = this
      drawArrays.apply(this, args)
    }
    proto.drawElements = function (...args) { window.gpu.draws++; drawElements.apply(this, args) }
    proto.createBuffer = function () { window.gpu.buffers++; window.gpu.created++; return createBuffer.call(this) }
    proto.deleteBuffer = function (b) { if (b) window.gpu.buffers--; deleteBuffer.call(this, b) }
  })
  await page.goto(path)
  await expect.poll(() => page.evaluate(() => window.gpu.draws)).toBeGreaterThan(0)
  await settle(page)
  return problems
}

/** 더 그릴 것이 없을 때까지 기다린다. */
export async function settle(page: Page) {
  let last = -1
  let still = 0
  await expect.poll(async () => {
    const now = await page.evaluate(() => window.gpu.draws)
    still = now === last ? still + 1 : 0
    last = now
    return still
  }, { intervals: [100] }).toBeGreaterThanOrEqual(3)
}

export const stage = (page: Page) => page.getByRole('application')

export async function look(page: Page, x: number, y: number, extra: Partial<Viewpoint> = {}) {
  await page.evaluate((v) => window.demo.setViewpoint(v), {
    levelId: 'level-1', position: { x, y }, eyeHeight: 1500, heading: 0, pitch: 0, ...extra,
  })
  await settle(page)
}

export async function setMode(page: Page, mode: 'orbit' | 'first-person') {
  await page.evaluate((m) => window.demo.setMode(m), mode)
  await settle(page)
}

/** 마지막으로 알려진 시점 */
export const reported = (page: Page) => page.evaluate(() => window.demo.reports.at(-1)!)
export const reportCount = (page: Page) => page.evaluate(() => window.demo.reports.length)

export async function editScene(page: Page, edit: (scene: Scene) => Scene) {
  const scene = await page.evaluate(() => window.demo.scene)
  await page.evaluate((s) => window.demo.setScene(s), edit(scene))
  await settle(page)
}

/** 3D 화면에서 (x, y)의 색. 왼쪽 위가 원점인 CSS 픽셀이다. */
export async function pixels(page: Page, points: [number, number][]): Promise<number[][]> {
  const image = (await stage(page).screenshot()).toString('base64')
  return page.evaluate(async ([data, list]) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    return list.map(([x, y]) => [...context.getImageData(Math.round(x), Math.round(y), 1, 1).data.slice(0, 3)])
  }, [image, points] as const)
}

export const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
export const near = (a: number[], b: number[], tolerance = 12) => a.every((v, i) => Math.abs(v - b[i]!) <= tolerance)
