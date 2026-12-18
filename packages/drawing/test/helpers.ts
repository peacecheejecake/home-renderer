import {
  emptyScene, furnitureVersionId, parseScene, type FurnitureVersion, type Opening, type Placement, type Scene, type Wall,
} from '@home-renderer/scene-core'
import { textCorners, type Drawing, type DimensionShape, type Shape, type TextShape } from '../src/index.ts'

/** 시험용 장면을 요소 목록에서 바로 만든다. 명령을 거치지 않아 벽이 나뉘거나 합쳐지지 않는다. */
export class Builder {
  scene: Scene = emptyScene()
  constructor(ceilingHeight = 2400) {
    this.scene.levels.L = { id: 'L', name: '1층', elevation: 0, ceilingHeight }
  }
  wall(id: string, x1: number, y1: number, x2: number, y2: number, extra: Partial<Wall> = {}) {
    this.scene.walls[id] = { id, levelId: 'L', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 100, ...extra }
    return this
  }
  /** 중심선이 (x1, y1)–(x2, y2)인 사각형 방의 네 벽 */
  box(prefix: string, x1: number, y1: number, x2: number, y2: number) {
    return this.wall(`${prefix}-top`, x1, y1, x2, y1).wall(`${prefix}-right`, x2, y1, x2, y2)
      .wall(`${prefix}-bottom`, x2, y2, x1, y2).wall(`${prefix}-left`, x1, y2, x1, y1)
  }
  room(id: string, x: number, y: number, name = id) {
    this.scene.rooms[id] = { id, levelId: 'L', name, type: 'living', anchor: { x, y } }
    return this
  }
  /** 벽의 start에서 offset만큼 떨어진 곳에서 시작하는 문·창 */
  opening(id: string, wallId: string, offset: number, width: number, extra: Partial<Opening> = {}) {
    const { start, end } = this.scene.walls[wallId]!
    const length = Math.hypot(end.x - start.x, end.y - start.y)
    const t = (offset + Math.ceil(width / 2)) / length
    this.scene.openings[id] = {
      id, kind: 'window', width, height: 1200, sillHeight: 900, ...extra,
      position: { wallId, x: Math.round(start.x + (end.x - start.x) * t), y: Math.round(start.y + (end.y - start.y) * t) },
    }
    return this
  }
  furniture(id: string, x: number, y: number, size: Placement['size'], extra: {
    rotation?: number; elevation?: number; name?: string; version?: Partial<FurnitureVersion>
  } = {}) {
    const content = {
      furnitureId: `lib-${id}`, name: extra.name ?? id, category: 'other' as const, options: [], size,
      estimated: { width: false, depth: false, height: false }, mount: 'floor' as const, rug: false, ...extra.version,
    }
    const version = { id: furnitureVersionId(content), ...content }
    this.scene.furnitureVersions[version.id] = version
    this.scene.placements[id] = {
      id, levelId: 'L', name: extra.name ?? id, position: { x, y, elevation: extra.elevation ?? 0 },
      rotation: extra.rotation ?? 0, size, item: { type: 'furniture', variantVersionId: version.id },
    }
    return this
  }
  build(): Scene {
    return parseScene(structuredClone(this.scene))
  }
}

export const ofType = <T extends Shape['type']>(d: Drawing, type: T) =>
  d.shapes.filter((s): s is Extract<Shape, { type: T }> => s.type === type)

/** 치수와 그 밖의 글자를 모두 모은다. */
export const allTexts = (d: Drawing): TextShape[] =>
  d.shapes.flatMap((s) => (s.type === 'text' ? [s] : s.type === 'dimension' ? [s.text] : []))

export const dims = (d: Drawing): DimensionShape[] => ofType(d, 'dimension')

const box = (t: TextShape) => {
  const c = textCorners(t)
  return {
    minX: Math.min(...c.map((p) => p.x)), maxX: Math.max(...c.map((p) => p.x)),
    minY: Math.min(...c.map((p) => p.y)), maxY: Math.max(...c.map((p) => p.y)),
  }
}

/** 겹치는 글자 쌍 */
export function overlappingTexts(d: Drawing): [string, string][] {
  const texts = allTexts(d)
  const out: [string, string][] = []
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const [a, b] = [box(texts[i]!), box(texts[j]!)]
      if (a.minX < b.maxX - 1e-6 && b.minX < a.maxX - 1e-6 && a.minY < b.maxY - 1e-6 && b.minY < a.maxY - 1e-6) {
        out.push([texts[i]!.text, texts[j]!.text])
      }
    }
  }
  return out
}

/** 요소 id가 붙은 면(부품마다 하나) */
export const polygonsOf = (d: Drawing, id: string) => ofType(d, 'polygon').filter((p) => p.ref?.id === id)

export const xs = (points: { x: number }[]) => [Math.min(...points.map((p) => p.x)), Math.max(...points.map((p) => p.x))]
export const ys = (points: { y: number }[]) => [Math.min(...points.map((p) => p.y)), Math.max(...points.map((p) => p.y))]

/** Map.groupBy는 ES2024라 쓰지 않는다. */
export function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>()
  for (const item of items) out.set(key(item), [...(out.get(key(item)) ?? []), item])
  return out
}
