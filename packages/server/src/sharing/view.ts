import { readStoredScene, type Commit } from '@home-renderer/history/core'
import type { Memo } from '@home-renderer/memo/core'
import { sceneImages, type Kind, type Scene } from '@home-renderer/scene-core'
import type { ShareOptions } from '@home-renderer/sharing'
import type { Reply, RequestContext } from '../http/router.ts'
import { linkCommit } from '../history/routes.ts'
import type { ImageService } from '../images/service.ts'
import type { LinkImageClass } from '../images/signing.ts'

/** 이미지가 든 요소 종류의 링크 갈래(SH-6). 사진에는 가구 사본의 대표 사진도 든다(맞춤 문서 M3-11). */
const IMAGE_CLASS: Partial<Record<Kind, LinkImageClass>> = { photos: 'photos', furnitureVersions: 'photos', levels: 'underlay' }

/** 고른 것(SH-6)에 따라 이미지를 남겨도 되는 요소 종류. */
function allowedImageKinds(options: ShareOptions): Set<Kind> {
  const kinds = new Set<Kind>()
  for (const [kind, linkClass] of Object.entries(IMAGE_CLASS) as [Kind, LinkImageClass][]) if (options[linkClass]) kinds.add(kind)
  return kinds
}

/**
 * 읽기 링크로 보낼 장면. 고르지 않은 사진, 평면도 배경, 가구 사본의 대표 사진을 뺀다(SH-6, 기본은 모두 뺀다).
 * 장면에 이미지 자리가 새로 생겨 여기서 빼지 못한 것이 남으면 보내지 않고 던진다(새는 것보다 실패가 낫다).
 */
export function shareScene(scene: Scene, options: ShareOptions): Scene {
  const out: Scene = { ...scene }
  if (!options.photos) {
    out.photos = {}
    out.furnitureVersions = Object.fromEntries(Object.entries(scene.furnitureVersions).map(([id, version]) => {
      const { image: _, ...rest } = version
      return [id, rest]
    }))
  }
  if (!options.underlay) {
    out.levels = Object.fromEntries(Object.entries(scene.levels).map(([id, level]) => {
      const { underlay: _, ...rest } = level
      return [id, rest]
    }))
  }
  const allowed = allowedImageKinds(options)
  const leaked = sceneImages(out).filter((ref) => !allowed.has(ref.kind))
  if (leaked.length > 0) throw new Error(`읽기 링크 장면에 빼지 못한 이미지 자리가 있다: ${[...new Set(leaked.map((r) => r.kind))].join(', ')}`)
  return out
}

export type ImageEntry = { status: 'ok'; url: string } | { status: 'deleted' | 'missing' }

/**
 * 읽기 링크용 커밋 응답(GET commits/:commitId). 장면은 지금 스키마로 읽어 고르지 않은 것을 뺀다.
 * 읽기 링크는 이미지 주소 경로(viewImages)를 쓸 수 없으므로, 남은 이미지의 주소를 여기서 함께 준다.
 * 이 주소의 서명에는 링크 id와 이미지 갈래가 들어가 링크를 폐기하면 다음 요청부터 막힌다.
 */
export function linkCommitView(images: ImageService | null) {
  return (ctx: RequestContext, found: { commit: Commit; scene: unknown }): Reply => {
    const link = ctx.link
    if (!link) throw new Error('읽기 링크 요청이 아니다')
    const reading = readStoredScene(found.scene)
    // 읽을 수 없는 장면은 무엇을 빼야 할지 알 수 없으므로 보내지 않는다.
    if (reading.status !== 'ok') return { status: 422, json: { error: 'UNREADABLE' } }
    const scene = shareScene(reading.scene, link.options)
    const owner = { kind: 'space' as const, spaceId: link.spaceId }
    const urls: Record<string, ImageEntry> = {}
    for (const { imageId, kind } of sceneImages(scene)) {
      if (Object.hasOwn(urls, imageId)) continue
      const url = images?.url(owner, imageId, ctx.principal, link, IMAGE_CLASS[kind]) ?? null
      urls[imageId] = url ? { status: 'ok', url } : { status: images?.status(link.spaceId, imageId) === 'deleted' ? 'deleted' : 'missing' }
    }
    return { status: 200, json: { commit: linkCommit(found.commit), scene, images: urls, options: link.options } }
  }
}

/** 읽기 링크로 보내는 메모. 작성자는 이름만이다. */
export interface SharedMemo {
  id: string
  homeId: string
  target: Memo['target']
  place: Memo['place']
  text: string
  done: boolean
  author: { name: string } | null
  origin: Memo['origin']
  createdAt: number
  updatedAt: number
}

/**
 * 메모를 넣기로 고른 읽기 링크(SH-6)에 보내는 모양. 보낼 칸만 골라 담는다.
 * 작성자의 사용자 id와 이메일은 보내지 않는다(계획 2.5). 메모에 이미지 칸이 생기면(MM-5) 여기서 사진 포함 옵션을 따라 뺀다.
 */
export function linkMemo(memo: Memo): SharedMemo {
  return {
    id: memo.id, homeId: memo.homeId, target: memo.target, place: memo.place, text: memo.text, done: memo.done,
    author: memo.author ? { name: memo.author.name } : null,
    origin: memo.origin, createdAt: memo.createdAt, updatedAt: memo.updatedAt,
  }
}
