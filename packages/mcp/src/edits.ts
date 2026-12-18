import {
  SceneError, bodyOutline, carryStacked, placeAgainstWall, placeBeside, stackElevation, type FurnitureVersion, type RelativePlacement, createId, distance, faceContains, findEntity, interiorPoint, isUserOwned, joinPoint, kinds, openingPosition, openingSpan, runEdits, wallHeight,
  type Actor, type Edit, type Editor, type EntityPatch, type FaceOutline, type Fixture, type Kind, type LineKind, type LineRef, type Opening,
  type Permissions, type Point, type Room, type Scene, type Size, type Skip, type Wall,
} from '@home-renderer/scene-core'
import { INPUT_LIMITS, MAX_COORDINATE, type EditOf, type Place, type Side, type ToolEdit, type WallRef } from './input.ts'
import {
  EditProblem, OUTSIDE, edgesAt, endNames, freeRanges, innerLine, isUneven, planOf, pointAt, roomSize, sameName, spaceLabel, spansOf, thicknessOf, visibleFace,
  type Plan, type Span,
} from './plan.ts'

/**
 * 사람이 말하는 수준의 편집을 scene-core의 편집 명령으로 바꾼다.
 * 좌표는 모두 실행하는 순간의 editor.scene에서 구한다. 그래서 바뀐 장면에서 다시 실행해도 맞는 자리에 놓인다.
 */

/** 여러 편집이 함께 쓰는 것. 실행할 때마다 새로 만든다. */
export interface RunContext {
  actor: Actor
  /** 에이전트가 보낸 허용 목록 그대로. 도구는 여기에 아무것도 더하지 않는다. */
  allow: Required<Permissions>
  /** 이 요청에서 붙인 별명 */
  refs: Map<string, { kind: Kind; id: string }>
  /** 실제로 실행해 보니 일부만 되어, 다시 실행하면서 통째로 건너뛸 편집과 그 이유 */
  refused: ReadonlyMap<number, Skip>
  /** 허용이 없어 통째로 하지 않은 편집. runEdits의 skipped와 합쳐 보여준다. */
  skipped: (Skip & { edit: number })[]
  created: { edit: number; kind: Kind; id: string }[]
  /** 시킨 대로 했지만 알아 둘 것이 있는 편집 */
  notes: { edit: number; note: string; [data: string]: unknown }[]
  /** 지금 실행하는 편집의 순서 */
  edit: number
  /** 실패한 편집이 남긴 안내 자료 */
  problem: SceneError | null
  furniture: FurnitureSupply
}

/** 가구 편집이 쓰는 것. 라이브러리는 기다림이 필요해서, 놓을 사본은 실행하기 전에 편집 순서별로 구해 둔다. */
export interface FurnitureSupply {
  versions: ReadonlyMap<number, FurnitureVersion>
  mountElevation(version: FurnitureVersion, ceiling: number): number
}
export const NO_FURNITURE: FurnitureSupply = { versions: new Map(), mountElevation: () => 0 }

export function newContext(actor: Actor, { overwrite = [], remove = [] }: Permissions, refused: ReadonlyMap<number, Skip> = new Map(), furniture = NO_FURNITURE): RunContext {
  return {
    // 요청 도중에 허용이 늘면 뒤의 편집이 사용자 값을 말없이 바꾸므로, 실수로도 더할 수 없게 얼린다.
    actor, allow: Object.freeze({ overwrite: Object.freeze([...overwrite]), remove: Object.freeze([...remove]) }),
    refused, refs: new Map(), skipped: [], created: [], notes: [], edit: 0, problem: null, furniture,
  }
}

const WALL = 100
const OPENINGS: Record<Opening['kind'], { width: number; height: number; sillHeight: number }> = {
  door: { width: 900, height: 2100, sillHeight: 0 },
  'sliding-door': { width: 1600, height: 2100, sillHeight: 0 },
  window: { width: 1500, height: 1200, sillHeight: 900 },
  passage: { width: 900, height: 2100, sillHeight: 0 },
}
const FIXTURES: Record<Fixture['kind'], Size & { name: string }> = {
  'kitchen-counter': { name: '싱크대', width: 1800, depth: 600, height: 850 },
  'tall-cabinet': { name: '키큰장', width: 600, depth: 600, height: 2100 },
  toilet: { name: '변기', width: 400, depth: 700, height: 750 },
  washbasin: { name: '세면대', width: 600, depth: 480, height: 850 },
  bathtub: { name: '욕조', width: 1500, depth: 700, height: 550 },
  'shower-partition': { name: '샤워 칸막이', width: 900, depth: 10, height: 2000 },
  'built-in-storage': { name: '붙박이장', width: 1800, depth: 600, height: 2300 },
  other: { name: '설비', width: 600, depth: 600, height: 900 },
}
const VECTORS: Record<Side, Point> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, up: { x: 0, y: -1 }, down: { x: 0, y: 1 } }
const NAMES: Record<Side, string> = { left: '왼쪽(left)', right: '오른쪽(right)', up: '위쪽(up)', down: '아래쪽(down)' }

/**
 * 편집들을 실행한다. scene-core에는 에이전트가 보낸 허용 목록만 넘긴다.
 * 통째로 해야 하는 편집은 미리 세어 보고 하지만, 그래도 실제로 건너뛴 것이 나오면 절반만 적용된 것이다.
 * 실행 중에는 되돌릴 수 없으므로, 그 편집을 빼고 원래 장면에서 처음부터 다시 실행한다.
 * count는 시험에서 세는 쪽이 틀린 경우를 만들 때만 바꾼다.
 */
export function execute(
  scene: Scene, edits: readonly ToolEdit[], { actor, label, allow, furniture = NO_FURNITURE }: { actor: Actor; label: string; allow: Permissions; furniture?: FurnitureSupply }, count = missingPermissions,
) {
  const refused = new Map<number, Skip>()
  for (;;) {
    const context = newContext(actor, allow, refused, furniture)
    const ran = runEdits(scene, { actor, label, allow: context.allow, id: createId() }, compile(edits, context, count))
    const halves = ran.ok ? ran.result.skipped.filter((s) => isBlocked(s) && COMPOSITE.includes(edits[s.edit]!.action) && !refused.has(s.edit)) : []
    if (halves.length === 0) return { ran, context }
    // 뒤의 것은 앞의 편집이 절반만 되어 생겼을 수 있으므로 맨 앞의 편집만 뺀다.
    const { edit } = halves[0]!
    const mine = halves.filter((s) => s.edit === edit)
    refused.set(edit, { ...mine[0]!, needs: merge(mine.map((s) => s.needs!)) })
  }
}

/** 허용이 없어 하지 않은 것인지. 열린 벽 끝을 잇는 것은 덤이라, 못 해도 편집을 막지 않는다. */
const isBlocked = (skip: Skip) => skip.needs !== undefined && skip.action !== 'join'

function merge(needs: readonly Required<Permissions>[]): Required<Permissions> {
  const unique = <T>(items: readonly T[]) => [...new Map(items.map((i) => [JSON.stringify(i), i])).values()]
  return { overwrite: unique(needs.flatMap((n) => n.overwrite)), remove: unique(needs.flatMap((n) => n.remove)) }
}

export function compile(edits: readonly ToolEdit[], context: RunContext, count = missingPermissions): Edit[] {
  return edits.map((edit, index) => (editor) => {
    const before = editor.scene
    try {
      context.edit = index
      const refusal = context.refused.get(index)
      if (refusal) { context.skipped.push({ ...refusal, edit: index }); return }
      for (const part of separate(edit)) {
        if (COMPOSITE.includes(part.action)) runWhole(part, editor, context, count)
        else run(part, editor, context)
      }
    } catch (error) {
      if (error instanceof SceneError) context.problem = error
      throw error
    }
    for (const kind of kinds) {
      if (before[kind] === editor.scene[kind]) continue
      for (const id of Object.keys(editor.scene[kind])) if (!Object.hasOwn(before[kind], id)) context.created.push({ edit: index, kind, id })
    }
  })
}

/**
 * 명령 여러 개로 이루어졌거나, 서로 맞아야 하는 값(자리와 방향, 자리와 폭)을 함께 바꾸는 편집.
 * 일부만 되면 설비가 벽에 묻히는 것처럼 어중간하게 남으므로 전부 하거나 전부 하지 않는다.
 */
const COMPOSITE: readonly ToolEdit['action'][] = [
  'add_room', 'split_room', 'join_rooms', 'update_wall', 'remove', 'update_opening', 'move_fixture', 'update_fixture', 'move_furniture',
]

/** 서로 상관없는 값은 따로 실행한다. 사용자가 이름을 정해 두었다고 크기까지 못 바꾸지 않게 한다. */
function separate(edit: ToolEdit): ToolEdit[] {
  if (edit.action !== 'update_fixture') return [edit]
  const { name, kind, size, elevation, ...base } = edit
  const parts = [given({ name }), given({ kind }), given({ size, elevation })].filter((p) => Object.keys(p).length > 0)
  return parts.length === 0 ? [edit] : parts.map((p) => ({ ...base, ...p }) as ToolEdit)
}

/** 모자란 허용이 있으면 아무것도 하지 않고 알린다. 없으면 보낸 허용 그대로 실행한다. */
function runWhole(edit: ToolEdit, editor: Editor, context: RunContext, count: typeof missingPermissions) {
  const missing = count(edit, editor.scene, context)
  if (missing) context.skipped.push({ ...missing, edit: context.edit })
  else run(edit, editor, context)
}

