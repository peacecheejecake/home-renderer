import { applyChanges, isUserOwned, type Change } from './changes.ts'
import {
  SceneError, addEntity, detectRooms, drawLine, getEntity, joinOpenEnds, moveCorner, moveLine, pushWalls, removeEntity,
  settleRooms, splitLine, splitWall, updateEntity,
  type EditOrigin, type EntityPatch, type LineKind, type LineRef, type NewEntity, type Permissions, type Skip,
} from './commands.ts'
import { placeFurniture, replaceItem, type NewPlacement, type Replacement } from './furniture.ts'
import { createId } from './ids.ts'
import { SCENE_LIMITS, checkSceneSize } from './limits.ts'
import {
  entitySchemas, findEntity, kinds, pointSchema, type EntityOf, type FurnitureVersion, type Kind, type Point, type Scene,
} from './schema.ts'
import { TOLERANCE, distance, openingSpan, roundPoint } from './topology.ts'
import { validateScene, type Issue } from './validate.ts'
import { sameValue } from './values.ts'

export type Actor = { type: 'user' } | { type: 'agent'; name: string }

/**
 * 한 번에 적용하고 한 번에 되돌리는 변경 묶음. JSON으로 그대로 전송하고 저장할 수 있다.
 * changes는 runEdits에 넘긴 바로 그 장면에 대한 것이다. 장면이 달라졌으면 적용하지 말고 runEdits를 다시 부른다.
 */
export interface Batch {
  id: string
  actor: Actor
  label: string
  changes: Change[]
}

export interface AppliedField {
  field: string
  /** 없던 값이나 지운 값이면 없다. */
  from?: unknown
  to?: unknown
  /** 사용자가 정한 값이었는지. 에이전트가 덮어쓴 값을 보여줄 때 쓴다. */
  wasUserValue: boolean
  /** 시킨 것이 아니라, 시킨 요소를 따라 움직였는지 */
  followed: boolean
}

export interface AppliedItem {
  type: 'added' | 'updated' | 'removed'
  kind: Kind
  id: string
  /**
   * 값이나 출처가 달라진 필드. 값은 같고 출처만 달라지면 from과 to가 같다.
   * 벽과 함께 옮겨져 좌표를 고칠 필요가 없는 문·창은 position에 벽 중심선 위의 실제 자리를 적는다.
   */
  fields: AppliedField[]
}

export interface BatchResult {
  applied: AppliedItem[]
  /** edit은 몇 번째 편집(0부터)에서 나왔는지 */
  skipped: (Skip & { edit: number })[]
  issues: {
    /** 이 묶음 때문에 새로 생긴 문제 */
    appeared: Issue[]
    resolved: Issue[]
    /** 전부터 있었고 그대로인 문제 */
    remaining: Issue[]
  }
}

export interface BatchFailure {
  ok: false
  /** 잘못된 편집의 순서(0부터). 편집과 관계없는 이유(장면 크기, 허용 목록의 형식 등)면 null */
  index: number | null
  /**
   * EXISTS는 주어진 id의 요소가 이미 있는 것이다. 답을 받지 못해 같은 요청을 다시 보냈다면 앞의 요청이 적용된 것이다.
   * 새 id를 주는 편집이 든 요청만 이렇게 알 수 있다. 이동만 있는 요청을 다시 보내면 한 번 더 움직인다(BatchOptions.id 참고).
   */
  code: SceneError['code'] | 'EXISTS'
  reason: string
  /** 실패하기 전까지 건너뛴 것. 건너뛴 요소를 뒤의 편집이 가리켜 실패했을 수 있다. */
  skipped: BatchResult['skipped']
}

export type Editor = Omit<BatchEditor, 'changes' | 'isFollowed' | 'close'>

class ExistsError extends SceneError {
  constructor(id: string) { super('INVALID', `${id}가 이미 있습니다`) }
}

