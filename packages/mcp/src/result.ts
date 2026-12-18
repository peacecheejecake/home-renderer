import {
  findEntity, type AppliedItem, type BatchResult, type Kind, type Permissions, type Scene, type Skip,
} from '@home-renderer/scene-core'
import type { ToolReply } from './connection.ts'
import type { RunContext } from './edits.ts'
import { fixtureReport, newFixtureProblems } from './fixtures.ts'
import { planOf, roomSize } from './plan.ts'
import { fixtureSummary, issueReport, kindOf, openingSummary, placementClearance, placementSummary } from './summary.ts'
import { cut, skipTexts } from './text.ts'

/** 결과에 넣는 수. 나머지는 수로만 알린다. */
const MAX = { furniture: 10, changes: 30, skipped: 20, needs: 150, newIssues: 10, oldIssues: 3, created: 60, rooms: 30, notes: 10 } as const

type Data = Record<string, unknown>

/** 값을 결과에 넣을 크기로 줄인다. 좌표처럼 작은 값은 그대로 둔다. */
function shorten(value: unknown): unknown {
  if (typeof value === 'string') return cut(value)
  // 이미지는 있다는 사실만 알린다.
  if (value !== null && typeof value === 'object' && 'imageId' in value) return '(이미지)'
  return value
}

function change(scene: Scene, before: Scene, item: AppliedItem): Data {
  const entity = findEntity(scene, item.kind, item.id) ?? findEntity(before, item.kind, item.id)
  const base = { change: item.type, kind: item.kind, id: item.id, ...(entity && 'name' in entity && { name: cut(entity.name) }) }
  const fields = item.fields.filter((f) => f.field !== 'levelId')
  if (item.type === 'removed') return { ...base, was_user_made: fields.some((f) => f.wasUserValue) }
  return {
    ...base,
    fields: fields.filter((f) => JSON.stringify(f.from) !== JSON.stringify(f.to)).map((f) => ({
      field: f.field, from: shorten(f.from ?? null), to: shorten(f.to ?? null),
      ...(f.wasUserValue && !f.followed && { was_user_value: true }), ...(f.followed && { followed: true }),
    })),
  }
}

/** 크기가 달라졌거나 새로 생기거나 없어진 방. 에이전트가 시킨 대로 됐는지 가장 먼저 볼 것이다. */
function roomChanges(before: Scene, after: Scene): Data[] {
  const sizeOf = (scene: Scene, id: string) => {
    const room = findEntity(scene, 'rooms', id)
    if (!room) return null
    const plan = planOf(scene, room.levelId)
    const face = plan.faceOf.get(id)
    if (!face) return { enclosed: false }
    const { width, depth, area } = roomSize(scene, plan, face)
    return { width, depth, area_m2: Math.round(area * 100) / 100 }
  }
  return [...new Set([...Object.keys(before.rooms), ...Object.keys(after.rooms)])].flatMap((id): Data[] => {
    const [old, now] = [sizeOf(before, id), sizeOf(after, id)]
    if (JSON.stringify(old) === JSON.stringify(now)) return []
    const { name } = (findEntity(after, 'rooms', id) ?? findEntity(before, 'rooms', id))!
    return [{ id, name: cut(name), before: old, after: now }]
  })
}

/** 새로 만든 것이 시킨 대로 됐는지 다시 읽지 않고 알 수 있을 만큼 */
function describe(scene: Scene, kind: Kind, id: string): Data {
  if (kind === 'openings') {
    const { kind: type, width, height, connects } = openingSummary(scene, findEntity(scene, kind, id)!)
    return { type, width, height, connects }
  }
  if (kind === 'fixtures') {
    const { name, kind: type, room, front } = fixtureSummary(scene, findEntity(scene, kind, id)!)
    return { name, type, room, front }
  }
  if (kind === 'placements') {
    const { name, type, room } = placementSummary(scene, findEntity(scene, kind, id)!)
    return { name, type, room }
  }
  const entity = findEntity(scene, kind, id)!
  return 'name' in entity ? { name: cut(entity.name) } : {}
}

