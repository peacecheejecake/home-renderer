import { isLibraryError, LIBRARY_FORMAT, type LibraryStore } from '@home-renderer/furniture'
import { libraryStoreContract, sampleItem } from '@home-renderer/furniture/testing'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase } from '../src/db/sqlite.ts'
import { createHttpLibraryStore, LibraryRequestError } from '../src/library/client.ts'
import { createSqliteLibraryStore, SERVER_LIBRARY_LIMITS } from '../src/library/store.ts'
import { createSqliteStore } from '../src/sqlite-store.ts'
import { APP_ORIGIN, Browser, startServer, type Harness } from './helpers.ts'

let dir: string
let h: Harness
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hr-library-'))
  h = await startServer()
})
afterAll(async () => {
  await h.close()
  rmSync(dir, { recursive: true, force: true })
})

// 서버 저장소를 직접: 다시 열기는 같은 DB 파일의 새 연결이다(다른 서버 프로세스와 같다).
let files = 0
const owners = new WeakMap<LibraryStore, { path: string; userId: string }>()
libraryStoreContract('서버 SQLite', {
  async create() {
    const path = join(dir, `lib-${++files}.sqlite`)
    const store = createSqliteStore(path)
    const user = await store.upsertUser({ provider: 'fake', subject: `s${files}`, email: null, name: null }, 1)
    const library = createSqliteLibraryStore(store.db, user.id)
    owners.set(library, { path, userId: user.id })
    return library
  },
  reopen(previous) {
    const { path, userId } = owners.get(previous)!
    const library = createSqliteLibraryStore(openDatabase(path), userId)
    owners.set(library, { path, userId })
    return library
  },
})

/** 쿠키와 Origin을 붙이는 fetch. 브라우저의 같은 출처 요청과 같다. */
const fetchAs = (browser: Browser): typeof fetch => (input, init = {}) => fetch(`${h.base}${String(input)}`, {
  ...init,
  headers: { ...(init.headers as Record<string, string> | undefined), cookie: browser.cookieHeader, origin: APP_ORIGIN },
})

// 앱 쪽 HTTP 구현: 다시 열기는 같은 사람이 다른 기기에서 로그인한 것이다.
let people = 0
const users = new WeakMap<LibraryStore, string>()
libraryStoreContract('서버 HTTP(createHttpLibraryStore)', {
  async create() {
    const name = `lib-user-${++people}`
    const browser = new Browser(h)
    await browser.login(name)
    const store = createHttpLibraryStore({ fetch: fetchAs(browser) })
    users.set(store, name)
    return store
  },
  async reopen(previous) {
    const name = users.get(previous)!
    const browser = new Browser(h)
    await browser.login(name)
    const store = createHttpLibraryStore({ fetch: fetchAs(browser) })
    users.set(store, name)
    return store
  },
})

