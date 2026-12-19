import { expect, test } from '@playwright/test'
import { computeSurfaceColors, mergeSurfaceColors } from '../src/index.ts'
import { samplePhotos } from '../src/testing.ts'
// 데모가 window.photoAnalysis를 선언한다
import type {} from '../demo/main.ts'

test('브라우저에서 계산한 대표색이 Node와 같다 (M4-8 기준 5)', async ({ page }) => {
  await page.goto('/')
  const fromBrowser = await page.waitForFunction(() => window.photoAnalysis && JSON.parse(JSON.stringify(window.photoAnalysis)))
    .then((handle) => handle.jsonValue())
  const node = samplePhotos().map(({ imageId, photo }) => computeSurfaceColors({ imageId, pixels: photo.pixels, regions: photo.regions }))
  // JSON을 거친 값끼리 비교한다(브라우저에서 넘어온 값과 모양을 맞춘다)
  const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  expect(fromBrowser.direct).toEqual(json(node))
  // 캔버스를 거친 불투명 픽셀은 바뀌지 않는다
  expect(fromBrowser.canvas).toEqual(json(node))
  expect(fromBrowser.merged).toEqual(json(mergeSurfaceColors(node)))
  // 데모의 'dim' 사진은 조명이 달라 사진마다 다름으로 보인다
  await expect(page.locator('tr[data-surface="floor"]')).toContainText('사진마다 다름')
})
