import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin, type ViteDevServer } from 'vite'
import { WebSocketServer, type WebSocket } from 'ws'

/**
 * 브라우저 시험용 데모 서버. /collab에 시험용 방(FakeRoom)을 WebSocket으로 열고, /__room/<동작>으로 시험이 방을 조작한다.
 * 실제 서버 방(M3-7)이 아니다. 127.0.0.1에서만 띄운다.
 */
function fakeRoomServer(): Plugin {
  return {
    name: 'collab-fake-room',
    configureServer(server: ViteDevServer) {
      const wss = new WebSocketServer({ noServer: true })
      const sockets = new Set<WebSocket>()
      let blocked = false
      type FakeRoom = import('../src/testing/fake-room.ts').FakeRoom
      let room: FakeRoom | undefined
      const load = async () => {
        const [{ FakeRoom }, { homeScene }] = await Promise.all([
          server.ssrLoadModule(fileURLToPath(new URL('../src/testing/fake-room.ts', import.meta.url))),
          server.ssrLoadModule('@home-renderer/scene-core/fixtures/home'),
        ]) as [typeof import('../src/testing/fake-room.ts'), typeof import('@home-renderer/scene-core/fixtures/home')]
        return { FakeRoom, homeScene }
      }
      const fresh = async () => {
        const { FakeRoom, homeScene } = await load()
        room = new FakeRoom(homeScene, { names: { min: '민', ji: '지' } })
        return room
      }
      const dropAll = () => { for (const ws of sockets) ws.terminate(); sockets.clear() }

      server.httpServer?.on('upgrade', (request, socket, head) => {
        if (!request.url?.startsWith('/collab')) return
        if (blocked) { socket.destroy(); return }
        wss.handleUpgrade(request, socket, head, async (ws) => {
          const target = room ?? await fresh()
          sockets.add(ws)
          // 로그인 대신 주소의 user로 사용자를 정한다(접속 상태 시험용). 실제 서버는 세션에서 정한다.
          const userId = new URL(request.url ?? '/', 'http://localhost').searchParams.get('user') ?? undefined
          const link = target.connect((message) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message)) }, userId ? { userId } : {})
          ws.on('message', (data) => { try { link.receive(JSON.parse(String(data))) } catch { /* 형식이 틀린 메시지는 버린다 */ } })
          ws.on('close', () => { sockets.delete(ws); link.close() })
        })
      })

      server.middlewares.use('/__room', async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const action = url.pathname.slice(1)
        const r = room ?? await fresh()
        const { homeScene } = await load()
        switch (action) {
          case 'fresh': dropAll(); blocked = false; await fresh(); break
          case 'block': blocked = true; dropAll(); break
          case 'unblock': blocked = false; break
          case 'restart': r.restart(); dropAll(); break
          case 'reset': r.reset(homeScene, url.searchParams.get('branch') ?? undefined); break
          case 'revoke': r.revoke(); break
          case 'protocol': r.setProtocol(Number(url.searchParams.get('v'))); break
          case 'state': break
          default: response.statusCode = 404; response.end(); return
        }
        const current = room!
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify({
          seq: current.seq, epoch: current.epoch, name: current.scene.rooms['room-living']?.name,
          confirmed: Object.fromEntries(current.confirmedBatches), connections: current.connectionCount,
          presence: current.presence.map((p) => p.clientId),
        }))
      })
    },
  }
}

export default defineConfig({
  plugins: [fakeRoomServer()],
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5312), strictPort: true },
  cacheDir: `../node_modules/.vite-${process.env.PORT ?? 5312}`,
})
