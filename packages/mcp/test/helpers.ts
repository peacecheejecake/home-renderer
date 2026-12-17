import { kinds, parseScene, validateScene, type Change, type Scene } from '@home-renderer/scene-core'
import { expect } from 'vitest'
import { homeScene } from '../../scene-core/fixtures/home.ts'
import { MemoryConnection, runTool } from '../src/index.ts'

// 결과는 에이전트가 읽는 JSON이므로 시험에서도 그대로 읽는다.
export type Json = any

/** 시험에서 알아보기 쉬운 이름으로 요청 id를 만든다. 짧은 이름만으로는 받지 않는다. */
export const rid = (name: string) => `${name}-7k2m9qxd`

/** 에이전트처럼 도구의 입력과 결과만으로 집을 다룬다. */
export function agent(connection = new MemoryConnection(), name = '시험 에이전트') {
  let count = 0
  const errors: unknown[] = []
  const call = async (tool: string, input: unknown): Promise<Json> => {
    const reply = await runTool(connection, { tool, input, agent: name }, (e) => errors.push(e))
    expect(errors, '예상하지 못한 오류').toEqual([])
    return { ...JSON.parse(JSON.stringify(reply.body)), isError: reply.isError }
  }
  const edit = (homeId: string, edits: unknown[], more: object = {}) =>
    call('edit_home', { request_id: rid(`r${++count}`), home_id: homeId, label: '시험', edits, ...more })
  return { connection, call, edit }
}

export async function twoRooms() {
  const a = agent()
  const { home } = await a.call('create_home', { request_id: rid('create'), name: '우리집' })
  const id = home.id as string
  const built = await a.edit(id, [
    { action: 'add_room', name: '거실', type: 'living', width: 5000, depth: 4000 },
    { action: 'add_room', name: '침실', type: 'bedroom', width: 3000, attach: { room: '거실', side: 'right' } },
    { action: 'add_opening', kind: 'door', wall: { between: ['거실', '침실'] }, opens_to: '침실' },
  ])
  expect(built).toMatchObject({ isError: false, applied: true })
  const scene = () => a.connection.state(id).scene
  return { ...a, id, built, scene, home: () => a.call('get_home', { home_id: id }) as Promise<Json> }
}

export const sound = (scene: Scene) => {
  parseScene(JSON.parse(JSON.stringify(scene)))
  return validateScene(scene)
}

export const clone = (value: unknown): Json => JSON.parse(JSON.stringify(value))

/** 예시 집의 모든 값을 한쪽이 정한 것으로 바꾼다. */
export function homeOwnedBy(source: 'user' | 'ai'): Scene {
  const scene = clone(homeScene)
  for (const kind of kinds) {
    for (const entity of Object.values(scene[kind]) as Json[]) {
      const fields = Object.keys(entity).filter((f) => f !== 'id' && f !== 'provenance')
      if (source === 'user') delete entity.provenance
      else entity.provenance = Object.fromEntries(fields.map((f) => [f, { source }]))
    }
  }
  return parseScene(scene)
}

export const patch = (kind: 'rooms' | 'walls', id: string, set: object): Change[] => [{ type: 'patch', kind, id, set, unset: [] } as unknown as Change]
