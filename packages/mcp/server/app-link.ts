import type { IncomingMessage } from 'node:http'
import type { Socket } from 'node:net'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import type { ToolReply } from '../src/connection.ts'
import { MAX_MESSAGE, REPLACED, type FromApp, type FromProgram, type PairingProblem } from '../src/link/protocol.ts'
import { connectionTexts } from '../src/text.ts'
import { tools, type ToolCall } from '../src/tools.ts'
import { readPhoto } from './files.ts'
import { Pairing } from './pairing.ts'
import type { Store } from './store.ts'

export interface LinkLimits {
  /** 앱의 답을 기다리는 시간. Codex의 기본 한도(60초)보다 짧아야 안내가 전해진다. */
  callTimeout: number
  /** 앱에 보내고 답을 기다리는 호출의 수 */
  calls: number
  /** 아직 짝짓지 않은 연결의 수. 짝지은 앱은 세지 않는다. */
  waiting: number
  /** 짝짓지 않은 연결 하나가 보낼 수 있는 양(바이트) */
  waitingBytes: number
  /** 붙은 뒤 첫 메시지까지의 시간 */
  hello: number
  /** 살아 있는지 확인하는 간격 */
  heartbeat: number
  codeLifetime: number
  codeTries: number
  codeLock: number
}
export const LINK_LIMITS: LinkLimits = {
  callTimeout: 45_000, calls: 16, waiting: 50, waitingBytes: 64 * 1024, hello: 5_000, heartbeat: 15_000,
  codeLifetime: 10 * 60_000, codeTries: 5, codeLock: 60_000,
}

const failure = (message: string, code: string): ToolReply => ({ isError: true, body: { message, code } })
const texts = {
  codeAsked: '짝짓기 코드를 기다리는 앱도 있습니다. 앱이 코드를 물으면 pnpm mcp를 켠 터미널에 나온 코드를 적습니다.',
  notPaired: '앱이 아직 이 컴퓨터의 연결 프로그램과 짝지어지지 않았습니다. 사용자에게 home-renderer 앱의 에이전트 연결에서, pnpm mcp를 켠 터미널에 나온 짝짓기 코드를 적어 달라고 합니다.',
  busy: '처리 중인 요청이 너무 많아 보내지 않았습니다. 적용되지 않았습니다. 앞선 요청의 답을 받은 뒤 다시 보냅니다.',
  lost: '답을 받기 전에 앱이 닫혔거나 연결이 끊겼습니다. 사용자에게 home-renderer 앱이 열려 있는지 확인해 달라고 한 뒤 다시 보냅니다.',
  slow: '앱이 제때 답하지 않았습니다. 잠시 뒤 다시 보냅니다. 계속되면 사용자에게 앱의 상태를 확인해 달라고 합니다.',
}
const readOnlyTools = new Set<string>(tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name))

interface App {
  socket: WebSocket
  credential: string
}

/** 아직 짝짓지 않은 연결 */
interface Waiting {
  saidHello: boolean
  /** 소켓이 받은 양이 이만큼 되면 끊는다. */
  maxBytes: number
}

/** 앱과의 WebSocket. 짝지은 앱 하나만 호출을 받고, 나중에 붙은 쪽이 이어받는다. */
export class AppLink {
  readonly #store: Store
  readonly #limits: LinkLimits
  readonly #log: (text: string) => void
  readonly #server = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE, perMessageDeflate: false })
  readonly #pairing: Pairing
  readonly #waiting = new Map<WebSocket, Waiting>()
  readonly #streams = new WeakMap<WebSocket, Socket>()
  readonly #alive = new WeakSet<WebSocket>()
  /** 앱이 알린 쓰기 허용. 알리지 않았으면 허용하지 않은 것으로 본다. */
  readonly #writable = new WeakMap<WebSocket, boolean>()
  readonly #calls = new Map<number, { socket: WebSocket; finish(reply: ToolReply): void; isReadOnly: boolean }>()
  readonly #heartbeat: NodeJS.Timeout
  #app: App | null = null
  #lastCall = 0
  #agents: string[] = []

  constructor(store: Store, limits: LinkLimits, log: (text: string) => void) {
    this.#store = store
    this.#limits = limits
    this.#log = log
    this.#pairing = new Pairing({
      lifetime: limits.codeLifetime, tries: limits.codeTries, lock: limits.codeLock,
      show: (code) => log(`짝짓기 코드: ${code}\n  앱의 에이전트 연결에 적습니다. ${Math.round(limits.codeLifetime / 60_000)}분 동안 한 번 쓸 수 있습니다.`),
      onLock: () => log(`짝짓기 코드를 여러 번 틀려 잠시 막았습니다. ${Math.ceil(limits.codeLock / 1000)}초 뒤에 다시 할 수 있습니다.`),
      onUnlock: () => {
        if (this.#waiting.size === 0) return
        this.#pairing.prepare()
        for (const socket of this.#waiting.keys()) send(socket, { type: 'pairing', problem: null })
      },
    })
    this.#heartbeat = setInterval(() => this.#check(), limits.heartbeat)
  }

