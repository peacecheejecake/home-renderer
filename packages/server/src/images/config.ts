import { homedir } from 'node:os'
import { join } from 'node:path'
import { ConfigError, type ServerEnv } from '../config.ts'

export interface ImageConfig {
  /** 이미지 파일을 두는 폴더 */
  dir: string
  /** 이미지 주소 서명 열쇠. 없으면 프로세스마다 새로 만든다(다시 시작하면 앱이 주소를 다시 받는다). */
  signingKey: Buffer | null
}

/**
 * 이미지 설정을 환경 변수에서 읽는다. M3-5의 loadConfig와 따로 둔 것은 실시간 방(M3-7)과 동시에 고치지 않기 위해서다.
 * - HOME_RENDERER_IMAGE_DIR: 폴더. 운영에서는 반드시 준다. 개발은 ~/.home-renderer/server-images
 * - HOME_RENDERER_IMAGE_KEY: 서명 열쇠(base64url, 32바이트 이상). 서버를 여러 번 다시 시작해도 주소를 유지하려면 준다.
 */
export function loadImageConfig(env: Record<string, string | undefined>, mode: ServerEnv): ImageConfig {
  const dir = env.HOME_RENDERER_IMAGE_DIR
    ?? (mode === 'development' ? join(homedir(), '.home-renderer', 'server-images') : null)
  if (dir === null) throw new ConfigError('HOME_RENDERER_IMAGE_DIR가 필요하다')
  let signingKey: Buffer | null = null
  if (env.HOME_RENDERER_IMAGE_KEY !== undefined) {
    signingKey = Buffer.from(env.HOME_RENDERER_IMAGE_KEY, 'base64url')
    if (signingKey.length < 32) throw new ConfigError('HOME_RENDERER_IMAGE_KEY는 32바이트 이상(base64url)이어야 한다')
  }
  return { dir, signingKey }
}
