import { addEntity, applyChanges, invertChanges, parseScene, removeEntity, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { resolveInScene } from '../demo/resolve.ts'
import {
  authorOptions, createMemoryMemoStore, exportMemos, filterMemos, MemoError, navigationOf, placeUpdates,
  readMemoBackup, roomOptions, safeHref, splitLinks, viewMemo, type Memo, type MemoResolver, type MemoTarget,
} from '../src/index.ts'

const scene: Scene = applyChanges(homeScene, addEntity(homeScene, 'placements', {
  id: 'sofa', levelId: 'level-1', name: '소파', rotation: 0, position: { x: 1300, y: 2400, elevation: 0 },
  size: { width: 2000, depth: 900, height: 800 }, item: { type: 'void' },
}))
const resolver = (s: Scene): MemoResolver => (homeId, target) => (homeId === 'h1' ? resolveInScene(s, target) : undefined)

let n = 0
function memo(target: MemoTarget, override: Partial<Memo> = {}): Memo {
  const found = resolveInScene(scene, target)
  return {
    id: `m${++n}`, homeId: 'h1', target, place: found.status === 'found' ? found.place : null, text: '메모', done: false,
    author: null, origin: null, createdAt: n, updatedAt: n, ...override,
  }
}
const names = (rooms: { name: string }[] | undefined) => rooms?.map((r) => r.name)

describe('대상이 속한 방(데모의 위치 찾기)', () => {
  it('배치와 좌표는 들어 있는 방, 방 밖이면 없음', () => {
    expect(names(viewMemo(memo({ kind: 'placement', id: 'sofa' }), resolver(scene)).place?.rooms)).toEqual(['거실'])
    expect(names(viewMemo(memo({ kind: 'point', levelId: 'level-1', point: { x: 1700, y: 4700 } }), resolver(scene)).place?.rooms))
      .toEqual(['침실'])
    expect(viewMemo(memo({ kind: 'point', levelId: 'level-1', point: { x: -900, y: -900 } }), resolver(scene)).place?.rooms).toEqual([])
  })

  it('벽은 경계를 이루는 방 모두에 속한다. 두 방 사이의 벽은 두 방에, 긴 벽은 닿은 방마다', () => {
    const rooms = (id: string) => names(viewMemo(memo({ kind: 'wall', id }), resolver(scene)).place?.rooms)
    expect(rooms('wall-bath-utility')).toEqual(['다용도실', '욕실'])
    expect(rooms('wall-left')).toEqual(['거실', '침실'])
    expect(rooms('wall-middle')).toEqual(['거실', '욕실', '주방/식당', '침실'])
    expect(rooms('wall-room3-right')).toEqual(['방 3'])
    expect(viewMemo(memo({ kind: 'wall', id: 'wall-left' }), resolver(scene)).place?.point).toEqual({ x: 0, y: 3150 })
  })

  it('방 메모는 그 방이고, 집 전체 메모는 방이 없다', () => {
    expect(names(viewMemo(memo({ kind: 'room', id: 'room-bath' }), resolver(scene)).place?.rooms)).toEqual(['욕실'])
    expect(viewMemo(memo({ kind: 'home' }), resolver(scene)).place).toBeNull()
  })
})

describe('대상 없음과 다시 연결', () => {
  it('대상이 지워지면 지우지 않고 마지막 위치로 "대상 없음", 되살리면 다시 연결된다', () => {
    const sofa = memo({ kind: 'placement', id: 'sofa' })
    const removal = removeEntity(scene, 'placements', 'sofa')
    const without = applyChanges(scene, removal)
    const gone = viewMemo(sofa, resolver(without))
    expect(gone).toMatchObject({ missing: true, place: sofa.place })
    expect(navigationOf(gone)).toMatchObject({ homeId: 'h1', at: { levelId: 'level-1', point: { x: 1300, y: 2400 } }, missing: true })
    const back = applyChanges(without, invertChanges(scene, removal))
    expect(viewMemo(sofa, resolver(back))).toMatchObject({ missing: false, place: { label: '소파' } })
  })

  it('열지 않은 집의 메모는 저장해 둔 위치를 쓰고 "대상 없음"으로 보지 않는다', () => {
    const other = memo({ kind: 'room', id: 'room-living' }, { homeId: 'h2' })
    expect(viewMemo(other, resolver(scene))).toMatchObject({ missing: false, place: other.place })
  })

  it('없는 층의 좌표 메모는 대상 없음이고, 위치를 적어 두지 않았어도 그 좌표로 간다', () => {
    const point = memo({ kind: 'point', levelId: 'level-9', point: { x: 5, y: 6 } })
    const view = viewMemo(point, resolver(scene))
    expect(view.missing).toBe(true)
    expect(navigationOf(view).at).toEqual({ levelId: 'level-9', point: { x: 5, y: 6 } })
  })

  it('placeUpdates는 대상이 있고 위치가 바뀐 메모만 고른다', () => {
    const sofa = memo({ kind: 'placement', id: 'sofa' })
    const room = memo({ kind: 'room', id: 'room-living' })
    const moved = applyChanges(scene, [{ type: 'patch', kind: 'placements', id: 'sofa', set: { position: { x: 1700, y: 4700, elevation: 0 } }, unset: [] }])
    const updates = placeUpdates([sofa, room, memo({ kind: 'home' })], resolver(moved))
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({ id: sofa.id, place: { point: { x: 1700, y: 4700 }, rooms: [{ name: '침실' }] } })
    const gone = applyChanges(scene, removeEntity(scene, 'placements', 'sofa'))
    expect(placeUpdates([sofa], resolver(gone))).toEqual([])
  })
})

describe('거르기', () => {
  const views = () => {
    const list = [
      memo({ kind: 'placement', id: 'sofa' }, { author: { id: 'u1', name: '지원' } }),
      memo({ kind: 'room', id: 'room-bath' }, { done: true }),
      memo({ kind: 'wall', id: 'wall-bedroom-bath' }),
      memo({ kind: 'point', levelId: 'level-1', point: { x: -900, y: -900 } }),
      memo({ kind: 'home' }, { author: { id: 'u2', name: '가람' } }),
      memo({ kind: 'room', id: 'room-bath' }, { homeId: 'h2' }),
    ]
    return list.map((m) => viewMemo(m, resolver(scene)))
  }
  const ids = (list: { memo: Memo }[]) => list.map((v) => v.memo.target.kind)

  it('방으로 거르면 그 집의 그 방에 속한 메모만, 벽은 닿은 방마다 나온다', () => {
    const all = views()
    expect(ids(filterMemos(all, { room: { homeId: 'h1', id: 'room-bath' } }))).toEqual(['room', 'wall'])
    expect(ids(filterMemos(all, { room: { homeId: 'h1', id: 'room-bedroom' } }))).toEqual(['wall'])
    expect(ids(filterMemos(all, { room: { homeId: 'h1', id: 'room-living' } }))).toEqual(['placement'])
    expect(ids(filterMemos(all, { room: { homeId: 'h2', id: 'room-bath' } }))).toEqual(['room'])
    expect(ids(filterMemos(all, { room: 'none' }))).toEqual(['point', 'home'])
  })

  it('대상 종류, 작성자, 완료 여부, 집으로 거르고 조건을 함께 쓴다', () => {
    const all = views()
    expect(ids(filterMemos(all, { category: 'void' }))).toEqual(['placement'])
    expect(ids(filterMemos(all, { category: 'furniture' }))).toEqual([])
    expect(ids(filterMemos(all, { category: 'home' }))).toEqual(['home'])
    expect(ids(filterMemos(all, { authorId: 'u2' }))).toEqual(['home'])
    expect(filterMemos(all, { authorId: 'none' })).toHaveLength(4)
    expect(ids(filterMemos(all, { done: true }))).toEqual(['room'])
    expect(filterMemos(all, { done: false, homeId: 'h1' })).toHaveLength(4)
    expect(filterMemos(all, { homeId: 'h2', category: 'room', done: false })).toHaveLength(1)
  })

  it('특정 대상의 메모만 거른다. 같은 id라도 다른 집이면 빠진다', () => {
    const all = views()
    expect(ids(filterMemos(all, { target: { homeId: 'h1', target: { kind: 'room', id: 'room-bath' } } }))).toEqual(['room'])
    expect(filterMemos(all, { target: { homeId: 'h2', target: { kind: 'room', id: 'room-bath' } } })[0]?.memo.homeId).toBe('h2')
    expect(ids(filterMemos(all, { target: { homeId: 'h1', target: { kind: 'point', levelId: 'level-1', point: { x: -900, y: -900 } } } })))
      .toEqual(['point'])
    expect(filterMemos(all, { target: { homeId: 'h1', target: { kind: 'point', levelId: 'level-1', point: { x: -900, y: -901 } } } }))
      .toEqual([])
    expect(filterMemos(all, { target: { homeId: 'h1', target: { kind: 'wall', id: 'room-bath' } } })).toEqual([])
  })

  it('선택지는 집별 방과 작성자를 한 번씩 준다', () => {
    const all = views()
    const rooms = roomOptions(all)
    expect(rooms.filter((r) => r.id === 'room-bath').map((r) => r.homeId)).toEqual(['h1', 'h2'])
    expect(new Set(rooms.map((r) => `${r.homeId}/${r.id}`)).size).toBe(rooms.length)
    expect(authorOptions(all.map((v) => v.memo))).toEqual([
      { id: 'u2', name: '가람' }, { id: 'u1', name: '지원' }, { id: 'none', name: '작성자 없음' },
    ])
  })
})

describe('본문 표시', () => {
  it('http와 https 주소만 연결로 만들고 끝의 문장 부호는 뺀다', () => {
    expect(splitLinks('참고 https://example.com/a?b=1. 그리고 http://x.kr)')).toEqual([
      { type: 'text', text: '참고 ' },
      { type: 'link', text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' },
      { type: 'text', text: '. 그리고 ' },
      { type: 'link', text: 'http://x.kr', href: 'http://x.kr/' },
      { type: 'text', text: ')' },
    ])
  })

  it('짝이 맞는 괄호는 주소에 남긴다', () => {
    expect(splitLinks('https://ko.wikipedia.org/wiki/Foo_(bar)')).toEqual([
      { type: 'link', text: 'https://ko.wikipedia.org/wiki/Foo_(bar)', href: 'https://ko.wikipedia.org/wiki/Foo_(bar)' },
    ])
    expect(splitLinks('(https://a.kr/x_(y)).')[1]).toMatchObject({ type: 'link', text: 'https://a.kr/x_(y)' })
  })

  it('위험한 주소는 글로 남는다', () => {
    for (const text of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>alert(1)</script>',
      'vbscript:x', '<a href="javascript:alert(1)">x</a>', '<img src=x onerror=alert(1)>']) {
      const pieces = splitLinks(text)
      expect(pieces.every((p) => p.type === 'text')).toBe(true)
      expect(pieces.map((p) => p.text).join('')).toBe(text)
    }
    expect(safeHref('https://bank.com@evil.example')).toBeNull()
    expect(safeHref('javascript:alert(1)')).toBeNull()
    expect(safeHref('https://example.com/')).toBe('https://example.com/')
  })

  it('나눈 조각을 이으면 원래 글이다', () => {
    const chars = ['a', ' ', 'h', 't', 'p', 's', ':', '/', '.', ')', '가', '\n', 'x', '<', '"']
    for (let i = 0; i < 500; i++) {
      const text = Array.from({ length: 40 }, () => chars[Math.floor(Math.random() * chars.length)]).join('')
        .replace(/(.{5})/, '$1https://ex.co/')
      expect(splitLinks(text).map((p) => p.text).join('')).toBe(text)
    }
  })
})

describe('백업', () => {
  it('내보낸 메모를 다른 집 id로 읽고, 필요하면 id를 새로 만든다', () => {
    const memos = [memo({ kind: 'room', id: 'room-bath' }, { author: { id: 'u', name: '지원' }, done: true }), memo({ kind: 'home' })]
    const data = JSON.parse(JSON.stringify(exportMemos('h1', memos))) as unknown
    const same = readMemoBackup(data, { homeId: 'new' })
    expect(same).toEqual(memos.map((m) => ({ ...m, homeId: 'new' })))
    const renewed = readMemoBackup(data, { homeId: 'new', newIds: true })
    expect(renewed.map((m) => m.id)).not.toEqual(memos.map((m) => m.id))
    expect(renewed.map(({ id: _, ...rest }) => rest)).toEqual(same.map(({ id: _, ...rest }) => rest))
  })

  it('메모가 없던 이전 백업은 빈 목록이다', () => {
    expect(readMemoBackup(undefined, { homeId: 'h' })).toEqual([])
  })

  it('잘못되었거나 더 새로운 백업은 하나도 읽지 않는다', () => {
    const good = exportMemos('h1', [memo({ kind: 'home' })])
    const code = (data: unknown) => {
      try {
        readMemoBackup(data, { homeId: 'h' })
      } catch (e) {
        return (e as MemoError).code
      }
      return 'ok'
    }
    expect(code(null)).toBe('INVALID')
    expect(code({ format: 1 })).toBe('INVALID')
    expect(code({ ...good, format: 2 })).toBe('NEWER')
    expect(code({ format: 1, memos: [...good.memos, { ...good.memos[0], id: 'x', text: '' }] })).toBe('INVALID')
    expect(code({ format: 1, memos: [good.memos[0], good.memos[0]] })).toBe('INVALID')
    expect(code({ format: 1, memos: [{ ...good.memos[0], extra: 1 }] })).toBe('INVALID')
    expect(() => exportMemos('h2', good.memos)).toThrow(MemoError)
    // 다시 읽을 수 없는 백업은 만들지 않는다.
    const many = Array.from({ length: 5001 }, (_, i) => ({ ...good.memos[0]!, id: `m${i}` }))
    expect(() => exportMemos('h1', many)).toThrow(MemoError)
    expect(readMemoBackup(exportMemos('h1', many.slice(0, 5000)), { homeId: 'h' })).toHaveLength(5000)
  })

  it('가져온 메모를 저장소에 그대로 넣는다', async () => {
    const store = createMemoryMemoStore()
    const memos = readMemoBackup(exportMemos('h1', [memo({ kind: 'home' }, { createdAt: 7, updatedAt: 9 })]), { homeId: 'h3' })
    await store.restore(memos)
    expect(await store.list({ homeId: 'h3' })).toEqual(memos)
  })
})

describe('메모와 장면의 분리', () => {
  it('메모를 쓰고 고치고 지워도 장면 형식에는 메모 자리가 없고 장면은 그대로다', async () => {
    const before = JSON.stringify(scene)
    const store = createMemoryMemoStore()
    const created = await store.create({ id: 'x', homeId: 'h1', target: { kind: 'placement', id: 'sofa' }, place: null, text: '비밀 메모' })
    await store.update(created.id, { text: '고친 메모' })
    await store.setDone(created.id, true)
    await store.remove(created.id)
    expect(JSON.stringify(scene)).toBe(before)
    expect(() => parseScene({ ...scene, memos: {} })).toThrow()
  })
})
