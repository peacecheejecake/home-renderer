import { helpText, startText } from './guide.ts'
import { APP_ORIGINS, startProgram } from './program.ts'
import { DEFAULT_PORT } from '../src/link/protocol.ts'
import { Store } from './store.ts'

const log = (text: string) => console.log(text)

async function start(store: Store) {
  store.prepare()
  // 시험에서만 바꾼다.
  const port = Number(process.env.HOME_RENDERER_MCP_PORT || DEFAULT_PORT)
  const origins = process.env.HOME_RENDERER_APP_ORIGINS?.split(',') ?? APP_ORIGINS
  const program = await startProgram({ store, port, origins, log })
  log(startText(program.port, store.headersFile))
  program.showCode()
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => {
      // 무엇이 남아 있어도 끝낸다.
      setTimeout(() => process.exit(0), 3000)
      void program.close().finally(() => process.exit(0))
    })
  }
}

const [command, ...rest] = process.argv.slice(2)
const store = new Store()
try {
  if (command === undefined) await start(store)
  else if (command === 'new-token' && rest.length === 0) {
    store.newToken()
    log('토큰을 새로 만들었습니다. 앞의 토큰은 이제 쓸 수 없습니다.\n다시 등록하지 않아도 됩니다. 쓰고 있던 에이전트는 다시 켭니다.')
  } else if (command === 'forget-apps' && rest.length === 0) {
    store.forgetApps()
    log('짝지은 앱을 모두 지웠습니다. 연결돼 있던 앱은 곧 끊깁니다.\n다시 쓰려면 앱에서 에이전트 연결을 켜고 pnpm mcp의 터미널에 나온 코드를 적습니다.')
  } else {
    log(helpText)
    process.exitCode = command === 'help' || command === '--help' ? 0 : 1
  }
} catch (error) {
  const { code, message } = error as NodeJS.ErrnoException
  console.error(code === 'EADDRINUSE'
    ? '이미 켜져 있거나 다른 프로그램이 같은 포트를 쓰고 있습니다. 다른 터미널에 켜 둔 pnpm mcp가 있는지 확인합니다.'
    : `연결 프로그램을 켜지 못했습니다: ${message}`)
  process.exit(1)
}
