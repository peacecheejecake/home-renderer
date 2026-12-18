import type { ToolReply } from '../connection.ts'
import type { ToolCall } from '../tools.ts'
import { DEFAULT_PORT, MAX_MESSAGE, REPLACED, type FromApp, type FromProgram } from './protocol.ts'

export type LinkState =
  | { type: 'connecting' }
  /** 연결 프로그램(pnpm mcp)이 켜져 있지 않다. 켜지면 저절로 붙는다. */
  | { type: 'unreachable' }
  /** 짝짓기 코드가 필요하다. 코드는 연결 프로그램을 켠 터미널에 나온다. */
  | { type: 'pairing'; problem: null | 'wrong-code' | 'too-many-tries' | 'revoked' }
  | { type: 'connected'; agents: string[] }
  /** 다른 탭이나 브라우저가 이어받았다. 저절로 다시 붙지 않는다. */
  | { type: 'replaced' }

export interface AgentLink {
  pair(code: string): void
  /** 사용자가 쓰기 허용을 바꿨다. 연결 프로그램은 쓰기를 허용한 앱에만 사진 파일을 읽어 보낸다. */
  setWrite(write: boolean): void
  /** 끊고 다시 붙지 않는다. 진행 중인 요청의 답은 보내지 않는다. */
  close(): void
}

export interface AgentLinkOptions {
  /** 기본값 ws://127.0.0.1:5310/app */
  url?: string
  /** 앞서 짝지은 자격. 없으면 null */
  credential: string | null
  /** 쓰기를 허용했는지. 바뀌면 setWrite로 알린다. 기본은 앱의 기본 설정처럼 허용이다. */
  write?: boolean
  /** 짝지었거나(문자열) 더는 쓸 수 없게 됐을 때(null) 부른다. 저장은 앱이 한다. */
  onCredential(credential: string | null): void
  onState(state: LinkState): void
  /** 에이전트의 도구 호출. 앱은 runTool로 실행한다. */
  handle(call: ToolCall): Promise<ToolReply>
}

/** 다시 붙어 보는 간격(ms). 이 컴퓨터 안의 연결이라 짧게 둔다. */
const RETRY = { first: 500, max: 5000 }

export function openAgentLink(options: AgentLinkOptions): AgentLink {
  const { url = `ws://127.0.0.1:${DEFAULT_PORT}/app`, onCredential, onState, handle } = options
  let credential = options.credential
  let write = options.write ?? true
  let socket: WebSocket | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let delay = RETRY.first
  let isClosed = false
  let state: LinkState | null = null

  const setState = (next: LinkState) => {
    state = next
    onState(next)
  }
  const finish = () => {
    isClosed = true
    clearTimeout(retry)
    socket?.close()
    socket = null
  }

  function connect() {
    const current = new WebSocket(url)
    socket = current
    // 끊기거나 새로 붙은 뒤에 앞 연결의 일이 끼어들지 않게 한다.
    const isCurrent = () => !isClosed && socket === current
    const send = (message: FromApp) => { if (isCurrent() && current.readyState === WebSocket.OPEN) current.send(JSON.stringify(message)) }

    current.addEventListener('open', () => send({ type: 'hello', credential, write }))
    current.addEventListener('message', ({ data }) => {
      if (!isCurrent()) return
      const message = JSON.parse(data as string) as FromProgram
      delay = RETRY.first
      switch (message.type) {
        case 'pairing':
          if (message.problem === 'revoked') {
            credential = null
            onCredential(null)
          }
          // onCredential이 close를 불렀을 수 있다.
          if (isCurrent()) setState({ type: 'pairing', problem: message.problem })
          return
        case 'paired':
          credential = message.credential
          onCredential(credential)
          return
        case 'welcome':
        case 'agents':
          setState({ type: 'connected', agents: message.agents })
          return
        case 'call':
          void answer(message.call).then((reply) => send({ type: 'reply', id: message.id, reply }))
          return
        case 'replaced':
          finish()
          setState({ type: 'replaced' })
      }
    })
    current.addEventListener('close', ({ code }) => {
      if (!isCurrent()) return
      if (code === REPLACED) {
        finish()
        setState({ type: 'replaced' })
        return
      }
      socket = null
      // 잠깐 끊긴 것이면 다시 붙는 중이라고, 다시 붙어도 안 되면 켜져 있지 않다고 알린다.
      const next = state?.type === 'connected' || state?.type === 'pairing' ? 'connecting' : 'unreachable'
      if (state?.type !== next) setState({ type: next })
      // onState가 close를 불렀을 수 있다.
      if (isClosed) return
      retry = setTimeout(connect, delay)
      delay = Math.min(delay * 2, RETRY.max)
    })
  }

  async function answer(call: ToolCall): Promise<ToolReply> {
    try {
      const reply = await handle(call)
      if (new TextEncoder().encode(JSON.stringify(reply)).length < MAX_MESSAGE - 1000) return reply
      return { isError: true, body: { message: '결과가 너무 커서 보낼 수 없습니다. 바꾸는 요청이었다면 적용됐을 수 있으니 get_home으로 확인합니다.', code: 'INTERNAL' } }
    } catch {
      return { isError: true, body: { message: '앱 안에서 예상하지 못한 문제가 생겼습니다. 적용됐는지 get_home으로 확인합니다.', code: 'INTERNAL' } }
    }
  }

  // 돌려준 AgentLink를 받기 전에 onState가 불리지 않게 한다.
  queueMicrotask(() => {
    if (isClosed) return
    setState({ type: 'connecting' })
    if (!isClosed) connect()
  })

  return {
    pair(code) {
      if (state?.type !== 'pairing' || socket?.readyState !== WebSocket.OPEN) return
      socket.send(JSON.stringify({ type: 'pair', code } satisfies FromApp))
    },
    setWrite(next) {
      if (next === write) return
      write = next
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'mode', write } satisfies FromApp))
    },
    close: finish,
  }
}
