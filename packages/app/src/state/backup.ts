import type { Platform } from '@home-renderer/platform'
import { applyChanges, createId, updateEntity, validateScene, type Change, type Point, type Scene } from '@home-renderer/scene-core'
import { UserError } from './errors.ts'
import { documentName, parseHome, toDocument, uniqueTitle, type Home } from './homes.ts'
import { readImageHeader } from './image-header.ts'

/**
 * 백업 파일: 표식 8바이트, 머리말 길이와 CRC-32(각각 4바이트, little endian), 머리말 JSON, 이미지들을 이어 붙인 것.
 * 압축하지 않는다. 이미지는 이미 압축되어 있고, 압축을 풀며 커지는 파일을 걱정하지 않아도 된다.
 * 이미지를 하나씩 잘라 읽으므로 큰 파일도 한꺼번에 메모리에 올리지 않는다.
 */
const MAGIC = 'HOMEBKP1'
const PREAMBLE = MAGIC.length + 8
export const BACKUP_EXTENSION = '.homebackup'

/**
 * 남이 만든 파일도 열 수 있으므로 멈추거나 메모리를 다 쓰지 않을 만큼만 받는다.
 * 한 변의 한도는 floorplan이 만드는 이미지의 최댓값과 같다. 영역 계산은 선이 서로 가로지르는 곳이 늘수록 급격히
 * 느려지므로(1,200곳에서 30초) 선과 교차의 수를 따로 묶는다. 실제 집에서 벽이 벽을 뚫고 지나가는 일은 드물다.
 */
export const BACKUP_LIMITS = {
  fileBytes: 500 * 1024 * 1024, headerBytes: 10 * 1024 * 1024, images: 500, imageBytes: 32 * 1024 * 1024, imageSide: 4096,
  entities: 2000, lines: 600, crossings: 200, levels: 20, text: 200,
}

interface ImageEntry { id: string; type: string; size: number; crc: number }

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const byte of bytes) c = TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** 장면이 가리키는 이미지와, 장면에 적힌 픽셀 크기 */
function imagesOf(scene: Scene): { imageId: string; width: number; height: number }[] {
  const underlays = Object.values(scene.levels).flatMap((level) => level.underlay ?? [])
  return [...underlays, ...Object.values(scene.photos)]
}