/**
 * 편집을 통째로 하는 데 모자란 허용. 없으면 null.
 *
 * 하나씩 알려주면 에이전트가 사용자에게 여러 번 되물어야 하므로, 모자란 것을 허용했다고 치고 다시 실행하며 끝까지 센다.
 * 허용을 더하는 것은 여기서 버리는 사본뿐이다. 사용자가 시키지 않은 것을 허용한 결과이므로,
 * 사본의 장면, 변경, 새 id는 밖으로 내보내지 않고 건너뛴 이유와 허용 목록만 돌려준다. 그래서 editor가 아니라 장면을 받는다.
 */
function missingPermissions(edit: ToolEdit, scene: Scene, context: RunContext): Skip | null {
  let needs = merge([])
  let first: Skip | null = null
  for (let round = 0; round < 10; round++) {
    const trial: RunContext = { ...newContext(context.actor, merge([context.allow, needs]), new Map(), context.furniture), refs: new Map(context.refs), edit: context.edit }
    const done = runEdits(scene, { actor: context.actor, label: '', allow: trial.allow }, [(editor) => {
      try { run(edit, editor, trial) } catch (error) {
        if (error instanceof SceneError) trial.problem = error
        throw error
      }
    }])
    if (!done.ok) throw trial.problem ?? new SceneError(done.code === 'EXISTS' ? 'INVALID' : done.code, done.reason)
    const blocked = done.result.skipped.filter(isBlocked)
    if (blocked.length === 0) break
    first ??= blocked[0]!
    needs = merge([needs, ...blocked.map((s) => s.needs!)])
  }
  return first && { ...first, needs }
}

function run(edit: ToolEdit, editor: Editor, context: RunContext) {
  const handler = handlers[edit.action] as (edit: ToolEdit, editor: Editor, context: RunContext) => void
  handler(edit, editor, context)
}

// ---- 찾기 ----

const roomList = (scene: Scene) => {
  const rooms = Object.values(scene.rooms)
  return { rooms: rooms.slice(0, 30).map((r) => ({ id: r.id, name: r.name.slice(0, INPUT_LIMITS.name) })), ...(rooms.length > 30 && { rooms_total: rooms.length }) }
}

function findRoom({ scene }: Editor, { refs }: RunContext, text: string): Room {
  const ref = refs.get(text)
  const known = findEntity(scene, 'rooms', ref?.kind === 'rooms' ? ref.id : text)
  if (known) return known
  const named = Object.values(scene.rooms).filter((r) => sameName(r.name, text))
  if (named.length === 1) return named[0]!
  if (named.length > 1) throw new EditProblem('이름이 같은 방이 여럿입니다. 이름 대신 아래의 id로 적습니다.', { candidates: named.slice(0, 10).map((r) => r.id) })
  throw new EditProblem('그런 방이 없습니다. 아래에 있는 방의 id나 이름으로 적습니다.', roomList(scene), 'NOT_FOUND')
}

function faceOf(editor: Editor, room: Room): { plan: Plan; face: FaceOutline } {
  const plan = planOf(editor.scene, room.levelId)
  const face = plan.faceOf.get(room.id)
  if (!face) throw new EditProblem('방을 둘러싼 벽이 끊겨 있어 방의 자리를 알 수 없습니다. 먼저 벽을 이어 방을 닫습니다.', { room: room.id })
  return { plan, face }
}

function findLevel({ scene }: Editor, id: string | undefined): string {
  const levels = Object.keys(scene.levels)
  if (id !== undefined && findEntity(scene, 'levels', id)) return id
  if (id === undefined && levels.length === 1) return levels[0]!
  throw new EditProblem(levels.length === 0 ? '집에 층이 없습니다.' : 'level에 아래 층 id 가운데 하나를 적습니다.', { levels: levels.slice(0, 10) }, 'NOT_FOUND')
}

function findElement<K extends Kind>(editor: Editor, { refs }: RunContext, text: string, allowed: readonly K[]): { kind: K; id: string } {
  const ref = refs.get(text)
  const id = ref && (allowed as readonly Kind[]).includes(ref.kind) ? ref.id : text
  const kind = allowed.find((k) => findEntity(editor.scene, k, id))
  if (kind) return { kind, id }
  throw new EditProblem('그런 요소가 없습니다. id는 get_home이나 get_home_details의 결과에서 그대로 옮겨 적습니다.', { looked_for: allowed }, 'NOT_FOUND')
}

/** 벽을 좁혀 고를 수 있도록 후보를 보여준다. */
const spanCandidates = (editor: Editor, plan: Plan, spans: readonly Span[]) => ({
  candidates: spans.slice(0, 8).map((span) => {
    const visible = visibleFace(editor.scene, plan, span)
    const middle = pointAt(span, span.length / 2)
    return { ids: span.parts.slice(0, 10).map((p) => p.id), visible_length: Math.round(visible.to - visible.from), middle: { x: Math.round(middle.x), y: Math.round(middle.y) } }
  }),
})

/** 사람이 부르는 벽을 찾는다. 하나로 정해지지 않으면 고르지 않고 후보를 알린다. 짐작으로 엉뚱한 벽을 고치지 않기 위해서다. */
function findSpans(editor: Editor, context: RunContext, ref: WallRef): { plan: Plan; spans: Span[] } {
  const { scene } = editor
  const { id: wanted, between, room: roomText, side } = typeof ref === 'string' ? { id: ref } : ref
  const line = wanted === undefined ? null : findElement(editor, context, wanted, ['walls', 'dividers'] as const)
  if (!between && roomText === undefined) {
    const { levelId, start, end } = findEntity(scene, line!.kind, line!.id)!
    const spans = spansOf(levelId, [{ a: start, b: end, ...line! }], null)
    return { plan: planOf(scene, levelId), spans }
  }
  const rooms = [...(between ?? []).filter((r) => r !== OUTSIDE), ...(roomText === undefined ? [] : [roomText])].map((r) => findRoom(editor, context, r))
  if (rooms.length === 0) throw new EditProblem('between에는 방을 적어도 하나 적습니다.')
  const { plan, face } = faceOf(editor, rooms[0]!)
  const own = plan.edges.filter((e) => e.face === face)
  let edges = own
  if (between) {
    const other = between.includes(OUTSIDE) ? null : faceOf(editor, rooms[1]!).face
    if (other === face) throw new EditProblem('between의 두 방이 같은 공간입니다. 서로 다른 방을 적습니다.')
    edges = edges.filter((e) => e.beyond === other)
    if (edges.length === 0) throw new EditProblem('두 방은 벽을 사이에 두고 맞닿아 있지 않습니다. 첫 번째 방과 맞닿은 곳은 아래와 같습니다.', { next_to: neighbors(scene, plan, face) })
  }
  if (roomText !== undefined) {
    const { face: facing } = faceOf(editor, rooms.at(-1)!)
    const mine = facing === face ? edges : plan.edges.filter((e) => e.face === facing && edges.some((o) => o.a === e.b && o.b === e.a))
    edges = side ? mine.filter((e) => e.side === side) : mine
    if (edges.length === 0) throw new EditProblem(`이 방의 ${side ? NAMES[side] : ''}에는 그런 벽이 없습니다. 이 방의 벽은 아래와 같습니다.`, { sides: neighbors(scene, plan, facing) })
    if (line) edges = edges.filter((e) => e.id === line.id)
    if (edges.length === 0) throw new EditProblem('id의 벽은 이 방의 그쪽에 있지 않습니다.', { sides: neighbors(scene, plan, facing) })
    return { plan, spans: spansOf(plan.levelId, edges, facing) }
  }
  if (line) edges = edges.filter((e) => e.id === line.id)
  if (edges.length === 0) throw new EditProblem('id의 벽은 두 방 사이에 있지 않습니다.')
  return { plan, spans: spansOf(plan.levelId, edges, null) }
}

function findSpan(editor: Editor, context: RunContext, ref: WallRef): { plan: Plan; span: Span } {
  const { plan, spans } = findSpans(editor, context, ref)
  if (spans.length > 1) {
    throw new EditProblem('해당하는 벽이 여럿입니다. 아래 후보의 id를 골라 {room, side, id}나 {between, id}처럼 함께 적습니다.', spanCandidates(editor, plan, spans))
  }
  return { plan, span: spans[0]! }
}

/** 방의 한쪽에 있는 벽. wallId로 좁힐 수 있다. */
const findSide = (editor: Editor, context: RunContext, room: string, side: Side, wallId?: string) =>
  findSpan(editor, context, { room, side, ...(wallId !== undefined && { id: wallId }) })

/** 방의 네 방향에 무엇이 있는지 */
export function neighbors(scene: Scene, plan: Plan, face: FaceOutline): Partial<Record<Side | 'slanted', string[]>> {
  const result: Partial<Record<Side | 'slanted', string[]>> = {}
  for (const e of plan.edges) {
    if (e.face !== face) continue
    const list = (result[e.side ?? 'slanted'] ??= [])
    const label = spaceLabel(scene, plan, e.beyond)
    if (!list.includes(label)) list.push(label)
  }
  return result
}

// ---- 자리 정하기 ----

