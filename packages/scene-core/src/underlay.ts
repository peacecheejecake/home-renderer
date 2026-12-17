import { SceneError } from './commands.ts'
import { underlaySchema, type Point, type Underlay } from './schema.ts'
import { distance, roundPoint } from './topology.ts'

/**
 * 픽셀 좌표는 이미지의 왼쪽 위 모서리가 (0, 0), 오른쪽 아래 모서리가 (width, height)다.
 * 픽셀의 중심이 아니라 모서리를 기준으로 하며 소수일 수 있다.
 */
type Placed = Pick<Underlay, 'position' | 'mmPerPixel'>

/** 이미지의 픽셀 좌표를 평면 좌표(mm)로 바꾼다. 결과는 반올림하지 않는다. */
export const underlayToPlan = ({ position, mmPerPixel }: Placed, pixel: Point): Point => ({
  x: position.x + pixel.x * mmPerPixel,
  y: position.y + pixel.y * mmPerPixel,
})

/** 평면 좌표(mm)를 이미지의 픽셀 좌표로 바꾼다. 결과는 반올림하지 않으며 이미지 밖일 수 있다. */
export const planToUnderlay = ({ position, mmPerPixel }: Placed, point: Point): Point => ({
  x: (point.x - position.x) / mmPerPixel,
  y: (point.y - position.y) / mmPerPixel,
})

/**
 * 이미지 위의 두 점(픽셀 좌표)과 그 사이의 실제 거리(mm)로 축척을 맞춘 새 배경을 돌려준다.
 * first는 평면에서 제자리에 남는다. 배경의 위치를 mm 정수로 저장하므로 축마다 0.5mm까지 어긋날 수 있다.
 * 장면에는 updateEntity(scene, 'levels', id, { underlay })로 반영한다. 이미 그린 벽은 바뀌지 않는다.
 * 두 점이 같거나, 거리가 양수가 아니거나, 결과가 저장할 수 있는 범위를 벗어나면 SceneError(INVALID)를 던진다.
 */
export function calibrateUnderlay(
  underlay: Underlay, first: Point, second: Point, realDistance: number,
): Underlay {
  const pixels = distance(first, second)
  if (!(pixels > 0 && Number.isFinite(pixels))) {
    throw new SceneError('INVALID', '축척을 맞추려면 서로 다른 두 점이 필요합니다')
  }
  if (!(realDistance > 0 && Number.isFinite(realDistance))) {
    throw new SceneError('INVALID', '실제 거리는 0보다 커야 합니다')
  }
  const mmPerPixel = realDistance / pixels
  const fixed = underlayToPlan(underlay, first)
  const position = roundPoint({
    x: fixed.x - first.x * mmPerPixel,
    y: fixed.y - first.y * mmPerPixel,
  })
  const result = underlaySchema.safeParse({ ...underlay, position, mmPerPixel })
  if (!result.success) throw new SceneError('INVALID', `축척이 범위를 벗어납니다: ${result.error.message}`)
  return result.data
}
