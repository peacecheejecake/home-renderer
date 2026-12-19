import {
  TOLERANCE, dependents, distance, distanceToSegment, kinds, type Kind, type Point, type Scene,
} from './sc.ts'
import {
  REFERENCE_FIELD, TOP_DOWN, buildEntity, entityKey, fieldGroups, fieldNames, find, groupValue, isLineKind,
  parentOf, preferredProvenance, same, valueFields, type Entity,
} from './fields.ts'

/**
 * 장면 단위 3방향 병합(M5-1a 시제품). 입력은 공통 조상 base, 받는 쪽 ours(대상 브랜치의 작업본), 보내는 쪽 theirs.
 * 세 장면은 parseScene을 통과하고 MISSING_REFERENCE가 없다고 본다(커밋과 checkBatch가 보장한다).
 *
 * 규칙(보고서 2장):
 * - 필드 단위. 묶음은 FIELD_GROUPS와 `provenance.<필드>`. 한쪽만 바꾸면 그쪽, 같게 바꾸면 그 값, 다르게 바꾸면 충돌.
 *   값이 같고 출처만 다르면 충돌이 아니고 사용자 출처를 남긴다.
 * - 삭제: 한쪽이 지운 요소와 그 딸린 요소(지운 쪽에서 함께 사라진 것) 중 하나라도 다른 쪽이 고치거나 더했으면
 *   "지우기/살리기" 충돌 하나. 기본은 살리기. 딸린 요소의 부모 참조 필드가 충돌이면 그 충돌도 이 선택에 넣는다.
 * - 기하 묶음: 벽·경계선의 끝과 문·창 위치 중 바뀐 것을, 세 장면 어느 쪽에서든 같은 점이거나 선 위에 닿아 있으면 묶는다.
 *   한 묶음 안에서 받는 쪽과 보내는 쪽이 서로 다른 것을 바꿨으면 묶음 전체가 충돌 하나다. 고른 쪽의 값을 묶음 전체에 쓴다.
 * - 가구 사본은 합집합. 어느 한쪽이 지웠고 결과의 배치가 쓰지 않으면 뺀다.
 * - 마지막에 부모가 없는 요소를 함께 지우고 dropped로 알린다(정상 경로에서는 비어 있어야 한다).
 */

export type Side = 'ours' | 'theirs'
type From = 'B' | 'O' | 'T'
type Pick = { from: From } | { conflict: string }

export interface ConflictItem {
  kind: Kind
  id: string
  /** 묶음의 필드. null이면 요소 전체(있음과 없음)다. */
  fields: string[] | null
  base: unknown
  ours: unknown
  theirs: unknown
}

export interface Conflict {
  key: string
  /**
   * - field: 같은 묶음을 서로 다르게 바꿨다.
   * - delete: 한쪽은 지우고 한쪽은 고치거나 딸린 요소를 더했다. deletedBy가 지운 쪽이다.
   * - geometry: 이어진 벽 끝·문 위치를 양쪽이 다르게 옮겼다.
   */
  type: 'field' | 'delete' | 'geometry'
  deletedBy?: Side
  defaultSide: Side
  items: ConflictItem[]
}

export interface MergeNote {
  code: 'PROVENANCE_KEPT'
  kind: Kind
  id: string
  fields: string[]
  /** 출처를 남긴 쪽 */
  side: Side
}

export interface MergeResult {
  scene: Scene
  /** 부모가 없어 함께 지운 요소 중 충돌 항목으로 알리지 않은 것. 규칙이 맞으면 비어 있다. */
  dropped: { kind: Kind; id: string }[]
  /** 삭제 충돌에서 지우기를 골라 함께 지운 요소(충돌 항목으로 미리 알린 것) */
  removedWithParent: { kind: Kind; id: string }[]
}

export interface MergePlan {
  conflicts: Conflict[]
  notes: MergeNote[]
  /** 'base'는 충돌을 조상 값으로 두는 것으로, 엇갈린 병합의 가상 조상을 만드는 실험에만 쓴다. 화면에는 없다. */
  resolve(choices?: Readonly<Record<string, Side | 'base'>>): MergeResult
}

