import { describeMemoStore } from '@home-renderer/memo/testing'
import { createServerMemoStore } from '../../src/memos/store.ts'
import { MemoHub } from '../../src/memos/hub.ts'
import { createSqliteStore } from '../../src/sqlite-store.ts'
import { Browser, startServer } from '../helpers.ts'
import { addSpace, httpStore } from './helpers.ts'

const HOMES = ['h1', 'h2', 'home']

// 서버 저장소를 직접: 같은 DB와 알림 통로를 쓰는 두 연결. 다른 사람은 쓰기 권한자다.
describeMemoStore('서버 SQLite', async (now) => {
  const store = createSqliteStore(':memory:')
  const me = await store.upsertUser({ provider: 'fake', subject: 'me', email: null, name: '나' }, 0)
  const other = await store.upsertUser({ provider: 'fake', subject: 'other', email: null, name: '남' }, 0)
  for (const id of HOMES) await addSpace(store, id, { [me.id]: 'owner', [other.id]: 'writer' })
  const hub = new MemoHub()
  const open = (userId: string) => createServerMemoStore({
    db: store.db, accounts: store, hub, now, principal: { kind: 'user', userId, sessionId: '' },
  })
  return { a: open(me.id), b: open(me.id), other: open(other.id), author: { id: me.id, name: '나' }, close: () => store.close() }
}, { recordsAuthor: true })

// 앱 쪽 HTTP 구현: 집 하나에 묶인다. 같은 사람이 두 기기에서 로그인한 두 연결과 다른 사람의 연결
describeMemoStore('서버 HTTP(createHttpMemoStore)', async (now) => {
  const h = await startServer({ memoNow: now })
  const first = new Browser(h)
  const second = new Browser(h)
  const someone = new Browser(h)
  await first.login('me')
  await second.login('me')
  await someone.login('other')
  const meId = (await first.me())!.id
  const otherId = (await someone.me())!.id
  for (const id of HOMES) await addSpace(h.store, id, { [meId]: 'owner', [otherId]: 'writer' })
  return {
    a: httpStore(h, first, 'home'), b: httpStore(h, second, 'home'), other: httpStore(h, someone, 'home'),
    author: { id: meId, name: 'me' },
    close: () => h.close(),
  }
}, { recordsAuthor: true, singleHome: 'home' })
