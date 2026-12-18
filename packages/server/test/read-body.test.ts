import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { readBody } from '../src/http/io.ts'
import { HttpError } from '../src/http/router.ts'

let server: Server | null = null
afterEach(() => new Promise<void>((resolve) => {
  server?.closeAllConnections()
  server ? server.close(() => resolve()) : resolve()
  server = null
}))

/** readBody의 결과(받은 길이나 오류 상태)를 돌려주는 서버에 본문을 나눠 보낸다. */
async function send(timing: { idleMs: number; totalMs: number }, pieces: { delayMs: number; text: string }[], declared: number | null, limit = 1000) {
  server = createServer((req, res) => {
    readBody(req, limit, timing).then(
      (body) => res.end(`ok:${body.length}`),
      (error: unknown) => res.end(error instanceof HttpError ? `error:${error.status}` : 'error'),
    )
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return await new Promise<string>((resolve, reject) => {
    const req = request({ port, host: '127.0.0.1', method: 'POST', headers: declared === null ? {} : { 'content-length': String(declared) } }, (res) => {
      let text = ''
      res.on('data', (c) => { text += c })
      res.on('end', () => resolve(text))
    })
    req.on('error', reject)
    void (async () => {
      for (const piece of pieces) {
        await new Promise((r) => setTimeout(r, piece.delayMs))
        if (req.destroyed) return
        req.write(piece.text)
      }
    })()
  })
}

describe('readBody의 시간 제한(M3-18 보안)', () => {
  it('제때 다 오면 받는다', async () => {
    expect(await send({ idleMs: 200, totalMs: 1000 }, [{ delayMs: 0, text: 'ab' }, { delayMs: 50, text: 'cd' }], 4)).toBe('ok:4')
  })

  it('쉬는 시간 동안 자료가 없으면 408', async () => {
    expect(await send({ idleMs: 100, totalMs: 5000 }, [{ delayMs: 0, text: 'ab' }], 10)).toBe('error:408')
  })

  it('조금씩 계속 보내도 전체 기한을 넘으면 408', async () => {
    const pieces = Array.from({ length: 40 }, () => ({ delayMs: 50, text: 'a' }))
    expect(await send({ idleMs: 200, totalMs: 500 }, pieces, 100)).toBe('error:408')
  })

  it('길이를 밝히지 않고(chunked) 한도를 넘게 보내면 413', async () => {
    expect(await send({ idleMs: 200, totalMs: 1000 }, [{ delayMs: 0, text: 'x'.repeat(8) }, { delayMs: 20, text: 'x'.repeat(8) }], null, 10)).toBe('error:413')
  })
})