/** 이미지 id를 바꾼 장면. rename이 null을 돌려주면 그 이미지를 쓰는 자리를 지운다. */
function replaceImages(scene: Scene, rename: (id: string) => string | null): Scene {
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

export interface Backup {
  file: Blob
  /** 저장소에서 찾지 못해 빼고 만든 이미지의 수 */
  missing: number
}

export async function createBackup({ title, scene }: Home, getImage: (id: string) => Promise<Blob | undefined>): Promise<Backup> {
  const entries: ImageEntry[] = []
  const blobs: Blob[] = []
  const missing = new Set<string>()
  for (const id of new Set(imagesOf(scene).map((i) => i.imageId))) {
    const blob = await getImage(id)
    if (!blob) {
      missing.add(id)
      continue
    }
    entries.push({ id, type: blob.type, size: blob.size, crc: crc32(new Uint8Array(await blob.arrayBuffer())) })
    blobs.push(blob)
  }
  const complete = missing.size > 0 ? replaceImages(scene, (id) => (missing.has(id) ? null : id)) : scene
  const header = new TextEncoder().encode(JSON.stringify({ ...toDocument({ title, scene: complete }), images: entries }))
  const preamble = new Uint8Array(PREAMBLE)
  preamble.set(new TextEncoder().encode(MAGIC))
  const view = new DataView(preamble.buffer)
  view.setUint32(MAGIC.length, header.length, true)
  view.setUint32(MAGIC.length + 4, crc32(header), true)
  const file = new Blob([preamble, header, ...blobs], { type: 'application/octet-stream' })
  // 다시 열 수 없는 백업은 백업이 아니다. 만들 때 알려 준다.
  if (file.size > BACKUP_LIMITS.fileBytes || header.length > BACKUP_LIMITS.headerBytes || entries.length > BACKUP_LIMITS.images) {
    throw new UserError('사진이 너무 많아 파일 하나로 내보낼 수 없습니다. 사진을 줄인 뒤 다시 시도해 주세요.')
  }
  checkScene(complete, '집이 너무 커서 백업할 수 없습니다.')
  return { file, missing: missing.size }
}

type Line = { start: Point; end: Point }
/** 두 선이 서로를 뚫고 지나가거나 한 줄 위에서 겹친 곳의 수. 끝이 닿기만 한 것은 세지 않는다. */
function countCrossings(scene: Scene): number {
  const lines = [...Object.values(scene.walls), ...Object.values(scene.dividers)]
  const side = (a: Point, b: Point, p: Point) => Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x))
  const overlap = (a: Line, b: Line) => {
    const axis = Math.abs(a.end.x - a.start.x) >= Math.abs(a.end.y - a.start.y) ? 'x' : 'y'
    const low = (l: Line) => Math.min(l.start[axis], l.end[axis])
    const high = (l: Line) => Math.max(l.start[axis], l.end[axis])
    return Math.min(high(a), high(b)) > Math.max(low(a), low(b))
  }
  let count = 0
  lines.forEach((a, i) => {
    for (const b of lines.slice(i + 1)) {
      const [p, q] = [side(a.start, a.end, b.start), side(a.start, a.end, b.end)]
      if (p === 0 && q === 0 ? overlap(a, b) : p * q < 0 && side(b.start, b.end, a.start) * side(b.start, b.end, a.end) < 0) count += 1
    }
  })
  return count
}

/** 화면이 멈추지 않을 크기인지 본다. */
function checkScene(scene: Scene, message: string) {
  const tables = [scene.walls, scene.openings, scene.dividers, scene.rooms, scene.fixtures, scene.placements, scene.photos]
  const entities = tables.reduce((sum, table) => sum + Object.keys(table).length, 0)
  const lines = Object.keys(scene.walls).length + Object.keys(scene.dividers).length
  if (entities > BACKUP_LIMITS.entities || lines > BACKUP_LIMITS.lines || Object.keys(scene.levels).length > BACKUP_LIMITS.levels
    || countCrossings(scene) > BACKUP_LIMITS.crossings) {
    throw new UserError(message)
  }
}

const damaged = (cause?: unknown) => new UserError('파일이 손상되었거나 이 앱의 백업 파일이 아닙니다.', { cause })
const isCount = (value: unknown, max: number): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max

/**
 * 백업 파일을 읽고 검사한다. 저장소는 건드리지 않는다. 하나라도 맞지 않으면 UserError를 던진다.
 * decode는 이미지를 실제로 풀어 픽셀 크기를 돌려주고, 풀 수 없으면 예외를 던진다.
 */
