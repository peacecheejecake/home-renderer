import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MAX_PHOTO, readPhoto } from '../../server/files.ts'
import { MAX_MESSAGE } from '../../src/link/protocol.ts'

describe('사진 파일 읽기', () => {
  let dir: string
  beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'hr-photo-')) })
  afterAll(async () => { await rm(dir, { recursive: true, force: true }) })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')

  it('이미지 파일은 형식을 내용으로 알아보고 읽는다', async () => {
    const path = join(dir, 'photo.txt')
    await writeFile(path, png)
    expect(await readPhoto(path)).toMatchObject({ ok: true, file: { type: 'image/png', bytes: png.length } })
  })

  it('이미지가 아닌 파일, 폴더, 너무 큰 파일, 상대 경로, 없는 파일은 받지 않는다', async () => {
    const text = join(dir, 'secret.png')
    await writeFile(text, 'API_KEY=abc')
    const folder = join(dir, 'folder')
    await mkdir(folder)
    const big = join(dir, 'big.png')
    await writeFile(big, Buffer.concat([png, Buffer.alloc(2048)]))
    const results = [await readPhoto(text), await readPhoto(folder), await readPhoto(big, 1024), await readPhoto('photo.png'), await readPhoto(join(dir, 'none.png'))]
    expect(results.map((r) => r.ok)).toEqual([false, false, false, false, false])
    // 거절 이유에 파일 내용을 넣지 않는다.
    expect(JSON.stringify(results)).not.toContain('API_KEY')
    // base64로 4/3배가 되어도 앱과의 메시지 하나에 든다.
    expect(Math.ceil(MAX_PHOTO / 3) * 4 + 64 * 1024).toBeLessThan(MAX_MESSAGE)
  })

  it('FIFO나 장치로 가는 경로도 막히지 않고 거절한다', async () => {
    const fifo = join(dir, 'pipe.png')
    execFileSync('mkfifo', [fifo])
    const device = join(dir, 'zero.png')
    await symlink('/dev/zero', device)
    const results = await Promise.race([
      Promise.all([readPhoto(fifo), readPhoto(device)]),
      new Promise<'stuck'>((resolve) => setTimeout(() => resolve('stuck'), 3000)),
    ])
    expect(results).not.toBe('stuck')
    expect((results as { ok: boolean }[]).map((r) => r.ok)).toEqual([false, false])
  })
})
