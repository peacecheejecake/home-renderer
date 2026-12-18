import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { open, readdir, readFile, rename, rm, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { HASH } from './format.ts'

/**
 * 이미지 파일 저장소. 해시 하나에 파일 하나다(계획 2.4: 내용 해시로 파일 저장).
 * 지금은 디스크 구현 하나이고, 외부 저장소(S3, R2)는 이 인터페이스 뒤에 둔다.
 * 어느 공간이 쓰는지와 권한은 여기서 다루지 않는다(ImageIndex).
 */
export interface ImageFiles {
  /** 파일을 다 쓴 뒤에만 보이게 저장한다. 이미 있어도 내용이 같으므로 결과가 같다. 중간에 실패하면 아무것도 남지 않는다. */
  put(hash: string, bytes: Uint8Array): Promise<void>
  /** 없으면 null */
  get(hash: string): Promise<Buffer | null>
  has(hash: string): Promise<boolean>
  /** 없어도 성공한다. */
  delete(hash: string): Promise<void>
  /** 저장된 모든 파일의 해시와 마지막으로 쓴 시각(epoch ms). 정리 작업이 DB에 없는 파일을 찾을 때 쓴다. */
  list(): Promise<{ hash: string; modifiedAt: number }[]>
  /** 끝내지 못한 임시 파일 중 olderThan(epoch ms)보다 오래된 것을 지운다. */
  sweepTemporary(olderThan: number): Promise<number>
}

/**
 * 디스크 구현. `<dir>/<앞 2자>/<해시>`에 두고, `<dir>/tmp`에 다 쓴 뒤 이름을 바꿔 넣는다.
 * 같은 파일 시스템 안의 이름 바꾸기는 한 번에 일어나므로 업로드가 끊겨도 반쪽 파일이 해시 이름으로 보이지 않는다(M3-6 기준 2).
 */
export function createDiskImageFiles(dir: string): ImageFiles {
  const tmp = join(dir, 'tmp')
  mkdirSync(tmp, { recursive: true })
  const pathOf = (hash: string) => {
    if (!HASH.test(hash)) throw new Error('이미지 해시 형식이 잘못되었다')
    return join(dir, hash.slice(0, 2), hash)
  }
  const exists = async (path: string) => stat(path).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false
    throw error
  })

  return {
    async put(hash, bytes) {
      const target = pathOf(hash)
      // 이미 있어도 똑같이 쓰고 이름을 바꿔 덮는다. 내용이 해시로 같으므로 바뀌는 것은 없고,
      // 건너뛰면 처리 시간으로 남이 올린 파일이 있는지 알 수 있다(계획 2.11).
      const temp = join(tmp, `${hash}.${randomBytes(8).toString('hex')}`)
      try {
        const handle = await open(temp, 'wx')
        try {
          await handle.writeFile(bytes)
          // 이름을 바꾼 뒤 전원이 꺼져도 내용이 비지 않게 먼저 디스크에 쓴다.
          await handle.sync()
        } finally {
          await handle.close()
        }
        mkdirSync(join(dir, hash.slice(0, 2)), { recursive: true })
        await rename(temp, target)
      } catch (error) {
        await rm(temp, { force: true })
        throw error
      }
    },
    async get(hash) {
      return readFile(pathOf(hash)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
    },
    has: (hash) => exists(pathOf(hash)),
    async delete(hash) {
      await unlink(pathOf(hash)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    },
    async list() {
      const found: { hash: string; modifiedAt: number }[] = []
      for (const sub of await readdir(dir)) {
        if (!/^[0-9a-f]{2}$/.test(sub)) continue
        for (const name of await readdir(join(dir, sub))) {
          if (!HASH.test(name) || !name.startsWith(sub)) continue
          const info = await stat(join(dir, sub, name)).catch(() => null)
          if (info) found.push({ hash: name, modifiedAt: info.mtimeMs })
        }
      }
      return found
    },
    async sweepTemporary(olderThan) {
      let removed = 0
      for (const name of await readdir(tmp)) {
        const info = await stat(join(tmp, name)).catch(() => null)
        if (info && info.mtimeMs < olderThan) {
          await rm(join(tmp, name), { force: true })
          removed++
        }
      }
      return removed
    },
  }
}

/** 시험용 메모리 구현 */
export function createMemoryImageFiles(now: () => number = Date.now): ImageFiles & { readonly files: Map<string, { bytes: Buffer; modifiedAt: number }> } {
  const files = new Map<string, { bytes: Buffer; modifiedAt: number }>()
  return {
    files,
    async put(hash, bytes) {
      if (!files.has(hash)) files.set(hash, { bytes: Buffer.from(bytes), modifiedAt: now() })
    },
    async get(hash) {
      const file = files.get(hash)
      return file ? Buffer.from(file.bytes) : null
    },
    async has(hash) {
      return files.has(hash)
    },
    async delete(hash) {
      files.delete(hash)
    },
    async list() {
      return [...files].map(([hash, f]) => ({ hash, modifiedAt: f.modifiedAt }))
    },
    async sweepTemporary() {
      return 0
    },
  }
}
