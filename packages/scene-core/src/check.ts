import { draftScene, effectivePatch, fieldGroup, isImmutableKind, readField, type Change } from './changes.ts'
import { versionIdentity } from './commands.ts'
import { findStoredSceneGrowth } from './limits.ts'
import { entitySchemas, findEntity, kinds, type EntityOf, type Kind, type Scene } from './schema.ts'
import { distance } from './topology.ts'
import { sameValue } from './values.ts'

/**
 * 공동 편집의 변경 묶음 규약(M3-2). 서버(방)와 브라우저가 같은 checkBatch로 묶음을 검사하고 적용한다.
 *
 * 조건부 변경(실행 취소, 다시 실행)은 Change에 expect를 붙인다.
 * - patch.expect: 필드마다 "지금 값이 이것일 때만". 빈 배열은 "값이 없을 때만"이다. `provenance.<필드>`도 쓸 수 있다.
 * - remove.expect: 요소가 이 내용 그대로이고, 함께 지워질 딸린 요소가 children 안에 있을 때만.
 * 조건이 맞지 않는 항목은 건너뛰고 notes로 알린다. 조건 없는 변경은 건너뛰지 않고 묶음 전체를 거절한다.
 * 예외는 없는 요소의 remove(같은 것을 동시에 지운 경우)와 바뀌지 않는 종류(IMMUTABLE_KINDS)의 같은 내용 put이다.
 */
export type Expect = Record<string, [] | [unknown]>
export type PutChange = Extract<Change, { type: 'put' }>
export type PatchChange = Extract<Change, { type: 'patch' }>
export type RemoveChange = Extract<Change, { type: 'remove' }>
export interface RemoveExpect {
  /** 지울 때 요소가 이 내용이어야 한다(출처 포함). */
  entity: EntityOf<Kind>
  /** 함께 지워져도 되는 딸린 요소의 id. 적용 시점의 딸린 요소가 이 밖에 있으면 지우지 않는다. */
  children: string[]
}
export type WireChange =
  | PutChange
  | (PatchChange & { expect?: Expect })
  | (RemoveChange & { expect?: RemoveExpect })

export type NoteCode =
  /** 이미 없는 요소라 건너뛰었다(조건부 patch, remove). */
  | 'GONE'
  /** 그사이 다른 사람이 고쳐 건너뛰었다. fields는 건너뛴 필드이며, remove에서는 없다. */
  | 'CHANGED'
  /** 이미 같은 내용의 사본이 있어 아무것도 하지 않았다. */
  | 'SAME_VERSION'
  /** 가구 배치가 쓰는 사본이라 지우지 않았다. */
  | 'VERSION_IN_USE'
  /** 그사이 다른 사람이 딸린 요소(문·창, 사진 등)를 더해 지우지 않았다. */
  | 'HAS_NEW_CHILDREN'
  /** AI나 도면 인식의 patch(origin)가 사용자가 정한 필드를 건너뛰었다. fields는 건너뛴 필드다. */
  | 'USER_VALUE'

export interface Note {
  code: NoteCode
  /** 원인이 된 변경의 순서(0부터) */
  index: number
  kind: Kind
  id: string
  fields?: string[]
}

export type RejectionCode =
  /** 변경의 형식이 잘못되었다. */
  | 'MALFORMED'
  /** 한 묶음의 변경이 MAX_BATCH_CHANGES보다 많다. */
  | 'TOO_MANY'
  /** 이미 있는 id에 put했다. 다른 종류의 id와 겹쳐도 같다. */
  | 'EXISTS'
  /** 바뀌지 않는 종류의 같은 id에 다른 내용을 넣으려 했다. */
  | 'DIFFERENT_VERSION'
  /** 바뀌지 않는 종류를 patch했다. */
  | 'IMMUTABLE'
  /** 조건 없는 patch의 요소가 그사이 지워졌다. 삭제가 이긴다. */
  | 'GONE'
  /** 스키마에 없거나 바꿀 수 없는 필드(id, provenance 자체)다. */
  | 'BAD_FIELD'
  /** 적용한 요소가 스키마에 맞지 않거나 선의 길이가 0이다. */
  | 'INVALID'
  /** 층, 벽, 방, 가구 사본이 없거나, 가구 배치의 크기가 사본과 다르다. */
  | 'MISSING_PARENT'
  /** 장면이 STORED_SCENE_LIMITS를 넘어 더 커진다. */
  | 'LIMIT'
  /** 조건부 변경에서 벽·경계선의 끝을 그사이 다른 사람이 옮겼다. 일부만 되돌리면 이음매가 끊기므로 묶음째 거절한다. */
  | 'ENDPOINT_CHANGED'

