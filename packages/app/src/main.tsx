import { createBrowserTabCoordinator, createIndexedDbPendingStore } from '@home-renderer/collab/browser'
import { createMemoryPlatform, createWebPlatform } from '@home-renderer/platform/web'
import { createHttpMemoStore } from '@home-renderer/server/memo-client'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { AgentLinkSwitch } from './state/agent.ts'
import { Desk } from './state/desk.ts'
import { localMemoStore } from './state/local-memos.ts'
import { Account, serverRegion } from './state/server/account.ts'
import { ServerApi } from './state/server/api.ts'
import { AgentLink } from './ui/Agent.tsx'
import { Backup, Guard } from './ui/Guard.tsx'
import './app.css'

// 탭마다 하나만 만들어야 저장 순서가 지켜진다.
const desk = new Desk(createWebPlatform())
desk.watchLeaving()
const agent = new AgentLinkSwitch(desk)
agent.watch()
// 서버(M3-13). 앱과 같은 출처다. 서버에 닿지 않아도 이 기기의 집은 그대로 쓴다.
const api = new ServerApi()
const server = {
  api, account: new Account(api), region: serverRegion(),
  // 이 기기의 메모(집 id로 묶임)를 서버 집의 메모로 옮긴다. 서버 메모 저장소는 집마다 하나다(M3-12).
  memos: { local: localMemoStore(), server: (spaceId: string) => createHttpMemoStore({ spaceId, retryFor: 5_000 }) },
  // 서버 집의 보내지 못한 변경(IndexedDB)과 탭 사이 조율(M3-14). 탭마다 하나를 모든 서버 집이 나눠 쓴다.
  live: { store: createIndexedDbPendingStore(), tabs: createBrowserTabCoordinator() },
}
void server.account.refresh()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Backup value={desk}>
      <AgentLink value={agent}>
        <Guard what="앱"><App desk={desk} server={server} createMemory={createMemoryPlatform} /></Guard>
      </AgentLink>
    </Backup>
  </StrictMode>,
)
