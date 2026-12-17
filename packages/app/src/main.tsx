import { createMemoryPlatform, createWebPlatform } from '@home-renderer/platform/web'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { AgentLinkSwitch } from './state/agent.ts'
import { Desk } from './state/desk.ts'
import { AgentLink } from './ui/Agent.tsx'
import { Backup, Guard } from './ui/Guard.tsx'
import './app.css'

// 탭마다 하나만 만들어야 저장 순서가 지켜진다.
const desk = new Desk(createWebPlatform())
desk.watchLeaving()
const agent = new AgentLinkSwitch(desk)
agent.watch()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Backup value={desk}>
      <AgentLink value={agent}>
        <Guard what="앱"><App desk={desk} createMemory={createMemoryPlatform} /></Guard>
      </AgentLink>
    </Backup>
  </StrictMode>,
)
