import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { MemoryConnection } from '../../src/index.ts'
import { cleanUp, connect, pairedApp, start, type Json } from './helpers.ts'

afterEach(cleanUp)

let dir: string
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hr-photo-link-'))
  await writeFile(join(dir, 'sofa.png'), png)
  await writeFile(join(dir, 'notes.png'), 'password=1234')
})
afterAll(async () => { await rm(dir, { recursive: true, force: true }) })

async function setUp(write: boolean) {
  const program = await start()
  const connection = new MemoryConnection()
  connection.addFurniture({ id: 'sofa', name: '소파' })
  const app = await pairedApp(program, { connection, write })
  const agent = await connect(program.store)
  const photo = (path: string, id = crypto.randomUUID()) => agent.call('add_furniture_photo', { request_id: id, furniture_id: 'sofa', path })
  return { program, connection, app, agent, photo }
}

describe('경로로 준 가구 사진', () => {
  it('쓰기를 허용하지 않은 앱이면 파일을 읽지 않고 거절한다', async () => {
    const { app, photo } = await setUp(false)
    const reply = await photo(join(dir, 'sofa.png'))
    expect(reply).toMatchObject({ isError: true, code: 'READ_ONLY' })
    expect(app.calls.filter((c) => c.tool === 'add_furniture_photo')).toEqual([])
  })

  it('쓰기를 허용하면 이미지를 읽어 앱으로만 보내고, 답에는 내용을 넣지 않는다', async () => {
    const { app, photo, connection } = await setUp(false)
    app.link.setWrite(true)
    // 바뀐 설정이 연결 프로그램에 닿을 때까지 기다린다.
    let reply: Json
    for (let tries = 0; tries < 100; tries++) {
      reply = await photo(join(dir, 'sofa.png'))
      if (reply.code !== 'READ_ONLY') break
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(reply.isError).toBe(false)
    const sent = app.calls.find((c) => c.tool === 'add_furniture_photo')!
    expect(sent.files).toEqual([{ data: png.toString('base64'), type: 'image/png', bytes: png.length }])
    expect(JSON.stringify(reply)).not.toContain(png.toString('base64').slice(0, 24))
    expect(connection.library.get('sofa')!.photos).toHaveLength(1)
  })

  it('이미지가 아닌 파일과 폴더는 앱에 보내지 않고, 이유에 파일 내용을 넣지 않는다', async () => {
    const { app, photo } = await setUp(true)
    const text = await photo(join(dir, 'notes.png'))
    const folder = await photo(dir)
    expect(text).toMatchObject({ isError: true, code: 'PHOTO_INVALID' })
    expect(folder).toMatchObject({ isError: true, code: 'PHOTO_INVALID' })
    expect(JSON.stringify(text)).not.toContain('password')
    expect(app.calls.filter((c) => c.tool === 'add_furniture_photo')).toEqual([])
  })
})

describe('이미지 도구', () => {
  it('공식 SDK의 클라이언트가 이미지 내용을 받는다', async () => {
    const program = await start()
    const connection = new MemoryConnection()
    await pairedApp(program, { connection })
    const agent = await connect(program.store)
    const { home } = await agent.call('create_home', { request_id: crypto.randomUUID(), name: '집' })
    await agent.call('edit_home', { request_id: crypto.randomUUID(), home_id: home.id, label: '방', edits: [{ action: 'add_room', name: '거실', width: 4000, depth: 3000 }] })
    const result = await agent.client.callTool({ name: 'get_image', arguments: { home_id: home.id, view: 'plan' } }) as Json
    expect(result.isError).toBeFalsy()
    expect(result.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' })
  })
})
