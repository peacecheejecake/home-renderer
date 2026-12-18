import { describe, expect, it } from 'vitest'
import type { Memo, NewMemo } from './model.ts'
import { MemoError, type MemoErrorCode, type MemoStore } from './store.ts'

/**
 * `MemoStore` 구현이 모두 통과해야 하는 시험. 브라우저 저장소와 서버 메모(M3-12)가 같은 시험을 쓴다.
 *
 * open은 비어 있는 저장소에 연결 둘을 연다. 두 탭이나 두 사람처럼 같은 자료를 보는 서로 다른 연결이어야 한다.
 * 연결을 하나만 만들 수 있는 구현은 같은 것을 두 번 줘도 되지만 그만큼 확인이 약해진다.
 * now는 저장소가 쓸 시각이다. 시험이 시각을 앞으로 돌린다.
 */
export interface MemoStoreFixture {
  a: MemoStore
  b: MemoStore
  close?: () => Promise<void> | void
}

export function describeMemoStore(name: string, open: (now: () => number) => Promise<MemoStoreFixture>): void {
  describe(`${name}: 메모 저장소 공통 시험`, () => {
    const setup = async () => {
      let time = 1_000
      const fixture = await open(() => time)
      return { ...fixture, tick: (ms = 10) => { time += ms }, time: () => time }
    }
    const run = (title: string, body: (ctx: Awaited<ReturnType<typeof setup>>) => Promise<void>) =>
      it(title, async () => {
        const ctx = await setup()
        try {
          await body(ctx)
        } finally {
          await ctx.close?.()
        }
      })

    run('만든 메모를 읽고, 집별로 만든 순서대로 나열한다', async ({ a, b, tick }) => {
      const first = await a.create(memo('m1', { homeId: 'h1', text: '첫 메모' }))
      tick()
      await a.create(memo('m2', { homeId: 'h2' }))
      tick()
      await a.create(memo('m3', { homeId: 'h1', target: { kind: 'wall', id: 'w1' } }))
      expect(first).toMatchObject({ id: 'm1', homeId: 'h1', text: '첫 메모', done: false, createdAt: 1_000, updatedAt: 1_000 })
      expect(await b.get('m1')).toEqual(first)
      expect(await b.get('없음')).toBeUndefined()
      expect((await b.list()).map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])
      expect((await b.list({ homeId: 'h1' })).map((m) => m.id)).toEqual(['m1', 'm3'])
      expect(await b.list({ homeId: '없는 집' })).toEqual([])
    })

    run('모든 대상 종류를 저장한다', async ({ a }) => {
      const targets: NewMemo['target'][] = [
        { kind: 'home' }, { kind: 'placement', id: 'p' }, { kind: 'room', id: 'r' }, { kind: 'wall', id: 'w' },
        { kind: 'point', levelId: 'l', point: { x: -5, y: 7 } },
      ]
      for (const [i, target] of targets.entries()) {
        const saved = await a.create(memo(`t${i}`, { target, place: target.kind === 'home' ? null : place() }))
        expect(saved.target).toEqual(target)
      }
      expect(await a.list()).toHaveLength(targets.length)
    })

    run('작성자와 작성 당시 브랜치·커밋이 없어도 되고, 있으면 남긴다', async ({ a }) => {
      expect(await a.create(memo('m1'))).toMatchObject({ author: null, origin: null })
      const saved = await a.create(memo('m2', { author: { id: 'u1', name: '지원' }, origin: { branchId: 'main', commitId: 'c1' } }))
      expect(saved).toMatchObject({ author: { id: 'u1', name: '지원' }, origin: { branchId: 'main', commitId: 'c1' } })
    })

    run('잘못된 메모는 저장하지 않는다', async ({ a }) => {
      await expectCode(a.create(memo('m1', { text: '   ' })), 'INVALID')
      await expectCode(a.create(memo('m2', { text: 'x'.repeat(4001) })), 'INVALID')
      await expectCode(a.create(memo('', {})), 'INVALID')
      await expectCode(a.create(memo('m3', { target: { kind: 'wall' } as unknown as NewMemo['target'] })), 'INVALID')
      await expectCode(a.create(memo('m4', { target: { kind: 'point', levelId: 'l', point: { x: 0.5, y: 0 } } })), 'INVALID')
      expect(await a.list()).toEqual([])
    })

    run('같은 작성 요청을 다시 보내도 한 번만 저장한다', async ({ a, b, tick }) => {
      const first = await a.create(memo('m1'))
      tick()
      expect(await b.create(memo('m1'))).toEqual(first)
      // 다시 보낸 요청이 그사이 고친 뒤에 도착해도 고친 글을 되돌리지 않는다.
      await a.update('m1', { text: '고친 글' })
      expect((await b.create(memo('m1'))).text).toBe('고친 글')
      expect(await a.list()).toHaveLength(1)
    })

    run('다시 보내는 사이 작성자 이름이나 작성 당시 커밋이 바뀌어도 같은 요청이다', async ({ a, b }) => {
      const author = { id: 'u1', name: '지원' }
      const first = await a.create(memo('m1', { author, origin: { branchId: 'main', commitId: 'c1' } }))
      expect(await b.create(memo('m1', { author, origin: { branchId: 'main', commitId: 'c2' } }))).toEqual(first)
      expect(await b.create(memo('m1', { author: { id: 'u1', name: '민지원' }, origin: { branchId: 'other', commitId: null } })))
        .toEqual(first)
      expect(await a.list()).toHaveLength(1)
    })

    run('같은 id로 다른 집이나 다른 작성자의 메모는 거절한다', async ({ a }) => {
      await a.create(memo('m1', { homeId: 'h1' }))
      await expectCode(a.create(memo('m1', { homeId: 'h2' })), 'DUPLICATE')
      await expectCode(a.create(memo('m1', { homeId: 'h1', author: { id: 'u', name: '남' } })), 'DUPLICATE')
      expect((await a.get('m1'))?.homeId).toBe('h1')
    })

    run('글과 대상을 고친다. 대상을 바꾸고 위치를 주지 않으면 위치를 비운다', async ({ a, tick }) => {
      await a.create(memo('m1', { place: place() }))
      tick()
      const edited = await a.update('m1', { text: '새 글' })
      expect(edited).toMatchObject({ text: '새 글', createdAt: 1_000, updatedAt: 1_010, place: place() })
      tick()
      const moved = await a.update('m1', { target: { kind: 'room', id: 'r2' } })
      expect(moved).toMatchObject({ target: { kind: 'room', id: 'r2' }, place: null, updatedAt: 1_020 })
      const placed = await a.update('m1', { target: { kind: 'wall', id: 'w' }, place: place('벽') })
      expect(placed.place?.label).toBe('벽')
      await expectCode(a.update('m1', { text: '' }), 'INVALID')
      expect((await a.get('m1'))?.text).toBe('새 글')
    })

    run('바뀐 것이 없는 고치기는 시각을 바꾸지 않는다', async ({ a, tick }) => {
      await a.create(memo('m1', { text: '글' }))
      tick()
      expect((await a.update('m1', { text: '글' })).updatedAt).toBe(1_000)
      expect((await a.setDone('m1', false)).updatedAt).toBe(1_000)
    })

    run('그사이 다른 곳에서 본문을 고쳤으면 덮어쓰지 않고 알린다', async ({ a, b }) => {
      await a.create(memo('m1', { text: '처음' }))
      await b.update('m1', { text: '남이 고침' }, { text: '처음' })
      const error = await expectCode(a.update('m1', { text: '내가 고침' }, { text: '처음' }), 'CONFLICT')
      expect(error.current?.text).toBe('남이 고침')
      expect((await a.get('m1'))?.text).toBe('남이 고침')
      // 다른 글을 확인한 뒤에는 저장된다.
      expect((await a.update('m1', { text: '내가 고침' }, { text: '남이 고침' })).text).toBe('내가 고침')
    })

    run('완료 처리는 본문 고치기와 부딪히지 않는다', async ({ a, b, tick }) => {
      await a.create(memo('m1', { text: '처음' }))
      tick()
      const done = await b.setDone('m1', true)
      expect(done).toMatchObject({ done: true, updatedAt: 1_010 })
      const edited = await a.update('m1', { text: '고침' }, { text: '처음' })
      expect(edited).toMatchObject({ done: true, text: '고침' })
      expect((await a.setDone('m1', false)).done).toBe(false)
    })

    run('위치를 다시 적어도 고친 시각은 그대로다', async ({ a, tick }) => {
      await a.create(memo('m1', { place: place() }))
      tick()
      const moved = await a.setPlace('m1', { ...place(), point: { x: 99, y: 1 } })
      expect(moved).toMatchObject({ updatedAt: 1_000, place: { point: { x: 99, y: 1 } } })
      expect((await a.get('m1'))?.place?.point).toEqual({ x: 99, y: 1 })
      expect((await a.setPlace('m1', null)).place).toBeNull()
      await expectCode(a.setPlace('m1', { ...place(), point: { x: 1.5, y: 0 } }), 'INVALID')
    })

    run('지운 메모는 다시 고칠 수 없고, 없는 메모를 지워도 성공한다', async ({ a, b }) => {
      await a.create(memo('m1'))
      await b.remove('m1')
      await a.remove('m1')
      expect(await a.get('m1')).toBeUndefined()
      await expectCode(a.update('m1', { text: '글' }), 'NOT_FOUND')
      await expectCode(a.setDone('m1', true), 'NOT_FOUND')
      await expectCode(a.setPlace('m1', null), 'NOT_FOUND')
    })

    run('두 연결에서 동시에 써도 모두 남는다', async ({ a, b }) => {
      await Promise.all([
        ...Array.from({ length: 20 }, (_, i) => a.create(memo(`a${i}`, { text: `가 ${i}` }))),
        ...Array.from({ length: 20 }, (_, i) => b.create(memo(`b${i}`, { text: `나 ${i}` }))),
      ])
      expect((await a.list()).length).toBe(40)
      expect((await b.list()).length).toBe(40)
    })

    run('같은 메모의 완료와 본문을 동시에 바꿔도 둘 다 남는다', async ({ a, b }) => {
      await a.create(memo('m1', { text: '처음' }))
      await Promise.all([a.update('m1', { text: '고침' }), b.setDone('m1', true), a.setPlace('m1', place('새 위치'))])
      expect(await b.get('m1')).toMatchObject({ text: '고침', done: true, place: { label: '새 위치' } })
    })

    run('다른 연결이 바꾼 것을 알린다', async ({ a, b }) => {
      const heard: string[][] = []
      const stop = b.subscribe((ids) => heard.push(ids))
      try {
        await a.create(memo('m1'))
        await until(() => heard.some((ids) => ids.length === 0 || ids.includes('m1')))
        heard.length = 0
        await a.setDone('m1', true)
        await until(() => heard.some((ids) => ids.length === 0 || ids.includes('m1')))
        heard.length = 0
        await a.remove('m1')
        await until(() => heard.some((ids) => ids.length === 0 || ids.includes('m1')))
      } finally {
        stop()
      }
    })

    run('가져오기는 시각과 작성자를 그대로 넣고, 하나라도 겹치면 아무것도 넣지 않는다', async ({ a, b }) => {
      const old: Memo = {
        id: 'r1', homeId: 'h1', target: { kind: 'room', id: 'room' }, place: place(), text: '옛 메모', done: true,
        author: { id: 'u', name: '남' }, origin: { branchId: 'main', commitId: null }, createdAt: 5, updatedAt: 6,
      }
      await a.restore([old])
      expect(await b.get('r1')).toEqual(old)
      // 같은 것을 다시 넣으면 건너뛴다.
      await b.restore([old, { ...old, id: 'r2' }])
      expect((await a.list()).map((m) => m.id)).toEqual(['r1', 'r2'])
      await expectCode(a.restore([{ ...old, id: 'r3' }, { ...old, text: '다른 글' }]), 'DUPLICATE')
      expect(await a.get('r3')).toBeUndefined()
      await expectCode(a.restore([{ ...old, id: 'r4' }, { ...old, id: 'r4', text: '다른 글' }]), 'DUPLICATE')
      await expectCode(a.restore([{ ...old, id: 'r5', text: '' }]), 'INVALID')
      expect((await a.list()).map((m) => m.id)).toEqual(['r1', 'r2'])
    })

    run('돌려받은 메모를 바꿔도 저장된 것은 그대로다', async ({ a }) => {
      const saved = await a.create(memo('m1', { place: place() }))
      saved.text = '몰래 바꿈'
      saved.place!.rooms.push({ id: 'x', name: 'x' })
      const listed = await a.list()
      listed[0]!.done = true
      expect(await a.get('m1')).toMatchObject({ text: '메모', done: false, place: { rooms: [{ id: 'room', name: '거실' }] } })
    })
  })
}

function memo(id: string, override: Partial<NewMemo> = {}): NewMemo {
  return { id, homeId: 'home', target: { kind: 'placement', id: 'sofa' }, place: place(), text: '메모', ...override }
}

function place(label = '소파'): NonNullable<NewMemo['place']> {
  return { levelId: 'level', point: { x: 100, y: 200 }, rooms: [{ id: 'room', name: '거실' }], label }
}

async function expectCode(promise: Promise<unknown>, code: MemoErrorCode): Promise<MemoError> {
  const error = await promise.then(() => undefined, (e: unknown) => e)
  expect(error).toBeInstanceOf(MemoError)
  expect((error as MemoError).code).toBe(code)
  return error as MemoError
}

async function until(check: () => boolean, timeout = 2000): Promise<void> {
  const end = Date.now() + timeout
  while (!check()) {
    if (Date.now() > end) throw new Error('알림이 오지 않았습니다')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
