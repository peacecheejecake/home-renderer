import { applyChanges, updateEntity, type Change, type Scene } from '@home-renderer/scene-core'

/**
 * 장면이 가리키는 모든 이미지와, 장면에 적힌 픽셀 크기. scene-core의 것을 그대로 쓴다.
 * 여기에 빠진 이미지는 쓰지 않는 것으로 보고 지운다.
 */
export { sceneImages } from '@home-renderer/scene-core'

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
  // 가구 사본은 바뀌지 않는 종류라 applyChanges가 put과 patch를 무시한다. 백업을 되살려 새 집을 만드는 중이라
  // 되돌리거나 함께 편집할 사람이 없으므로 사진 id만 바꾼 사본으로 직접 바꿔 넣는다.
  const furnitureVersions = Object.fromEntries(Object.entries(scene.furnitureVersions).map(([id, version]) => {
    if (!version.image) return [id, version]
    const imageId = rename(version.image.imageId)
    const { image, ...rest } = version
    return [id, imageId === null ? rest : { ...rest, image: { ...image, imageId } }]
  }))
  return { ...applyChanges(scene, changes), furnitureVersions }
}
