import {
  findConflicts, placementGaps, type Placement,
  distance, faceContains, findEntity, isUserOwned, kinds, openingSpan, validateScene, wallLengths, type EntityOf, type Fixture, type FaceOutline, type Issue,
  type Kind, type LineKind, type Opening, type Room, type Scene,
} from '@home-renderer/scene-core'
import type { HomeState } from './connection.ts'
import { connects, neighbors } from './edits.ts'
import { fixtureProblems, fixtureReport } from './fixtures.ts'
import type { detailKinds } from './input.ts'
import { OUTSIDE, edgesAt, endNames, planOf, roomLabel, roomSize, spaceLabel, spansOf, visibleFace, type Plan } from './plan.ts'
import { cut, issueTexts } from './text.ts'

/** 요약에 넣는 수. 넘으면 get_home_details로 이어서 본다. */
const SUMMARY = 40
const PAGE = 30

type Data = Record<string, unknown>

/** 누가 정한 값인지. 사용자 값이 하나라도 있으면 고치거나 지울 때 허용이 필요하다. */
function setBy(entity: EntityOf<Kind>): 'user' | 'ai' | 'document' | 'mixed' {
  const { user: fields, ...rest } = sources(entity)
  // 층은 sources에 보이지 않지만, 사용자가 만든 요소인지를 가른다.
  const user = fields !== undefined || isUserOwned(entity, 'levelId')
  const names = Object.keys(rest)
  return user && names.length === 0 ? 'user' : !user && names.length === 1 ? names[0] as 'ai' | 'document' : 'mixed'
}

/** 출처마다 그렇게 정해진 필드. allow_overwrite의 field에 그대로 쓴다. */
function sources(entity: EntityOf<Kind>): Partial<Record<'user' | 'ai' | 'document', string[]>> {
  const result: Partial<Record<'user' | 'ai' | 'document', string[]>> = {}
  const fields = new Set([...Object.keys(entity), ...Object.keys(entity.provenance ?? {})])
  for (const field of fields) {
    if (field === 'id' || field === 'provenance' || field === 'levelId') continue
    const source = isUserOwned(entity, field) ? 'user' : entity.provenance?.[field]?.source
    if (source) (result[source] ??= []).push(field)
  }
  return result
}

const squareMeters = (area: number) => Math.round(area * 100) / 100
const r = Math.round

export function roomSummary(scene: Scene, room: Room): Data {
  const plan = planOf(scene, room.levelId)
  const face = plan.faceOf.get(room.id)
  if (!face) return { id: room.id, name: cut(room.name), type: room.type, enclosed: false, set_by: setBy(room) }
  const size = roomSize(scene, plan, face)
  return {
    id: room.id, name: cut(room.name), type: room.type, width: size.width, depth: size.depth, ...(!size.isRectangle && { shape: 'not_rectangle' }),
    area_m2: squareMeters(size.area), next_to: neighbors(scene, plan, face), set_by: setBy(room),
  }
}

function wallSidesOf(scene: Scene, plan: Plan, id: string): { direction: string; sides: Record<string, string[]> } {
  const line = findEntity(scene, 'walls', id) ?? findEntity(scene, 'dividers', id)!
  const [span] = spansOf(plan.levelId, [{ a: line.start, b: line.end, kind: 'walls', id }], null)
  const { start: names } = endNames(span!)
  const direction = names.length > 1 ? 'slanted' : names[0] === 'left' ? 'horizontal' : 'vertical'
  // 벽의 양쪽을 사람이 보는 방향으로 부른다.
  const [one, other] = Math.abs(span!.u.x) >= Math.abs(span!.u.y) ? ['up', 'down'] : ['right', 'left']
  const sides: Record<string, string[]> = { [one!]: [], [other!]: [] }
  for (const edge of plan.edges) {
    if (edge.id !== id) continue
    const isRight = (edge.b.x - edge.a.x) * span!.u.x + (edge.b.y - edge.a.y) * span!.u.y > 0
    const add = (name: string, face: FaceOutline | null) => {
      const label = spaceLabel(scene, plan, face)
      if (!sides[name]!.includes(label)) sides[name]!.push(label)
    }
    add(isRight ? other! : one!, edge.face)
    if (!edge.beyond) add(isRight ? one! : other!, null)
  }
  return { direction, sides }
}

