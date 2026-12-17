import { applyChanges, createId, invertChanges, type Actor, type Change, type Scene } from '@home-renderer/scene-core'
import { ConnectionError, RequestLedger, type HomeConnection, type HomeState } from './connection.ts'

interface Step {
  id: string
  label: string
  actor: Actor
  inverse: Change[]
}
interface Stored {
  id: string
  name: string
  scene: Scene
  steps: Step[]
}

/** 메모리에만 있는 집. 시험에 쓰고, 다른 구현의 본보기로 삼는다. */
export class MemoryConnection implements HomeConnection {
  readonly #homes = new Map<string, Stored>()
  readonly ledger: RequestLedger
  readOnly = false

  constructor(ledger = new RequestLedger()) { this.ledger = ledger }

  add(name: string, scene: Scene, id = createId()): string {
    this.#homes.set(id, { id, name, scene, steps: [] })
    return id
  }

  /** 앱에서 사용자가 고친 것 */
  editAsUser(homeId: string, make: (scene: Scene) => Change[], label = '사용자 편집') {
    const home = this.#get(homeId)
    this.#apply(home, createId(), label, { type: 'user' }, make(home.scene))
  }

  state(homeId: string): HomeState { return stateOf(this.#get(homeId)) }

  async listHomes() {
    return [...this.#homes.values()].map(({ id, name, scene }) => ({ id, name, rooms: Object.keys(scene.rooms).length }))
  }

  async readHome(homeId: string) {
    const home = this.#homes.get(homeId)
    return home ? stateOf(home) : null
  }

  findRequest: HomeConnection['findRequest'] = async (request) => this.ledger.find(request)

  createHome: HomeConnection['createHome'] = async (request, { name, scene }, reply) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const used = new Set([...this.#homes.values()].map((h) => h.name))
      let unique = name
      for (let n = 2; used.has(unique); n++) unique = `${name} ${n}`
      return { reply: reply(this.state(this.add(unique, scene))), changed: true }
    })
  }

  renameHome: HomeConnection['renameHome'] = async (request, homeId, name, reply) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const home = this.#get(homeId)
      home.name = name
      return { reply: reply(stateOf(home)), changed: true }
    })
  }

  edit: HomeConnection['edit'] = async (request, homeId, step) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const home = this.#get(homeId)
      const { batch, reply } = step(stateOf(home))
      if (batch) this.#apply(home, batch.id, batch.label, batch.actor, batch.changes)
      return { reply, changed: batch !== null }
    })
  }

  undo: HomeConnection['undo'] = async (request, homeId, batchId, reply) => {
    this.#checkWritable()
    return this.ledger.once(request, () => {
      const home = this.#get(homeId)
      const before = stateOf(home)
      if (before.lastBatch?.id !== batchId) throw new ConnectionError('NOT_LAST_BATCH')
      home.scene = applyChanges(home.scene, home.steps.pop()!.inverse)
      return { reply: reply(before, stateOf(home)), changed: true }
    })
  }

  #get(homeId: string): Stored {
    const home = this.#homes.get(homeId)
    if (!home) throw new ConnectionError('HOME_NOT_FOUND')
    return home
  }

  #checkWritable() { if (this.readOnly) throw new ConnectionError('READ_ONLY') }

  #apply(home: Stored, id: string, label: string, actor: Actor, changes: readonly Change[]) {
    home.steps.push({ id, label, actor, inverse: invertChanges(home.scene, changes) })
    home.scene = applyChanges(home.scene, changes)
  }
}

function stateOf({ id, name, scene, steps }: Stored): HomeState {
  const last = steps.at(-1)
  return { id, name, scene, lastBatch: last?.actor.type === 'agent' ? { id: last.id, label: last.label, actor: last.actor } : null }
}
