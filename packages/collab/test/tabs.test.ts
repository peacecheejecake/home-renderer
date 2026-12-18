import { describe, expect, it } from 'vitest'
import { MemoryTabHub } from '../src/index.ts'

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe('탭 조율(메모리 흉내)', () => {
  it('닫힌 탭의 id는 기다리던 탭 하나만 받고, 그 탭이 놓거나 닫혀야 다음 탭이 받는다', async () => {
    const hub = new MemoryTabHub()
    const [a, b, c] = [hub.tab(), hub.tab(), hub.tab()]
    await a.claim('A')
    const got: string[] = []
    b.watch('A', () => got.push('b'))
    c.watch('A', () => got.push('c'))
    await tick()
    expect(got).toEqual([])
    a.close()
    await tick()
    expect(got).toEqual(['b'])
    b.close()
    await tick()
    expect(got).toEqual(['b', 'c'])
    c.release('A')
    expect(hub.isHeld('A')).toBe(false)
  })

  it('기다리기를 그만두면 받지 않고, 아무도 쥐지 않은 id는 바로 받는다', async () => {
    const hub = new MemoryTabHub()
    const [a, b] = [hub.tab(), hub.tab()]
    await a.claim('A')
    const got: string[] = []
    const stop = b.watch('A', () => got.push('A'))
    stop()
    b.watch('X', () => got.push('X'))
    a.close()
    await tick()
    expect(got).toEqual(['X'])
  })

  it('알림은 다른 탭에만 간다', async () => {
    const hub = new MemoryTabHub()
    const [a, b] = [hub.tab(), hub.tab()]
    const heard: string[] = []
    a.onAnnounce((room, id) => heard.push(`a:${room}:${id}`))
    b.onAnnounce((room, id) => heard.push(`b:${room}:${id}`))
    a.announce('r', 'A')
    await tick()
    expect(heard).toEqual(['b:r:A'])
  })
})