export function openingSummary(scene: Scene, opening: Opening): Data {
  const wall = findEntity(scene, 'walls', opening.position.wallId)
  const plan = wall && planOf(scene, wall.levelId)
  return {
    id: opening.id, kind: opening.kind, width: opening.width, height: opening.height, sill_height: opening.sillHeight, wall: opening.position.wallId,
    ...(wall && plan && { connects: connects(scene, plan, wall.id, openingSpan(wall, opening).center) }), set_by: setBy(opening),
  }
}

const QUARTERS = { 0: 'down', 90: 'left', 180: 'up', 270: 'right' } as const
export function fixtureSummary(scene: Scene, fixture: Fixture): Data {
  const plan = findEntity(scene, 'levels', fixture.levelId) && planOf(scene, fixture.levelId)
  const face = plan && plan.faces.find((f) => faceContains(f, fixture.position))
  return {
    id: fixture.id, name: cut(fixture.name), kind: fixture.kind, room: plan ? spaceLabel(scene, plan, face ?? null) : OUTSIDE,
    width: fixture.size.width, depth: fixture.size.depth, height: fixture.size.height,
    front: front(fixture.rotation), set_by: setBy(fixture),
  }
}
const front = (rotation: number) => QUARTERS[rotation as keyof typeof QUARTERS] ?? `${rotation}도`

/** 놓인 가구나 빈 공간. 가구면 라이브러리의 가구 id와 고른 옵션을 함께 알린다. */
export function placementSummary(scene: Scene, placement: Placement): Data {
  const plan = findEntity(scene, 'levels', placement.levelId) && planOf(scene, placement.levelId)
  const face = plan && plan.faces.find((f) => faceContains(f, placement.position))
  const version = placement.item.type === 'furniture' ? findEntity(scene, 'furnitureVersions', placement.item.variantVersionId) : undefined
  return {
    id: placement.id, name: cut(placement.name), type: placement.item.type,
    ...(version && { furniture_id: version.furnitureId, ...(version.options.length > 0 && { options: Object.fromEntries(version.options.map((o) => [cut(o.name, 40), cut(o.value, 40)])) }) }),
    ...(version?.mount === 'wall' && { mount: 'wall' }), ...(version?.rug && { rug: true }),
    room: plan ? spaceLabel(scene, plan, face ?? null) : OUTSIDE,
    center: { x: placement.position.x, y: placement.position.y }, elevation: placement.position.elevation,
    width: placement.size.width, depth: placement.size.depth, height: placement.size.height, front: front(placement.rotation), set_by: setBy(placement),
  }
}

const FACE_NAMES = { back: 'back', right: 'right', front: 'front', left: 'left' } as const
/** 네 면의 간격과 부딪히는 것. 면의 left와 right는 가구의 앞면을 보고 섰을 때다. */
export function placementClearance(scene: Scene, placement: Placement): Data {
  const named = (kind: Kind, id: string) => {
    const entity = findEntity(scene, kind, id)
    return { kind, id, ...(entity && 'name' in entity && { name: cut(entity.name) }) }
  }
  const gaps = Object.fromEntries(placementGaps(scene, placement).map((g) => [FACE_NAMES[g.face], g.target === null ? null
    : { mm: g.distance, ...(g.overlap && { overlap: true }), to: named(g.target.kind, g.target.id) }]))
  const conflicts = findConflicts(scene, [placement.id]).map((c) => ({
    kind: c.kind, with: c.placementId === placement.id ? named(c.target.kind, c.target.id) : named('placements', c.placementId),
  }))
  return { gaps, conflicts }
}

// ---- 문제 ----

function targetOf(scene: Scene, { kind, id }: { kind: Kind; id: string }): Data {
  const entity = findEntity(scene, kind, id)
  return { kind, id, ...(entity && 'name' in entity && { name: cut(entity.name) }) }
}

