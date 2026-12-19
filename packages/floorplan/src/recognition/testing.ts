import type { FloorplanResponse, ImageSize } from './response.ts'

/**
 * 시험용 가짜 인식 응답(M4-7). 실제 API를 부르지 않는 개발 서버의 가짜 전송과 앱 브라우저 시험이 쓴다.
 * 어떤 이미지 크기에도 맞도록, 이미지의 짧은 변 80% 안에 9000×6000mm 집 하나를 그린 것처럼 답한다.
 *
 * - 바깥 벽 4개(200mm), 거실과 오른쪽을 나누는 벽(120mm), 오른쪽을 침실·욕실로 나누는 벽(120mm, 신뢰도 0.4)
 * - 위쪽 치수 사슬(전체 9000 = 5000 + 4000)과 왼쪽 치수 6000으로 축척이 제안된다. 아래쪽 치수 8500은 실제 9000이라 '맞지 않는 치수'다.
 * - 여닫이문(거실-침실), 창(위쪽 바깥 벽), 미닫이문(신뢰도 0.5, 침실-욕실), 방 이름 3개, 변기 하나
 */
export const SYNTHETIC_HOUSE = { width: 9000, depth: 6000 } as const

export function syntheticFloorplanResponse(image: ImageSize): FloorplanResponse {
  const side = Math.min(image.width, image.height) * 0.8
  const pxPerMm = side / SYNTHETIC_HOUSE.width
  const origin = { x: (image.width - side) / 2, y: (image.height - SYNTHETIC_HOUSE.depth * pxPerMm) / 2 }
  const p = (x: number, y: number) => ({ x: round(origin.x + x * pxPerMm), y: round(origin.y + y * pxPerMm) })
  const len = (mm: number) => round(mm * pxPerMm)
  const wall = (sx: number, sy: number, ex: number, ey: number, thickness: number, confidence = 0.9) =>
    ({ start: p(sx, sy), end: p(ex, ey), thickness: len(thickness), confidence })
  const dimension = (id: string, valueMm: number, s: [number, number], e: [number, number], chain: string | null, role: 'total' | 'part') =>
    ({ id, text: valueMm.toLocaleString('en-US'), valueMm, start: p(...s), end: p(...e), chain, role, confidence: 0.9 })
  return {
    dimensions: [
      dimension('top-total', 9000, [0, -700], [9000, -700], 'top', 'total'),
      dimension('top-1', 5000, [0, -350], [5000, -350], 'top', 'part'),
      dimension('top-2', 4000, [5000, -350], [9000, -350], 'top', 'part'),
      dimension('left', 6000, [-400, 0], [-400, 6000], null, 'part'),
      dimension('bottom', 8500, [0, 6400], [9000, 6400], null, 'part'),
    ],
    walls: [
      wall(0, 0, 9000, 0, 200),
      wall(9000, 0, 9000, 6000, 200),
      wall(9000, 6000, 0, 6000, 200),
      wall(0, 6000, 0, 0, 200),
      wall(5000, 0, 5000, 6000, 120),
      wall(5000, 3000, 9000, 3000, 120, 0.4),
    ],
    openings: [
      { kind: 'door', center: p(5000, 1500), width: len(900), hinge: p(5000, 1050), opensToward: p(5600, 1200), confidence: 0.85 },
      { kind: 'window', center: p(2500, 0), width: len(1500), hinge: null, opensToward: null, confidence: 0.9 },
      { kind: 'sliding-door', center: p(6200, 3000), width: len(800), hinge: null, opensToward: null, confidence: 0.5 },
    ],
    rooms: [
      { text: '거실', at: p(2500, 3000), type: 'living', confidence: 0.95 },
      { text: '침실', at: p(7000, 1500), type: 'bedroom', confidence: 0.9 },
      { text: '욕실', at: p(7000, 4500), type: 'bathroom', confidence: 0.85 },
    ],
    fixtures: [
      { kind: 'toilet', box: { x: p(8200, 5200).x, y: p(8200, 5200).y, width: len(400), height: len(600) }, confidence: 0.8 },
    ],
  }
}

const round = (n: number) => Math.round(n * 10) / 10