export interface Rejection {
  code: RejectionCode
  /** 원인이 된 변경의 순서(0부터). 묶음 전체의 문제(크기 한도, 변경 수)면 null */
  index: number | null
  reason: string
}

export type BatchOutcome =
  | {
      ok: true
      /** 적용한 장면. 원본은 바뀌지 않는다. */
      scene: Scene
      /**
       * 실제로 적용한 변경. 적용 시점의 딸린 삭제를 더하고, 건너뛴 항목과 필드를 뺐으며 expect가 없다.
       * 다른 클라이언트는 이것을 applyChanges로 그대로 적용하면 같은 장면이 된다.
       */
      changes: Change[]
      notes: Note[]
    }
  | { ok: false; rejection: Rejection }

/** 한 묶음의 변경 수 한도. 편집 명령 200개(SCENE_LIMITS.edits)가 각각 여러 변경을 만들 수 있어 넉넉히 둔다. */
export const MAX_BATCH_CHANGES = 5000

const PROVENANCE = 'provenance.'
const LINE_KINDS: readonly Kind[] = ['walls', 'dividers']
type Fields = Record<string, unknown>

const bare = (field: string) => (field.startsWith(PROVENANCE) ? field.slice(PROVENANCE.length) : field)
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string')
/** 값이 undefined인 필드를 뺀다. 네트워크와 저장소를 거친 값과 비교할 수 있게 한다. */
const normalized = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value)) as unknown

/** 바꿀 수 있는 필드 이름인지. `provenance.<필드>`도 그 필드가 스키마에 있어야 한다. */
function fieldAllowed(kind: Kind, field: string) {
  const name = bare(field)
  return name !== 'id' && name !== 'provenance' && Object.hasOwn(entitySchemas[kind].shape, name)
}

/**
 * 지금 장면에서 kind/id를 지우면 함께 지워질 딸린 요소. 딸린 것의 딸린 것이 먼저 온다.
 * 명령을 만든 시점이 아니라 적용하는 시점에 구한다. 그사이 다른 사람이 단 문을 벽 없이 남기지 않기 위해서다.
 */
export function dependents(scene: Scene, kind: Kind, id: string): { kind: Kind; id: string }[] {
  const found: { kind: Kind; id: string }[] = []
  if (kind === 'walls') {
    for (const o of Object.values(scene.openings)) if (o.position.wallId === id) found.push({ kind: 'openings', id: o.id })
  }
  if (kind === 'rooms') {
    for (const p of Object.values(scene.photos)) if (p.roomId === id) found.push({ kind: 'photos', id: p.id })
  }
  if (kind === 'levels') {
    // 층의 벽·방마다 문·창과 사진 전체를 다시 훑으면 벽 수 × 문·창 수가 되어, 층을 지우는 묶음 하나가 서버를 0.5초 넘게 붙잡는다(M3-7).
    // 층의 요소를 먼저 모으고, 벽·방이 있을 때만 문·창과 사진을 한 번씩 훑는다. 층 하나를 지우는 비용은 요소 수에 비례한다.
    const onLevel: { kind: Kind; id: string }[] = []
    const walls = new Set<string>()
    const rooms = new Set<string>()
    for (const child of ['walls', 'dividers', 'rooms', 'fixtures', 'placements'] as const) {
      for (const e of Object.values(scene[child])) {
        if (e.levelId !== id) continue
        onLevel.push({ kind: child, id: e.id })
        if (child === 'walls') walls.add(e.id)
        if (child === 'rooms') rooms.add(e.id)
      }
    }
    const children = new Map<string, string[]>()
    const add = (parent: string, child: string) => {
      const list = children.get(parent)
      if (list) list.push(child)
      else children.set(parent, [child])
    }
    if (walls.size > 0) for (const o of Object.values(scene.openings)) if (walls.has(o.position.wallId)) add(`walls ${o.position.wallId}`, o.id)
    if (rooms.size > 0) for (const p of Object.values(scene.photos)) if (rooms.has(p.roomId)) add(`rooms ${p.roomId}`, p.id)
    for (const e of onLevel) {
      const kind: Kind = e.kind === 'walls' ? 'openings' : 'photos'
      for (const child of children.get(`${e.kind} ${e.id}`) ?? []) found.push({ kind, id: child })
      found.push(e)
    }
  }
  return found
}