/** 문제가 수만 개일 수 있으므로 종류마다 세고 앞의 몇 개만 보여준다. */
export function issueReport(scene: Scene, issues: readonly Issue[], max: number): Data {
  const counts = countBy(issues)
  // 한 종류가 자리를 다 차지하지 않도록 종류마다 돌아가며 고르고, 오류를 앞에 둔다.
  const byCode = new Map<string, Issue[]>()
  for (const issue of issues) {
    const list = byCode.get(issue.code) ?? []
    if (list.length < max) list.push(issue)
    byCode.set(issue.code, list)
  }
  const picked: Issue[] = []
  for (let i = 0; picked.length < max && i < max; i++) for (const list of byCode.values()) if (list[i] && picked.length < max) picked.push(list[i]!)
  picked.sort((a, b) => Number(a.severity === 'warning') - Number(b.severity === 'warning'))
  return {
    total: issues.length, ...(issues.length > 0 && { count_by_code: counts }),
    ...(picked.length > 0 && { shown: picked.map((i) => ({ code: i.code, severity: i.severity, what_to_do: issueTexts[i.code], targets: i.targets.map((t) => targetOf(scene, t)) })) }),
  }
}
export function countBy(issues: readonly Issue[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const { code } of issues) counts[code] = (counts[code] ?? 0) + 1
  return counts
}

// ---- 요약 ----

export function homeSummary({ id, name, scene, lastBatch }: HomeState): Data & { message: string } {
  const all = <T>(items: readonly T[], show: (item: T) => Data) => items.slice(0, SUMMARY).map(show)
  const [rooms, openings, fixtures, placements] = [Object.values(scene.rooms), Object.values(scene.openings), Object.values(scene.fixtures), Object.values(scene.placements)]
  const levels = Object.values(scene.levels)
  const cutOff = [['rooms', rooms], ['openings', openings], ['fixtures', fixtures], ['placements', placements]].filter(([, list]) => list!.length > SUMMARY).map(([kind]) => kind as string)
  const isEmpty = Object.keys(scene.walls).length === 0
  return {
    message: isEmpty ? '아직 벽이 없는 빈 집입니다. edit_home의 add_room으로 첫 방을 만듭니다.'
      : `길이는 mm, 방의 크기는 벽 안쪽 면 사이(안목치수)입니다. 벽의 id와 치수, 정확한 위치는 get_home_details로 봅니다.${
        cutOff.length > 0 ? ` 많아서 앞의 ${SUMMARY}개만 보였습니다(${cutOff.join(', ')}). 나머지는 get_home_details의 kind와 offset으로 봅니다.` : ''}`,
    home: { id, name: cut(name) },
    levels: levels.slice(0, 10).map((l) => ({ id: l.id, name: cut(l.name), ceiling_height: l.ceilingHeight, ...(l.underlay && { has_floorplan_image: true }) })),
    totals: {
      ...Object.fromEntries((['rooms', 'walls', 'openings', 'dividers', 'fixtures', 'placements', 'photos'] as const).map((k) => [k, Object.keys(scene[k]).length])),
    },
    rooms: all(rooms, (x) => roomSummary(scene, x)),
    openings: all(openings, (x) => openingSummary(scene, x)),
    fixtures: all(fixtures, (x) => fixtureSummary(scene, x)),
    ...(placements.length > 0 && { furniture: all(placements, (x) => placementSummary(scene, x)) }),
    issues: issueReport(scene, validateScene(scene), 5),
    ...fixtureReport(fixtureProblems(scene)),
    last_batch: lastBatch && { id: lastBatch.id, label: cut(lastBatch.label, 80), by: lastBatch.actor.type === 'agent' ? cut(lastBatch.actor.name) : 'user' },
  }
}

// ---- 상세 ----

