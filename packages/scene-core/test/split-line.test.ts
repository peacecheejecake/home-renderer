import { describe, expect, it } from 'vitest'
import { homeScene } from '../fixtures/home.ts'
import { findEntity, isUserOwned, parseScene, runEdits, validateScene, type Permissions, type Scene } from '../src/index.ts'

const ID = 'divider-living-kitchen'
const agent = { type: 'agent', name: '시험' } as const
const { provenance: _, ...divider } = homeScene.dividers[ID]!
/** 경계선을 사용자가 그린 집 */
const home: Scene = { ...homeScene, dividers: { ...homeScene.dividers, [ID]: divider } }
const split = (scene: Scene, allow: Permissions = {}, actor: typeof agent | { type: 'user' } = agent) => {
  const done = runEdits(scene, { actor, label: '나누기', allow }, [(e) => e.splitLine('dividers', ID, 1000, 'rest')])
  if (!done.ok) throw new Error(done.reason)
  return done
}
/** 경계선을 ai가 정한 것으로 바꾼다. */
const byAgent = (...fields: string[]) => parseScene({
  ...homeScene, dividers: { ...homeScene.dividers, [ID]: { ...divider, provenance: Object.fromEntries(fields.map((f) => [f, { source: 'ai' }])) } },
})

describe('경계선 나누기', () => {
  it('두 부분이 원래 자리를 그대로 채우고, 방과 다른 선은 바뀌지 않는다', () => {
    const { scene } = split(home, {}, { type: 'user' })
    const [front, rest] = [scene.dividers[ID]!, scene.dividers.rest!]
    expect([front.start, rest.end]).toEqual([divider.start, divider.end])
    expect(front.end).toEqual(rest.start)
    expect({ ...scene, dividers: {} }).toEqual({ ...home, dividers: {} })
    expect(validateScene(scene)).toEqual(validateScene(home))
  })

  it('사용자의 경계선은 end를 허용해야 나누고, 나뉜 부분은 둘 다 사용자의 것이다', () => {
    const needs = { overwrite: [{ kind: 'dividers', id: ID, field: 'end' }], remove: [] } as const
    const refused = split(home)
    expect(refused.batch.changes).toEqual([])
    expect(refused.result.skipped).toMatchObject([{ action: 'split', kind: 'dividers', id: ID, reason: 'PROTECTED', needs }])
    const { scene } = split(home, needs)
    for (const id of [ID, 'rest']) expect(scene.dividers[id]).not.toHaveProperty('provenance')
    // 허용은 나눈 경계선의 end 하나뿐이라, 새 부분은 바로 보호받는다.
    const more = runEdits(scene, { actor: agent, label: '', allow: needs }, [(e) => e.remove('dividers', 'rest')])
    expect(more.ok && more.batch.changes).toEqual([])
  })

  it('에이전트의 경계선을 나누면 새 부분도 에이전트의 것이고, 사용자가 정한 값만 사용자의 것으로 남는다', () => {
    const all = split(byAgent('levelId', 'start', 'end')).scene.dividers.rest!
    expect(['levelId', 'start', 'end'].map((f) => isUserOwned(all, f))).toEqual([false, false, false])
    const some = split(byAgent('start', 'end')).scene.dividers.rest!
    expect(['levelId', 'start', 'end'].map((f) => isUserOwned(some, f))).toEqual([true, false, false])
  })

  it('끝이나 밖에서는 나누지 않고, 있는 id로는 나누지 않는다', () => {
    const length = Math.hypot(divider.end.x - divider.start.x, divider.end.y - divider.start.y)
    for (const offset of [0, -5, length, length + 5, NaN]) {
      expect(runEdits(homeScene, { actor: { type: 'user' }, label: '' }, [(e) => e.splitLine('dividers', ID, offset)])).toMatchObject({ ok: false, code: 'INVALID' })
    }
    expect(runEdits(homeScene, { actor: { type: 'user' }, label: '' }, [(e) => e.splitLine('dividers', ID, 1000, 'wall-top')])).toMatchObject({ ok: false, code: 'EXISTS' })
  })

  it('벽은 splitWall과 똑같이 나눈다', () => {
    const id = 'wall-bottom'
    expect(findEntity(homeScene, 'walls', id)).toBeTruthy()
    const run = (edit: 'line' | 'wall') => runEdits(homeScene, { actor: { type: 'user' }, label: '', id: 'b' }, [
      (e) => (edit === 'line' ? e.splitLine('walls', id, 168, 'rest') : e.splitWall(id, 168, 'rest'))])
    expect(run('line')).toEqual(run('wall'))
  })
})