export interface MergeOptions {
  /** false면 기하 묶음을 만들지 않는다. 묶음이 왜 필요한지 보이는 비교 실험용이다. */
  geometry?: boolean
}

interface GroupPlan { group: string[]; pick: Pick }
type EntityPlan =
  | { mode: 'whole'; from: 'O' | 'T' | 'absent' }
  | { mode: 'whole-conflict'; conflict: string; deleter: Side }
  | { mode: 'fields'; groups: GroupPlan[] }

const ENTITY_KINDS = kinds.filter((k) => k !== 'furnitureVersions')

export function planMerge(base: Scene, ours: Scene, theirs: Scene, options: MergeOptions = {}): MergePlan {
  const scenes = { B: base, O: ours, T: theirs }
  const plans = new Map<string, { kind: Kind; id: string; plan: EntityPlan }>()
  const conflicts = new Map<string, Conflict>()
  /** 삭제 충돌에서 지우기를 고르면 갈 곳이 없어 함께 지워지는 요소 → 그 충돌 */
  const announced = new Map<string, string>()
  const notes: MergeNote[] = []
  const get = (from: From, kind: Kind, id: string) => find(scenes[from], kind, id)

  // 1. 양쪽에 다 있는 요소는 필드 묶음마다 정한다(조상에 없으면 조상 값을 없는 것으로 본다).
  for (const kind of ENTITY_KINDS) {
    for (const id of Object.keys(ours[kind])) {
      const [b, o, t] = [get('B', kind, id), get('O', kind, id), get('T', kind, id)]
      if (!o || !t) continue
      const groups: GroupPlan[] = []
      for (const group of fieldGroups(kind, fieldNames(b, o, t))) {
        const [vb, vo, vt] = [groupValue(b, group), groupValue(o, group), groupValue(t, group)]
        let pick: Pick
        if (same(vo, vt)) pick = { from: 'O' }
        else if (same(vo, vb)) pick = { from: 'T' }
        else if (same(vt, vb)) pick = { from: 'O' }
        else if (same(groupValue(o, valueFields(group)), groupValue(t, valueFields(group)))) {
          const side = preferredProvenance(o, t, group)
          pick = { from: side }
          notes.push({ code: 'PROVENANCE_KEPT', kind, id, fields: valueFields(group), side: side === 'O' ? 'ours' : 'theirs' })
        } else {
          const key = `field:${kind}:${id}:${group[0]}`
          conflicts.set(key, {
            key, type: 'field', defaultSide: 'ours',
            items: [{ kind, id, fields: group, base: vb, ours: vo, theirs: vt }],
          })
          pick = { conflict: key }
        }
        groups.push({ group, pick })
      }
      plans.set(entityKey(kind, id), { kind, id, plan: { mode: 'fields', groups } })
    }
  }

  const fieldPlan = (kind: Kind, id: string) => {
    const p = plans.get(entityKey(kind, id))?.plan
    return p?.mode === 'fields' ? p : undefined
  }
  /** 묶음 충돌에서 그 묶음을 빼 다른 충돌로 옮긴다. 빈 충돌은 지운다. */
  const absorb = (kind: Kind, id: string, g: GroupPlan, into: string) => {
    if ('conflict' in g.pick) {
      const old = conflicts.get(g.pick.conflict)
      if (old) {
        old.items = old.items.filter((i) => !(i.kind === kind && i.id === id && i.fields?.[0] === g.group[0]))
        if (old.items.length === 0) conflicts.delete(old.key)
      }
    }
    g.pick = { conflict: into }
  }

  // 2. 삭제. 위(층)에서 아래(문·창, 사진)로 보며, 이미 위 요소의 묶음에 든 것은 다시 보지 않는다.
  const covered = new Set<string>()
  // 종류(위에서 아래로)와 id 순서로 보고, 어느 쪽이 지웠는지는 그 안에서 본다. 받는 쪽과 보내는 쪽을 바꿔도 같은 요소가
  // 같은 순서로 처리되어야 결과가 같다(양쪽이 각자 상대가 지운 방으로 사진을 옮긴 경우, 시드 2874).
  for (const kind of TOP_DOWN) {
    for (const id of Object.keys(base[kind]).sort()) {
      for (const [deleter, keeper] of [['O', 'T'], ['T', 'O']] as const) {
        const X = scenes[deleter]
        const Y = scenes[keeper]
        if (find(X, kind, id) || !find(Y, kind, id) || covered.has(entityKey(kind, id))) continue
        const family = [{ kind, id }, ...dependents(Y, kind, id)]
        const lost = family.filter((m) => !find(X, m.kind, m.id) && !covered.has(entityKey(m.kind, m.id)))
        // 지운 쪽에도 남아 있는 딸린 요소는 보통의 필드 규칙으로 합친다. 다만 부모 참조가 충돌이거나, 남긴 쪽만 참조를
        // 지워질 부모로 바꿨으면(다른 벽의 창을 이 벽으로 옮김 등) 이 선택에 넣는다. 그러지 않으면 딸린 요소가 부모 없이
        // 남아 충돌 없이 사라진다. 지우기를 고르면 그 요소는 지운 쪽의 참조(원래 부모)로 돌아간다.
        const lostKeys = new Set(lost.map((m) => entityKey(m.kind, m.id)))
        const risky: { kind: Kind; id: string; g: GroupPlan }[] = []
        for (const m of family) {
          const ref = REFERENCE_FIELD[m.kind]
          const g = ref ? fieldPlan(m.kind, m.id)?.groups.find((x) => x.group[0] === ref) : undefined
          if (!g) continue
          if ('conflict' in g.pick && conflicts.get(g.pick.conflict)?.type === 'field') { risky.push({ ...m, g }); continue }
          const target = parentOf(m.kind, find(Y, m.kind, m.id)!)
          const movedIn = 'from' in g.pick && g.pick.from === keeper && target && lostKeys.has(entityKey(target.kind, target.id))
          if (movedIn) risky.push({ ...m, g })
        }
        const changed = lost.some((m) => !same(find(base, m.kind, m.id), find(Y, m.kind, m.id))) || risky.length > 0
        for (const m of lost) covered.add(entityKey(m.kind, m.id))
        if (!changed) {
          for (const m of lost) plans.set(entityKey(m.kind, m.id), { ...m, plan: { mode: 'whole', from: 'absent' } })
          continue
        }
        const key = `delete:${kind}:${id}`
        const deletedBy: Side = deleter === 'O' ? 'ours' : 'theirs'
        const conflict: Conflict = {
          key, type: 'delete', deletedBy, defaultSide: deleter === 'O' ? 'theirs' : 'ours', items: [],
        }
        conflicts.set(key, conflict)
        for (const m of lost) {
          plans.set(entityKey(m.kind, m.id), { ...m, plan: { mode: 'whole-conflict', conflict: key, deleter: deletedBy } })
          conflict.items.push({
            kind: m.kind, id: m.id, fields: null, base: find(base, m.kind, m.id),
            ours: find(ours, m.kind, m.id), theirs: find(theirs, m.kind, m.id),
          })
        }
        for (const r of risky) {
          const [b, o, t] = (['B', 'O', 'T'] as const).map((s) => groupValue(get(s, r.kind, r.id), r.g.group))
          absorb(r.kind, r.id, r.g, key)
          conflict.items.push({ kind: r.kind, id: r.id, fields: r.g.group, base: b, ours: o, theirs: t })
          // 지우기를 고르면 지운 쪽의 참조(원래 부모)로 돌아가는데, 남긴 쪽이 그 부모도 지웠으면 갈 곳이 없다.
          // 그때는 함께 지워진다는 것을 요소 전체 항목으로 미리 보인다.
          const home = parentOf(r.kind, find(X, r.kind, r.id)!)
          if (home && !find(Y, home.kind, home.id)) {
            announced.set(entityKey(r.kind, r.id), key)
            conflict.items.push({
              kind: r.kind, id: r.id, fields: null, base: get('B', r.kind, r.id), ours: get('O', r.kind, r.id), theirs: get('T', r.kind, r.id),
            })
          }
        }
      }
    }
  }

  // 3. 나머지: 한쪽만 더한 것, 양쪽이 지운 것
  for (const kind of ENTITY_KINDS) {
    const ids = new Set([...Object.keys(base[kind]), ...Object.keys(ours[kind]), ...Object.keys(theirs[kind])])
    for (const id of ids) {
      const k = entityKey(kind, id)
      if (plans.has(k) || covered.has(k)) continue
      const [o, t] = [get('O', kind, id), get('T', kind, id)]
      plans.set(k, { kind, id, plan: { mode: 'whole', from: o ? 'O' : t ? 'T' : 'absent' } })
    }
  }

  if (options.geometry !== false) buildGeometry(scenes, plans, conflicts, absorb)

  const conflictList = [...conflicts.values()].sort((a, b) => (a.key < b.key ? -1 : 1))
  return {
    conflicts: conflictList,
    notes,
    resolve: (choices = {}) => resolve(scenes, plans, conflicts, choices, announced),
  }
}

