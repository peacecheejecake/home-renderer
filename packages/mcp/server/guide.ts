/** 터미널에 보여주는 글. 토큰은 넣지 않고, 토큰이 든 파일을 읽는 명령만 알려준다. */

/** sh에서 낱말 하나로 읽히게 한다. */
const quote = (text: string) => (/^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`)

export function claudeCommand(port: number, headersFile: string): string {
  const server = { type: 'http', url: `http://127.0.0.1:${port}/mcp`, headersHelper: `cat ${quote(headersFile)}` }
  return `claude mcp add-json --scope user home-renderer ${quote(JSON.stringify(server))}`
}

/** TOML의 큰따옴표 글자는 JSON과 같은 방식으로 적는다. */
export const codexConfig = (port: number, headersFile: string) => `[mcp_servers.home-renderer]
url = "http://127.0.0.1:${port}/mcp"
http_headers_helper = ${JSON.stringify(`cat ${quote(headersFile)}`)}`

export const startText = (port: number, headersFile: string) => `
에이전트 연결 프로그램을 켰습니다: http://127.0.0.1:${port}/mcp
끄려면 Ctrl+C를 누릅니다. 쓰는 동안 이 터미널을 열어 둡니다.

1. home-renderer 앱을 열고 에이전트 연결을 켭니다.
2. 에이전트를 등록합니다. 처음 한 번만 하면 됩니다.

Claude Code: 다른 터미널에서 실행합니다.
${claudeCommand(port, headersFile)}

Codex(0.150 이상): ~/.codex/config.toml 끝에 붙여 넣습니다.
${codexConfig(port, headersFile)}

3. 에이전트를 새로 켜고 "home-renderer에 있는 집을 보여 줘"라고 해 봅니다.

토큰은 ${headersFile}에 있습니다. 다른 사람에게 보내지 않습니다.
토큰 새로 만들기: pnpm mcp new-token / 짝지은 앱 지우기: pnpm mcp forget-apps
`

export const helpText = `pnpm mcp              연결 프로그램을 켭니다
pnpm mcp new-token    에이전트의 토큰을 새로 만듭니다
pnpm mcp forget-apps  짝지은 앱을 모두 지웁니다`
