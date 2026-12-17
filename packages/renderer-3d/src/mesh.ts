import { signedArea, type Point } from '@home-renderer/scene-core'
import { Color, ShapeUtils, Vector2 } from 'three'

/**
 * 삼각형 목록. 좌표는 층 바닥을 기준으로 한 3D 좌표(m)다.
 * 평면 좌표와의 대응은 scene-core의 schema.ts 주석을 따른다: X = x / 1000, Y = 높이 / 1000, Z = y / 1000
 */
export interface MeshData {
  positions: number[]
  normals: number[]
  colors: number[]
}

export const toMeters = (mm: number) => mm / 1000

/** 바깥에서 볼 때 반시계 방향인 면만 앞면이므로, 방향은 모두 이 클래스 안에서 맞춘다. */
export class MeshBuilder implements MeshData {
  positions: number[] = []
  normals: number[] = []
  colors: number[] = []

  private vertex(p: Point, height: number, normal: readonly [number, number, number], color: Color) {
    this.positions.push(toMeters(p.x), toMeters(height), toMeters(p.y))
    this.normals.push(...normal)
    this.colors.push(color.r, color.g, color.b)
  }

  /**
   * 변 a→b 위에 세운 수직 면. signedArea가 양수인 다각형의 변을 순서대로 넣으면 다각형의 바깥을 본다.
   */
  wall(a: Point, b: Point, bottom: number, top: number, color: string) {
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (length === 0 || top <= bottom) return
    const normal = [(b.y - a.y) / length, 0, -(b.x - a.x) / length] as const
    const c = new Color(color)
    for (const [p, h] of [[b, bottom], [a, bottom], [a, top], [b, bottom], [a, top], [b, top]] as const) {
      this.vertex(p, h, normal, c)
    }
  }

  /** 높이가 일정한 수평 면. 구멍이 있을 수 있다. */
  flat(outline: readonly Point[], holes: readonly Point[][], height: number, facing: 'up' | 'down', color: string) {
    const loops = [outline, ...holes]
    const points = loops.flat()
    const vectors = loops.map((loop) => loop.map((p) => new Vector2(p.x, p.y)))
    const normal = [0, facing === 'up' ? 1 : -1, 0] as const
    const c = new Color(color)
    for (const triangle of ShapeUtils.triangulateShape(vectors[0]!, vectors.slice(1))) {
      const corners = triangle.map((i) => points[i]!)
      // signedArea가 양수인 순서는 위에서 볼 때 시계 방향이라 아래를 본다.
      if (signedArea(corners) > 0 === (facing === 'up')) corners.reverse()
      for (const p of corners) this.vertex(p, height, normal, c)
    }
  }

  /** 다각형을 세운 기둥. 변마다 색을 달리할 수 있다. outline의 signedArea는 양수여야 한다. */
  prism(outline: readonly Point[], bottom: number, top: number, color: string, edgeColors: Record<number, string> = {}) {
    if (top <= bottom) return
    outline.forEach((a, i) => this.wall(a, outline[(i + 1) % outline.length]!, bottom, top, edgeColors[i] ?? color))
    this.flat(outline, [], top, 'up', color)
    this.flat(outline, [], bottom, 'down', color)
  }

  build(): MeshData {
    return { positions: this.positions, normals: this.normals, colors: this.colors }
  }
}