/** 구간에서 from이 가리키는 끝 */
function endOf(span: Span, from: Side): 'start' | 'end' {
  const names = endNames(span)
  if (names.start.includes(from)) return 'start'
  if (names.end.includes(from)) return 'end'
  throw new EditProblem(`이 벽의 양 끝은 ${[...names.start, ...names.end].join(', ')}입니다. ${from} 대신 그 가운데 하나를 적습니다.`)
}

/** at이 가리키는 시작 위치(t). at이 없으면 가운데에 가장 가까운 빈자리면 되고(exact가 아니다), 있으면 정확히 그 자리여야 한다. */
function wantedAt(span: Span, visible: { from: number; to: number }, width: number, at: Place | undefined) {
  const wanted = at === undefined || at === 'center' ? (visible.from + visible.to - width) / 2
    : endOf(span, at.from) === 'start' ? visible.from + at.distance : visible.to - at.distance - width
  return { wanted, exact: at !== undefined }
}

/** 폭이 width인 것을 놓을 시작 위치(t)를 빈자리에서 정한다. */
function choosePlace(
  span: Span, visible: { from: number; to: number }, free: readonly { from: number; to: number }[], width: number,
  { wanted, exact }: { wanted: number; exact: boolean }, what: string,
): number {
  const fits = free.map((f) => ({ from: Math.ceil(f.from - 0.5), to: Math.floor(f.to + 0.5) })).filter((f) => f.to - f.from >= width)
  const widest = Math.max(0, ...free.map((f) => Math.floor(f.to - f.from + 0.5)))
  if (fits.length === 0) {
    throw new EditProblem(`이 벽에는 폭 ${width}mm인 ${what} 들어갈 빈자리가 없습니다. 가장 넓은 빈자리는 ${widest}mm입니다. width를 줄이거나 다른 벽에 놓습니다.`)
  }
  const nearest = fits.map((f) => Math.max(f.from, Math.min(f.to - width, Math.round(wanted))))
    .reduce((a, b) => (Math.abs(b - wanted) < Math.abs(a - wanted) ? b : a))
  if (!exact || Math.abs(nearest - wanted) <= 1) return nearest
  const [from] = endNames(span).start
  throw new EditProblem('그 자리는 벽 밖이거나 다른 것과 겹칩니다. at에 {from, distance}를 아래 범위에서 골라 적거나 at을 빼면 빈자리에 놓입니다.', {
    free: fits.slice(0, 8).map((f) => ({ from, distance_min: Math.max(0, Math.round(f.from - visible.from)), distance_max: Math.round(f.to - width - visible.from) })),
  })
}

type Shape = Pick<Opening, 'width' | 'height' | 'sillHeight'>

/** 문·창의 자리. place에는 at이나, 구간에서 잰 중심(middle)을 준다. */
function placeOpening(
  editor: Editor, plan: Plan, span: Span, shape: Shape, place: { at: Place | undefined } | { middle: number; exact: boolean }, ignoreId?: string,
): Opening['position'] {
  const { scene } = editor
  if (!span.parts.some((p) => p.kind === 'walls')) throw new EditProblem('여기에는 벽이 없고 경계선만 있습니다. 문·창은 벽에만 낼 수 있습니다.')
  const free = freeRanges(scene, plan, span, shape, ignoreId)
  const visible = visibleFace(scene, plan, span)
  const wanted = 'middle' in place ? { wanted: place.middle - shape.width / 2, exact: place.exact } : wantedAt(span, visible, shape.width, place.at)
  const t = choosePlace(span, visible, free, shape.width, wanted, '문·창이')
  const { wallId } = free.find((f) => t >= f.from - 1 && t + shape.width <= f.to + 1)!
  const wall = findEntity(scene, 'walls', wallId)!
  const along = (p: Point) => (p.x - span.start.x) * span.u.x + (p.y - span.start.y) * span.u.y
  const [a, b] = [along(wall.start), along(wall.end)]
  return openingPosition(wall, Math.max(0, Math.round(b > a ? t - a : a - t - shape.width)), shape.width)
}

const centerOf = (scene: Scene, position: Opening['position'], width: number) => openingSpan(findEntity(scene, 'walls', position.wallId)!, { position, width }).center

/** 문이 열리는 쪽과 경첩을 벽의 방향으로 바꾼다. */
function swingFor(
  editor: Editor, context: RunContext, position: Opening['position'], width: number, current: Opening['swing'],
  { opens_to, hinge }: { opens_to?: string | undefined; hinge?: Side | undefined },
): NonNullable<Opening['swing']> {
  const { scene } = editor
  const wall = findEntity(scene, 'walls', position.wallId)!
  const swing = { hinge: 'start' as const, side: 'left' as const, ...current }
  const [direction] = spansOf(wall.levelId, [{ a: wall.start, b: wall.end, kind: 'walls', id: wall.id }], null)
  const isForward = direction!.start === wall.start
  const result: NonNullable<Opening['swing']> = { ...swing }
  if (hinge) result.hinge = (endOf(direction!, hinge) === 'start') === isForward ? 'start' : 'end'
  if (opens_to !== undefined) {
    const plan = planOf(scene, wall.levelId)
    const center = centerOf(scene, position, width)
    const here = edgesAt(plan, wall.id, center)
    const face = opens_to === OUTSIDE ? null : faceOf(editor, findRoom(editor, context, opens_to)).face
    const edge = here.find((e) => e.face === face) ?? here.find((e) => e.beyond === face)
    if (!edge) throw new EditProblem('opens_to의 방은 이 문과 맞닿아 있지 않습니다. 이 문의 양쪽은 아래와 같습니다.', { connects: connects(scene, plan, wall.id, center) })
    const isRight = (edge.b.x - edge.a.x) * (wall.end.x - wall.start.x) + (edge.b.y - edge.a.y) * (wall.end.y - wall.start.y) > 0
    result.side = isRight === (edge.face === face) ? 'right' : 'left'
  }
  return result
}

/** 벽 위의 한 점 양쪽에 있는 공간 */
export function connects(scene: Scene, plan: Plan, wallId: string, p: Point): string[] {
  const spaces = new Set(edgesAt(plan, wallId, p).slice(0, 2).flatMap((e) => [e.face, e.beyond]))
  return [...spaces].slice(0, 2).map((face) => spaceLabel(scene, plan, face))
}

const onlyDoors = () => { throw new EditProblem('opens_to와 hinge는 여닫이문(door)에만 쓸 수 있습니다.') }

/** 벽에 붙인 설비의 자리와 방향 */
function placeFixture(
  editor: Editor, context: RunContext,
  e: { room?: string | undefined; against?: Side | undefined; wall?: WallRef | undefined; at?: Place | undefined; gap?: number | undefined },
  size: Size, elevation: number, ignoreId?: string,
): { levelId: string; position: Fixture['position']; rotation: number } {
  const { scene } = editor
  let found = e.against ? findSide(editor, context, e.room!, e.against, typeof e.wall === 'string' ? e.wall : e.wall?.id) : findSpan(editor, context, e.wall!)
  if (!found.span.facing) {
    // 어느 쪽 면에 붙일지 정한다.
    const face = e.room !== undefined ? faceOf(editor, findRoom(editor, context, e.room)).face : null
    const around = [...new Set(found.plan.edges.filter((x) => found.span.parts.some((p) => p.id === x.id)).map((x) => x.face))]
    if (!face && around.length !== 1) throw new EditProblem('벽의 어느 쪽에 붙일지 room도 적습니다.', { rooms: around.map((f) => spaceLabel(scene, found.plan, f)) })
    const facing = face ?? around[0]!
    if (!around.includes(facing)) throw new EditProblem('이 벽은 그 방에 있지 않습니다.', { rooms: around.map((f) => spaceLabel(scene, found.plan, f)) })
    const own = found.plan.edges.filter((x) => x.face === facing && found.span.parts.some((p) => p.id === x.id))
    const spans = spansOf(found.plan.levelId, own, facing)
    if (spans.length > 1) throw new EditProblem('방이 이 벽의 여러 곳에 닿아 있습니다. {room, against}로 적습니다.', spanCandidates(editor, found.plan, spans))
    found = { plan: found.plan, span: spans[0]! }
  }
  const { plan, span } = found
  const visible = visibleFace(scene, plan, span)
  const { u } = span
  const n = visible.side === 'left' ? { x: u.y, y: -u.x } : { x: -u.y, y: u.x }
  const half = thicknessOf(scene, span) / 2
  const local = (p: Point) => {
    const [x, y] = [p.x - span.start.x, p.y - span.start.y]
    return { t: x * u.x + y * u.y, n: x * n.x + y * n.y - half }
  }
  const gap = e.gap ?? 0
  // 자리를 정해 주지 않았을 때만 다른 설비와 문을 피한다.
  const taken = e.at !== undefined ? [] : [
    ...Object.values(scene.fixtures).filter((f) => f.levelId === plan.levelId && f.id !== ignoreId
      && f.position.elevation < elevation + size.height && elevation < f.position.elevation + f.size.height)
      .map((f) => bodyOutline(f).map(local)).filter((c) => Math.max(...c.map((p) => p.n)) > gap + 1 && Math.min(...c.map((p) => p.n)) < gap + size.depth - 1)
      .map((c) => [Math.min(...c.map((p) => p.t)), Math.max(...c.map((p) => p.t))] as const),
    ...Object.values(scene.openings).filter((o) => o.sillHeight < elevation + Math.min(size.height, 300) && span.parts.some((p) => p.id === o.position.wallId))
      .map((o) => { const { t } = local(centerOf(scene, o.position, o.width)); return [t - o.width / 2, t + o.width / 2] as const }),
  ]
  const free: { from: number; to: number }[] = []
  let from = visible.from
  for (const [a, b] of taken.sort((p, q) => p[0] - q[0])) {
    if (a > from) free.push({ from, to: Math.min(a, visible.to) })
    from = Math.max(from, b)
  }
  if (visible.to > from) free.push({ from, to: visible.to })
  const t = choosePlace(span, visible, free, size.width, wantedAt(span, visible, size.width, e.at), '설비가') + size.width / 2
  const p = pointAt(span, t)
  const away = half + gap + size.depth / 2
  const degrees = (Math.atan2(-n.x, n.y) * 180) / Math.PI
  return {
    levelId: plan.levelId, rotation: ((Math.round(degrees * 100) / 100) % 360 + 360) % 360,
    position: { x: Math.round(p.x + n.x * away) + 0, y: Math.round(p.y + n.y * away) + 0, elevation },
  }
}

