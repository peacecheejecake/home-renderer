import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { open, readdir, readFile, rename, rm, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * 이 기기의 집에서 올린 분석 입력의 파일(계획 2.1·2.11). 공간 이미지와 따로 두어 백업(images 표 기준)에 들어가지 않고,
 * 작업이 끝나면 바로 지운다. 이름은 입력 id다.
 */
export interface AiInputFiles {
  put(id: string, bytes: Uint8Array): Promise<void>
  get(id: string): Promise<Buffer | null>
  delete(id: string): Promise<void>
  /** 있는 파일의 id와 마지막으로 쓴 시각 */
  list(): Promise<{ id: string; modifiedAt: number }[]>
}

const ID = /^[A-Za-z0-9_-]{1,64}$/

export function createDiskAiInputFiles(dir: string): AiInputFiles {
  const tmp = join(dir, 'tmp')
  mkdirSync(tmp, { recursive: true, mode: 0o700 })
  const pathOf = (id: string) => {
    if (!ID.test(id)) throw new Error('입력 id 형식이 잘못되었다')
    return join(dir, id)
  }
  return {
    async put(id, bytes) {
      const temp = join(tmp, `${id}.${randomBytes(6).toString('hex')}`)
      try {
        const handle = await open(temp, 'wx', 0o600)
        try {
          await handle.writeFile(bytes)
        } finally {
          await handle.close()
        }
        await rename(temp, pathOf(id))
      } catch (error) {
        await rm(temp, { force: true })
        throw error
      }
    },
    async get(id) {
      return readFile(pathOf(id)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
    },
    async delete(id) {
      await unlink(pathOf(id)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    },
    async list() {
      const found: { id: string; modifiedAt: number }[] = []
      for (const name of await readdir(dir)) {
        if (name === 'tmp' || !ID.test(name)) continue
        const info = await stat(join(dir, name)).catch(() => null)
        if (info?.isFile()) found.push({ id: name, modifiedAt: info.mtimeMs })
      }
      // 끝내지 못한 임시 파일도 함께 본다(이름 앞부분이 id).
      for (const name of await readdir(tmp)) {
        const info = await stat(join(tmp, name)).catch(() => null)
        if (info && Date.now() - info.mtimeMs > 60 * 60 * 1000) await rm(join(tmp, name), { force: true })
      }
      return found
    },
  }
}

/** 시험용 메모리 구현 */
export function createMemoryAiInputFiles(now: () => number = Date.now): AiInputFiles & { readonly files: Map<string, { bytes: Buffer; modifiedAt: number }> } {
  const files = new Map<string, { bytes: Buffer; modifiedAt: number }>()
  return {
    files,
    async put(id, bytes) {
      files.set(id, { bytes: Buffer.from(bytes), modifiedAt: now() })
    },
    async get(id) {
      const f = files.get(id)
      return f ? Buffer.from(f.bytes) : null
    },
    async delete(id) {
      files.delete(id)
    },
    async list() {
      return [...files].map(([id, f]) => ({ id, modifiedAt: f.modifiedAt }))
    },
  }
}