/** 형식이 잘못되었으면 그 이유 */
function malformed(c: unknown): string | null {
  if (!isRecord(c)) return '변경이 객체가 아닙니다'
  if (typeof c.kind !== 'string' || !(kinds as string[]).includes(c.kind)) return '알 수 없는 종류입니다'
  if (c.type === 'put') {
    if (!isRecord(c.entity) || typeof c.entity.id !== 'string') return 'put에 요소나 id가 없습니다'
    return null
  }
  if (c.type !== 'patch' && c.type !== 'remove') return '알 수 없는 변경입니다'
  if (typeof c.id !== 'string') return 'id가 없습니다'
  if (c.type === 'patch') {
    if (!isRecord(c.set) || !isStrings(c.unset)) return 'patch의 set이나 unset이 잘못되었습니다'
    if (c.origin !== undefined && c.origin !== 'document' && c.origin !== 'ai') return '알 수 없는 출처입니다'
    if (c.expect !== undefined
      && !(isRecord(c.expect) && Object.values(c.expect).every((v) => Array.isArray(v) && v.length <= 1))) {
      return 'patch의 조건이 잘못되었습니다'
    }
    return null
  }
  if (c.expect !== undefined && !(isRecord(c.expect) && isRecord(c.expect.entity) && isStrings(c.expect.children))) {
    return 'remove의 조건이 잘못되었습니다'
  }
  return null
}

/**
 * 가구 배치가 가리키는 사본이 지금 장면에 있는지. 없으면 그 이유.
 * 배치를 넣거나 가구를 바꾸는 순간에 본다. 받는 쪽이 사본보다 배치를 먼저 적용하는 일이 없도록 사본이 먼저 와야 한다.
 */
function missingVersion(scene: Scene, kind: Kind, entity: unknown): string | null {
  if (kind !== 'placements') return null
  const { item } = entity as EntityOf<'placements'>
  if (item.type !== 'furniture' || findEntity(scene, 'furnitureVersions', item.variantVersionId)) return null
  return `가구 사본 ${item.variantVersionId}가 없습니다. 사본의 put을 배치보다 먼저 보내야 합니다`
}

/** 요소가 가리키는 것이 지금 장면에 있는지. 없으면 그 이유. checkVersion이면 가구 배치의 사본과 크기까지 본다. */
function missingParent(scene: Scene, kind: Kind, entity: EntityOf<Kind>, checkVersion: boolean): string | null {
  const e = entity as Fields
  if (typeof e.levelId === 'string' && !findEntity(scene, 'levels', e.levelId)) return `층 ${e.levelId}가 없습니다`
  if (kind === 'openings') {
    const { wallId } = (entity as EntityOf<'openings'>).position
    if (!findEntity(scene, 'walls', wallId)) return `벽 ${wallId}가 없습니다`
  }
  if (kind === 'photos') {
    const { roomId } = entity as EntityOf<'photos'>
    if (!findEntity(scene, 'rooms', roomId)) return `방 ${roomId}가 없습니다`
  }
  if (kind === 'placements' && checkVersion) {
    const { item, size } = entity as EntityOf<'placements'>
    if (item.type === 'furniture') {
      const version = findEntity(scene, 'furnitureVersions', item.variantVersionId)
      if (!version) return `가구 사본 ${item.variantVersionId}가 없습니다. 사본의 put을 배치보다 먼저 보내야 합니다`
      if (!sameValue(version.size, size)) return '가구 배치의 크기가 사본과 다릅니다'
    }
  }
  return null
}