/**
 * 편집 하나. 앞 편집이 만든 것까지 들어 있는 장면을 editor.scene으로 볼 수 있다. async 함수는 쓸 수 없다.
 * 바뀐 장면에서 다시 실행될 수 있으므로 좌표는 editor.scene에서 구하고, 새 요소의 id는 밖에서 정해 둔다.
 */
export type Edit = (editor: Editor) => void

export interface BatchOptions {
  actor: Actor
  label: string
  /** 사용자가 직접 시킨 항목 */
  allow?: Permissions
  /**
   * 묶음의 id. 없으면 새로 만든다. runEdits는 앞서 실행한 묶음을 기억하지 않으므로, 요청을 다시 받을 수 있는 쪽이
   * 요청마다 같은 id를 주고, 적용한 id를 기억해 두 번 적용하지 않아야 한다.
   */
  id?: string
}

/** 편집 명령을 실행자의 권한으로 이어서 실행한다. 선을 바꾸면 방도 함께 정리한다. */
class BatchEditor {
  #scene: Scene
  readonly #origin: EditOrigin
  readonly #changes: Change[] = []
  readonly #followed = new Map<string, boolean>()
  #following = new Set<string>()
  #count = 0
  #closed = false

  constructor(scene: Scene, origin: EditOrigin) {
    this.#scene = scene
    this.#origin = {
      ...origin,
      // 한 필드를 시켜서도 바꾸고 따라서도 움직였으면 시킨 것으로 본다(#run).
      onFollow: (kind, id, fields) => fields.forEach((f) => this.#following.add(`${kind} ${id} ${f}`)),
    }
  }