// ---- 편집 ----

const label = <K extends Kind>(context: RunContext, ref: string | undefined, kind: K, id: string) => { if (ref !== undefined) context.refs.set(ref, { kind, id }) }
/** undefined는 "지운다"는 뜻이 되므로, 적지 않은 항목은 아예 넣지 않는다. */
const given = <T extends object>(fields: T): { [F in keyof T]?: Exclude<T[F], undefined> } =>
  Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as { [F in keyof T]?: Exclude<T[F], undefined> }
const orNone = <T>(value: T | null): T | undefined => value ?? undefined

const drawWall = (editor: Editor, levelId: string, start: Point, end: Point, thickness: number, height?: number): string => {
  const id = createId()
  editor.draw('walls', { id, levelId, start, end, thickness, ...(height !== undefined && { height }) })
  return id
}

function addRoom(editor: Editor, context: RunContext, e: EditOf<'add_room'>) {
  const { scene } = editor
  const t = e.wall_thickness ?? WALL
  const grow = (e.size_basis ?? 'inner') === 'inner' ? t : 0
  const missing = (what: string) => new EditProblem(`${what}를 적습니다. 단위는 mm입니다.`)
  let levelId: string
  /** 새 방의 벽 중심선이 이루는 네모 */
  let box: Box
  if (e.attach) {
    const { room, side, align = 'start', offset = 0, wall } = e.attach
    if (e.at) throw new EditProblem('attach와 at은 함께 쓸 수 없습니다. 하나만 적습니다.')
    const { plan, span } = findSide(editor, context, room, side, wall)
    levelId = plan.levelId
    const beside = side === 'left' || side === 'right'
    const [deep, wide] = beside ? [e.width, e.depth] : [e.depth, e.width]
    if (deep === undefined) throw missing(beside ? 'width(좌우 크기)' : 'depth(상하 크기)')
    const shared = thicknessOf(scene, span)
    // 안목치수는 이미 있는 벽의 안쪽 면에서, 중심선 치수는 그 벽의 중심선에서 잰다.
    const away = grow > 0 ? shared / 2 + deep + t / 2 : deep
    const base = beside ? (span.start.x + span.end.x) / 2 : (span.start.y + span.end.y) / 2
    const [from, to] = beside ? [span.start.y, span.end.y] : [span.start.x, span.end.x]
    const long = wide === undefined ? to - from : wide + grow
    const begin = Math.round((align === 'start' ? from : align === 'end' ? to - long : (from + to - long) / 2) + offset)
    if (begin >= to - t || begin + long <= from + t) throw new EditProblem('offset이 커서 새 방이 그 벽에 닿지 않습니다. offset을 줄입니다.')
    const sign = side === 'left' || side === 'up' ? -1 : 1
    const [near, far] = [Math.round(base), Math.round(base + sign * away)]
    const [low, high] = [Math.min(near, far), Math.max(near, far)]
    box = beside ? { left: low, right: high, up: begin, down: begin + long } : { left: begin, right: begin + long, up: low, down: high }
  } else {
    if (e.width === undefined) throw missing('width(좌우 크기)')
    if (e.depth === undefined) throw missing('depth(상하 크기)')
    levelId = findLevel(editor, e.level)
    const isEmpty = Object.values(scene.walls).every((w) => w.levelId !== levelId)
    if (!e.at && !isEmpty) throw new EditProblem('이미 벽이 있는 집입니다. attach에 {room, side}를 적어 어느 방의 어느 쪽에 붙일지 정합니다. 떨어진 방이면 at에 좌표를 적습니다.', roomList(scene))
    const at = e.at ?? { x: 0, y: 0 }
    const edge = Math.round(grow / 2)
    const [left, up] = e.at ? [at.x - edge, at.y - edge] : [0, 0]
    box = { left, up, right: left + e.width + grow, down: up + e.depth + grow }
  }
  box = snapBox(editor.scene, levelId, box)
  if (grow > 0) box = fitBox(editor, context, levelId, box, t, e)
  const room = drawRoom(editor, levelId, box, t)
  // 허용이 없어 벽을 그리지 못했으면 방도 없다. 시험 실행이 그 이유를 알린다.
  if (!room) return
  const patch = given({ name: e.name, type: e.type })
  if (Object.keys(patch).length > 0) editor.update('rooms', room.id, patch)
  if (grow > 0) noteSize(editor, context, room, e)
  label(context, e.ref, 'rooms', room.id)
}

interface Box { left: number; right: number; up: number; down: number }

/** 네모의 네 변에 벽을 그리고, 그 안에 생긴 방을 돌려준다. */
function drawRoom(editor: Editor, levelId: string, box: Box, t: number): Room | undefined {
  checkRoom(editor.scene, levelId, box, t)
  const { left, right, up, down } = box
  const corners: [Point, Point][] = [
    [{ x: left, y: up }, { x: right, y: up }], [{ x: right, y: up }, { x: right, y: down }],
    [{ x: right, y: down }, { x: left, y: down }], [{ x: left, y: down }, { x: left, y: up }],
  ]
  for (const [a, b] of corners) drawWall(editor, levelId, a, b, t)
  const plan = planOf(editor.scene, levelId)
  const middle = (left + right) / 2
  const face = plan.faces.filter((f) => f.outline.every((p) => p.x >= left - 2 && p.x <= right + 2 && p.y >= up - 2 && p.y <= down + 2))
    .find((f) => f.outline.some((p) => p.x < middle) && f.outline.some((p) => p.x > middle))
  return face && plan.rooms.get(face)?.[0]
}

/**
 * 함께 쓰는 벽의 두께가 새 벽과 다르거나 섞여 있으면 안목치수가 시킨 값과 어긋난다.
 * 시험 삼아 그려 잰 만큼 네모를 고친다. 고친 자리에 그릴 수 없으면 고치기 전으로 두고, 다른 점은 결과로 알린다.
 */
function fitBox(editor: Editor, { actor, allow }: RunContext, levelId: string, first: Box, t: number, e: EditOf<'add_room'>): Box {
  let box = first
  let lastGood = first
  for (let round = 0; round < 3; round++) {
    let size: ReturnType<typeof measure>
    const trial = runEdits(editor.scene, { actor, label: '', allow }, [(inner) => {
      const room = drawRoom(inner, levelId, box, t)
      size = room && measure(inner.scene, room)
    }])
    if (!trial.ok) return lastGood
    if (!size) return box
    const [dx, dy] = [e.width === undefined ? 0 : e.width - size.width, e.depth === undefined ? 0 : e.depth - size.depth]
    if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) return box
    lastGood = box
    const { side, align } = e.attach ?? {}
    // 붙은 벽은 그대로 두고 반대쪽을 옮긴다. 나란한 방향은 맞춘 쪽을 지킨다.
    const atStart = (near: Side, far: Side, d: number) => (side === near ? d : side === far || align === undefined || align === 'start' ? 0 : align === 'end' ? d : Math.round(d / 2))
    const [x, y] = [atStart('left', 'right', dx), atStart('up', 'down', dy)]
    box = snapBox(editor.scene, levelId, { left: box.left - x, right: box.right + dx - x, up: box.up - y, down: box.down + dy - y })
  }
  return lastGood
}

/** 이미 있는 벽과 1mm 어긋난 변을 그 벽에 맞춘다. 그대로 그리면 끝이 이어지면서 벽이 조금 기운다. */
function snapBox(scene: Scene, levelId: string, box: Box): Box {
  const snapped = { ...box }
  for (const { levelId: level, start, end } of [...Object.values(scene.walls), ...Object.values(scene.dividers)]) {
    if (level !== levelId || (start.x !== end.x && start.y !== end.y)) continue
    const [axis, along, sides, low, high] = start.x === end.x
      ? ['x', 'y', ['left', 'right'], box.up, box.down] as const : ['y', 'x', ['up', 'down'], box.left, box.right] as const
    if (Math.max(start[along], end[along]) < low - 1 || Math.min(start[along], end[along]) > high + 1) continue
    for (const side of sides) if (Math.abs(start[axis] - box[side]) === 1) snapped[side] = start[axis]
  }
  return snapped
}

