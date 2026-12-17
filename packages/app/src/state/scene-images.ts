import { applyChanges, updateEntity, type Change, type Scene } from '@home-renderer/scene-core'

/**
 * 장면이 가리키는 모든 이미지와, 장면에 적힌 픽셀 크기.
 * 여기에 빠진 이미지는 쓰지 않는 것으로 보고 지운다. 장면에 이미지를 가리키는 자리를 더하면 여기에도 더한다.
 */
export function sceneImages(scene: Scene): { imageId: string; width: number; height: number }[] {
  const underlays = Object.values(scene.levels).flatMap((level) => level.underlay ?? [])
  return [...underlays, ...Object.values(scene.photos)]
}

/** 이미지 id를 바꾼 장면. rename이 null을 돌려주면 그 이미지를 쓰는 자리를 지운다. */
export function replaceImages(scene: Scene, rename: (id: string) => string | null): Scene {
  const changes: Change[] = []
  for (const { id, underlay } of Object.values(scene.levels)) {
    if (!underlay) continue
    const imageId = rename(underlay.imageId)
    changes.push(...updateEntity(scene, 'levels', id, { underlay: imageId === null ? undefined : { ...underlay, imageId } }))
  }
  for (const photo of Object.values(scene.photos)) {
    const imageId = rename(photo.imageId)
    changes.push(...imageId === null
      ? [{ type: 'remove' as const, kind: 'photos' as const, id: photo.id }]
      : updateEntity(scene, 'photos', photo.id, { imageId }))
  }
  return applyChanges(scene, changes)
}
