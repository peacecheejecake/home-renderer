import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'

/**
 * 백업을 두는 곳(M3-17 기준 2). 지금은 로컬 폴더 하나이고, R2 같은 S3 호환 저장소는 이 인터페이스 뒤에 둔다.
 * 이름은 `snapshots/<id>/db.enc`처럼 /로 나눈 상대 이름이다. 올리는 파일은 이미 암호화되어 있다.
 */
export interface BackupTarget {
  /** 기록과 알림에 쓰는 설명. 비밀값을 넣지 않는다. */
  readonly description: string
  /** prefix로 시작하는 모든 이름 */
  list(prefix: string): Promise<string[]>
  /** file을 name으로 올린다. 다 올린 뒤에만 보인다. 같은 이름이 있으면 바꾼다. */
  put(name: string, file: string): Promise<void>
  /** name을 file로 내려받는다. 없으면 false */
  get(name: string, file: string): Promise<boolean>
  /** 없어도 성공한다. */
  delete(name: string): Promise<void>
}

const NAME = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/

function checkName(name: string) {
  if (!NAME.test(name) || name.split('/').some((part) => part === '..' || part.endsWith('.part'))) {
    throw new Error(`백업 이름이 잘못되었다: ${name}`)
  }
}

/** 로컬 폴더 대상. 시험과, 나중에 붙일 외장 디스크나 다른 기기의 마운트에 쓴다. */
export function createDirTarget(root: string): BackupTarget {
  const pathOf = (name: string) => {
    checkName(name)
    return join(root, ...name.split('/'))
  }
  async function walk(dir: string, out: string[]) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full, out)
      else if (entry.isFile() && !entry.name.endsWith('.part')) out.push(relative(root, full).split(sep).join('/'))
    }
  }
  return {
    description: `폴더 ${root}`,
    async list(prefix) {
      const out: string[] = []
      await walk(root, out)
      return out.filter((name) => name.startsWith(prefix)).sort()
    },
    async put(name, file) {
      const target = pathOf(name)
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      const temp = `${target}.${randomBytes(6).toString('hex')}.part`
      try {
        await copyFile(file, temp)
        const handle = await open(temp, 'r+')
        try {
          await handle.sync()
        } finally {
          await handle.close()
        }
        await rename(temp, target)
      } catch (error) {
        await rm(temp, { force: true })
        throw error
      }
    },
    async get(name, file) {
      const source = pathOf(name)
      try {
        await stat(source)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw error
      }
      await copyFile(source, file)
      return true
    },
    async delete(name) {
      await rm(pathOf(name), { force: true })
    },
  }
}

/** 백업 대상 설정. HOME_RENDERER_BACKUP_TARGET에서 읽는다. */
export type TargetSpec =
  | { kind: 'dir'; path: string }
  /** R2용 자리. 계정과 열쇠가 생기고 사용자가 승인하면 구현한다. */
  | { kind: 's3'; bucket: string; prefix: string; endpoint: string | null }

export class TargetNotReadyError extends Error {
  override name = 'TargetNotReadyError'
}

export function openTarget(spec: TargetSpec): BackupTarget {
  if (spec.kind === 'dir') return createDirTarget(spec.path)
  // 외부 사업자로 보내는 구현은 사용자 승인 뒤에 넣는다(M3-17 기준 6). 그때도 이 인터페이스만 채우면 된다.
  throw new TargetNotReadyError(`S3 호환 대상(${spec.bucket})은 아직 구현하지 않았다. docs/operations.md의 '승인이 필요한 단계'를 본다`)
}