/** 새 방이 들어갈 자리가 비어 있는지. 벽이 조금 어긋나 겹치면 맞는 크기를 알려준다. */
function checkRoom(scene: Scene, levelId: string, box: Box, t: number) {
  const { left, right, up, down } = box
  if ([left, right, up, down].some((v) => Math.abs(v) > MAX_COORDINATE)) {
    throw new EditProblem(`방이 놓일 수 있는 범위(좌표 ±${MAX_COORDINATE}mm)를 벗어납니다. at을 0에 가깝게 적습니다.`)
  }
  const plan = planOf(scene, levelId)
  for (const wall of Object.values(scene.walls)) {
    if (wall.levelId !== levelId) continue
    const [x1, x2] = [Math.min(wall.start.x, wall.end.x), Math.max(wall.start.x, wall.end.x)]
    const [y1, y2] = [Math.min(wall.start.y, wall.end.y), Math.max(wall.start.y, wall.end.y)]
    const reach = (wall.thickness + t) / 2 - 1
    const vertical = x1 === x2
    if (!vertical && y1 !== y2) {
      if (crossesBox(wall.start, wall.end, box)) throw new EditProblem('새 방이 기울어진 벽과 겹칩니다. 크기나 붙이는 자리를 바꿉니다.', { walls: [wall.id] })
      continue
    }
    // 새 방의 벽과 나란하고 조금 어긋난 벽
    const lines = vertical ? [['left', left], ['right', right]] as const : [['up', up], ['down', down]] as const
    const overlap = vertical ? Math.min(y2, down) - Math.max(y1, up) : Math.min(x2, right) - Math.max(x1, left)
    const at = vertical ? x1 : y1
    for (const [side, line] of lines) {
      const off = Math.abs(at - line)
      if (off > 1 && off < reach && overlap > 1) {
        throw new EditProblem(`새 방의 ${NAMES[side]} 벽이 이미 있는 벽과 ${off}mm 어긋나 겹칩니다. ${vertical ? 'width(또는 offset)' : 'depth(또는 offset)'}를 ${off}mm 조절하면 벽을 함께 쓸 수 있습니다.`,
          { walls: [wall.id], off_by: at - line })
      }
    }
    if (crossesBox(wall.start, wall.end, box)) {
      throw new EditProblem('새 방의 자리에 이미 벽이 있습니다. 크기를 줄이거나, 다른 쪽에 붙이거나, align과 offset을 바꿉니다.', { walls: [wall.id] })
    }
  }
  // 경계선으로 나뉜 공간에 걸치면 새 방이 여러 조각으로 나뉘거나 이미 있는 방이 잘린다.
  const divider = Object.values(scene.dividers).find((d) => d.levelId === levelId && crossesBox(d.start, d.end, box))
  if (divider) throw new EditProblem('새 방의 자리에 이미 다른 공간을 나누는 경계선이 있습니다. 크기를 줄이거나 다른 쪽에 붙입니다.', { dividers: [divider.id] })
  const inside = { outline: [{ x: left, y: up }, { x: right, y: up }, { x: right, y: down }, { x: left, y: down }], holes: [] }
  const p = interiorPoint(inside)
  const face = p && plan.faces.find((f) => {
    const size = roomSize(scene, plan, f)
    return p.x > size.left && p.x < size.right && p.y > size.up && p.y < size.down && faceContains(f, p)
  })
  if (face) throw new EditProblem('새 방의 자리가 이미 다른 방 안입니다. 방을 나누려면 split_room을 쓰고, 아니면 다른 쪽에 붙입니다.', { inside: spaceLabel(scene, plan, face) })
}
/** 선분이 네모의 안쪽을 지나는지 */
function crossesBox(a: Point, b: Point, { left, right, up, down }: Box): boolean {
  let [from, to] = [0, 1]
  for (const [p, d, low, high] of [[a.x, b.x - a.x, left + 2, right - 2], [a.y, b.y - a.y, up + 2, down - 2]] as const) {
    if (d === 0) { if (p <= low || p >= high) return false; continue }
    const [s, e] = [(low - p) / d, (high - p) / d].sort((x, y) => x - y) as [number, number]
    from = Math.max(from, s)
    to = Math.min(to, e)
  }
  return from < to
}

function push(editor: Editor, span: Span, toward: Side, distanceMm: number) {
  const { u } = span
  const normal = { x: -u.y, y: u.x }
  const direction = VECTORS[toward]
  const lean = normal.x * direction.x + normal.y * direction.y
  if (Math.abs(lean) < 0.1) {
    throw new EditProblem(`이 벽은 ${direction.x === 0 ? 'left나 right' : 'up이나 down'}으로만 밀 수 있습니다. 길이 방향으로는 움직이지 않습니다.`)
  }
  const size = Math.sign(lean) * distanceMm
  editor.pushWalls(refsOf(span), { x: Math.round(normal.x * size) + 0, y: Math.round(normal.y * size) + 0 })
}
const refsOf = ({ parts }: Span): LineRef[] => parts.map(({ kind, id }) => ({ kind, id }))

function resizeRoom(editor: Editor, context: RunContext, e: EditOf<'resize_room'>) {
  const { plan, span } = findSide(editor, context, e.room, e.side, e.wall)
  const opposite = { left: 'right', right: 'left', up: 'down', down: 'up' } as const
  const { at, isMixed } = innerLine(editor.scene, plan, span, e.side)
  const before = editor.scene
  const by = e.by ?? Math.round(e.to! - Math.abs(at - roomSize(before, plan, span.facing!)[opposite[e.side]]))
  if (by !== 0) push(editor, span, by > 0 ? e.side : opposite[e.side], Math.abs(by))
  if (e.to === undefined || (by !== 0 && editor.scene === before)) return
  const field = e.side === 'left' || e.side === 'right' ? 'width' : 'depth'
  const measured = measure(editor.scene, findRoom(editor, context, e.room))?.[field]
  if (measured === undefined || (Math.abs(measured - e.to) <= 1 && !isMixed)) return
  context.notes.push({
    edit: context.edit, walls: span.parts.slice(0, 10).map((p) => p.id), [field]: measured,
    note: Math.abs(measured - e.to) > 1
      ? `이 방은 자리마다 ${field}가 다릅니다. walls의 벽에서 반대쪽 벽까지를 to에 맞췄고, 결과의 ${field}는 방에서 가장 넓은 곳의 크기입니다.`
      : `이쪽에는 두께가 다른 벽이 섞여 있어 자리마다 ${field}가 다릅니다. 가장 넓은 곳을 to에 맞췄습니다.`,
  })
}

const measure = (scene: Scene, room: Room) => {
  const plan = planOf(scene, room.levelId)
  const face = plan.faceOf.get(room.id)
  return face && roomSize(scene, plan, face)
}

/** 시킨 크기와 만들어진 크기가 다르면 알린다. 이미 있는 벽을 함께 쓰면 자리나 두께를 마음대로 정할 수 없을 때가 있다. */
function noteSize(editor: Editor, context: RunContext, room: Room, wanted: { width?: number | undefined; depth?: number | undefined }) {
  const plan = planOf(editor.scene, room.levelId)
  const face = plan.faceOf.get(room.id)
  if (!face) return
  const size = roomSize(editor.scene, plan, face)
  const asked = (['width', 'depth'] as const).filter((f) => wanted[f] !== undefined)
  const isOff = asked.some((f) => Math.abs(size[f] - wanted[f]!) > 1)
  const uneven = asked.filter((f) => isUneven(editor.scene, plan, face, f))
  if (!isOff && uneven.length === 0) return
  context.notes.push({
    edit: context.edit, room: room.id, width: size.width, depth: size.depth,
    note: isOff ? '이미 있는 벽이나 방의 모양에 맞추느라 시킨 크기와 조금 다릅니다. 실제 크기는 width와 depth입니다. 꼭 맞아야 하면 resize_room으로 조절합니다.'
      : `두께가 다른 벽이 섞여 있거나 사각형이 아니어서 자리마다 ${uneven.join('와 ')}가 다릅니다. 가장 넓은 곳을 시킨 크기에 맞췄고, 더 좁은 곳이 있습니다.`,
  })
}

function splitRoom(editor: Editor, context: RunContext, e: EditOf<'split_room'>) {
  const room = findRoom(editor, context, e.room)
  const { plan, face } = faceOf(editor, room)
  const size = roomSize(editor.scene, plan, face)
  const beside = e.from === 'left' || e.from === 'right'
  const t = e.with === 'wall' ? e.wall_thickness ?? WALL : 0
  const total = beside ? size.width : size.depth
  if (total - e.size - t < 100) {
    throw new EditProblem(`이 방의 ${beside ? '폭' : '깊이'}은(는) 안쪽으로 ${total}mm입니다. size는 ${Math.max(0, total - t - 100)} 이하로 적습니다.`)
  }
  const at = Math.round({ left: size.left + e.size + t / 2, right: size.right - e.size - t / 2, up: size.up + e.size + t / 2, down: size.down - e.size - t / 2 }[e.from])
  const cuts = [face.outline, ...face.holes].flatMap((loop) => loop.flatMap((a, i) => {
    const b = loop[(i + 1) % loop.length]!
    const [p, q] = beside ? [a, b] : [{ x: a.y, y: a.x }, { x: b.y, y: b.x }]
    return p.x > at !== q.x > at ? [p.y + ((at - p.x) / (q.x - p.x)) * (q.y - p.y)] : []
  })).sort((a, b) => a - b).map((v) => Math.round(v) + 0)
  const rooms = new Set(Object.keys(editor.scene.rooms))
  for (let i = 1; i < cuts.length; i += 2) {
    const [start, end] = [cuts[i - 1]!, cuts[i]!].map((v) => (beside ? { x: at, y: v } : { x: v, y: at })) as [Point, Point]
    if (e.with === 'wall') drawWall(editor, room.levelId, start, end, t)
    else editor.draw('dividers', { id: createId(), levelId: room.levelId, start, end })
  }
  const added = Object.values(editor.scene.rooms).filter((r) => !rooms.has(r.id))
  if (added.length === 0) return
  const isOnSide = (r: Room) => {
    const v = beside ? r.anchor.x : r.anchor.y
    return e.from === 'left' || e.from === 'up' ? v < at : v > at
  }
  const old = findEntity(editor.scene, 'rooms', room.id)!
  let part = added.find(isOnSide) ?? old
  const patch = given({ name: e.name, type: e.type })
  if (Object.keys(patch).length > 0) {
    if (part === old) {
      // 원래 방의 기준점이 떼어 낼 쪽에 있다. 원래 방이 나머지 쪽에 남도록 두 방의 기준점을 맞바꾼다.
      part = added[0]!
      editor.update('rooms', old.id, { anchor: part.anchor })
      editor.update('rooms', part.id, { anchor: old.anchor })
    }
    editor.update('rooms', part.id, patch)
  }
  noteSize(editor, context, part, beside ? { width: e.size } : { depth: e.size })
  label(context, e.ref, 'rooms', part.id)
}

