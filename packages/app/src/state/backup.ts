import type { Platform } from '@home-renderer/platform'
import {
  STORED_SCENE_LIMITS, applyChanges, createId, findStoredSceneProblem, pruneFurnitureVersions, validateScene,
} from '@home-renderer/scene-core'
import { FILE_LIMITS, collectImages, readContainerHeader, readContainerImages, usedSizes, writeContainer } from './container.ts'
import { UserError } from './errors.ts'
import { documentName, parseHome, toDocument, uniqueTitle, type Home } from './homes.ts'
import { replaceImages, sceneImages } from './scene-images.ts'

export { crc32 } from './container.ts'

/**
 * 백업 파일. 모양은 container.ts를 따른다. 머리말은 집 문서(toDocument)에 images와 extensions를 더한 것이다.
 * 가구 사본과 그 대표 사진이 장면과 함께 들어가므로 라이브러리가 빈 브라우저에서도 똑같이 보인다.
 */
const MAGIC = 'HOMEBKP1'
export const BACKUP_EXTENSION = '.homebackup'

/** 파일의 한도와 읽은 장면의 한도(scene-core). 시험과 안내에서 함께 본다. */
export const BACKUP_LIMITS = { ...FILE_LIMITS, ...STORED_SCENE_LIMITS }

/**
 * 집에 딸려 백업에 함께 넣는 것의 자리. 이름마다 JSON 값 하나다(M3-3의 메모가 'memos'로 넣는다).
 * 모르는 이름은 읽을 때 그대로 돌려주고 쓰지 않는다. 형식 번호(FORMAT 2)부터 있다.
 */
export type BackupExtensions = Readonly<Record<string, unknown>>

export interface Backup {
  file: Blob
  /** 저장소에서 찾지 못해 빼고 만든 이미지의 수 */
  missing: number
}

/** 백업한다. 어느 배치도 쓰지 않는 가구 사본과 그 사진은 넣지 않는다. */
export async function createBackup(
  { title, scene }: Pick<Home, 'title' | 'scene'>, getImage: (id: string) => Promise<Blob | undefined>, extensions?: BackupExtensions,
): Promise<Backup> {
  const unused = pruneFurnitureVersions(scene)
  const used = unused.length > 0 ? applyChanges(scene, unused) : scene
  const images = await collectImages(sceneImages(used).map((i) => i.imageId), getImage)
  const complete = images.missing.size > 0 ? replaceImages(used, (id) => (images.missing.has(id) ? null : id)) : used
  const problem = findStoredSceneProblem(complete)
  // 다시 열 수 없는 백업은 백업이 아니다. 만들 때 알려 준다. 긴 이름은 화면에서 만들 수 없어 따로 보지 않는다.
  if (problem && problem !== 'text') throw new UserError('집이 너무 커서 백업할 수 없습니다.')
  const header = { ...toDocument({ title, scene: complete }), ...(extensions && Object.keys(extensions).length > 0 && { extensions }) }
  const file = writeContainer(MAGIC, header, images, '사진이 너무 많아 파일 하나로 내보낼 수 없습니다. 사진을 줄인 뒤 다시 시도해 주세요.')
  return { file, missing: images.missing.size }
}

const damaged = (cause?: unknown) => new UserError('파일이 손상되었거나 이 앱의 백업 파일이 아닙니다.', { cause })

/**
 * 백업 파일을 읽고 검사한다. 저장소는 건드리지 않는다. 하나라도 맞지 않으면 UserError를 던진다.
 * decode는 이미지를 실제로 풀어 픽셀 크기를 돌려주고, 풀 수 없으면 예외를 던진다.
 */
export async function readBackup(
  file: Blob, decode: (image: Blob) => Promise<{ width: number; height: number }>,
): Promise<Home & { images: Map<string, Blob>; extensions: BackupExtensions }> {
  const header = await readContainerHeader(file, MAGIC, damaged)
  // 잘못된 요소가 수만 개면 오류를 모으는 것만으로 멈추므로 개수를 먼저 본다.
  for (const table of Object.values((header.scene ?? {}) as object)) {
    if (typeof table === 'object' && table !== null && Object.keys(table as object).length > BACKUP_LIMITS.entities) {
      throw new UserError('집이 너무 커서 열 수 없습니다.')
    }
  }
  const { title, scene } = parseHome(header)
  const problem = findStoredSceneProblem(scene)
  if (problem === 'text') throw damaged()
  if (problem) throw new UserError('집이 너무 커서 열 수 없습니다.')
  try {
    if (validateScene(scene).some(({ code }) => code === 'MISSING_REFERENCE' || code === 'ZERO_LENGTH')) throw damaged()
  } catch (cause) {
    throw damaged(cause)
  }
  const extensions = header.extensions ?? {}
  if (typeof extensions !== 'object' || extensions === null || Array.isArray(extensions)) throw damaged()
  const images = await readContainerImages(file, MAGIC, header, usedSizes(sceneImages(scene)), decode, damaged)
  return { title, scene, images, extensions: extensions as BackupExtensions }
}

/**
 * 백업을 새 집으로 저장하고 그 id를 돌려준다. 검사를 모두 마친 뒤에만 저장소에 쓰며, 있던 집은 바꾸지 않는다.
 * restoreExtensions를 주면 집을 저장한 뒤 새 집의 id와 함께 확장 자리를 넘긴다.
 */
export async function restoreBackup(
  { assets, documents }: Pick<Platform, 'assets' | 'documents'>, file: Blob, usedTitles: readonly string[],
  decode: (image: Blob) => Promise<{ width: number; height: number }>,
  restoreExtensions?: (homeId: string, extensions: BackupExtensions) => Promise<void>,
): Promise<string> {
  const { title, scene, images, extensions } = await readBackup(file, decode)
  const ids = new Map<string, string>()
  // 집을 저장하기 전에는 어느 집도 이 이미지를 쓰지 않는다. 그동안 다른 탭의 정리가 지우지 않게 쥔다.
  const hold = assets.hold()
  try {
    // 파일에 적힌 id는 믿지 않고 저장소가 내용으로 만든 id로 바꾼다.
    for (const [old, blob] of images) ids.set(old, await assets.put(blob, hold))
    const id = createId()
    const home = { title: uniqueTitle(title, usedTitles), scene: replaceImages(scene, (old) => ids.get(old)!) }
    await documents.save(documentName(id), toDocument(home), null)
    if (restoreExtensions) await restoreExtensions(id, extensions)
    return id
  } finally {
    await hold.release()
  }
}
