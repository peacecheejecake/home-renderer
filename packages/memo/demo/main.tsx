import {
  addEntity, applyChanges, invertChanges, removeEntity, type Change, type Scene,
} from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { StrictMode, useCallback, useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  createBrowserMemoStore, createMemoryMemoStore, MemoBoard, MemoComposer, MemoError, placeUpdates,
  type MemoFilter, type MemoNavigation, type MemoResolver, type MemoStore, type MemoTarget,
} from '../src/index.ts'
import { resolveInScene } from './resolve.ts'

const query = new URLSearchParams(location.search)
const HOME = 'home-a'
/** 장면을 열지 않은 집. 저장해 둔 위치로만 보인다. */
const OTHER = 'home-b'
const homes = { [HOME]: '우리 집', [OTHER]: '부모님 댁' }

function startScene(): Scene {
  let scene = homeScene
  const add = (changes: Change[]) => { scene = applyChanges(scene, changes) }
  add(addEntity(scene, 'placements', {
    id: 'sofa', levelId: 'level-1', name: '소파', rotation: 0, position: { x: 1300, y: 2400, elevation: 0 },
    size: { width: 2000, depth: 900, height: 800 }, item: { type: 'void' },
  }))
  add(addEntity(scene, 'placements', {
    id: 'desk', levelId: 'level-1', name: '책상 자리', rotation: 0, position: { x: 6275, y: 4000, elevation: 0 },
    size: { width: 1200, depth: 600, height: 740 }, item: { type: 'void' },
  }))
  return scene
}

/**
 * 저장 실패를 흉내 낸다. 읽기와 알림은 그대로 둔다.
 * 'fail'은 저장하지 않고 실패하고, 'lost'는 저장한 뒤 응답만 잃은 것처럼 실패한다.
 * slow()가 true이면 목록 읽기가 늦게 끝난다. 저장은 끝났는데 목록이 아직 따라오지 않은 때를 만든다.
 */
function failing(store: MemoStore, mode: () => 'fail' | 'lost' | null, slow: () => boolean): MemoStore {
  const guard = <A extends unknown[], R>(f: (...args: A) => Promise<R>) => async (...args: A) => {
    const now = mode()
    if (now === 'fail') throw new MemoError('STORAGE', '흉내 낸 실패')
    const value = await f(...args)
    if (now === 'lost') throw new MemoError('STORAGE', '흉내 낸 응답 잃음')
    return value
  }
  return {
    ...store,
    list: async (query) => {
      if (slow()) await new Promise((done) => setTimeout(done, 800))
      return store.list(query)
    },
    create: guard(store.create), update: guard(store.update), setDone: guard(store.setDone), remove: guard(store.remove),
  }
}

let failMode: 'fail' | 'lost' | null = null
let slowList = false