type Plans = Map<string, { kind: Kind; id: string; plan: EntityPlan }>

/** 기하 묶음(보고서 2.3). 묶음 안에서 양쪽이 서로 다른 것을 바꿨으면 묶음 전체를 충돌 하나로 만든다. */
function buildGeometry(
  scenes: Record<From, Scene>, plans: Plans, conflicts: Map<string, Conflict>,
  absorb: (kind: Kind, id: string, g: GroupPlan, into: string) => void,
) {
  interface Node { key: string; kind: Kind; id: string; g: GroupPlan; o: boolean; t: boolean; agree: boolean }
  const nodes = new Map<string, Node>()
  const lines: { kind: Kind; id: string }[] = []
  const groupOf = (kind: Kind, id: string, field: string) => {
    const p = plans.get(entityKey(kind, id))?.plan
    return p?.mode === 'fields' ? p.groups.find((g) => g.group[0] === field) : undefined
  }
  const addNode = (kind: Kind, id: string, field: string) => {
    const g = groupOf(kind, id, field)
    if (!g) return
    // 삭제 충돌에 들어간 묶음은 그 선택을 따른다.
    if ('conflict' in g.pick && conflicts.get(g.pick.conflict)?.type === 'delete') return
    // 다른 벽으로 옮긴 문·창은 기하가 아니라 부모 바꾸기다. 묶어서 반대쪽을 고르면 지워진 벽으로 돌아갈 수 있다.
    if (kind === 'openings') {
      const walls = (['B', 'O', 'T'] as const).map((s) => (find(scenes[s], kind, id) as { position: { wallId: string } } | undefined)?.position.wallId)
      if (new Set(walls.filter((w) => w !== undefined)).size > 1) return
    }
    const [vb, vo, vt] = (['B', 'O', 'T'] as const).map((s) => groupValue(find(scenes[s], kind, id), g.group))
    const key = `${kind}:${id}:${field}`
    nodes.set(key, { key, kind, id, g, o: !same(vb, vo), t: !same(vb, vt), agree: same(vo, vt) })
  }
  for (const { kind, id, plan } of plans.values()) {
    if (plan.mode !== 'fields') continue
    if (isLineKind(kind)) {
      lines.push({ kind, id })
      addNode(kind, id, 'start')
      addNode(kind, id, 'end')
    } else if (kind === 'openings') addNode(kind, id, 'position')
  }

  const parent = new Map<string, string>()
  const root = (k: string): string => {
    let r = k
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!
    parent.set(k, r)
    return r
  }
  const union = (a: string, b: string) => {
    if (!nodes.has(a) || !nodes.has(b)) return
    const [ra, rb] = [root(a), root(b)]
    if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb)
  }
  const changed = [...nodes.values()].filter((n) => n.o || n.t)

  // 바뀐 끝이 세 장면 중 어디서든 다른 선의 끝과 같은 점이거나 그 선 위에 있으면 묶는다.
  for (const side of ['B', 'O', 'T'] as const) {
    const scene = scenes[side]
    const segs = lines.flatMap(({ kind, id }) => {
      const e = find(scene, kind, id) as { start: Point; end: Point; levelId: string } | undefined
      return e ? [{ kind, id, ...e }] : []
    })
    for (const n of changed) {
      if (n.kind === 'openings') {
        const op = find(scene, 'openings', n.id) as { position: { wallId: string } } | undefined
        if (op) { union(n.key, `walls:${op.position.wallId}:start`); union(n.key, `walls:${op.position.wallId}:end`) }
        continue
      }
      const line = find(scene, n.kind, n.id) as { start: Point; end: Point; levelId: string } | undefined
      if (!line) continue
      const p = n.key.endsWith(':start') ? line.start : line.end
      for (const s of segs) {
        if (s.levelId !== line.levelId || (s.kind === n.kind && s.id === n.id)) continue
        const base = `${s.kind}:${s.id}`
        if (distance(p, s.start) <= TOLERANCE) union(n.key, `${base}:start`)
        else if (distance(p, s.end) <= TOLERANCE) union(n.key, `${base}:end`)
        else if (distanceToSegment(p, s) <= TOLERANCE) { union(n.key, `${base}:start`); union(n.key, `${base}:end`) }
      }
    }
  }

  const original = new Map([...nodes.values()].map((n) => [n.key, n.g.pick]))
  const valueOf = (from: From, n: Node) => groupValue(find(scenes[from], n.kind, n.id), n.g.group)?.[0] as Point | undefined

  // 길이가 0인 선이 생길 수 있으면 그 선의 두 끝을 묶고 다시 만든다. 묶음 수는 줄기만 하므로 끝난다.
  for (;;) {
    for (const n of nodes.values()) n.g.pick = original.get(n.key)!
    const members = new Map<string, Node[]>()
    for (const n of nodes.values()) {
      const r = root(n.key)
      members.set(r, [...(members.get(r) ?? []), n])
    }
    for (const [r, group] of members) {
      const oClaim = group.some((n) => n.o && !n.agree)
      const tClaim = group.some((n) => n.t && !n.agree)
      if (!(oClaim && tClaim)) continue
      const key = `geometry:${r}`
      const conflict: Conflict = { key, type: 'geometry', defaultSide: 'ours', items: [] }
      for (const n of group) {
        if (!n.o && !n.t) continue
        absorb(n.kind, n.id, n.g, key)
        const [vb, vo, vt] = (['B', 'O', 'T'] as const).map((s) => groupValue(find(scenes[s], n.kind, n.id), n.g.group))
        conflict.items.push({ kind: n.kind, id: n.id, fields: n.g.group, base: vb, ours: vo, theirs: vt })
      }
      conflicts.set(key, conflict)
    }
    let joined = false
    for (const { kind, id } of lines) {
      const [s, e] = [nodes.get(`${kind}:${id}:start`), nodes.get(`${kind}:${id}:end`)]
      if (!s || !e || root(s.key) === root(e.key)) continue
      // 한 끝이 충돌 묶음에 들고 다른 끝도 바뀌었으면 두 끝을 하나로 묶는다. 따로 정하면 한 끝은 받는 쪽, 다른 끝은
      // 보내는 쪽인, 아무도 그리지 않은 비스듬한 벽이 생겨 다른 벽을 가로지르고 끝이 열린다(코너 시험의 시드 221, 368).
      const conflicted = (n: Node) => 'conflict' in n.g.pick && n.g.pick.conflict.startsWith('geometry:')
      const moved = (n: Node) => n.o || n.t
      if ((conflicted(s) && moved(e)) || (conflicted(e) && moved(s))) {
        union(s.key, e.key)
        joined = true
        continue
      }
      const options = (n: Node): Point[] => {
        const pick = n.g.pick
        if ('from' in pick) return [valueOf(pick.from, n) ?? valueOf('O', n)!]
        return [valueOf('O', n)!, valueOf('T', n)!]
      }
      if (options(s).some((a) => options(e).some((b) => distance(a, b) === 0))) {
        union(s.key, e.key)
        joined = true
      }
    }
    if (!joined) return
    for (const key of [...conflicts.keys()]) if (key.startsWith('geometry:')) conflicts.delete(key)
  }
}

