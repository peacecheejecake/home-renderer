import type { ToolReply } from '../connection.ts'
import type { ToolCall } from '../tools.ts'

/** 앱과 연결 프로그램(pnpm mcp)이 WebSocket으로 주고받는 JSON. 브라우저와 Node가 함께 쓴다. */

export const DEFAULT_PORT = 5310
/** 메시지 하나의 상한(바이트). 넘는 메시지를 받으면 ws가 연결을 끊는다. 사진(server/files.ts의 MAX_PHOTO)과 이미지가 base64로 든다. */
export const MAX_MESSAGE = 16 * 1024 * 1024
/** 다른 탭이 이어받아 끊을 때의 WebSocket 종료 코드 */
export const REPLACED = 4001

export type PairingProblem = null | 'wrong-code' | 'too-many-tries' | 'revoked'

export type FromApp =
  /** 붙자마자 보낸다. 브라우저의 WebSocket은 헤더를 정할 수 없어 자격을 첫 메시지에 담는다. 주소에 넣으면 기록에 남는다. */
  | { type: 'hello'; credential: string | null; write?: boolean }
  /** 사용자가 쓰기 허용을 바꿨다. 연결 프로그램은 쓰기를 허용한 앱에만 파일(사진)을 읽어 보낸다. */
  | { type: 'mode'; write: boolean }
  | { type: 'pair'; code: string }
  | { type: 'reply'; id: number; reply: ToolReply }

export type FromProgram =
  | { type: 'pairing'; problem: PairingProblem }
  /** 짝지었다. 바로 뒤에 welcome이 온다. */
  | { type: 'paired'; credential: string }
  | { type: 'welcome' | 'agents'; agents: string[] }
  | { type: 'call'; id: number; call: ToolCall }
  | { type: 'replaced' }