function joinRooms(editor: Editor, context: RunContext, e: EditOf<'join_rooms'>) {
  const [a, b] = e.rooms.map((r) => findRoom(editor, context, r)) as [Room, Room]
  const keep = e.keep === undefined ? null : findRoom(editor, context, e.keep)
  if (a.id === b.id) throw new EditProblem('rooms에는 서로 다른 방 둘을 적습니다.')
  if (keep && keep.id !== a.id && keep.id !== b.id) throw new EditProblem('keep에는 rooms의 두 방 가운데 하나를 적습니다.')
  const { plan, spans } = findSpans(editor, context, { between: [a.id, b.id] })
  const others = Object.values(editor.scene.rooms).filter((r) => r.levelId === a.levelId && r.id !== a.id && r.id !== b.id)
  const before = new Map(others.map((r) => [r, sharing(plan, r)]))
  if (!keep && spans.every((s) => s.parts.every((p) => p.kind === 'dividers'))) {
    throw new EditProblem('두 방 사이에는 벽이 없고 경계선만 있습니다. 한 방으로 합치려면 keep에 남길 방을 적습니다.')
  }
  for (const span of spans) {
    for (const part of span.parts) {
      if (part.kind === 'dividers' && !keep) continue
      const id = cutOut(editor, part, pointAt(span, part.from), pointAt(span, part.to))
      if (id !== null) editor.remove(part.kind, id)
    }
    if (!keep) editor.draw('dividers', { id: createId(), levelId: a.levelId, start: round(span.start), end: round(span.end) })
  }
  if (keep) editor.remove('rooms', keep.id === a.id ? b.id : a.id)
  const after = planOf(editor.scene, a.levelId)
  const merged = others.filter((r) => sharing(after, r).some((id) => !before.get(r)!.includes(id)))
  if (merged.length > 0) throw new EditProblem('두 방만 트면 다른 방까지 한 공간이 됩니다. 먼저 그 방을 split_room이나 draw_line으로 나눕니다.', { rooms: merged.slice(0, 10).map((r) => r.id) })
}

/** 같은 공간에 있는 다른 방들. 정상인 집이면 없다. */
const sharing = (plan: Plan, room: Room): string[] =>
  (plan.rooms.get(plan.faceOf.get(room.id)!) ?? []).map((r) => r.id).filter((id) => id !== room.id)

const round = (p: Point): Point => ({ x: Math.round(p.x) + 0, y: Math.round(p.y) + 0 })

/**
 * 벽이나 경계선에서 p와 q 사이만 떼어 낸 선의 id. 다른 방도 쓰는 긴 선에서 두 방 사이만 트기 위해서다.
 * 지우고 다시 그리지 않고 나누므로, 남는 부분은 원래 선의 출처를 그대로 이어받는다. 허용이 없어 나누지 못했으면 null
 */
function cutOut(editor: Editor, { kind, id: lineId }: LineRef, p: Point, q: Point): string | null {
  const line = findEntity(editor.scene, kind, lineId)!
  const total = distance(line.start, line.end)
  const [low, high] = [distance(line.start, p), distance(line.start, q)].sort((x, y) => x - y) as [number, number]
  // 다시 실행해도 같은 id가 나와야, 알려준 허용 목록을 그대로 다시 쓸 수 있다.
  const free = (name: string) => {
    let id = `${lineId}~${name}`
    while (kinds.some((k) => findEntity(editor.scene, k, id))) id += '~'
    return id
  }
  const cut = (at: number, name: string) => {
    const id = free(name)
    editor.splitLine(kind, lineId, at, id)
    return findEntity(editor.scene, kind, id) ? id : null
  }
  if (high < total - 2 && !cut(high, 'after')) return null
  return low > 2 ? cut(low, 'between') : lineId
}

function moveOpening(editor: Editor, context: RunContext, e: EditOf<'move_opening'>) {
  const { scene } = editor
  const { id } = findElement(editor, context, e.opening, ['openings'] as const)
  const opening = findEntity(scene, 'openings', id)!
  const wall = findEntity(scene, 'walls', opening.position.wallId)
  if (!wall && e.wall === undefined) throw new EditProblem('이 문·창이 달린 벽이 없어졌습니다. wall에 새로 달 벽을 적거나 지웁니다.')
  if (e.toward !== undefined) {
    const { plan, span } = findSpan(editor, context, wall!.id)
    const middle = middleOf(span, wall!, opening) + (endOf(span, e.toward) === 'start' ? -1 : 1) * e.distance!
    editor.update('openings', id, { position: placeOpening(editor, plan, span, opening, { middle, exact: true }, id) })
    return
  }
  let found: { plan: Plan; span: Span }
  if (e.wall !== undefined) found = findSpan(editor, context, e.wall)
  else {
    // 지금 있는 벽에서, 양쪽의 방이 같은 구간 안에서 옮긴다.
    const plan = planOf(scene, wall!.levelId)
    const { center } = openingSpan(wall!, opening)
    const [here] = edgesAt(plan, wall!.id, center)
    const same = here && plan.edges.filter((x) => x.id === wall!.id && x.face === here.face && x.beyond === here.beyond)
    found = same ? { plan, span: spansOf(plan.levelId, same, null)[0]! } : findSpan(editor, context, wall!.id)
  }
  editor.update('openings', id, { position: placeOpening(editor, found.plan, found.span, opening, { at: e.at }, id) })
}
/** 문·창의 중심을 구간을 따라 잰 거리 */
function middleOf(span: Span, wall: Wall, opening: Opening): number {
  const { center } = openingSpan(wall, opening)
  return (center.x - span.start.x) * span.u.x + (center.y - span.start.y) * span.u.y
}

function updateOpening(editor: Editor, context: RunContext, e: EditOf<'update_opening'>) {
  const { scene } = editor
  const { id } = findElement(editor, context, e.opening, ['openings'] as const)
  const opening = findEntity(scene, 'openings', id)!
  const shape = given({ kind: e.kind, width: e.width, height: e.height, sillHeight: e.sill_height })
  const next = { ...opening, ...shape } as Opening
  const patch: EntityPatch<'openings'> = { ...shape }
  const wall = findEntity(scene, 'walls', opening.position.wallId)
  const resized = (['width', 'height', 'sillHeight'] as const).some((f) => next[f] !== opening[f])
  if (wall && resized) {
    const { plan, span } = findSpan(editor, context, wall.id)
    const { center } = openingSpan(wall, opening)
    const position = placeOpening(editor, plan, span, next, { middle: middleOf(span, wall, opening), exact: false }, id)
    const moved = centerOf(scene, position, next.width)
    if (Math.abs(moved.x - center.x) + Math.abs(moved.y - center.y) > 1.5) patch.position = position
  }
  if (next.kind !== 'door') {
    if (e.opens_to !== undefined || e.hinge !== undefined) onlyDoors()
    if (opening.swing) patch.swing = undefined
  } else if (wall && (opening.kind !== 'door' || e.opens_to !== undefined || e.hinge !== undefined)) {
    patch.swing = swingFor(editor, context, patch.position ?? opening.position, next.width, opening.swing, e)
  }
  editor.update('openings', id, patch)
}

function remove(editor: Editor, context: RunContext, e: EditOf<'remove'>) {
  const { scene } = editor
  const text = e.target
  const removable = ['rooms', 'walls', 'openings', 'dividers', 'fixtures', 'placements'] as const
  const ref = context.refs.get(text)
  const id = ref?.id ?? text
  const kind = removable.find((k) => findEntity(scene, k, id))
  if (!kind && ['levels', 'photos', 'furnitureVersions'].some((k) => findEntity(scene, k as Kind, id))) {
    throw new EditProblem('층, 사진, 가구 정보는 지울 수 없습니다. 사용자가 앱에서 직접 합니다.')
  }
  const target = kind ? { kind, id } : { kind: 'rooms' as const, id: findRoom(editor, context, text).id }
  if (!e.with_walls) return editor.remove(target.kind, target.id)
  if (target.kind !== 'rooms') throw new EditProblem('with_walls는 방을 지울 때만 씁니다.')
  const room = findEntity(scene, 'rooms', target.id)!
  const { plan, face } = faceOf(editor, room)
  const lines = new Map<string, LineKind>()
  for (const edge of plan.edges) if (edge.face === face) lines.set(edge.id, edge.kind)
  for (const edge of plan.edges) if (edge.face !== face) lines.delete(edge.id)
  for (const fixture of Object.values(scene.fixtures)) {
    if (fixture.levelId === room.levelId && faceContains(face, fixture.position)) editor.remove('fixtures', fixture.id)
  }
  for (const [lineId, lineKind] of lines) editor.remove(lineKind, lineId)
  editor.remove('rooms', room.id)
}