function resolve(
  scenes: Record<From, Scene>, plans: Plans, conflicts: Map<string, Conflict>, choices: Readonly<Record<string, Side | 'base'>>,
  announced: ReadonlyMap<string, string>,
): MergeResult {
  const sideOf = (key: string): Side | 'base' => choices[key] ?? conflicts.get(key)!.defaultSide
  const fromSide = (side: Side | 'base'): From => (side === 'ours' ? 'O' : side === 'theirs' ? 'T' : 'B')
  const scene = {
    schemaVersion: scenes.O.schemaVersion,
    levels: {}, walls: {}, openings: {}, dividers: {}, rooms: {}, fixtures: {}, placements: {}, photos: {},
    furnitureVersions: {},
  } as Scene
  const put = (kind: Kind, entity: Entity) => { (scene[kind] as Record<string, Entity>)[entity.id] = entity }

  for (const { kind, id, plan } of plans.values()) {
    if (plan.mode === 'whole') {
      if (plan.from !== 'absent') put(kind, find(scenes[plan.from], kind, id)!)
    } else if (plan.mode === 'whole-conflict') {
      const side = sideOf(plan.conflict)
      const entity = side === plan.deleter ? undefined : find(scenes[fromSide(side)], kind, id)
      if (entity) put(kind, entity)
    } else {
      put(kind, buildEntity(id, plan.groups.map(({ group, pick }) => ({
        group, from: find(scenes['from' in pick ? pick.from : fromSide(sideOf(pick.conflict))], kind, id),
      }))))
    }
  }

  // 가구 사본은 합집합. 한쪽이 지웠고(정리 함수) 결과의 배치가 쓰지 않으면 뺀다.
  const used = new Set(Object.values(scene.placements).flatMap((p) => (p.item.type === 'furniture' ? [p.item.variantVersionId] : [])))
  for (const id of new Set([...Object.keys(scenes.O.furnitureVersions), ...Object.keys(scenes.T.furnitureVersions)])) {
    const [b, o, t] = (['B', 'O', 'T'] as const).map((s) => find(scenes[s], 'furnitureVersions', id))
    const removedBySide = b !== undefined && (!o || !t)
    if (removedBySide && !used.has(id)) continue
    put('furnitureVersions', (o ?? t)!)
  }

  // 부모가 없는 요소를 함께 지운다. 위에서 아래로 보므로 벽과 그 문·창이 한 번에 정리된다.
  const dropped: MergeResult['dropped'] = []
  const removedWithParent: MergeResult['removedWithParent'] = []
  for (const kind of TOP_DOWN) {
    for (const entity of Object.values(scene[kind]) as Entity[]) {
      const p = parentOf(kind, entity)
      if (p && !find(scene, p.kind, p.id)) {
        delete (scene[kind] as Record<string, Entity>)[entity.id]
        const by = announced.get(entityKey(kind, entity.id))
        const conflict = by ? conflicts.get(by) : undefined
        if (conflict && sideOf(conflict.key) === conflict.deletedBy) removedWithParent.push({ kind, id: entity.id })
        else dropped.push({ kind, id: entity.id })
      }
    }
  }
  return { scene, dropped, removedWithParent }
}

/** 모든 충돌을 한쪽으로 고른 선택 */
export const chooseAll = (plan: Pick2<MergePlan, 'conflicts'>, side: Side): Record<string, Side> =>
  Object.fromEntries(plan.conflicts.map((c) => [c.key, side]))
type Pick2<T, K extends keyof T> = { [P in K]: T[P] }