/**
 * 변경 묶음을 검사하고 적용한다. 하나라도 거절이면 묶음 전체를 거절하고 아무것도 적용하지 않는다.
 * 원본 장면은 바꾸지 않는다. 입력을 믿지 않으므로 네트워크에서 받은 그대로 넘겨도 된다. 던지지 않는다.
 *
 * 검사(순서대로):
 * - put: 이미 있는 id면 EXISTS. 바뀌지 않는 종류는 같은 내용이면 SAME_VERSION 알림, 다르면 DIFFERENT_VERSION.
 *   요소는 넣는 즉시 스키마로 검사한다.
 * - patch: 바뀌지 않는 종류면 IMMUTABLE. 없는 요소면 조건부는 GONE 알림, 조건 없으면 GONE 거절.
 *   조건부는 기대값과 다른 필드를 FIELD_GROUPS(배치의 item과 size)와 출처까지 함께 빼고, 벽·경계선의 끝이 다르면 거절한다.
 *   origin이 있으면 applyChanges와 같이 사용자 값을 건너뛰고 USER_VALUE로 알린다.
 * - remove: 없으면 GONE 알림. 쓰이는 사본이면 VERSION_IN_USE 알림. 조건부는 내용이 같고 딸린 요소가 children 안일 때만.
 *   적용 시점의 딸린 요소(벽의 문·창, 방의 사진, 층의 모든 것)를 함께 지운다.
 * - 끝에서 건드린 요소마다 선의 길이 0, 부모(층, 벽, 방) 존재, 배치를 넣거나 item·size를 바꿨으면 사본과 크기를 본다.
 *   그래서 한 묶음 안에서는 중간에 길이가 0이 되어도 된다.
 * - 장면이 STORED_SCENE_LIMITS를 넘게 되면 LIMIT. 이미 넘은 장면은 그 항목이 더 커질 때만 거절한다.
 *   에이전트의 한도(SCENE_LIMITS)는 묶음을 만드는 runEdits가 본다.
 *
 * 기하 문제(열린 방, 겹친 문)는 받아들인다. 영역을 계산하지 않는다.
 */
export interface CheckOptions {
  /**
   * 조건부 변경(expect)을 허용할지. 기본 false(일반 편집)이며, 실행 취소·다시 실행만 true로 부른다.
   * 옵션을 빠뜨린 호출이 우회로가 되지 않도록 안전한 쪽을 기본으로 둔다.
   * 조건부 patch는 지워진 요소를 건너뛰므로, 일반 편집에 빈 expect를 붙여 보내면 5.1(삭제가 이긴다)을 비켜 갈 수 있기 때문이다.
   */
  conditional?: boolean
}

