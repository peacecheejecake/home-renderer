import { updateEntity, type Change, type Scene, type Underlay } from '@home-renderer/scene-core'

/** 축척을 맞추기 전까지 쓰는 어림값. 도면 그림의 폭을 10m로 본다. */
const ASSUMED_WIDTH = 10_000
const assumedScale = (width: number) => ASSUMED_WIDTH / width

/** 어림값 그대로면 아직 축척을 맞추지 않은 것이다. 따로 기록하지 않아도 새로 고침과 실행 취소에 맞게 따라온다. */
export const needsScale = (underlay: Pick<Underlay, 'width' | 'mmPerPixel'>) =>
  underlay.mmPerPixel === assumedScale(underlay.width)

/** 평면도 그림을 깐다. 이미 있으면 같은 자리에서 바꾼다. */
export function placeUnderlay(
  scene: Scene, levelId: string, image: Pick<Underlay, 'imageId' | 'width' | 'height'>,
): Change[] {
  const position = scene.levels[levelId]?.underlay?.position ?? { x: 0, y: 0 }
  return updateEntity(scene, 'levels', levelId, {
    underlay: { ...image, position, mmPerPixel: assumedScale(image.width) },
  })
}

export type GuideStep = 'upload' | 'scale' | 'walls' | 'openings' | 'rooms' | 'walk'

/** 처음 쓰는 사람에게 보여줄 순서와 끝낸 단계. 장면에서 구하므로 순서대로 하지 않아도 맞는다. */
export function guideSteps(scene: Scene, levelId: string, walked: boolean): { step: GuideStep; done: boolean }[] {
  const underlay = scene.levels[levelId]?.underlay
  const walls = Object.values(scene.walls).some((w) => w.levelId === levelId)
  const rooms = Object.values(scene.rooms).filter((r) => r.levelId === levelId)
  return [
    { step: 'upload', done: underlay !== undefined || walls },
    ...(underlay ? [{ step: 'scale' as const, done: !needsScale(underlay) }] : []),
    { step: 'walls', done: rooms.length > 0 },
    { step: 'openings', done: Object.keys(scene.openings).length > 0 },
    { step: 'rooms', done: rooms.some((r) => r.type !== 'other' || r.floorColor || r.wallColor || r.ceilingColor) },
    { step: 'walk', done: walked },
  ]
}
