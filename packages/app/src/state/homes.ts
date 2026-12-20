import {
  NewerSceneError, addEntity, applyChanges, createId, emptyScene, parseScene, type Scene,
} from '@home-renderer/scene-core'
import { LIBRARY_PREFIX, fromLibraryDocument } from '@home-renderer/furniture'
import { LIBRARY_LOG, logImages } from './library-log.ts'
import { PlatformError, type DocumentStore } from '@home-renderer/platform'
import { parseRecord, stepImages, type AgentRecord } from './agent-record.ts'
import { UserError, isUnreadable } from './errors.ts'
import { sceneImages } from './scene-images.ts'
import { inTurn } from './tabs.ts'

/** 저장소에 넣는 집 하나. 이름은 장면이 아니라 집의 것이라 장면 밖에 둔다. */
export interface Home {
  title: string
  scene: Scene
  /** 에이전트가 한 일. 없으면 생략한다. */
  agent?: AgentRecord | undefined
}

export interface HomeSummary {
  id: string
  updatedAt: number
  /** 내용을 읽을 수 없으면 null이다. 지울 수는 있어야 하므로 목록에는 남긴다. */
  home: { title: string; rooms: number } | null
}

export const MAX_TITLE = 60
/**
 * 집 문서와 백업의 형식 번호. 2는 가구 사본이 든 장면(스키마 2)과 백업의 확장 자리(extensions)를 뜻한다.
 * 옛 앱은 2를 '손상'이 아니라 '더 새로운 버전'으로 알린다. 1(M1)도 그대로 읽는다.
 */
export const FORMAT = 2
const READABLE_FORMATS: readonly unknown[] = [1, 2]
const PREFIX = 'home:'
export const documentName = (id: string) => PREFIX + id
/** 같은 저장소에 라이브러리 문서('furniture:')도 있으므로 집 문서만 고를 때 쓴다. */
export const isHomeDocument = (name: string) => name.startsWith(PREFIX)

export const cleanTitle = (title: string) => title.trim().slice(0, MAX_TITLE) || '이름 없는 집'

const COPY = ' (사본)'
/** 긴 이름도 사본인지 구분되게 앞부분을 줄인다. */
export const copyTitle = (title: string) => title.slice(0, MAX_TITLE - COPY.length) + COPY

export const toDocument = ({ title, scene, agent }: Home) => ({ format: FORMAT, title, scene, ...(agent && { agent }) })

/** 저장소나 파일에서 읽은 값을 검사한다. 편집 화면에는 층이 반드시 있어야 한다. */
export function parseHome(data: unknown): Home {
  const { format, title, scene, agent } = (data ?? {}) as Record<string, unknown>
  if (typeof format === 'number' && format > FORMAT) throw new UserError('더 새로운 버전의 앱에서 만든 집이라 열 수 없습니다.')
  if (!READABLE_FORMATS.includes(format) || typeof title !== 'string') throw new UserError('저장된 내용이 손상되어 열 수 없습니다.')
  let parsed: Scene
  try {
    parsed = parseScene(scene)
  } catch (cause) {
    if (cause instanceof NewerSceneError) throw new UserError('더 새로운 버전의 앱에서 만든 집이라 열 수 없습니다.', { cause })
    throw new UserError('저장된 내용이 손상되어 열 수 없습니다.', { cause })
  }
  if (Object.keys(parsed.levels).length === 0) throw new UserError('층이 없는 집이라 열 수 없습니다.')
  const record = parseRecord(agent)
  return { title: cleanTitle(title), scene: parsed, ...(record && { agent: record }) }
}

/** 집이 쓰는 이미지. 에이전트의 변경을 되돌리면 다시 쓰게 될 것도 들어 있다. */
export const homeImages = ({ scene, agent }: Pick<Home, 'scene' | 'agent'>): string[] =>
  [...sceneImages(scene).map(({ imageId }) => imageId), ...stepImages(agent?.steps ?? [])]

