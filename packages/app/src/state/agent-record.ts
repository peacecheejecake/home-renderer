import type { LedgerEntry } from '@home-renderer/mcp'
import { applyChanges, kinds, parseScene, type Change, type Kind, type Scene } from '@home-renderer/scene-core'

/**
 * 에이전트가 이 집에 한 일. 집과 같은 문서에 넣어 장면과 한 번에 저장한다.
 * 따로 두면 장면만 저장되고 창이 닫혔을 때, 다시 온 같은 요청을 새 요청으로 보고 두 번 적용하게 된다.
 * 사용자의 집 내용이 아니므로 백업 파일에는 넣지 않는다.
 */
export interface AgentRecord {
  /** 이미 처리한 요청과 그 답 */
  requests: LedgerEntry[]
  /** 사용자에게 보여줄 바뀐 내용. 오래된 것부터 */
  log: AgentChange[]
  /**
   * 지금 장면에서 차례로 되돌릴 수 있는 에이전트의 묶음. 오래된 것부터. 사용자의 편집이 뒤에 있으면 비어 있다.
   * 열지 않은 집을 에이전트가 고친 뒤에 열어도, 새로 고쳐도 한 번에 되돌릴 수 있게 한다.
   */
  steps: AgentStep[]
}

export interface ChangedField {
  field: string
  from?: unknown
  to?: unknown
  /** 사용자가 정했던 값 */
  user?: true
  /** 시킨 것이 아니라 다른 것을 따라 움직였다. */
  followed?: true
}

export interface ChangedItem {
  type: 'added' | 'updated' | 'removed'
  kind: Kind
  id: string
  /** 바뀐 때의 이름. 지워진 뒤에도 무엇이었는지 알 수 있게 한다. */
  name: string
  fields: ChangedField[]
  /** 지운 것에 사용자가 정한 값이 있었다. */
  user?: true
}

export interface AgentChange {
  /** 묶음의 id */
  id: string
  type: 'edited' | 'created' | 'renamed'
  agent: string
  label: string
  at: number
  items: ChangedItem[]
  /** items에 다 넣지 못한 수 */
  more: number
  /** 이름을 바꿨으면 이전 이름과 새 이름 */
  title?: { from: string; to: string }
  undone?: true
  /** 되돌린 에이전트. 사용자가 되돌렸으면 없다. */
  undoneBy?: string
}

export interface AgentStep {
  id: string
  agent: string
  label: string
  changes: readonly Change[]
  inverse: readonly Change[]
}

/** 집을 저장할 때마다 함께 쓰므로 크기를 묶는다. 넘으면 오래된 것부터 버린다. 가장 새것 하나는 커도 남긴다. */
const LIMITS = {
  requests: { count: 40, characters: 200_000 },
  log: { count: 30, characters: 300_000 },
  steps: { count: 20, characters: 1_000_000 },
} as const

const sizes = new WeakMap<object, number>()
const sizeOf = (value: object) => {
  const size = sizes.get(value) ?? JSON.stringify(value).length
  sizes.set(value, size)
  return size
}

function newest<T extends object>(list: readonly T[], { count, characters }: { count: number; characters: number }): T[] {
  let from = list.length
  let total = 0
  while (from > 0 && list.length - from < count) {
    total += sizeOf(list[from - 1]!)
    if (total > characters && from < list.length) break
    from -= 1
  }
  return list.slice(from)
}

/** 저장할 만큼만 남긴다. 남길 것이 없으면 undefined */
export function trimRecord({ requests, log, steps }: AgentRecord): AgentRecord | undefined {
  if (requests.length + log.length + steps.length === 0) return undefined
  return { requests: newest(requests, LIMITS.requests), log: newest(log, LIMITS.log), steps: newest(steps, LIMITS.steps) }
}

type Fields = Record<string, unknown>
const isObject = (value: unknown): value is Fields => value !== null && typeof value === 'object' && !Array.isArray(value)
const list = <T>(value: unknown, check: (item: Fields) => boolean): T[] =>
  (Array.isArray(value) ? value.filter((item) => isObject(item) && check(item)) : []) as T[]
const isText = (value: unknown) => typeof value === 'string'

const isEntry = ({ request: r, reply }: Fields) => isObject(r) && isText(r.id) && isText(r.agent) && isText(r.fingerprint)
  && isObject(reply) && typeof reply.isError === 'boolean' && isObject(reply.body) && isText(reply.body.message)
const isItem = (item: Fields) => ['added', 'updated', 'removed'].includes(item.type as string) && kinds.includes(item.kind as Kind)
  && isText(item.id) && isText(item.name) && Array.isArray(item.fields) && item.fields.every((f) => isObject(f) && isText(f.field))
const isChange = (c: Fields) => isText(c.id) && isText(c.agent) && isText(c.label) && Number.isFinite(c.at) && Number.isInteger(c.more)
  && ['edited', 'created', 'renamed'].includes(c.type as string) && Array.isArray(c.items) && c.items.every((i) => isObject(i) && isItem(i))
  && (c.undoneBy === undefined || isText(c.undoneBy)) && (c.title === undefined || (isObject(c.title) && isText(c.title.from) && isText(c.title.to)))
const isStep = (s: Fields) => isText(s.id) && isText(s.agent) && isText(s.label) && Array.isArray(s.changes) && Array.isArray(s.inverse)

/** 저장된 기록을 읽는다. 잘못된 것은 버린다. 기록이 깨졌다고 집까지 열 수 없게 되면 안 된다. */
export function parseRecord(value: unknown): AgentRecord | undefined {
  if (!isObject(value)) return undefined
  const steps = list<AgentStep>(value.steps, isStep)
  return trimRecord({
    requests: list(value.requests, isEntry), log: list(value.log, isChange),
    // 하나라도 빠지면 그 앞의 것도 지금 장면에 맞지 않는다.
    steps: Array.isArray(value.steps) && steps.length === value.steps.length ? steps : [],
  })
}

/** 장면에 실제로 되돌리고 다시 적용할 수 있는 것만 남긴다. */
export function usableSteps(scene: Scene, steps: readonly AgentStep[]): readonly AgentStep[] {
  try {
    // 깨진 기록이 잘못된 장면을 만들면 되돌린 순간 집이 저장되고 다시 열리지 않는다.
    const first = steps.reduceRight((s, { inverse }) => parseScene(applyChanges(s, inverse)), scene)
    steps.reduce((s, { changes }) => parseScene(applyChanges(s, changes)), first)
    return steps
  } catch {
    return []
  }
}

/** 되돌리면 다시 쓰게 되는 이미지. 되돌릴 수 있는 동안 지우지 않는다. */
export function stepImages(steps: readonly AgentStep[]): string[] {
  const ids: string[] = []
  const look = (value: unknown) => {
    if (!isObject(value)) return
    if (isText(value.imageId)) ids.push(value.imageId as string)
    look(value.underlay)
  }
  for (const { changes, inverse } of steps) {
    for (const change of [...changes, ...inverse]) {
      if (change.type === 'put') look(change.entity)
      else if (change.type === 'patch') look(change.set)
    }
  }
  return ids
}