describe('서버 라이브러리', () => {
  it('사람마다 따로다. 남의 가구는 보이지도, 고치거나 지워지지도 않는다', async () => {
    const a = new Browser(h)
    const b = new Browser(h)
    await a.login('lib-a')
    await b.login('lib-b')
    const mine = createHttpLibraryStore({ fetch: fetchAs(a) })
    const theirs = createHttpLibraryStore({ fetch: fetchAs(b) })
    const info = await mine.save(sampleItem('same-id'), null)
    expect(await theirs.list()).toEqual([])
    expect(await theirs.load('same-id')).toBeUndefined()
    await theirs.delete('same-id')
    expect(isLibraryError(await theirs.save(sampleItem('same-id'), info.revision).catch((e: unknown) => e), 'CONFLICT')).toBe(true)
    // 같은 id를 각자 가질 수 있다.
    await theirs.save(sampleItem('same-id'), null)
    expect((await mine.load('same-id'))?.revision).toBe(info.revision)
  })

  it('손상된 문서와 더 새로운 형식을 브라우저 구현처럼 구분한다', async () => {
    const browser = new Browser(h)
    await browser.login('lib-damaged')
    const userId = (await browser.me())!.id
    const insert = h.store.db.prepare('INSERT INTO library_items (user_id, item_id, revision, updated_at, body) VALUES (?, ?, ?, 0, ?)')
    const item = sampleItem()
    insert.run(userId, 'broken', 'r1', JSON.stringify({ format: LIBRARY_FORMAT, item: { ...item, id: 'broken', name: '' } }))
    insert.run(userId, 'other-id', 'r2', JSON.stringify({ format: LIBRARY_FORMAT, item }))
    insert.run(userId, 'not-json', 'r3', '{')
    insert.run(userId, 'newer', 'r4', JSON.stringify({ format: LIBRARY_FORMAT + 1, item: { whatever: true } }))
    const codeOf = (store: LibraryStore, id: string) =>
      store.load(id).then(() => 'OK', (e: unknown) => (isLibraryError(e) ? e.code : 'OTHER'))
    for (const store of [createHttpLibraryStore({ fetch: fetchAs(browser) }), createSqliteLibraryStore(h.store.db, userId)]) {
      expect(await codeOf(store, 'broken')).toBe('DAMAGED')
      expect(await codeOf(store, 'other-id')).toBe('DAMAGED')
      expect(await codeOf(store, 'not-json')).toBe('DAMAGED')
      expect(await codeOf(store, 'newer')).toBe('NEWER_FORMAT')
    }
  })

  it('로그인하지 않았거나 서버 오류면 LibraryError가 아닌 오류로 알린다', async () => {
    const store = createHttpLibraryStore({ fetch: fetchAs(new Browser(h)) })
    const error = await store.list().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(LibraryRequestError)
    expect((error as LibraryRequestError).status).toBe(401)
    expect(isLibraryError(error)).toBe(false)
  })

  it('형식에 맞지 않는 본문과 크기 한도를 거절한다', async () => {
    const browser = new Browser(h)
    await browser.login('lib-limits')
    const post = (json: unknown) => browser.request('POST', '/api/library/item', { json })
    expect((await post({ item: sampleItem(), base: null, extra: 1 })).status).toBe(400)
    expect((await post({ item: sampleItem(), base: 5 })).status).toBe(400)
    expect((await post([1])).status).toBe(400)
    const invalid = await post({ item: { ...sampleItem(), name: '' }, base: null })
    expect([invalid.status, invalid.data.error]).toEqual([400, 'INVALID'])
    expect((await post({ item: sampleItem(), base: null })).status).toBe(200)
    expect((await browser.request('POST', '/api/library/item', {
      body: JSON.stringify({ item: sampleItem('big'), base: null, pad: 'x'.repeat(SERVER_LIBRARY_LIMITS.documentBytes + 5000) }),
      contentType: 'application/json',
    })).status).toBe(413)
    expect((await browser.get(`/api/library/item?id=${'x'.repeat(201)}`)).status).toBe(400)
    expect((await browser.get('/api/library/item')).status).toBe(400)
  })

  it('한 사람의 가구 수 한도를 넘으면 INVALID다', async () => {
    const store = createSqliteStore(':memory:')
    try {
      const user = await store.upsertUser({ provider: 'fake', subject: 'many', email: null, name: null }, 1)
      const insert = store.db.prepare('INSERT INTO library_items (user_id, item_id, revision, updated_at, body) VALUES (?, ?, ?, 0, ?)')
      for (let i = 0; i < SERVER_LIBRARY_LIMITS.items; i++) insert.run(user.id, `i${i}`, 'r', '{}')
      const library = createSqliteLibraryStore(store.db, user.id)
      const error = await library.save(sampleItem('one-more'), null).catch((e: unknown) => e)
      expect(isLibraryError(error, 'INVALID')).toBe(true)
      // 있는 가구를 고치는 것은 된다.
      store.db.prepare('DELETE FROM library_items WHERE item_id = ?').run('i0')
      const info = await library.save(sampleItem('one-more'), null)
      expect((await library.save(sampleItem('one-more'), info.revision)).id).toBe('one-more')
    } finally {
      await store.close()
    }
  })
})
