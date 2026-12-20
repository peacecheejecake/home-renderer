import { createBrowserTabCoordinator, createIndexedDbPendingStore } from '@home-renderer/collab/browser'
import { createMemoryPlatform, createWebPlatform } from '@home-renderer/platform/web'
import { createHttpMemoStore, type MemoSocket } from '@home-renderer/server/memo-client'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { createWebSocketTransport, type WebSocketTransportOptions } from '@home-renderer/collab'
import { appLoginRedirect, appServerOrigin, appShell } from './target.ts'
import { AgentLinkSwitch } from './state/agent.ts'
import { Desk } from './state/desk.ts'
import { localMemoStore } from './state/local-memos.ts'
import { Account, serverRegion } from './state/server/account.ts'
import { ServerApi } from './state/server/api.ts'
import { AppSession } from './state/server/app-session.ts'
import { liveTransport, liveUrl } from './state/server/open-server.ts'
import { AgentLink } from './ui/Agent.tsx'
import { Backup, Guard } from './ui/Guard.tsx'
import { Links } from './ui/links.ts'
import './app.css'

// 탭마다 하나만 만들어야 저장 순서가 지켜진다.
const platform = createWebPlatform()
const desk = new Desk(platform)
desk.watchLeaving()
// 웹뷰 앱에는 이 컴퓨터의 에이전트 연결(ws://127.0.0.1:5310)이 없다. 콘텐츠 정책에서도 뺀다(vite.config.ts).
const agent = appShell ? null : new AgentLinkSwitch(desk)
agent?.watch()
// 서버(M3-13). 웹은 앱과 같은 출처라 쿠키로 로그인한다. 서버에 닿지 않아도 이 기기의 집은 그대로 쓴다.
// 웹뷰 앱(M5-13)은 다른 출처의 서버를 부르고, 쿠키 대신 앱 세션 토큰(platform.secrets)을 머리글과 WebSocket 하위 프로토콜로 붙인다.
const appSession = appShell && appServerOrigin && appLoginRedirect
  ? new AppSession(platform.secrets, { serverOrigin: appServerOrigin, redirect: appLoginRedirect })
  : null
const serverUrl = appSession ? new URL(appSession.target.serverOrigin) : null
const api = appSession ? new ServerApi({ baseUrl: appSession.target.serverOrigin, fetch: appSession.fetch }) : new ServerApi()
const account = new Account(api, platform.auth, appSession)
const server = {
  api, account, region: serverRegion(),
  // 이 기기의 메모(집 id로 묶임)를 서버 집의 메모로 옮긴다. 서버 메모 저장소는 집마다 하나다(M3-12).
  memos: {
    local: localMemoStore(),
    server: (spaceId: string) => createHttpMemoStore({
      spaceId, retryFor: 5_000,
      ...(appSession && { baseUrl: appSession.target.serverOrigin, fetch: appSession.fetch, connect: (url: string) => appSession.socket(url) as unknown as MemoSocket }),
    }),
  },
  // 서버 집의 보내지 못한 변경(IndexedDB)과 탭 사이 조율(M3-14). 탭마다 하나를 모든 서버 집이 나눠 쓴다.
  live: {
    store: createIndexedDbPendingStore(), tabs: createBrowserTabCoordinator(),
    ...(appSession && serverUrl && {
      transport: (spaceId: string, branchId: string) => {
        const url = liveUrl(serverUrl, spaceId, branchId)
        return liveTransport(url, createWebSocketTransport(url, { createSocket: (u) => appSession.socket(u) as unknown as ReturnType<NonNullable<WebSocketTransportOptions['createSocket']>> }))
      },
    }),
  },
}
if (appSession?.isCallback(location.href)) {
  // 앱을 로그인 응답 주소로 다시 연 경우(시스템 브라우저에 있는 동안 앱이 끝났거나, 브라우저로 앱 빌드를 시험할 때).
  // 한 번 쓰는 코드를 주소 칸과 기록에 남기지 않게 먼저 지운 뒤 로그인을 끝내고, 로그인 전의 앱 안 경로로 돌아간다.
  const callback = location.href
  history.replaceState(null, '', location.pathname)
  void account.finishLogin(callback).then((returnTo) => {
    const hash = returnTo === null ? '' : new URL(returnTo, 'app://return.invalid/').hash
    if (hash && hash !== location.hash) location.hash = hash
  }, () => {})
} else {
  void account.refresh()
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Backup value={desk}>
      <AgentLink value={agent}>
        <Links value={platform.links}>
          <Guard what="앱"><App desk={desk} server={server} createMemory={createMemoryPlatform} /></Guard>
        </Links>
      </AgentLink>
    </Backup>
  </StrictMode>,
)