  get scene(): Scene { return this.#scene }
  get changes(): Change[] { return [...this.#changes] }
  /** 시키지 않았는데 따라 움직이기만 한 필드인지 */
  isFollowed(kind: Kind, id: string, field: string) { return this.#followed.get(`${kind} ${id} ${field}`) ?? false }
  close() { this.#closed = true }

  /** 명령마다 처음에 부른다. */
  #begin(newId?: string) {
    if (this.#closed) throw new TypeError('끝난 묶음은 더 고칠 수 없습니다')
    this.#following.clear()
    this.#count += 1
    if (this.#isAgent && this.#count > SCENE_LIMITS.edits) {
      throw new SceneError('LIMIT', `한 묶음의 편집이 너무 많습니다(edits 한도 ${SCENE_LIMITS.edits})`)
    }
    if (newId !== undefined && kinds.some((kind) => findEntity(this.#scene, kind, newId))) throw new ExistsError(newId)
  }

  get #isAgent() { return this.#origin.source !== 'user' }

  #run(changes: readonly Change[]) {
    const after = applyChanges(this.#scene, changes)
    // 다음 명령이 영역을 계산하기 전에 본다.
    if (this.#isAgent && changes.length > 0) checkSceneSize(after)
    this.#scene = after
    this.#changes.push(...changes)
    for (const change of changes) {
      if (change.type !== 'patch') continue
      for (const field of [...Object.keys(change.set), ...change.unset]) {
        const key = `${change.kind} ${change.id} ${field}`
        this.#followed.set(key, this.#following.has(key) && (this.#followed.get(key) ?? true))
      }
    }
  }

  #settle(levelId: string, changes: readonly Change[]) {
    this.#run(settleRooms(this.#scene, levelId, changes, this.#origin))
  }

  /** 벽과 경계선이 아닌 요소를 넣는다. id를 주면 뒤의 편집에서 가리킬 수 있다. */
  add<K extends Exclude<Kind, LineKind>>(kind: K, input: NewEntity<K>) {
    // 사본은 같은 내용이 이미 있어도 된다(putFurnitureVersion).
    this.#begin(kind === 'furnitureVersions' ? undefined : input.id)
    // 타입을 지키지 않은 호출이 겹친 벽을 만들거나 방을 정리하지 않고 지나가지 않게 한다.
    if ((kind as Kind) === 'walls' || (kind as Kind) === 'dividers') throw new SceneError('INVALID', '벽과 경계선은 draw로 그립니다')
    this.#run(addEntity(this.#scene, kind, input, this.#origin))
  }

  /** 가구를 놓는다. 장면에 없는 사본이면 함께 넣는다. placement.id를 주면 뒤의 편집에서 가리킬 수 있다. */
  place(version: FurnitureVersion | string, placement: NewPlacement) {
    this.#begin(placement.id)
    this.#run(placeFurniture(this.#scene, version, placement, this.#origin))
  }

  /** 배치의 가구를 다른 사본이나 빈 공간으로 바꾼다. 사용자 값이라 고칠 수 없는 것이 있으면 건너뛴다. */
  replace(placementId: string, replacement: Replacement, name?: string) {
    this.#begin()
    this.#run(replaceItem(this.#scene, placementId, replacement, this.#origin, name))
  }

  /** 벽이나 경계선을 그린다. 이미 선이 있는 구간은 빼고, 새 벽에 거의 닿은 열린 끝을 잇고, 새로 닫힌 영역에 방을 만든다. */
  draw<K extends LineKind>(kind: K, line: NewEntity<K>) {
    this.#begin(line.id)
    let after = this.#scene
    const changes: Change[] = []
    const add = (more: Change[]) => {
      changes.push(...more)
      after = applyChanges(after, more)
    }
    add(drawLine(this.#scene, kind, line, this.#origin))
    const walls = changes.flatMap((c) => (c.type === 'put' && c.kind === 'walls' ? [c.entity.id] : []))
    for (const id of walls) add(joinOpenEnds(after, id, this.#origin))
    this.#settle(line.levelId, changes)
  }

  /** 값이 undefined인 필드는 지운다. 벽과 경계선의 끝점은 moveLine과 moveCorner로 바꾼다. */
  update<K extends Kind>(kind: K, id: string, patch: EntityPatch<K>) {
    this.#begin()
    // 다른 층으로 보내면 이어진 벽과 떨어진다.
    if ((kind === 'walls' || kind === 'dividers') && Object.hasOwn(patch, 'levelId')) {
      throw new SceneError('INVALID', `${kind}.levelId: 벽과 경계선은 다른 층으로 옮길 수 없습니다`)
    }
    this.#run(updateEntity(this.#scene, kind, id, patch, this.#origin))
  }

  remove(kind: Kind, id: string) {
    this.#begin()
    const entity = getEntity(this.#scene, kind, id)
    const changes = removeEntity(this.#scene, kind, id, this.#origin)
    if ('start' in entity) this.#settle(entity.levelId, changes)
    else this.#run(changes)
  }

  moveLine(kind: LineKind, id: string, delta: Point) {
    this.#begin()
    const { levelId } = getEntity(this.#scene, kind, id)
    this.#settle(levelId, moveLine(this.#scene, kind, id, checkPoint(delta), this.#origin))
  }

  /** 한 직선 위의 벽들을 직각 방향으로 민다. 만나는 벽은 늘거나 줄기만 하고 어떤 벽도 기울지 않는다. */
  pushWalls(named: readonly LineRef[], delta: Point) {
    this.#begin()
    const [first] = named
    if (!first) throw new SceneError('INVALID', '밀 벽이 없습니다')
    const { levelId } = getEntity(this.#scene, first.kind, first.id)
    this.#settle(levelId, pushWalls(this.#scene, named, checkPoint(delta), this.#origin))
  }

  /** from에서 만나는 선의 끝을 모두 옮긴다. only를 주면 그 종류만 옮긴다. */
  moveCorner(levelId: string, from: Point, to: Point, only?: LineKind) {
    this.#begin()
    getEntity(this.#scene, 'levels', levelId)
    const lines = (only ? [only] : ['walls', 'dividers'] as const).flatMap((kind) => Object.values(this.#scene[kind]))
    checkPoint(from)
    if (!lines.some((l) => l.levelId === levelId && [l.start, l.end].some((p) => distance(p, from) <= TOLERANCE))) {
      throw new SceneError('NOT_FOUND', `(${from.x}, ${from.y})에서 끝나는 선이 없습니다`)
    }
    this.#settle(levelId, moveCorner(this.#scene, levelId, from, checkPoint(to), only, this.#origin))
  }

  /** 벽의 start에서 offset만큼 떨어진 곳에서 나눈다. 뒷부분이 newId를 가진다. */
  splitWall(id: string, offset: number, newId?: string) {
    this.#begin(newId)
    this.#run(splitWall(this.#scene, id, offset, newId, this.#origin))
  }

  /** 벽이나 경계선을 나눈다. 뒷부분이 newId를 가지며 출처도 이어받는다. */
  splitLine(kind: LineKind, id: string, offset: number, newId?: string) {
    this.#begin(newId)
    this.#run(splitLine(this.#scene, kind, id, offset, newId, this.#origin))
  }

  /** 방이 없는 닫힌 영역마다 방을 만든다. */
  detectRooms(levelId: string) {
    this.#begin()
    this.#run(detectRooms(this.#scene, levelId, this.#origin))
  }
}

function checkPoint(p: Point): Point {
  const result = pointSchema.safeParse(p)
  if (!result.success) throw new SceneError('INVALID', `좌표: ${result.error.message}`)
  return result.data
}

/** 허용 목록이 실제 요소의 실제 필드를 하나씩 가리키는 형식인지 */
function checkPermissions({ overwrite = [], remove = [] }: Permissions) {
  for (const { kind, id, field } of [...overwrite, ...remove.map((r) => ({ ...r, field: null }))]) {
    const known = kinds.includes(kind) && typeof id === 'string'
      && (field === null || (field !== 'id' && field !== 'provenance' && Object.hasOwn(entitySchemas[kind].shape, field)))
    if (!known) throw new SceneError('INVALID', `허용 목록에 쓸 수 없는 항목입니다: ${[kind, id, field ?? '삭제'].join(' ')}`)
  }
}

/**
 * 편집들을 차례로 실행해 한 묶음으로 만든다. scene은 바꾸지 않으며, 하나라도 잘못되면 아무것도 만들지 않는다.
 *
 * 적용은 지금 장면으로 runEdits를 부르고, 돌려받은 changes를 기다림 없이 바로 그 장면에 적용하는 것이다.
 * 미리보기는 결과만 쓰고 버린다. 미리보기로 만든 changes를 나중에 적용하면 그사이 사용자가 고친 것을 덮어쓰므로,
 * 적용할 때는 같은 편집과 허용 목록으로 다시 부른다. 그러면 바뀐 장면에서 처음 실행한 것과 같다.
 *
 * 실행자가 에이전트면 사용자가 정한 것을 지킨다. allow에 적힌 것만 덮어쓰거나 지우고, 나머지는 건너뛰어 skipped로 알린다.
 * allow에 적힌 필드에 쓴 값은 사용자 값이 되고, 그 밖에 에이전트가 정한 값은 ai로 기록한다.
 * SCENE_LIMITS도 에이전트의 묶음에만 적용한다.
 */
export function runEdits(
  scene: Scene, { actor, label, allow = {}, id = createId() }: BatchOptions, edits: readonly Edit[],
): { ok: true; batch: Batch; result: BatchResult; scene: Scene } | BatchFailure {
  const skipped: BatchResult['skipped'] = []
  let index: number | null = null
  const onSkip = (skip: Skip) => skipped.push({ ...skip, edit: index! })
  const isAgent = actor.type === 'agent'
  const editor = new BatchEditor(scene, isAgent ? { source: 'ai', allow, onSkip } : { source: 'user', onSkip })
  try {
    if (isAgent && !actor.name.trim()) throw new SceneError('INVALID', '에이전트의 이름이 없습니다')
    checkPermissions(allow)
    if (isAgent) checkSceneSize(scene)
    for (const [i, edit] of edits.entries()) {
      index = i
      const returned: unknown = edit(editor)
      // 형 검사는 async 함수를 막지 못한다. 묶음을 만든 뒤에 실행되는 편집은 조용히 사라지므로 바로 거절한다.
      if (returned instanceof Promise) {
        returned.catch(() => {})
        throw new SceneError('INVALID', 'async 편집은 쓸 수 없습니다')
      }
    }
    const { changes, scene: after } = editor
    return { ok: true, batch: { id, actor, label, changes }, result: describe(scene, after, editor, skipped), scene: after }
  } catch (error) {
    if (!(error instanceof SceneError)) throw error
    return { ok: false, index, code: error instanceof ExistsError ? 'EXISTS' : error.code, reason: error.message, skipped }
  } finally {
    editor.close()
  }
}

type Fields = Record<string, unknown>
const read = (entity: object | undefined, field: string) =>
  entity && Object.hasOwn(entity, field) ? (entity as Fields)[field] : undefined

function describe(before: Scene, after: Scene, editor: BatchEditor, skipped: BatchResult['skipped']): BatchResult {
  const touched = new Map(editor.changes.map((change) => {
    const { kind } = change
    const id = change.type === 'put' ? change.entity.id : change.id
    return [`${kind} ${id}`, { kind, id }] as const
  }))

  const applied = [...touched.values()].flatMap(({ kind, id }): AppliedItem[] => {
    const [old, now] = [findEntity(before, kind, id), findEntity(after, kind, id)]
    if (!old && !now) return []
    const names = new Set([old, now].flatMap((e) => [...Object.keys(e ?? {}), ...Object.keys(e?.provenance ?? {})]))
    const fields = [...names].flatMap((field): AppliedField[] => {
      if (field === 'id' || field === 'provenance') return []
      const [from, to] = [read(old, field), read(now, field)]
      if (sameValue(from, to) && (!old || !now || sameValue(read(old?.provenance, field), read(now?.provenance, field)))) return []
      return [{
        field, ...(from !== undefined && { from }), ...(to !== undefined && { to }),
        wasUserValue: old !== undefined && isUserOwned(old, field), followed: editor.isFollowed(kind, id, field),
      }]
    })
    return old && now && fields.length === 0 ? [] : [{ type: !old ? 'added' : !now ? 'removed' : 'updated', kind, id, fields }]
  })

  // 벽이 옆으로 움직이면 문·창은 좌표를 고치지 않아도 벽을 따라간다.
  for (const opening of Object.values(after.openings)) {
    const old = findEntity(before, 'openings', opening.id)
    if (!old || applied.some((a) => a.id === opening.id && a.fields.some((f) => f.field === 'position'))) continue
    const [from, to] = [placeOf(before, old), placeOf(after, opening)]
    if (!from || !to || distance(from, to) <= TOLERANCE) continue
    const field: AppliedField = {
      field: 'position', from, to, wasUserValue: isUserOwned(old, 'position'), followed: true,
    }
    const item = applied.find((a) => a.id === opening.id)
    if (item) item.fields.push(field)
    else applied.push({ type: 'updated', kind: 'openings', id: opening.id, fields: [field] })
  }
  return { applied, skipped, issues: compareIssues(before, after) }
}

function placeOf(scene: Scene, opening: EntityOf<'openings'>) {
  const { wallId } = opening.position
  const wall = findEntity(scene, 'walls', wallId)
  return wall && { wallId, ...roundPoint(openingSpan(wall, opening).center) }
}

function compareIssues(before: Scene, after: Scene): BatchResult['issues'] {
  const keyOf = ({ code, targets }: Issue) => JSON.stringify([code, ...targets.map((t) => t.id).sort()])
  // 한 벽의 양 끝이 모두 열린 경우처럼 같은 문제가 여러 번 나올 수 있다.
  const old = new Map<string, Issue[]>()
  for (const issue of validateScene(before)) old.set(keyOf(issue), [...old.get(keyOf(issue)) ?? [], issue])
  const [appeared, remaining]: [Issue[], Issue[]] = [[], []]
  for (const issue of validateScene(after)) (old.get(keyOf(issue))?.pop() ? remaining : appeared).push(issue)
  return { appeared, resolved: [...old.values()].flat(), remaining }
}