export async function readBackup(
  file: Blob, decode: (image: Blob) => Promise<{ width: number; height: number }>,
): Promise<Home & { images: Map<string, Blob> }> {
  if (file.size > BACKUP_LIMITS.fileBytes) throw new UserError('파일이 너무 큽니다.')
  let preamble: Uint8Array
  try {
    preamble = new Uint8Array(await file.slice(0, PREAMBLE).arrayBuffer())
  } catch (cause) {
    throw new UserError('파일을 읽지 못했습니다. 다시 골라 주세요.', { cause })
  }
  if (preamble.length < PREAMBLE || new TextDecoder().decode(preamble.subarray(0, MAGIC.length)) !== MAGIC) throw damaged()
  const view = new DataView(preamble.buffer)
  const headerLength = view.getUint32(MAGIC.length, true)
  if (headerLength > BACKUP_LIMITS.headerBytes || PREAMBLE + headerLength > file.size) throw damaged()
  const headerBytes = new Uint8Array(await file.slice(PREAMBLE, PREAMBLE + headerLength).arrayBuffer())
  if (crc32(headerBytes) !== view.getUint32(MAGIC.length + 4, true)) throw damaged()

  let header: Record<string, unknown>
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(headerBytes)) as Record<string, unknown>
  } catch (cause) {
    throw damaged(cause)
  }
  if (typeof header !== 'object' || header === null || !Array.isArray(header.images)) throw damaged()
  // 잘못된 요소가 수만 개면 오류를 모으는 것만으로 멈추므로 개수를 먼저 본다.
  for (const table of Object.values((header.scene ?? {}) as object)) {
    if (typeof table === 'object' && table !== null && Object.keys(table as object).length > BACKUP_LIMITS.entities) {
      throw new UserError('집이 너무 커서 열 수 없습니다.')
    }
  }
  const { title, scene } = parseHome(header)
  checkScene(scene, '집이 너무 커서 열 수 없습니다.')
  for (const table of [scene.levels, scene.rooms, scene.fixtures, scene.placements]) {
    if (Object.values(table).some(({ name }) => name.length > BACKUP_LIMITS.text)) throw damaged()
  }
  try {
    if (validateScene(scene).some(({ code }) => code === 'MISSING_REFERENCE' || code === 'ZERO_LENGTH')) throw damaged()
  } catch (cause) {
    throw damaged(cause)
  }

  const used = new Map<string, { width: number; height: number }[]>()
  for (const { imageId, width, height } of imagesOf(scene)) used.set(imageId, [...used.get(imageId) ?? [], { width, height }])
  if (header.images.length > BACKUP_LIMITS.images) throw damaged()
  const images = new Map<string, Blob>()
  let at = PREAMBLE + headerLength
  for (const entry of header.images as Partial<ImageEntry>[]) {
    const { id, type, size, crc } = entry ?? {}
    if (typeof id !== 'string' || images.has(id) || !used.has(id) || !isCount(size, BACKUP_LIMITS.imageBytes) || at + size > file.size) throw damaged()
    const bytes = new Uint8Array(await file.slice(at, at + size).arrayBuffer())
    at += size
    const found = readImageHeader(bytes)
    if (!found || found.type !== type || crc32(bytes) !== crc) throw damaged()
    if (found.width > BACKUP_LIMITS.imageSide || found.height > BACKUP_LIMITS.imageSide) throw damaged()
    const blob = new Blob([bytes], { type: found.type })
    const real = await decode(blob).catch((cause: unknown) => { throw damaged(cause) })
    // 크기가 다르면 평면도 그림이 벽과 어긋난 자리에 깔린다.
    if (used.get(id)!.some(({ width, height }) => width !== real.width || height !== real.height)) throw damaged()
    images.set(id, blob)
  }
  if (at !== file.size || images.size !== used.size) throw damaged()
  return { title, scene, images }
}

/** 백업을 새 집으로 저장하고 그 id를 돌려준다. 검사를 모두 마친 뒤에만 저장소에 쓰며, 있던 집은 바꾸지 않는다. */
export async function restoreBackup(
  { assets, documents }: Pick<Platform, 'assets' | 'documents'>, file: Blob, usedTitles: readonly string[],
  decode: (image: Blob) => Promise<{ width: number; height: number }>,
): Promise<string> {
  const { title, scene, images } = await readBackup(file, decode)
  const ids = new Map<string, string>()
  // 파일에 적힌 id는 믿지 않고 저장소가 내용으로 만든 id로 바꾼다.
  for (const [old, blob] of images) ids.set(old, await assets.put(blob))
  const id = createId()
  const home = { title: uniqueTitle(title, usedTitles), scene: replaceImages(scene, (old) => ids.get(old)!) }
  await documents.save(documentName(id), toDocument(home), null)
  return id
}
