import { readFileSync, statSync } from 'node:fs'
import { parseEnv } from 'node:util'

export class EnvFileError extends Error {
  override name = 'EnvFileError'
}

/**
 * 운영 환경 파일을 읽는다(M3-17 기준 5). 비밀값이 들어 있으므로 소유자만 읽을 수 있어야 한다(0600, 0400).
 * 값은 오류나 기록에 넣지 않는다.
 */
export function readEnvFile(path: string, options: { checkMode?: boolean } = {}): Record<string, string> {
  let info
  try {
    info = statSync(path)
  } catch {
    throw new EnvFileError(`환경 파일이 없다: ${path}`)
  }
  if (!info.isFile()) throw new EnvFileError(`환경 파일이 아니다: ${path}`)
  if ((options.checkMode ?? true) && (info.mode & 0o077) !== 0) {
    throw new EnvFileError(`환경 파일을 다른 사용자가 읽을 수 있다(권한 ${(info.mode & 0o777).toString(8)}). chmod 600 ${path}`)
  }
  if (typeof process.getuid === 'function' && info.uid !== process.getuid() && process.getuid() !== 0) {
    throw new EnvFileError(`환경 파일의 소유자가 이 사용자가 아니다: ${path}`)
  }
  return parseEnv(readFileSync(path, 'utf8')) as Record<string, string>
}
