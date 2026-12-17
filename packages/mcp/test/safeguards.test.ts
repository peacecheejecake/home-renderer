import { kinds, type Scene } from '@home-renderer/scene-core'
import { beforeAll, describe, expect, it } from 'vitest'
import { execute, newContext } from '../src/edits.ts'
import type { ToolEdit } from '../src/input.ts'
import { rid, agent, clone, type Json } from './helpers.ts'

const actor = { type: 'agent', name: '시험' } as const
let scene: Scene

/** 거실의 위에 주방, 왼쪽에 서재가 있고 모두 사용자가 정한 집 */
beforeAll(async () => {
  const a = agent()
  const { home } = await a.call('create_home', { request_id: rid('c'), name: '집' })
  const built = await a.edit(home.id, [
    { action: 'add_room', name: '거실', width: 6000, depth: 5000 },
    { action: 'split_room', room: '거실', with: 'divider', from: 'up', size: 2000, name: '주방' },
    { action: 'split_room', room: '거실', with: 'wall', from: 'left', size: 2500, name: '서재' },
    { action: 'add_opening', kind: 'door', wall: { between: ['거실', '서재'] } },
  ])
  expect(built).toMatchObject({ applied: true })
  const owned = clone(a.connection.state(home.id).scene)
  for (const kind of kinds) for (const entity of Object.values(owned[kind]) as Json[]) delete entity.provenance
  scene = owned
})
const room = (name: string) => Object.values(scene.rooms).find((r) => r.name === name)!

describe('허용 목록', () => {
  it('실행 도중에 더하거나 바꿀 수 없고, 보낸 쪽의 목록이 나중에 늘어도 따라 늘지 않는다', () => {
    const overwrite = [{ kind: 'rooms', id: 'r', field: 'name' }] as const
    const sent = { overwrite: [...overwrite], remove: [] as { kind: 'rooms'; id: string }[] }
    const contexts = [newContext(actor, sent), execute(scene, [{ action: 'find_rooms' }], { actor, label: '', allow: sent }).context]
    sent.overwrite.push({ kind: 'rooms', id: 'r', field: 'type' } as never)
    sent.remove.push({ kind: 'rooms', id: 'r' })
    for (const { allow } of contexts) {
      expect(() => (allow.overwrite as unknown[]).push({ kind: 'rooms', id: 'r', field: 'type' })).toThrow(TypeError)
      expect(() => (allow.remove as unknown[]).push({ kind: 'rooms', id: 'r' })).toThrow(TypeError)
      expect(() => { (allow as Json).overwrite = [] }).toThrow(TypeError)
      expect(allow).toEqual({ overwrite, remove: [] })
    }
  })
})

describe('시험 실행', () => {
  it('허용이 없어 하지 않은 편집의 별명은 남지 않아, 뒤의 편집이 없는 요소를 가리키지 않는다', () => {
    const study = room('서재')
    // 거실의 기준점을 옮겨야 해서 막히는 편집이다. 별명이 서재의 id와 같아, 시험 실행의 별명이 새면 뒤의 편집은 서재를 찾지 못한다.
    const edits: ToolEdit[] = [
      { action: 'split_room', room: '거실', with: 'wall', from: 'left', size: 1000, name: '창고', ref: study.id },
      { action: 'remove', target: study.id },
    ]
    const { ran, context } = execute(scene, edits, { actor, label: '', allow: { remove: [{ kind: 'rooms', id: study.id }] } })
    expect(context.skipped).toMatchObject([{ edit: 0, needs: { overwrite: [{ kind: 'rooms', id: room('거실').id, field: 'anchor' }] } }])
    expect(context.refs.size).toBe(0)
    if (!ran.ok) throw new Error(ran.reason)
    expect(ran.scene.rooms).toEqual(Object.fromEntries(Object.entries(scene.rooms).filter(([id]) => id !== study.id)))
  })
})

describe('다시 실행', () => {
  it('한 편집이 여러 곳에서 막히면 모자란 허용을 모두 모아 알린다', () => {
    const edits: ToolEdit[] = [{ action: 'join_rooms', rooms: ['거실', '서재'], keep: '거실' }]
    // 미리 세지 못한 것처럼 만들어, 실제로 실행하다 막힌 것만으로 모으게 한다.
    const { ran, context } = execute(scene, edits, { actor, label: '', allow: {} }, () => null)
    const [door] = Object.keys(scene.openings)
    const wall = scene.openings[door!]!.position.wallId
    expect(context.skipped).toHaveLength(1)
    const needs = context.skipped[0]!.needs!
    expect(needs.overwrite).toEqual([])
    expect(needs.remove.toSorted((a, b) => a.kind.localeCompare(b.kind))).toEqual([
      { kind: 'openings', id: door }, { kind: 'rooms', id: room('서재').id }, { kind: 'walls', id: wall }])
    if (!ran.ok) throw new Error(ran.reason)
    expect(ran.batch.changes).toEqual([])
  })
})
