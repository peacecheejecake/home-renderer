import { PROTOCOL_VERSION, type Confirm, type ServerMessage } from '@home-renderer/collab'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { createRoomStores } from '../../src/rooms/store.ts'
import { createSqliteStore } from '../../src/sqlite-store.ts'

const script = join(import.meta.dirname, 'live-server.ts')
let dir: string | null = null
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = null
})

interface Started { port: number; spaceId: string; origin: string; cookies: string[] }

describe('기준 1: 저장한 뒤에 확정을 알린다', () => {
  it('확정을 받은 직후 서버를 강제 종료해도 받은 확정은 모두 DB에 남는다', async () => {
    dir = mkdtempSync(join(tmpdir(), 'hr-room-'))
    const dbPath = join(dir, 'db.sqlite')
    const child = spawn(process.execPath, [script, dbPath, '0', '1'], { stdio: ['ignore', 'pipe', 'inherit'] })
    const exited = new Promise((resolve) => child.once('exit', resolve))
    const line = await new Promise<string>((resolve, reject) => {
      createInterface({ input: child.stdout! }).once('line', resolve)
      child.once('exit', () => reject(new Error('서버가 시작하지 못했다')))
    })
    const started = JSON.parse(line) as Started
    const socket = new WebSocket(`ws://127.0.0.1:${started.port}/api/spaces/${started.spaceId}/branches/main/live`, {
      headers: { origin: started.origin, cookie: started.cookies[0]! },
    })
    const received: Confirm[] = []
    let levelId = ''
    const killed = new Promise<void>((resolve) => {
      socket.on('message', (data) => {
        const message = JSON.parse(String(data)) as ServerMessage
        if (message.type === 'welcome') {
          levelId = Object.keys(message.snapshot!.scene.levels)[0]!
          // 묶음 50개를 한꺼번에 보내고, 열 번째 확정을 받는 순간 서버를 죽인다. 뒤의 묶음은 처리 중이다.
          for (let opNo = 1; opNo <= 50; opNo++) {
            socket.send(JSON.stringify({
              type: 'submit', clientId: 'tab-kill', opNo, baseSeq: 0, epoch: 1,
              batch: {
                id: `b${opNo}`, label: '벽', actor: { type: 'user' }, kind: 'edit',
                changes: [{ type: 'put', kind: 'walls', entity: { id: `w${opNo}`, levelId, start: { x: 0, y: opNo * 200 }, end: { x: 1000, y: opNo * 200 }, thickness: 100 } }],
              },
            }))
          }
        }
        if (message.type === 'confirm') {
          received.push(message)
          if (received.length === 10) {
            child.kill('SIGKILL')
            resolve()
          }
        }
      })
    })
    socket.once('open', () => socket.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, clientId: 'tab-kill', lastSeq: 0, epoch: 0 })))
    await killed
    await exited
    socket.terminate()

    const store = createSqliteStore(dbPath)
    try {
      const rooms = createRoomStores(store.db).forSpace(started.spaceId)
      const state = (await rooms.load('main'))!
      const maxSeq = Math.max(...received.map((c) => c.seq))
      expect(state.seq).toBeGreaterThanOrEqual(maxSeq)
      for (const confirm of received) {
        const id = (confirm.changes[0] as { entity: { id: string } }).entity.id
        expect(state.scene.walls[id], id).toBeDefined()
      }
      expect(state.lastOpNo['tab-kill']).toBe(state.seq)
      // 저장된 기록도 끊김 없이 이어진다.
      const log = (await rooms.since('main', 1, 0))!
      expect(log.map((e) => e.confirm.seq)).toEqual(Array.from({ length: state.seq }, (_, i) => i + 1))
    } finally {
      await store.close()
    }
  }, 20_000)
})