  /** 아직 짝지은 앱이 없으면 코드를 미리 보여준다. */
  start() { if (!this.#store.hasApps) this.#pairing.prepare() }

  /** 출처와 주소는 부르는 쪽이 이미 확인했다. */
  accept(request: IncomingMessage, stream: Socket, head: Buffer) {
    this.#makeRoom()
    this.#server.handleUpgrade(request, stream, head, (socket) => this.#open(socket, stream))
  }

  /**
   * 새로 온 쪽이 짝지은 앱일 수 있으므로 거절하지 않고, 기다리던 연결을 끊는다.
   * 코드를 기다리는 연결부터 끊는다. 방금 붙어 아직 자격을 말하지 못한 앱이 밀려나지 않게 한다.
   */
  #makeRoom() {
    if (this.#waiting.size < this.#limits.waiting) return
    const entries = [...this.#waiting]
    const [socket] = entries.find(([, { saidHello }]) => saidHello) ?? entries[0]!
    this.#waiting.delete(socket)
    socket.terminate()
  }

  #wait(socket: WebSocket, stream: Socket, saidHello: boolean) {
    this.#waiting.set(socket, { saidHello, maxBytes: stream.bytesRead + this.#limits.waitingBytes })
  }

  set agents(agents: string[]) {
    this.#agents = agents
    if (this.#app) send(this.#app.socket, { type: 'agents', agents })
  }

  async call(call: ToolCall, signal: AbortSignal): Promise<ToolReply> {
    if (call.tool !== 'add_furniture_photo') return this.#send(call, signal)
    // 파일은 쓰기를 허용한 앱이 붙어 있을 때만 읽는다. 읽은 내용은 앱으로만 간다.
    this.#checkCredential()
    const app = this.#app
    if (app && this.#writable.get(app.socket) !== true) return failure(connectionTexts.READ_ONLY, 'READ_ONLY')
    if (!app) return this.#send(call, signal)
    const path = (call.input as { path?: unknown } | null)?.path
    const read = typeof path === 'string' ? await readPhoto(path) : { ok: false as const, reason: 'path를 적습니다.' }
    if (!read.ok) return failure(`${connectionTexts.PHOTO_INVALID} 이유: ${read.reason}`, 'PHOTO_INVALID')
    return this.#send({ ...call, files: [read.file] }, signal)
  }

  #send(call: ToolCall, signal: AbortSignal): Promise<ToolReply> {
    // 보내기 전에 이미 그만두었다. 이 답은 아무도 받지 않는다.
    if (signal.aborted) return Promise.resolve(failure(texts.lost, 'UNAVAILABLE'))
    this.#checkCredential()
    const app = this.#app
    if (!app) {
      if (!this.#store.hasApps) return Promise.resolve(failure(texts.notPaired, 'NOT_PAIRED'))
      const isCodeAsked = [...this.#waiting.values()].some((w) => w.saidHello)
      return Promise.resolve(failure(isCodeAsked ? `${connectionTexts.UNAVAILABLE} ${texts.codeAsked}` : connectionTexts.UNAVAILABLE, 'UNAVAILABLE'))
    }
    if (this.#calls.size >= this.#limits.calls) return Promise.resolve(failure(texts.busy, 'BUSY'))
    const id = ++this.#lastCall
    const isReadOnly = readOnlyTools.has(call.tool)
    return new Promise((resolve) => {
      const finish = (reply: ToolReply) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        this.#calls.delete(id)
        resolve(reply)
      }
      const timer = setTimeout(() => finish(unanswered(isReadOnly, texts.slow)), this.#limits.callTimeout)
      // 에이전트가 그만 기다린다. 앱에 이미 보낸 것은 취소되지 않는다.
      const cancel = () => finish(unanswered(isReadOnly, texts.lost))
      signal.addEventListener('abort', cancel)
      this.#calls.set(id, { socket: app.socket, finish, isReadOnly })
      send(app.socket, { type: 'call', id, call })
    })
  }

  close() {
    clearInterval(this.#heartbeat)
    this.#pairing.close()
    this.#app = null
    for (const { finish, isReadOnly } of [...this.#calls.values()]) finish(unanswered(isReadOnly, texts.lost))
    for (const socket of this.#server.clients) socket.terminate()
    this.#server.close()
  }

  #open(socket: WebSocket, stream: Socket) {
    this.#streams.set(socket, stream)
    this.#wait(socket, stream, false)
    this.#alive.add(socket)
    const timer = setTimeout(() => { if (this.#waiting.get(socket)?.saidHello === false) socket.terminate() }, this.#limits.hello)
    // 짝짓기 전에는 큰 메시지를 모아 두지 않는다. ws의 한도는 연결마다 다르게 정할 수 없다.
    stream.on('data', () => { if (stream.bytesRead > (this.#waiting.get(socket)?.maxBytes ?? Infinity)) socket.terminate() })
    // 잘못된 프레임이나 너무 큰 메시지다. ws가 이유를 알리고 끊는다.
    socket.on('error', () => {})
    socket.on('pong', () => this.#alive.add(socket))
    socket.on('close', () => {
      clearTimeout(timer)
      this.#waiting.delete(socket)
      if (this.#app?.socket === socket) {
        this.#app = null
        this.#log('앱과의 연결이 끊겼습니다.')
      }
      this.#abandon(socket)
    })
    socket.on('message', (data, isBinary) => {
      const message = isBinary ? null : parse(data)
      const waiting = this.#waiting.get(socket)
      if (message?.type === 'hello' && waiting?.saidHello === false) {
        waiting.saidHello = true
        this.#writable.set(socket, message.write === true)
        if (message.credential !== null && this.#store.isApp(message.credential)) this.#welcome({ socket, credential: message.credential })
        else this.#askCode(socket, message.credential === null ? null : 'revoked')
      } else if (message?.type === 'pair' && waiting?.saidHello !== false) {
        // 짝지은 뒤에 또 온 코드는 두 번 누른 것이므로 넘긴다.
        if (waiting) this.#pair(socket, message.code)
      } else if (message?.type === 'mode' && waiting?.saidHello !== false) {
        this.#writable.set(socket, message.write)
      } else if (message?.type === 'reply' && waiting?.saidHello !== false) {
        const call = this.#calls.get(message.id)
        // 이어받은 뒤에 온 앞 앱의 답은 버린다.
        if (call?.socket === socket) call.finish(message.reply)
      } else {
        socket.close(1008)
      }
    })
  }

  #pair(socket: WebSocket, code: string) {
    const result = this.#pairing.try(code)
    if (result !== 'ok') {
      send(socket, { type: 'pairing', problem: result })
      return
    }
    const credential = this.#store.addApp()
    send(socket, { type: 'paired', credential })
    this.#welcome({ socket, credential })
  }

  #askCode(socket: WebSocket, problem: PairingProblem) {
    this.#pairing.prepare()
    send(socket, { type: 'pairing', problem: problem ?? (this.#pairing.isLocked ? 'too-many-tries' : null) })
  }

  #welcome(app: App) {
    const old = this.#app?.socket
    this.#waiting.delete(app.socket)
    this.#app = app
    if (old) {
      send(old, { type: 'replaced' })
      old.close(REPLACED)
      this.#abandon(old)
    }
    send(app.socket, { type: 'welcome', agents: this.#agents })
    this.#log(old ? '다른 탭이나 브라우저의 앱이 연결을 이어받았습니다.' : '앱이 연결됐습니다. 이제 에이전트에게 집을 만들거나 고쳐 달라고 하면 됩니다.')
  }

  /** 이 연결로 보낸 호출의 답은 이제 오지 않는다. */
  #abandon(socket: WebSocket) {
    for (const call of [...this.#calls.values()]) if (call.socket === socket) call.finish(unanswered(call.isReadOnly, texts.lost))
  }

  /** 연결된 동안 짝지은 앱을 지웠으면(forget-apps) 바로 끊는다. */
  #checkCredential() {
    if (!this.#app || this.#store.isApp(this.#app.credential)) return
    const { socket } = this.#app
    this.#app = null
    this.#makeRoom()
    this.#wait(socket, this.#streams.get(socket)!, true)
    this.#abandon(socket)
    this.#log('짝지은 앱을 지워 연결을 끊었습니다.')
    this.#askCode(socket, 'revoked')
  }

  #check() {
    this.#checkCredential()
    for (const socket of this.#server.clients) {
      if (!this.#alive.has(socket)) { socket.terminate(); continue }
      this.#alive.delete(socket)
      socket.ping()
    }
  }
}

/** 보낸 뒤 답을 받지 못했다. 읽기만 하는 도구는 다시 보내면 되고, 나머지는 적용됐는지 알 수 없다. */
const unanswered = (isReadOnly: boolean, text: string) =>
  isReadOnly ? failure(text, 'UNAVAILABLE') : failure(connectionTexts.UNKNOWN_OUTCOME, 'UNKNOWN_OUTCOME')

const send = (socket: WebSocket, message: FromProgram) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message)) }

/** 형식이 맞지 않으면 null */
function parse(data: RawData): FromApp | null {
  let value: Record<string, unknown> | null
  try { value = JSON.parse(String(data)) } catch { return null }
  if (value === null || typeof value !== 'object') return null
  switch (value.type) {
    case 'hello': return (value.credential === null || typeof value.credential === 'string') && (value.write === undefined || typeof value.write === 'boolean') ? value as FromApp : null
    case 'mode': return typeof value.write === 'boolean' ? value as FromApp : null
    case 'pair': return typeof value.code === 'string' ? value as FromApp : null
    case 'reply': {
      const reply = value.reply as ToolReply | null | undefined
      const images = reply?.images
      const isImages = images === undefined || (Array.isArray(images) && images.every((i: { data?: unknown; mimeType?: unknown } | null) =>
        typeof i?.data === 'string' && (i.mimeType === 'image/png' || i.mimeType === 'image/jpeg')))
      return typeof value.id === 'number' && typeof reply?.isError === 'boolean' && typeof reply.body?.message === 'string' && isImages ? value as FromApp : null
    }
    default: return null
  }
}