function Demo() {
  const base = useMemo(() => (query.has('memory') ? createMemoryMemoStore() : createBrowserMemoStore(query.get('db') ?? undefined)), [])
  const store = useMemo(() => failing(base, () => failMode, () => slowList), [base])
  const [scene, setScene] = useState(startScene)
  const [undo, setUndo] = useState<Change[][]>([])
  const [targetKey, setTargetKey] = useState('placement:sofa')
  const [x, setX] = useState(2000)
  const [y, setY] = useState(5000)
  const [fail, setFail] = useState(false)
  const [lost, setLost] = useState(false)
  const [slow, setSlow] = useState(false)
  const [navigation, setNavigation] = useState<MemoNavigation | null>(null)
  const [filter, setFilter] = useState<MemoFilter>({})
  const [scope, setScope] = useState('')
  failMode = fail ? 'fail' : lost ? 'lost' : null
  slowList = slow

  const resolve = useCallback<MemoResolver>(
    (homeId, target) => (homeId === HOME ? resolveInScene(scene, target) : undefined), [scene])

  const target: MemoTarget = useMemo(() => {
    const [kind, id = ''] = targetKey.split(':')
    if (kind === 'home') return { kind: 'home' }
    if (kind === 'point') return { kind: 'point', levelId: 'level-1', point: { x, y } }
    return { kind: kind as 'placement' | 'room' | 'wall', id }
  }, [targetKey, x, y])
  const resolution = resolveInScene(scene, target)
  // 고른 대상이 장면에서 없어지면 집 전체로 돌린다.
  useEffect(() => { if (resolution.status === 'missing') setTargetKey('home') }, [resolution.status])
  const place = resolution.status === 'found' ? resolution.place : null

  // 장면이 바뀌면 대상의 위치를 다시 적어 둔다. 대상이 없어진 뒤에도 마지막 위치로 갈 수 있게 한다.
  useEffect(() => {
    let alive = true
    void base.list({ homeId: HOME }).then(async (memos) => {
      for (const { id, place } of placeUpdates(memos, resolve)) if (alive) await base.setPlace(id, place).catch(() => {})
    })
    return () => { alive = false }
  }, [base, resolve])

  const edit = (changes: Change[]) => {
    setUndo((old) => [...old, invertChanges(scene, changes)])
    setScene(applyChanges(scene, changes))
  }

  useEffect(() => {
    Object.assign(window, { demo: { scene, store: base } })
  }, [scene, base])

  return (
    <main>
      <section className="panel" aria-label="장면">
        <h2>장면 (우리 집)</h2>
        <div className="row">
          <button type="button" disabled={!scene.placements.sofa} onClick={() => edit(removeEntity(scene, 'placements', 'sofa'))}>소파 지우기</button>
          <button type="button" disabled={!scene.walls['wall-middle']} onClick={() => edit(removeEntity(scene, 'walls', 'wall-middle'))}>가운데 벽 지우기</button>
          <button type="button" disabled={!undo.length} onClick={() => {
            setScene(applyChanges(scene, undo.at(-1)!))
            setUndo(undo.slice(0, -1))
          }}>장면 되돌리기</button>
          <output data-testid="scene-size">{JSON.stringify(scene).length}</output>
        </div>
        <h2>메모 쓰기</h2>
        <div className="row">
          <label>대상
            <select aria-label="메모 대상 고르기" value={targetKey} onChange={(e) => setTargetKey(e.target.value)}>
              <option value="home">집 전체</option>
              {Object.values(scene.placements).map((p) => <option key={p.id} value={`placement:${p.id}`}>배치: {p.name}</option>)}
              {Object.values(scene.rooms).map((r) => <option key={r.id} value={`room:${r.id}`}>방: {r.name}</option>)}
              {Object.values(scene.walls).map((w) => <option key={w.id} value={`wall:${w.id}`}>벽: {w.id}</option>)}
              <option value="point">좌표</option>
            </select>
          </label>
          {targetKey === 'point' && (
            <>
              <label>x <input type="number" step="1" value={x} onChange={(e) => setX(Math.round(Number(e.target.value)))} /></label>
              <label>y <input type="number" step="1" value={y} onChange={(e) => setY(Math.round(Number(e.target.value)))} /></label>
            </>
          )}
          <label><input type="checkbox" checked={fail} onChange={(e) => setFail(e.target.checked)} />저장 실패 흉내</label>
          <label><input type="checkbox" checked={lost} onChange={(e) => setLost(e.target.checked)} />응답 잃음 흉내</label>
          <label><input type="checkbox" checked={slow} onChange={(e) => setSlow(e.target.checked)} />목록 읽기 느리게</label>
        </div>
        <MemoComposer store={store} homeId={HOME} target={target} place={place} />
        <button type="button" onClick={() => void base.create({
          id: `other-${Date.now()}`, homeId: OTHER, target: { kind: 'room', id: 'room-x' },
          place: { levelId: 'l', point: { x: 0, y: 0 }, rooms: [{ id: 'room-x', name: '안방' }], label: '안방' },
          text: '부모님 댁 안방 커튼 재기', author: { id: 'u2', name: '엄마' },
        })}>다른 집 메모 추가</button>
        <h2>이동 알림</h2>
        <output data-testid="navigation">
          {navigation ? `${navigation.homeId} ${navigation.at ? `${navigation.at.levelId} ${navigation.at.point.x},${navigation.at.point.y}` : '위치 없음'}${navigation.missing ? ' 대상 없음' : ''}` : '없음'}
        </output>
      </section>
      <section className="panel">
        <h2>모든 메모</h2>
        <div className="row">
          <label>목록 범위
            <select value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="">모든 집</option>
              {Object.entries(homes).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => setFilter({ ...filter, target: { homeId: HOME, target: { kind: 'placement', id: 'sofa' } } })}>
            소파의 메모만 보기</button>
        </div>
        <MemoBoard store={store} homes={homes} {...(scope && { homeId: scope })} resolve={resolve} onNavigate={setNavigation} filter={filter} onFilterChange={setFilter} />
      </section>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><Demo /></StrictMode>)
