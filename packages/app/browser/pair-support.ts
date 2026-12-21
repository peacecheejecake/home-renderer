import {
  addEntity, applyChanges, furnitureVersionId, placeFurniture, removeEntity, updateEntity, type Change, type FurnitureVersion, type Part, type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { expect, type Page } from '@playwright/test'
import { createBackup } from '../src/state/backup.ts'
import { button, choose, saved } from './support.ts'

/**
 * 나란히 비교(M5-9)의 시험과 측정에 쓰는 두 집. 예시 집(방 9개)에 부품 가구 50개를 놓은 것이 이전,
 * 가구 10개를 옮기고 1개를 지우고 2층을 더한 것이 이후다. 백업 파일로 불러오면 요소 id가 그대로라 사본으로 비교된다.
 */

const edge = (ratio: number, mm = 0) => ({ ratio, mm })
const span = (a: number, am: number, b: number, bm: number) => [edge(a, am), edge(b, bm)] as [ReturnType<typeof edge>, ReturnType<typeof edge>]
const ALL = span(0, 0, 1, 0)
const legs = (top: number): Part[] => [false, true].flatMap((right) => [false, true].map((front) => ({
  type: 'cylinder' as const,
  x: right ? span(1, -60, 1, -20) : span(0, 20, 0, 60),
  y: front ? span(1, -60, 1, -20) : span(0, 20, 0, 60),
  z: span(0, 0, 1, -top),
})))

function version(name: string, category: FurnitureVersion['category'], size: FurnitureVersion['size'], color: string, parts: Part[]): FurnitureVersion {
  const content = {
    furnitureId: `pair-${name}`, name, category, options: [], size, color, parts,
    estimated: { width: false, depth: false, height: false }, mount: 'floor' as const, rug: false,
  }
  return { id: furnitureVersionId(content), ...content }
}

const versions = [
  version('의자', 'chair', { width: 450, depth: 450, height: 850 }, '#5a6b7a', [
    { type: 'box', x: ALL, y: ALL, z: span(0, 420, 0, 450), name: '좌판' },
    { type: 'box', x: ALL, y: span(0, 0, 0, 40), z: span(0, 450, 1, 0), name: '등받이' },
    ...legs(430),
  ]),
  version('협탁', 'table', { width: 500, depth: 400, height: 550 }, '#8a6a4a', [
    { type: 'box', x: ALL, y: ALL, z: span(1, -30, 1, 0), name: '상판' }, ...legs(30),
  ]),
  version('책장', 'bookshelf', { width: 600, depth: 300, height: 1500 }, '#d9cdb8', [
    { type: 'box', x: span(0, 0, 0, 20), y: ALL, z: ALL },
    { type: 'box', x: span(1, -20, 1, 0), y: ALL, z: ALL },
    { type: 'repeat', axis: 'x', count: 3, parts: [{ type: 'box', x: span(0, 20, 1, -20), y: ALL, z: span(0, 0, 0, 20) }] },
  ]),
]

const step = (scene: Scene, changes: Change[]) => applyChanges(scene, changes)

export const FURNITURE = 50

export function pairScenes(): { before: Scene; after: Scene } {
  let before = homeScene
  for (let i = 0; i < FURNITURE; i++) {
    before = step(before, placeFurniture(before, versions[i % versions.length]!, {
      levelId: 'level-1', id: `pair-${i}`,
      position: { x: 500 + (i % 10) * 700, y: 700 + Math.floor(i / 10) * 1200, elevation: 0 }, rotation: (i * 37) % 360,
    }))
  }
  let after = before
  for (let i = 0; i < 10; i++) {
    const p = after.placements[`pair-${i}`]!
    after = step(after, updateEntity(after, 'placements', p.id, { position: { ...p.position, y: p.position.y + 300 } }))
  }
  after = step(after, removeEntity(after, 'placements', 'pair-49'))
  after = step(after, addEntity(after, 'levels', { id: 'level-2', name: '2층', elevation: 2800, ceilingHeight: 2300 }))
  return { before, after }
}

const backup = async (title: string, scene: Scene) =>
  Buffer.from(await (await createBackup({ title, scene }, async () => undefined)).file.arrayBuffer())

/** 장면 하나를 백업 파일로 이 기기에 불러와 연다. 집 목록 화면에서 부른다. 요소 id가 그대로 남는다. */
export async function importHome(page: Page, title: string, scene: Scene) {
  await choose(page, () => button(page, '백업 파일 불러오기').click(), { name: 'home.homebackup', mimeType: '', buffer: await backup(title, scene) })
  await saved(page)
  await expect(page.getByLabel('집 이름')).toHaveValue(title)
}

/** 두 집을 백업 파일로 불러오고 이후 집을 연 채로 둔다. 첫 화면에서 시작한다. */
export async function openPairHomes(page: Page, names = { before: '나란히 이전', after: '나란히 이후' }) {
  const { before, after } = pairScenes()
  await page.goto('/')
  await importHome(page, names.before, before)
  await button(page, '내 집 목록으로').click()
  await importHome(page, names.after, after)
}

/** 열린 집에서 다른 집과 비교를 연다(이전: 고른 집, 이후: 열린 집). */
export async function compareWith(page: Page, title: string) {
  await button(page, '메뉴').click()
  await page.getByRole('group', { name: '메뉴' }).getByRole('button', { name: '비교: 이 집과 사본' }).click()
  const setup = page.getByRole('dialog')
  await setup.getByLabel('비교할 집').selectOption({ label: title })
  await setup.getByRole('button', { name: '비교', exact: true }).click()
  await expect(page.getByText('비교 중 (읽기 전용)')).toBeVisible()
}
