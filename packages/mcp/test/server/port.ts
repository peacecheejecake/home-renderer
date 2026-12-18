import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'

/**
 * 여러 작업 폴더에서 시험을 동시에 돌려도 부딪치지 않게, 운영체제가 고른 빈 포트를 받아 둔다.
 * 시험은 프로그램을 같은 포트에 다시 켜 보므로 포트 0으로 띄울 때마다 새로 받지 않고 이 값을 쓴다.
 */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
  })
}