type Handlers = { [A in ToolEdit['action']]: (edit: EditOf<A>, editor: Editor, context: RunContext) => void }

const handlers: Handlers = {
  add_room: (e, editor, context) => addRoom(editor, context, e),
  resize_room: (e, editor, context) => resizeRoom(editor, context, e),
  split_room: (e, editor, context) => splitRoom(editor, context, e),
  join_rooms: (e, editor, context) => joinRooms(editor, context, e),
  update_room: (e, editor, context) => {
    const patch: EntityPatch<'rooms'> = given({ name: e.name, type: e.type })
    if (e.floor_color !== undefined) patch.floorColor = orNone(e.floor_color)
    if (e.wall_color !== undefined) patch.wallColor = orNone(e.wall_color)
    if (e.ceiling_color !== undefined) patch.ceilingColor = orNone(e.ceiling_color)
    editor.update('rooms', findRoom(editor, context, e.room).id, patch)
  },
  move_wall: (e, editor, context) => push(editor, findSpan(editor, context, e.wall).span, e.toward, e.distance),
  update_wall: (e, editor, context) => {
    const { span } = findSpan(editor, context, e.wall)
    const walls = span.parts.filter((p) => p.kind === 'walls')
    if (walls.length === 0) throw new EditProblem('여기에는 벽이 없고 경계선만 있습니다.')
    const patch: EntityPatch<'walls'> = given({ thickness: e.thickness })
    if (e.height !== undefined) patch.height = orNone(e.height)
    for (const { id } of walls) editor.update('walls', id, patch)
  },
  add_opening: (e, editor, context) => {
    const { plan, span } = findSpan(editor, context, e.wall)
    const usual = OPENINGS[e.kind]
    const part = span.parts.find((p) => p.kind === 'walls')
    const ceiling = part ? wallHeight(editor.scene, findEntity(editor.scene, 'walls', part.id)!) ?? Infinity : Infinity
    const sillHeight = e.sill_height ?? usual.sillHeight
    const height = e.height ?? Math.max(100, Math.min(usual.height, ceiling - sillHeight))
    const shape = { width: e.width ?? usual.width, height, sillHeight }
    const position = placeOpening(editor, plan, span, shape, { at: e.at })
    if (e.kind !== 'door' && (e.opens_to !== undefined || e.hinge !== undefined)) onlyDoors()
    const id = createId()
    editor.add('openings', {
      id, position, kind: e.kind, ...shape,
      ...(e.kind === 'door' && { swing: swingFor(editor, context, position, shape.width, undefined, e) }),
    })
    label(context, e.ref, 'openings', id)
  },
  move_opening: (e, editor, context) => moveOpening(editor, context, e),
  update_opening: (e, editor, context) => updateOpening(editor, context, e),
  add_fixture: (e, editor, context) => {
    const { name, ...usual } = FIXTURES[e.kind]
    const size = { ...usual, ...given(e.size ?? {}) } as Size
    const elevation = e.elevation ?? 0
    const placed = e.center
      ? {
        levelId: e.room !== undefined ? findRoom(editor, context, e.room).levelId : findLevel(editor, undefined),
        position: { ...e.center, elevation }, rotation: e.rotation ?? 0,
      }
      : placeFixture(editor, context, e, size, elevation)
    const id = createId()
    editor.add('fixtures', { id, kind: e.kind, name: e.name ?? name, size, ...placed })
    label(context, e.ref, 'fixtures', id)
  },
  move_fixture: (e, editor, context) => {
    const { id } = findElement(editor, context, e.fixture, ['fixtures'] as const)
    const { position, size } = findEntity(editor.scene, 'fixtures', id)!
    if (e.toward !== undefined) {
      const d = VECTORS[e.toward]
      editor.update('fixtures', id, { position: { ...position, x: position.x + d.x * e.distance!, y: position.y + d.y * e.distance! } })
    } else if (e.center || e.rotation !== undefined) {
      editor.update('fixtures', id, { ...(e.center && { position: { ...position, ...e.center } }), ...(e.rotation !== undefined && { rotation: e.rotation }) })
    } else {
      const placed = placeFixture(editor, context, e.against && e.room === undefined ? { ...e, room: roomAround(editor, id) } : e, size, position.elevation, id)
      editor.update('fixtures', id, { position: placed.position, rotation: placed.rotation })
    }
  },
  update_fixture: (e, editor, context) => {
    const { id } = findElement(editor, context, e.fixture, ['fixtures'] as const)
    const fixture = findEntity(editor.scene, 'fixtures', id)!
    const size = { ...fixture.size, ...given(e.size ?? {}) } as Size
    const deeper = (size.depth - fixture.size.depth) / 2
    const [back] = bodyOutline({ ...fixture, position: { ...fixture.position, x: 0, y: 0 }, size: { ...size, width: 0, depth: 2 } }) as [Point]
    const position = {
      x: Math.round(fixture.position.x - back.x * deeper) + 0, y: Math.round(fixture.position.y - back.y * deeper) + 0,
      elevation: e.elevation ?? fixture.position.elevation,
    }
    const moved = deeper !== 0 || e.elevation !== undefined
    editor.update('fixtures', id, { ...given({ name: e.name, kind: e.kind }), ...(e.size && { size }), ...(moved && { position }) })
  },
  remove: (e, editor, context) => remove(editor, context, e),
  set_ceiling_height: (e, editor) => editor.update('levels', findLevel(editor, e.level), { ceilingHeight: e.height }),
  draw_line: (e, editor, context) => {
    const levelId = findLevel(editor, e.level)
    // 벽의 두께 안에서 끝나면 눈에는 닿아 보이는데 이어지지 않으므로 중심선까지 맞춘다.
    const start = joinPoint(editor.scene, levelId, e.start, e.end)
    const end = joinPoint(editor.scene, levelId, e.end, start)
    const id = createId()
    if (e.kind === 'wall') {
      editor.draw('walls', { id, levelId, start, end, thickness: e.thickness ?? WALL, ...(e.height !== undefined && { height: e.height }) })
      label(context, e.ref, 'walls', id)
      return
    }
    if (e.thickness !== undefined || e.height !== undefined) throw new EditProblem('경계선(divider)에는 thickness와 height가 없습니다.')
    editor.draw('dividers', { id, levelId, start, end })
    label(context, e.ref, 'dividers', id)
  },
  move_corner: (e, editor) => editor.moveCorner(findLevel(editor, e.level), e.from, e.to),
  split_wall: (e, editor, context) => {
    const { id } = findElement(editor, context, e.wall, ['walls'] as const)
    const { span } = findSpan(editor, context, id)
    const wall = findEntity(editor.scene, 'walls', id)!
    const isStart = (endOf(span, e.from) === 'start') === (span.start.x === wall.start.x && span.start.y === wall.start.y)
    editor.splitWall(id, isStart ? e.distance : span.length - e.distance, createId())
  },
  find_rooms: (e, editor) => editor.detectRooms(findLevel(editor, e.level)),
  place_furniture: (e, editor, context) => {
    const id = createId()
    if (e.void) {
      const spot = findSpot(editor, context, e, e.void)
      editor.add('placements', {
        id, levelId: spot.levelId, name: e.name ?? '빈 공간', item: { type: 'void' }, size: e.void,
        position: { ...spot.position, elevation: e.elevation ?? spot.elevation ?? 0 }, rotation: spot.rotation,
      })
    } else {
      const version = versionFor(context)
      const spot = findSpot(editor, context, e, version.size)
      const ceiling = findEntity(editor.scene, 'levels', spot.levelId)!.ceilingHeight
      const elevation = e.elevation ?? spot.elevation ?? context.furniture.mountElevation(version, ceiling)
      editor.place(version, { id, levelId: spot.levelId, position: { ...spot.position, elevation }, rotation: spot.rotation, ...(e.name !== undefined && { name: e.name }) })
    }
    label(context, e.ref, 'placements', id)
  },
  move_furniture: (e, editor, context) => moveFurniture(editor, context, e),
  replace_furniture: (e, editor, context) => {
    const { id } = findElement(editor, context, e.placement, ['placements'] as const)
    editor.replace(id, e.void ? { void: e.void } : { version: versionFor(context) }, e.name)
  },
  update_placement: (e, editor, context) => {
    const { id } = findElement(editor, context, e.placement, ['placements'] as const)
    const placement = findEntity(editor.scene, 'placements', id)!
    if (e.size && placement.item.type !== 'void') throw new EditProblem('가구의 크기는 바꿀 수 없습니다. replace_furniture로 다른 변형이나 가구를 고릅니다.')
    editor.update('placements', id, given({ name: e.name, size: e.size }))
  },
}

// ---- 가구 ----