/**
 * 놓거나 옮긴 가구의 최종 자리, 네 면의 간격, 부딪히는 것. 상대 위치로 놓은 에이전트가 결과를 다시 읽지 않고 확인한다.
 * 새로 생긴 문제는 new_issues에도 있다.
 */
function furnitureReport(after: Scene, result: BatchResult, refs: ReadonlyMap<string, string>): Data {
  const ids = [...new Set(result.applied.filter((a) => a.kind === 'placements' && a.type !== 'removed').map((a) => a.id))]
  const placed = ids.flatMap((id) => {
    const placement = findEntity(after, 'placements', id)
    if (!placement) return []
    const { name, type, furniture_id, room, center, elevation, width, depth, height, front } = placementSummary(after, placement)
    return [{ id, ...(refs.has(id) && { ref: refs.get(id) }), name, type, ...(furniture_id !== undefined && { furniture_id }), room, center, elevation, rotation: placement.rotation, front, size: { width, depth, height }, ...placementClearance(after, placement) }]
  })
  if (placed.length === 0) return {}
  return { furniture: placed.slice(0, MAX.furniture), ...(placed.length > MAX.furniture && { furniture_total: placed.length }) }
}

type Skipped = Skip & { edit: number }

function skippedReport(scene: Scene, skipped: readonly Skipped[]): Data {
  if (skipped.length === 0) return {}
  const needs = { overwrite: [...new Map(skipped.flatMap((s) => s.needs?.overwrite ?? []).map((n) => [JSON.stringify(n), n])).values()], remove: [...new Map(skipped.flatMap((s) => s.needs?.remove ?? []).map((n) => [JSON.stringify(n), n])).values()] }
  const named = (kind: Kind, id: string) => {
    const entity = findEntity(scene, kind, id)
    return entity && 'name' in entity ? { name: cut(entity.name) } : {}
  }
  return {
    skipped: skipped.slice(0, MAX.skipped).map((s) => ({ edit: s.edit, kind: s.kind, id: s.id, ...named(s.kind, s.id), reason: s.reason, explanation: skipTexts[s.reason] })),
    ...(skipped.length > MAX.skipped && { skipped_total: skipped.length }),
    ...((needs.overwrite.length > 0 || needs.remove.length > 0) && {
      needs: {
        ...(needs.overwrite.length > 0 && { allow_overwrite: needs.overwrite.slice(0, MAX.needs).map((n) => ({ ...n, ...named(n.kind, n.id) })).map(({ kind, id, field }) => ({ kind, id, field })) }),
        ...(needs.remove.length > 0 && { allow_remove: needs.remove.slice(0, MAX.needs).map(({ kind, id }) => ({ kind, id })) }),
        ...(needs.overwrite.length + needs.remove.length > 2 * MAX.needs && { total: needs.overwrite.length + needs.remove.length }),
      },
    }),
  }
}

export interface Ran {
  before: Scene
  after: Scene
  result: BatchResult
  context: RunContext
  batchId: string | null
  isPreview: boolean
}

