import 'fake-indexeddb/auto'
import { createMemoryMemoStore } from '@home-renderer/memo/core'
import { createWebPlatform } from '@home-renderer/platform/web'
import { createId, type Change, type Scene } from '@home-renderer/scene-core'
import { MemoryConnection, runTool, type MemoTarget } from '@home-renderer/mcp'
import { describe, expect, it } from 'vitest'
import { normalize, scriptedRun, toolContract, type ToolHarness } from '../../mcp/test/contract.ts'
import { AppConnection } from '../src/agent/connection.ts'
import { Desk, openHome } from '../src/state/desk.ts'
import { documentName, parseHome, toDocument } from '../src/state/homes.ts'
import { localMemoStore } from '../src/state/local-memos.ts'
import { LocalHomeSession } from '../src/state/session.ts'

let number = 0

// 서버와 메모리 연결에 돌리는 같은 도구 시험을 실제 앱 연결(이 기기의 집과 메모)로 돌린다(M3-16 기준 1).
async function appHarness() {
  const platform = createWebPlatform(`app-agent-contract-${number++}`)
  const desk = new Desk(platform)
  const memos = createMemoryMemoStore()
  const connect = (write: boolean) => new AppConnection({
    documents: platform.documents, tab: desk.tab,
    open: () => {
      const session = desk.get()?.session
      return session instanceof LocalHomeSession ? session : null
    },
    activity: { busy: () => false, using: () => [] }, canWrite: () => write, onDone: () => {},
    library: desk.workspace.get().library, assets: platform.assets,
    // 이 시험은 브라우저가 아니라 그리지 못한다. 그림을 만들었다는 것만 본다.
    render: async () => ({ data: 'AA==', mimeType: 'image/png', width: 1, height: 1 }),
    memos,
  }, 400)
  const load = async (id: string) => parseHome((await platform.documents.load(documentName(id)))!.data)
  return {
    connection: connect(true),
    readOnly: connect(false),
    async addHome(name: string, scene: Scene) {
      const id = createId()
      await platform.documents.save(documentName(id), toDocument({ title: name, scene }), null)
      return id
    },
    scene: async (id: string) => (await load(id)).scene,
    // 사람은 앱에서 집을 열어 고친다. 그래야 에이전트의 마지막 묶음 기록도 앱이 하듯 바뀐다.
    async editAsUser(id: string, make: (scene: Scene) => Change[]) {
      const opened = (await openHome(platform, id, desk.tab))!
      desk.show(opened)
      const scene = opened.session.getSnapshot().scene
      opened.session.edit(make(scene), '사용자')
      await opened.session.flush()
      desk.show(null)
    },
    async addMemo(homeId: string, memo: { id: string; text: string; target: MemoTarget }) {
      await memos.create({ ...memo, homeId, place: null })
    },
  } satisfies ToolHarness
}

toolContract('앱 연결', appHarness)

describe('대본: 앱과 메모리 연결의 결과가 같다', () => {
  it('같은 순서로 부르면 같은 형식의 결과가 나온다', async () => {
    const memory = normalize(await scriptedRun(new MemoryConnection()))
    const app = normalize(await scriptedRun((await appHarness()).connection))
    expect(app).toEqual(memory)
  })
})

describe('이 기기의 메모', () => {
  it('메모 화면과 에이전트가 같은 저장소를 써서 에이전트가 쓴 메모가 화면에 바로 알려진다', async () => {
    const platform = createWebPlatform(`app-agent-memos-${number++}`)
    const desk = new Desk(platform)
    const home = await new AppConnection({
      documents: platform.documents, tab: desk.tab, open: () => null,
      activity: { busy: () => false, using: () => [] }, canWrite: () => true, onDone: () => {},
      library: desk.workspace.get().library, assets: platform.assets,
      render: async () => ({ data: 'AA==', mimeType: 'image/png', width: 1, height: 1 }),
      memos: localMemoStore(),
    }, 400)
    const made = await runTool(home, { tool: 'create_home', agent: '시험', input: { request_id: crypto.randomUUID(), name: '집' } })
    const id = (made.body as unknown as { home: { id: string } }).home.id
    // 화면(main.tsx의 memos.local)이 듣는 저장소
    const screen = localMemoStore()
    const heard: string[][] = []
    const stop = screen.subscribe((ids) => heard.push(ids))
    try {
      const reply = await runTool(home, { tool: 'create_memo', agent: '시험', input: { request_id: crypto.randomUUID(), home_id: id, text: '창문 치수 재기' } })
      expect(reply.body).toMatchObject({ memo: { text: '창문 치수 재기' } })
      expect(heard.flat()).toContain((reply.body as unknown as { memo: { id: string } }).memo.id)
      expect((await screen.list({ homeId: id })).map((m) => m.text)).toEqual(['창문 치수 재기'])
    } finally {
      stop()
    }
  })
})
