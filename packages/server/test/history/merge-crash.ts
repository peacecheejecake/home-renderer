/**
 * 병합 도중 강제 종료 시험(M5-6 기준 3)이 따로 띄우는 프로세스.
 * 사용: node test/history/merge-crash.ts <DB 경로> <prepare | merge>
 * - prepare: 사용자·공간을 만들고 main 커밋, 브랜치 커밋, main의 커밋하지 않은 편집을 둔다. 한 줄 JSON을 출력하고 끝난다.
 * - merge: 병합 커밋을 쓰는 순간(같은 트랜잭션 안, 확정은 이미 쓴 뒤) 스스로 SIGKILL로 죽는다.
 */
import { HistoryService, historyFirstScene } from '../../src/history/service.ts'
import { createHistoryStores } from '../../src/history/store.ts'
import { RoomManager } from '../../src/rooms/manager.ts'
import { createSqliteStore } from '../../src/sqlite-store.ts'
import { putWall, smallScene } from '../rooms/helpers.ts'

const [dbPath, step] = process.argv.slice(2)
if (!dbPath || (step !== 'prepare' && step !== 'merge')) throw new Error('사용: merge-crash.ts <DB> <prepare|merge>')
const store = createSqliteStore(dbPath)
const stores = createHistoryStores(store.db)
const rooms = new RoomManager({ db: store.db, firstScene: historyFirstScene(stores, smallScene) })
const history = new HistoryService({ db: store.db, rooms, stores, noticeMs: 0 })

if (step === 'prepare') {
  const now = Date.now()
  const user = await store.upsertUser({ provider: 'fake', subject: `crash-${now}`, email: null, name: '집주인' }, now)
  const spaceId = (await store.createSpace({ name: '강제 종료', ownerId: user.id, now })).id
  const author = { userId: user.id, name: '집주인' }
  const submit = async (branchId: string, x: number, id: string) => {
    const room = (await rooms.open(spaceId, branchId))!
    const result = await room.serverSubmit({ userId: user.id, clientId: 'test', actor: { type: 'user' }, label: '벽', build: () => [putWall(id, x)] })
    if (!result.ok) throw new Error('편집 실패')
  }
  const base = await history.commit(spaceId, 'main', { message: '처음', requestId: 'crash-req-1', author })
  if (base.status !== 'created') throw new Error('커밋 실패')
  const branch = await history.createBranch(spaceId, { name: '안', from: base.commit.id, requestId: 'crash-req-2' }, author)
  await submit(branch.id, 5000, 'b1')
  const branchHead = await history.commit(spaceId, branch.id, { message: '브랜치', requestId: 'crash-req-3', author })
  if (branchHead.status !== 'created') throw new Error('커밋 실패')
  await submit('main', 8000, 'm1')
  await rooms.close()
  store.db.close()
  process.stdout.write(`${JSON.stringify({ spaceId, userId: user.id, branchId: branch.id, base: base.commit.id, sourceHead: branchHead.commit.id })}\n`)
} else {
  const input = JSON.parse(process.env.MERGE_CRASH ?? '{}') as { spaceId: string; userId: string; branchId: string; base: string; sourceHead: string }
  // 병합 커밋 행을 넣는 순간 프로세스를 죽인다. 그때 확정(room_log, 작업본)은 같은 트랜잭션 안에서 이미 썼다.
  store.db.function('crash_now', () => {
    process.kill(process.pid, 'SIGKILL')
    return 0
  })
  store.db.exec("CREATE TEMP TRIGGER crash_on_merge BEFORE INSERT ON history_commits WHEN NEW.kind = 'merge' BEGIN SELECT crash_now(); END")
  await history.merge(input.spaceId, 'main', {
    source: { branchId: input.branchId }, sourceHead: input.sourceHead, expectedHead: input.base, choices: [],
    requestId: 'crash-req-4', author: { userId: input.userId, name: '집주인' },
  })
  process.stdout.write('살아남음\n')
  process.exit(3)
}