/** 편집을 실행한 결과. 시킨 것이 앞에, 따라 바뀐 것이 뒤에 온다. */
export function editReply({ before, after, result, context, batchId, isPreview }: Ran): ToolReply {
  // 방을 만들면서 이미 있는 벽을 함께 쓰는 것은 건너뛴 일이 아니다. 시킨 선을 그리지 않은 것만 알린다.
  const isShared = (s: Skipped) => s.reason === 'ALREADY_DRAWN' && context.created.some((c) => c.edit === s.edit)
  const skipped = [...result.skipped.filter((s) => !isShared(s)), ...context.skipped].sort((a, b) => a.edit - b.edit)
  const isFollower = (a: AppliedItem) => a.type === 'updated' && a.fields.every((f) => f.followed)
  // 만든 것은 created에 있다.
  const changes = result.applied.filter((a) => a.type !== 'added').toSorted((a, b) => Number(isFollower(a)) - Number(isFollower(b)))
  const rooms = roomChanges(before, after)
  const refs = new Map([...context.refs].map(([ref, { id }]) => [id, ref]))
  // 가구 사본은 놓은 가구(placements)를 따라 들어간 것이라 따로 알리지 않는다.
  const created = context.created.filter((c) => c.kind !== 'furnitureVersions' && findEntity(after, c.kind, c.id))
  const { appeared, resolved, remaining } = result.issues
  const notes = newFixtureProblems(before, after)
  const unknown = unknownPermissions(before, after, context.allow)
  const applied = result.applied.length > 0
  const next = [
    ...(skipped.some((s) => s.needs) ? ['needs의 항목이 사용자가 직접 시킨 일이면, 그 항목을 그대로 allow_overwrite와 allow_remove에 넣고 건너뛴 편집만 새 request_id로 다시 보냅니다. 시키지 않은 일이면 사용자에게 물어봅니다.'] : []),
    ...(appeared.length > 0 ? ['new_issues를 보고 고치거나, 의도와 다르면 undo_edit으로 되돌립니다.'] : []),
    ...(unknown.length > 0 ? ['unknown_permissions의 항목은 집에 없는 요소를 가리킵니다. id를 다시 확인합니다.'] : []),
    ...(isPreview && applied ? ['적용하려면 같은 edits를 edit_home으로 보냅니다. 미리보기에 나온 새 요소의 id는 적용할 때 달라집니다.'] : []),
  ]
  return {
    isError: false,
    body: {
      message: [
        isPreview ? (applied ? '미리보기입니다. 아직 바꾸지 않았습니다.' : '미리보기: 이대로 보내면 바뀌는 것이 없습니다.')
          : applied ? '적용했습니다.' : '바뀐 것이 없습니다.',
        ...(skipped.length > 0 ? [`편집 ${new Set(skipped.map((s) => s.edit)).size}개에 건너뛴 것이 있습니다.`] : []),
        ...(appeared.length > 0 ? [`새 문제가 ${appeared.length}개 생겼습니다.`] : []),
      ].join(' '),
      applied: applied && !isPreview,
      ...(batchId !== null && { batch_id: batchId }),
      ...(next.length > 0 && { next }),
      ...(created.length > 0 && { created: created.slice(0, MAX.created).map(({ edit, kind, id }) => {
        return { edit, kind, id, ...(refs.has(id) && { ref: refs.get(id) }), ...describe(after, kind, id) }
      }), ...(created.length > MAX.created && { created_total: created.length }) }),
      ...(rooms.length > 0 && { rooms: rooms.slice(0, MAX.rooms), ...(rooms.length > MAX.rooms && { rooms_total: rooms.length }) }),
      ...furnitureReport(after, result, refs),
      ...(changes.length > 0 && { changes: changes.slice(0, MAX.changes).map((c) => change(after, before, c)), ...(changes.length > MAX.changes && { changes_total: changes.length }) }),
      ...skippedReport(before, skipped),
      ...(appeared.length > 0 && { new_issues: issueReport(after, appeared, MAX.newIssues) }),
      ...(resolved.length > 0 && { resolved_issues: issueReport(before, resolved, MAX.oldIssues) }),
      ...(remaining.length > 0 && { issues_from_before: issueReport(after, remaining, MAX.oldIssues) }),
      ...fixtureReport(notes),
      ...(context.notes.length > 0 && { notes: context.notes.slice(0, MAX.notes) }),
      ...(unknown.length > 0 && { unknown_permissions: unknown.slice(0, 10) }),
    },
  }
}

/** 없는 요소를 허용했으면 id를 잘못 옮겨 적은 것이다. 알리지 않으면 왜 계속 건너뛰는지 알 수 없다. */
function unknownPermissions(before: Scene, after: Scene, { overwrite = [], remove = [] }: Permissions): string[] {
  return [...new Set([...overwrite, ...remove].map((p) => p.id))].filter((id) => !kindOf(before, id) && !kindOf(after, id) && !/~(after|between)~*$/.test(id)).map((id) => cut(id))
}

/** 되돌린 결과 */
export function undoReply(before: Scene, after: Scene): ToolReply {
  const rooms = roomChanges(before, after)
  return {
    isError: false,
    body: {
      message: '되돌렸습니다. 그 묶음이 바꾼 값과 출처가 모두 이전으로 돌아갔습니다.', undone: true,
      ...(rooms.length > 0 && { rooms: rooms.slice(0, MAX.rooms), ...(rooms.length > MAX.rooms && { rooms_total: rooms.length }) }),
    },
  }
}
