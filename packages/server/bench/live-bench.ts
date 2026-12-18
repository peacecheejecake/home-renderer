/**
 * M3-7 기준 9 측정: 5명이 같은 브랜치를 동시에 편집할 때 확정이 다른 사람에게 전달되기까지의 시간.
 * 사용: node bench/live-bench.ts [초당 편집 수=5] [초=20] [포트=5333]
 *
 * 서버(test/rooms/live-server.ts)는 따로 띄운 프로세스이고 DB는 임시 폴더의 SQLite 파일(WAL)이다.
 * 확정 전 저장(장면의 바뀐 요소, 변경 기록, lastOpNo)이 시간에 들어간다. 클라이언트 5개는 이 프로세스에서 실제 WebSocket으로 붙는다.
 * 같은 컴퓨터라 네트워크 지연은 들어가지 않는다.
 */
import { PROTOCOL_VERSION, type ServerMessage } from '@home-renderer/collab'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import type { WireChange } from '@home-renderer/scene-core'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { WebSocket } from 'ws'

const [rateArg = '5', secondsArg = '20', portArg = '5333'] = process.argv.slice(2)
const rate = Number(rateArg)
const seconds = Number(secondsArg)
const USERS = 5

const dir = mkdtempSync(join(tmpdir(), 'hr-bench-'))
const scenePath = join(dir, 'scene.json')
writeFileSync(scenePath, JSON.stringify(homeScene))
const script = join(import.meta.dirname, '../test/rooms/live-server.ts')
const child = spawn(process.execPath, [script, join(dir, 'db.sqlite'), portArg, String(USERS), scenePath], { stdio: ['ignore', 'pipe', 'inherit'] })
const started = JSON.parse(await new Promise<string>((resolve) => createInterface({ input: child.stdout! }).once('line', resolve))) as {
  port: number; spaceId: string; origin: string; cookies: string[]
}

const walls = Object.keys(homeScene.walls)
const rooms = Object.keys(homeScene.rooms)
const fixtures = Object.values(homeScene.fixtures)
const pick = <T>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)]!

function randomEdit(): WireChange {
  const r = Math.random()
  if (r < 0.4) {
    const f = pick(fixtures)
    return { type: 'patch', kind: 'fixtures', id: f.id, set: { position: { ...f.position, x: f.position.x + Math.round(Math.random() * 200 - 100) } }, unset: [] }
  }
  if (r < 0.7) return { type: 'patch', kind: 'rooms', id: pick(rooms), set: { name: `방 ${Math.floor(Math.random() * 1000)}` }, unset: [] }
  return { type: 'patch', kind: 'walls', id: pick(walls), set: { thickness: 100 + Math.floor(Math.random() * 100) }, unset: [] }
}

const sentAt = new Map<string, { at: number; by: number }>()
const own: number[] = []
const delivered: number[] = []
let rejects = 0

interface Tab { socket: WebSocket; clientId: string; opNo: number; seq: number }
const tabs: Tab[] = await Promise.all(started.cookies.map((cookie, i) => new Promise<Tab>((resolve, reject) => {
  const socket = new WebSocket(`ws://127.0.0.1:${started.port}/api/spaces/${started.spaceId}/branches/main/live`, {
    headers: { origin: started.origin, cookie },
  })
  const tab: Tab = { socket, clientId: `bench-${i}`, opNo: 0, seq: 0 }
  socket.on('message', (data) => {
    const now = performance.now()
    const message = JSON.parse(String(data)) as ServerMessage
    if (message.type === 'welcome') { tab.seq = message.seq; resolve(tab) }
    if (message.type === 'confirm') {
      tab.seq = message.seq
      const sent = sentAt.get(message.batchId)
      if (sent) (sent.by === i ? own : delivered).push(now - sent.at)
    }
    if (message.type === 'reject') rejects += 1
  })
  socket.once('open', () => socket.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, clientId: tab.clientId, lastSeq: 0, epoch: 0 })))
  socket.once('error', reject)
})))

const end = performance.now() + seconds * 1000
await Promise.all(tabs.map(async (tab, i) => {
  while (performance.now() < end) {
    // 사람마다 고르게 퍼지게, 평균 간격을 중심으로 흔든다.
    await new Promise((resolve) => setTimeout(resolve, (1000 / rate) * (0.5 + Math.random())))
    tab.opNo += 1
    const batchId = `${tab.clientId}-${tab.opNo}`
    sentAt.set(batchId, { at: performance.now(), by: i })
    tab.socket.send(JSON.stringify({
      type: 'submit', clientId: tab.clientId, opNo: tab.opNo, baseSeq: tab.seq, epoch: 1,
      batch: { id: batchId, label: '편집', actor: { type: 'user' }, kind: 'edit', changes: [randomEdit()] },
    }))
  }
}))
await new Promise((resolve) => setTimeout(resolve, 1000))

const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!.toFixed(1)
  return { count: values.length, p50: at(0.5), p95: at(0.95), max: sorted.at(-1)!.toFixed(1) }
}
const within = delivered.filter((ms) => ms <= 300).length / delivered.length
console.log(JSON.stringify({
  environment: { node: process.version, platform: `${process.platform} ${process.arch}`, cpu: cpus()[0]?.model, cores: cpus().length, memoryGB: Math.round(totalmem() / 2 ** 30) },
  users: USERS, editsPerSecondEach: rate, seconds,
  ownConfirmMs: stats(own), deliveredToOthersMs: stats(delivered), deliveredWithin300ms: `${(within * 100).toFixed(2)}%`, rejects,
}, null, 2))

for (const tab of tabs) tab.socket.close()
child.kill('SIGTERM')
await new Promise((resolve) => child.once('exit', resolve))
rmSync(dir, { recursive: true, force: true })