function versionFor(context: RunContext): FurnitureVersion {
  const version = context.furniture.versions.get(context.edit)
  // 도구가 실행하기 전에 구해 둔다(tools.ts). 없으면 부르는 쪽의 잘못이다.
  if (!version) throw new Error(`편집 ${context.edit}의 가구 사본을 구해 두지 않았습니다`)
  return version
}

type SpotInput = Pick<EditOf<'place_furniture'>, 'room' | 'against' | 'wall' | 'align' | 'from' | 'inset' | 'gap' | 'beside' | 'on' | 'center' | 'rotation'>
interface Spot { levelId: string; position: Point; rotation: number; elevation?: number }

const RELATIVE_NOTES: Record<RelativePlacement['notes'][number]['code'], string> = {
  TOO_WIDE: '가구가 벽면보다 넓어 벽면 밖으로 나갑니다. 다른 벽에 놓거나 작은 변형을 고릅니다.',
  NO_ROOM: '띄울 거리를 둘 자리가 없어 벽면 끝에 맞췄습니다.',
  HITS_WALL: '놓은 자리가 벽과 겹칩니다. 결과의 gaps와 conflicts를 보고 옮깁니다.',
}
/** 상대 위치의 알릴 것을 결과에 남긴다. scene-core의 문장에는 요소 id가 들어 있어 이 도구의 문장으로 바꾼다. */
function noteRelative(context: RunContext, placed: RelativePlacement) {
  for (const { code } of placed.notes) context.notes.push({ edit: context.edit, note: RELATIVE_NOTES[code], code })
}

/** 가구를 놓을 자리. 계산은 scene-core가 한다. selfId는 옮기는 가구 자신이다. */
function findSpot(editor: Editor, context: RunContext, e: SpotInput, size: Pick<Size, 'width' | 'depth'>, selfId?: string): Spot {
  const { scene } = editor
  const target = (text: string) => {
    const found = findElement(editor, context, text, ['placements', 'fixtures'] as const)
    if (found.id === selfId) throw new EditProblem('옮기는 가구 자신을 기준으로 삼을 수 없습니다.')
    return findEntity(scene, found.kind, found.id)!
  }
  if (e.against !== undefined || e.wall !== undefined) {
    const { span } = e.against !== undefined ? findSide(editor, context, e.room!, e.against, typeof e.wall === 'string' ? e.wall : e.wall?.id) : findSpan(editor, context, e.wall!)
    const wall = span.parts.find((p) => p.kind === 'walls')
    if (!wall) throw new EditProblem('여기에는 벽이 없고 경계선만 있습니다. 가구는 벽에만 붙일 수 있습니다.')
    const roomId = e.room !== undefined ? findRoom(editor, context, e.room).id : undefined
    const near = pointAt(span, span.length / 2)
    const request = { wallId: wall.id, ...(roomId !== undefined && { roomId }), near, size, gap: e.gap ?? 0, inset: e.inset ?? 0 }
    let align = e.align ?? 'center'
    if (e.from !== undefined) {
      // 벽면 조각의 start 쪽에 맞춘 자리와 end 쪽에 맞춘 자리 중 from 쪽에 있는 것을 고른다.
      // inset을 넣고 견주면 inset이 벽면의 절반을 넘을 때 두 자리가 엇갈려 반대쪽 끝에서 재게 된다.
      const [a, b] = (['start', 'end'] as const).map((which) => placeAgainstWall(scene, { ...request, inset: 0, align: which }).position)
      const d = VECTORS[e.from]
      const lean = (a!.x - b!.x) * d.x + (a!.y - b!.y) * d.y
      if (Math.abs(lean) < 1) throw new EditProblem(`이 벽은 ${NAMES[e.from]} 방향으로 끝이 없습니다. from 대신 align을 씁니다.`)
      align = lean > 0 ? 'start' : 'end'
    }
    const placed = placeAgainstWall(scene, { ...request, align })
    noteRelative(context, placed)
    return { levelId: findEntity(scene, 'walls', wall.id)!.levelId, position: placed.position, rotation: placed.rotation }
  }
  if (e.beside) {
    const base = target(e.beside.target)
    const placed = placeBeside(scene, { targetId: base.id, side: e.beside.side, size, gap: e.beside.gap ?? 0, ...(e.beside.align && { align: e.beside.align }) })
    noteRelative(context, placed)
    return { levelId: base.levelId, position: placed.position, rotation: placed.rotation }
  }
  if (e.on !== undefined) {
    const base = target(e.on)
    const position = e.center ?? { x: base.position.x, y: base.position.y }
    const rotation = e.rotation ?? base.rotation
    const elevation = stackElevation(scene, base.id, { position, rotation, size })
    if (elevation === null) throw new EditProblem('그 자리는 아래 가구와 겹치지 않아 올릴 수 없습니다. center를 아래 가구 위로 옮깁니다.')
    return { levelId: base.levelId, position, rotation, elevation }
  }
  if (e.center) {
    const levelId = e.room !== undefined ? findRoom(editor, context, e.room).levelId : findLevel(editor, undefined)
    return { levelId, position: e.center, rotation: e.rotation ?? 0 }
  }
  const room = findRoom(editor, context, e.room!)
  const { face } = faceOf(editor, room)
  const inside = interiorPoint(face)
  if (!inside) throw new EditProblem('방의 가운데를 찾지 못했습니다. center로 자리를 적습니다.')
  const xs = face.outline.map((p) => p.x)
  const ys = face.outline.map((p) => p.y)
  const middle = { x: Math.round((Math.min(...xs) + Math.max(...xs)) / 2) + 0, y: Math.round((Math.min(...ys) + Math.max(...ys)) / 2) + 0 }
  // ㄱ자 방이면 감싸는 사각형의 가운데가 방 밖일 수 있다.
  return { levelId: room.levelId, position: faceContains(face, middle) ? middle : { x: Math.round(inside.x) + 0, y: Math.round(inside.y) + 0 }, rotation: 0 }
}

function moveFurniture(editor: Editor, context: RunContext, e: EditOf<'move_furniture'>) {
  const { scene } = editor
  const { id } = findElement(editor, context, e.placement, ['placements'] as const)
  const placement = findEntity(scene, 'placements', id)!
  let position = placement.position
  let rotation = placement.rotation
  if (e.toward !== undefined) {
    const d = VECTORS[e.toward]
    position = { ...position, x: position.x + d.x * e.distance!, y: position.y + d.y * e.distance! }
  } else if (e.turn !== undefined) {
    rotation = (rotation + e.turn) % 360
  } else if (spotModesOf(e) || e.room !== undefined) {
    const spot = findSpot(editor, context, e, placement.size, id)
    if (spot.levelId !== placement.levelId) throw new EditProblem('다른 층으로는 옮길 수 없습니다.')
    position = { ...spot.position, elevation: spot.elevation ?? position.elevation }
    rotation = spot.rotation
  }
  if (e.elevation !== undefined) position = { ...position, elevation: e.elevation }
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  // 위에 얹힌 가구는 scene-core가 계산한 대로 함께 옮긴다(moveWithStacked와 같은 계산).
  const carried = carryStacked(scene, id, { position, rotation })
  const patch = given({ position: same(position, placement.position) ? undefined : position, rotation: rotation === placement.rotation ? undefined : rotation })
  if (Object.keys(patch).length === 0) return
  editor.update('placements', id, patch)
  for (const body of carried) {
    const current = findEntity(editor.scene, 'placements', body.id)!
    const more = given({ position: same(body.position, current.position) ? undefined : body.position, rotation: body.rotation === current.rotation ? undefined : body.rotation })
    if (Object.keys(more).length > 0) editor.update('placements', body.id, more)
  }
}

const spotModesOf = (e: SpotInput) => e.against !== undefined || e.wall !== undefined || e.beside !== undefined || e.on !== undefined || e.center !== undefined

/** 설비가 놓인 방의 id */
function roomAround(editor: Editor, fixtureId: string): string {
  const { levelId, position } = findEntity(editor.scene, 'fixtures', fixtureId)!
  const plan = planOf(editor.scene, levelId)
  const room = [...plan.rooms].find(([face]) => faceContains(face, position))?.[1][0]
  if (!room) throw new EditProblem('설비가 방 안에 있지 않습니다. room에 어느 방의 벽인지 적습니다.', roomList(editor.scene))
  return room.id
}

// ---- 이미지 ----

/** 편집 밖에서 방과 벽을 찾는다(get_image). 하나로 정해지지 않으면 EditProblem을 던진다. */
export function findForImage(scene: Scene, input: { room?: string | undefined; wall?: WallRef | undefined; level?: string | undefined }) {
  const editor = { scene } as Editor
  const context = newContext({ type: 'user' }, {})
  const room = input.room === undefined ? undefined : findRoom(editor, context, input.room)
  const levelId = room?.levelId ?? findLevel(editor, input.level)
  if (input.wall === undefined) return { levelId, room, wall: undefined }
  const ref = typeof input.wall === 'string' || input.room === undefined || input.wall.room !== undefined || input.wall.between !== undefined
    ? input.wall : { ...input.wall, room: input.room }
  const { span } = findSpan(editor, context, ref)
  const wall = span.parts.find((p) => p.kind === 'walls')
  if (!wall) throw new EditProblem('여기에는 벽이 없고 경계선만 있습니다. 입면도는 벽을 봅니다.')
  return { levelId, room, wall: { id: wall.id, at: pointAt(span, span.length / 2) } }
}