function roomDetail(scene: Scene, room: Room): Data {
  const plan = planOf(scene, room.levelId)
  const face = plan.faceOf.get(room.id)
  const photos = Object.values(scene.photos).filter((p) => p.roomId === room.id).length
  return {
    ...roomSummary(scene, room),
    ...(face && {
      inner_edges: (({ left, right, up, down }) => ({ left: r(left), right: r(right), up: r(up), down: r(down) }))(roomSize(scene, plan, face)),
      walls: (['left', 'right', 'up', 'down', null] as const).flatMap((side) =>
        spansOf(plan.levelId, plan.edges.filter((e) => e.face === face && e.side === side), face).map((span) => {
          const visible = visibleFace(scene, plan, span)
          return {
            side: side ?? 'slanted', visible_length: Math.max(0, r(visible.to - visible.from)), ids: span.parts.map((p) => p.id),
            ...(span.parts.some((p) => p.kind === 'dividers') && { has_divider: true }),
          }
        })),
    }),
    floor_color: room.floorColor ?? null, wall_color: room.wallColor ?? null, ceiling_color: room.ceilingColor ?? null,
    ...(photos > 0 && { photos }), sources: sources(room),
  }
}

function lineDetail(scene: Scene, kind: LineKind, id: string): Data {
  const line = findEntity(scene, kind, id)!
  const plan = planOf(scene, line.levelId)
  const base = { id, ...wallSidesOf(scene, plan, id), start: line.start, end: line.end, center_length: r(distance(line.start, line.end)) }
  if (!('thickness' in line)) return { ...base, sources: sources(line) }
  const { left, right } = wallLengths(scene, line, [id])
  return {
    ...base, inner_length: r(Math.min(left.length, right.length)), thickness: line.thickness, height: line.height ?? 'ceiling',
    openings: Object.values(scene.openings).filter((o) => o.position.wallId === id).map((o) => o.id).slice(0, 20), sources: sources(line),
  }
}

/** 방에서 본 벽의 끝에서 문·창까지의 거리. 문·창을 옮길 때의 at과 같은 기준이다. */
function openingDetail(scene: Scene, opening: Opening): Data {
  const wall = findEntity(scene, 'walls', opening.position.wallId)
  const base = { ...openingSummary(scene, opening), sources: sources(opening) }
  if (!wall) return base
  const plan = planOf(scene, wall.levelId)
  const { center } = openingSpan(wall, opening)
  const [here] = edgesAt(plan, wall.id, center)
  const pieces = here ? plan.edges.filter((e) => e.id === wall.id && e.face === here.face && e.beyond === here.beyond) : [{ a: wall.start, b: wall.end, kind: 'walls' as const, id: wall.id }]
  const span = spansOf(plan.levelId, pieces, null).find((s) => {
    const t = (center.x - s.start.x) * s.u.x + (center.y - s.start.y) * s.u.y
    return t >= -1 && t <= s.length + 1
  })
  if (!span) return base
  const visible = visibleFace(scene, plan, span)
  const t = (center.x - span.start.x) * span.u.x + (center.y - span.start.y) * span.u.y
  const names = endNames(span)
  const isForward = (wall.end.x - wall.start.x) * span.u.x + (wall.end.y - wall.start.y) * span.u.y > 0
  const { swing } = opening
  const opensTo = () => {
    const isRight = (swing!.side === 'right') === isForward
    if (!here) return OUTSIDE
    const faceIsRight = (here.b.x - here.a.x) * span.u.x + (here.b.y - here.a.y) * span.u.y > 0
    return spaceLabel(scene, plan, faceIsRight === isRight ? here.face : here.beyond)
  }
  return {
    ...base,
    distance_from_ends: { [names.start[0]!]: r(t - opening.width / 2 - visible.from), [names.end[0]!]: r(visible.to - t - opening.width / 2) },
    ...(swing && opening.kind === 'door' && { opens_to: opensTo(), hinge: ((swing.hinge === 'start') === isForward ? names.start : names.end)[0] }),
  }
}

function fixtureDetail(scene: Scene, fixture: Fixture): Data {
  return { ...fixtureSummary(scene, fixture), center: fixture.position, rotation: fixture.rotation, sources: sources(fixture) }
}

