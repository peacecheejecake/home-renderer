import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** openssl로 이 기기 주소(127.0.0.1)의 자체 서명 인증서를 만들 수 있는지. 없으면 https 가짜 감시 시험을 건너뛴다. */
export const HAS_OPENSSL = spawnSync('openssl', ['version'], { stdio: 'ignore' }).status === 0

export interface FakeMonitor {
  /** 감시 주소의 앞부분(`https://127.0.0.1:<포트>`). 바깥으로 나가지 않는다. */
  origin: string
  /** 운영 명령이 이 인증서를 믿게 할 파일(NODE_EXTRA_CA_CERTS) */
  caFile: string
  requests: { method: string; path: string; body: string }[]
  /** 다음 응답. 기본 200 'OK' */
  respond: { status: number; body: string; delayMs: number }
  close(): Promise<void>
}

/**
 * Healthchecks를 흉내 내는 이 기기 안의 https 서버. 시험이 바깥 서비스를 부르지 않게 한다.
 * 열쇠와 인증서는 시험마다 임시 폴더에 만들고 닫을 때 지운다(저장소에 두지 않는다).
 */
export async function startFakeMonitor(): Promise<FakeMonitor> {
  const dir = mkdtempSync(join(tmpdir(), 'hr-monitor-'))
  const keyFile = join(dir, 'key.pem')
  const caFile = join(dir, 'cert.pem')
  const made = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', caFile, '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
  ], { stdio: 'ignore' })
  if (made.status !== 0) throw new Error('openssl로 시험 인증서를 만들지 못했다')
  const state = { requests: [] as FakeMonitor['requests'], respond: { status: 200, body: 'OK', delayMs: 0 } }
  const server: Server = createServer({ key: readFileSync(keyFile), cert: readFileSync(caFile) }, (req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      state.requests.push({ method: req.method ?? '', path: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') })
      const { status, body, delayMs } = state.respond
      setTimeout(() => {
        res.writeHead(status, { 'content-type': 'text/plain' })
        res.end(body)
      }, delayMs)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('주소를 알 수 없다')
  return {
    caFile,
    origin: `https://127.0.0.1:${address.port}`,
    get requests() { return state.requests },
    get respond() { return state.respond },
    set respond(value) { state.respond = value },
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