/**
 * 저장된 문서 하나가 쓰는 이미지. 집과 라이브러리의 가구(사진)를 본다.
 * 열 수 없는 집이나 가구, 모르는 문서면 무엇을 쓰는지 알 수 없으므로 예외를 던진다.
 */
export function imagesInDocument({ name, data }: { name: string; data: unknown }): string[] {
  if (name.startsWith(LIBRARY_PREFIX)) return fromLibraryDocument(data, name.slice(LIBRARY_PREFIX.length)).photos.map((p) => p.imageId)
  if (name === LIBRARY_LOG) return logImages(data)
  // 서버로 옮기기의 진행 기록(server/move.ts)은 이미지를 가리키지 않는다.
  if (name.startsWith('move:')) return []
  if (!name.startsWith(PREFIX)) throw new Error(`${name}: 모르는 문서입니다`)
  return homeImages(parseHome(data))
}

/** 국내 아파트에서 흔한 천장고 */
const CEILING = 2300

/** 층 하나만 있는 집 */
export function blankScene(): Scene {
  const scene = emptyScene()
  return applyChanges(scene, addEntity(scene, 'levels', {
    id: createId(), name: '1층', elevation: 0, ceilingHeight: CEILING,
  }))
}

/** 이미 쓰는 이름이면 뒤에 번호를 붙인다. */
export function uniqueTitle(wanted: string, used: readonly string[]): string {
  const base = cleanTitle(wanted)
  if (!used.includes(base)) return base
  let number = 2
  while (used.includes(`${base} ${number}`)) number += 1
  return `${base} ${number}`
}

export async function listHomes(documents: DocumentStore): Promise<HomeSummary[]> {
  const infos = (await documents.list()).filter(({ name }) => isHomeDocument(name))
  const homes = await Promise.all(infos.map(async ({ name, updatedAt }): Promise<HomeSummary | null> => {
    const id = name.slice(PREFIX.length)
    try {
      const stored = await documents.load(name)
      // 목록을 읽은 뒤에 다른 탭에서 지웠다.
      if (!stored) return null
      const { title, scene } = parseHome(stored.data)
      return { id, updatedAt, home: { title, rooms: Object.keys(scene.rooms).length } }
    } catch (error) {
      // 저장소를 잠시 읽지 못한 것이면 멀쩡한 집을 손상된 것처럼 보여 지우게 만들 수 있다.
      if (error instanceof PlatformError && !isUnreadable(error)) throw error
      return { id, updatedAt, home: null }
    }
  }))
  return homes.filter((home) => home !== null)
}

/**
 * 지금 장면을 새 집(사본)으로 저장하고 그 id를 돌려준다(M5-7). 요소 id를 그대로 두므로 두 집을 비교할 수 있다.
 * 이미지는 같은 저장소의 것을 함께 쓴다(정리는 모든 문서의 참조를 보고 한다). 에이전트 기록은 원래 집의 것이라 옮기지 않는다.
 */
export async function saveCopy(documents: DocumentStore, home: Pick<Home, 'title' | 'scene'>): Promise<{ id: string; title: string }> {
  const id = createId()
  const title = copyTitle(home.title)
  await documents.save(documentName(id), toDocument({ title, scene: home.scene }), null)
  return { id, title }
}

/** 열지 않은 집의 이름을 바꾼다. 읽고 저장하는 사이에 에이전트가 같은 집을 고치면 그 변경을 덮어쓰므로 차례를 지킨다. */
export const renameHome = (documents: DocumentStore, id: string, title: string): Promise<void> => inTurn(async () => {
  const stored = await documents.load(documentName(id))
  if (!stored) throw new UserError('이미 지워진 집입니다.')
  const home = parseHome(stored.data)
  await documents.save(documentName(id), toDocument({ ...home, title: cleanTitle(title) }), stored.revision)
})