function placementDetail(scene: Scene, placement: Placement): Data {
  return { ...placementSummary(scene, placement), rotation: placement.rotation, ...placementClearance(scene, placement), sources: sources(placement) }
}

const shown = ['rooms', 'walls', 'openings', 'dividers', 'fixtures', 'placements'] as const
type Shown = (typeof shown)[number]
function detail(scene: Scene, kind: Shown, id: string): Data {
  switch (kind) {
    case 'rooms': return roomDetail(scene, findEntity(scene, kind, id)!)
    case 'walls': case 'dividers': return lineDetail(scene, kind, id)
    case 'openings': return openingDetail(scene, findEntity(scene, kind, id)!)
    case 'fixtures': return fixtureDetail(scene, findEntity(scene, kind, id)!)
    case 'placements': return placementDetail(scene, findEntity(scene, kind, id)!)
  }
}

/** 방 하나에 딸린 것들 */
function around(scene: Scene, room: Room): { kind: Shown; id: string }[] {
  const plan = planOf(scene, room.levelId)
  const face = plan.faceOf.get(room.id)
  const lines = new Map(plan.edges.filter((e) => e.face === face).map((e) => [e.id, e.kind]))
  const label = roomLabel(scene, room)
  return [
    { kind: 'rooms', id: room.id },
    ...[...lines].map(([id, kind]) => ({ kind, id })),
    ...Object.values(scene.openings).filter((o) => lines.has(o.position.wallId) && (openingSummary(scene, o).connects as string[]).includes(label)).map((o) => ({ kind: 'openings' as const, id: o.id })),
    ...Object.values(scene.fixtures).filter((f) => face && f.levelId === room.levelId && faceContains(face, f.position)).map((f) => ({ kind: 'fixtures' as const, id: f.id })),
    ...Object.values(scene.placements).filter((p) => face && p.levelId === room.levelId && faceContains(face, p.position)).map((p) => ({ kind: 'placements' as const, id: p.id })),
  ]
}

export function homeDetails(
  { scene }: HomeState, { kind, room, ids, offset = 0 }: { kind?: (typeof detailKinds)[number] | undefined; room?: Room | undefined; ids?: readonly string[] | undefined; offset?: number | undefined },
): Data & { message: string } {
  const guide = '길이는 mm. start와 end는 벽 중심선의 좌표(x는 오른쪽, y는 아래쪽으로 커진다), inner_length와 visible_length는 안쪽 면에서 잰 길이입니다.'
  if (kind === 'issues') {
    const issues = validateScene(scene)
    const page = issues.slice(offset, offset + PAGE)
    return { message: `구조 문제 ${issues.length}개 중 ${page.length}개입니다.`, ...issueReport(scene, page, PAGE), total: issues.length, ...next(issues.length, offset) }
  }
  const wanted: { kind: Shown; id: string }[] = room ? around(scene, room).filter((e) => !kind || e.kind === kind)
    : kind ? Object.keys(scene[kind]).map((id) => ({ kind, id })) : []
  const missing: string[] = []
  for (const id of ids ?? []) {
    const found = shown.find((k) => findEntity(scene, k, id))
    if (found) wanted.push({ kind: found, id })
    else missing.push(cut(id))
  }
  const page = wanted.slice(offset, offset + PAGE)
  const result: Partial<Record<Shown, Data[]>> = {}
  for (const item of page) (result[item.kind] ??= []).push(detail(scene, item.kind, item.id))
  return {
    message: missing.length > 0 ? `${guide} not_found의 id는 집에 없습니다. get_home에서 id를 다시 확인합니다.` : wanted.length === 0 ? '해당하는 요소가 없습니다.' : guide,
    ...result, ...(missing.length > 0 && { not_found: missing }), total: wanted.length, ...next(wanted.length, offset),
  }
}
const next = (total: number, offset: number) => (offset + PAGE < total ? { next_offset: offset + PAGE } : {})

export const kindOf = (scene: Scene, id: string): Kind | undefined => kinds.find((k) => findEntity(scene, k, id))