export function checkBatch(scene: Scene, changes: readonly WireChange[], { conditional = false }: CheckOptions = {}): BatchOutcome {
  const reject = (code: RejectionCode, index: number | null, reason: string): BatchOutcome =>
    ({ ok: false, rejection: { code, index, reason } })
  const wire = changes as unknown
  if (!Array.isArray(wire)) return reject('MALFORMED', null, '변경 목록이 아닙니다')
  if (wire.length > MAX_BATCH_CHANGES) {
    return reject('TOO_MANY', null, `변경이 너무 많습니다(${wire.length}개, 한도 ${MAX_BATCH_CHANGES})`)
  }

  const draft = draftScene(scene)
  const out: Change[] = []
  const notes: Note[] = []
  /** 끝에서 참조를 볼 요소. 그 요소를 마지막으로 건드린 변경의 순서와, 가구 사본까지 볼지 */
  const touched = new Map<string, { kind: Kind; id: string; index: number; version: boolean }>()
  let linesChanged = false
  const apply = (change: Change) => {
    draft.apply(change)
    out.push(change)
    if (LINE_KINDS.includes(change.kind)) linesChanged = true
  }
  const note = (code: NoteCode, index: number, kind: Kind, id: string, fields?: string[]) =>
    notes.push({ code, index, kind, id, ...(fields && { fields }) })
  /** 바꾼 요소를 바로 스키마로 검사한다. 잘못된 요소가 남으면 뒤의 변경(딸린 요소 찾기 등)이 그 값을 읽기 때문이다. */
  const invalid = (kind: Kind, id: string): string | null => {
    const parsed = entitySchemas[kind].safeParse(findEntity(draft.scene, kind, id))
    return parsed.success ? null : `${kind} ${id}: ${parsed.error.issues[0]?.message ?? '형식 오류'}`
  }
  const touch = (kind: Kind, id: string, index: number, version: boolean) => {
    const key = `${kind} ${id}`
    touched.set(key, { kind, id, index, version: version || (touched.get(key)?.version ?? false) })
  }

  for (const [i, raw] of wire.entries()) {
    const problem = malformed(raw)
    if (problem) return reject('MALFORMED', i, problem)
    const c = raw as WireChange
    if (!conditional && c.type !== 'put' && c.expect !== undefined) {
      return reject('MALFORMED', i, '일반 편집에는 조건(expect)을 붙일 수 없습니다')
    }
    const { kind } = c
    const now = draft.scene

    if (c.type === 'put') {
      const { id } = c.entity
      if (isImmutableKind(kind)) {
        const existing = findEntity(now, kind, id)
        if (existing) {
          // 대표 사진만 다른 사본은 같은 사본이다(versionIdentity). 명령(putFurnitureVersion)과 같은 기준이다.
          const same = sameValue(
            versionIdentity(normalized(existing) as EntityOf<'furnitureVersions'>),
            versionIdentity(normalized(c.entity) as EntityOf<'furnitureVersions'>),
          )
          if (!same) return reject('DIFFERENT_VERSION', i, `가구 사본 ${id}는 이미 다른 내용으로 있습니다`)
          note('SAME_VERSION', i, kind, id)
          continue
        }
      }
      if (kinds.some((k) => Object.hasOwn(now[k], id))) return reject('EXISTS', i, `${id}가 이미 있습니다`)
      const parsed = entitySchemas[kind].safeParse(c.entity)
      if (!parsed.success) return reject('INVALID', i, `${kind} ${id}: ${parsed.error.issues[0]?.message ?? '형식 오류'}`)
      const version = missingVersion(now, kind, c.entity)
      if (version) return reject('MISSING_PARENT', i, `${kind} ${id}: ${version}`)
      apply({ type: 'put', kind, entity: c.entity })
      touch(kind, id, i, true)
      continue
    }

    if (c.type === 'patch') {
      if (isImmutableKind(kind)) return reject('IMMUTABLE', i, `${kind}는 고칠 수 없습니다`)
      const names = [...Object.keys(c.set), ...c.unset, ...Object.keys(c.expect ?? {})]
      const bad = names.find((f) => !fieldAllowed(kind, f))
      if (bad !== undefined) return reject('BAD_FIELD', i, `${kind}.${bad}는 바꿀 수 없는 필드입니다`)
      const current = findEntity(now, kind, c.id)
      if (!current) {
        // 삭제가 이긴다. 조건 없는 편집이 그사이 지워진 요소를 고치면 묶음 전체를 거절한다.
        // 그 patch만 건너뛰면 벽 나누기의 새 조각처럼 지운 벽의 일부가 되살아난다(M3-1 보고서 5.1).
        if (c.expect) { note('GONE', i, kind, c.id); continue }
        return reject('GONE', i, `${kind} ${c.id}가 그사이 지워졌습니다`)
      }
      let set: Fields = { ...c.set }
      let unset = [...c.unset]
      if (c.expect) {
        const failed = new Set<string>()
        for (const [field, expected] of Object.entries(c.expect)) {
          const value = readField(current, field)
          const matches = expected.length === 0 ? value === undefined : sameValue(normalized(value), normalized(expected[0]))
          if (!matches) for (const f of fieldGroup(kind, bare(field))) failed.add(f)
        }
        if (LINE_KINDS.includes(kind) && (failed.has('start') || failed.has('end'))) {
          return reject('ENDPOINT_CHANGED', i, `${kind} ${c.id}의 끝을 그사이 다른 사람이 옮겼습니다`)
        }
        if (failed.size > 0) {
          set = Object.fromEntries(Object.entries(set).filter(([f]) => !failed.has(bare(f))))
          unset = unset.filter((f) => !failed.has(bare(f)))
          note('CHANGED', i, kind, c.id, [...failed])
        }
      }
      const patch: PatchChange = { type: 'patch', kind, id: c.id, set, unset, ...(c.origin && { origin: c.origin }) }
      if (c.origin) {
        // 적용 시점에 사용자 값을 건너뛰는 것은 applyChanges와 같다. 건너뛴 필드를 알리고, 보낼 변경에서도 뺀다.
        const kept = effectivePatch(current, patch)
        const skipped = [...new Set([...Object.keys(set), ...unset].map(bare))]
          .filter((f) => !Object.hasOwn(kept.set, f) && !kept.unset.includes(f)
            && !Object.hasOwn(kept.set, PROVENANCE + f) && !kept.unset.includes(PROVENANCE + f))
        if (skipped.length > 0) note('USER_VALUE', i, kind, c.id, skipped)
        Object.assign(patch, kept)
      }
      if (Object.keys(patch.set).length + patch.unset.length === 0) continue
      apply(patch)
      const error = invalid(kind, c.id)
      if (error) return reject('INVALID', i, error)
      if (Object.hasOwn(patch.set, 'item')) {
        const version = missingVersion(draft.scene, kind, findEntity(draft.scene, kind, c.id)!)
        if (version) return reject('MISSING_PARENT', i, `${kind} ${c.id}: ${version}`)
      }
      touch(kind, c.id, i, Object.hasOwn(patch.set, 'item') || Object.hasOwn(patch.set, 'size') || patch.unset.includes('size'))
      continue
    }

    const current = findEntity(now, kind, c.id)
    if (!current) { note('GONE', i, kind, c.id); continue }
    if (isImmutableKind(kind)) {
      const inUse = Object.values(now.placements)
        .some((p) => p.item.type === 'furniture' && p.item.variantVersionId === c.id)
      if (inUse) { note('VERSION_IN_USE', i, kind, c.id); continue }
      apply({ type: 'remove', kind, id: c.id })
      continue
    }
    const deps = dependents(now, kind, c.id)
    if (c.expect) {
      if (!sameValue(normalized(current), normalized(c.expect.entity))) { note('CHANGED', i, kind, c.id); continue }
      const allowed = new Set(c.expect.children)
      if (deps.some((d) => !allowed.has(d.id))) { note('HAS_NEW_CHILDREN', i, kind, c.id); continue }
    }
    for (const d of deps) apply({ type: 'remove', kind: d.kind, id: d.id })
    apply({ type: 'remove', kind, id: c.id })
  }

  const after = draft.scene
  for (const { kind, id, index, version } of touched.values()) {
    const entity = findEntity(after, kind, id)
    if (!entity) continue
    if (LINE_KINDS.includes(kind)) {
      const { start, end } = entity as EntityOf<'walls' | 'dividers'>
      if (distance(start, end) === 0) return reject('INVALID', index, `${kind} ${id}: 길이가 0입니다`)
    }
    const missing = missingParent(after, kind, entity, version)
    if (missing) return reject('MISSING_PARENT', index, `${kind} ${id}: ${missing}`)
  }

  const growth = findStoredSceneGrowth(scene, after, linesChanged)
  if (growth) {
    return reject('LIMIT', null, `장면이 너무 큽니다(${growth.limit} 한도 ${growth.max}, ${growth.before} → ${growth.after})`)
  }
  return { ok: true, scene: after, changes: out, notes }
}
