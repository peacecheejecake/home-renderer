import {
  dependents, emptyScene, fieldGroups, fieldNames, groupValue, kinds, sameEntity, type Issue, type Kind, type Scene,
} from '@home-renderer/scene-core'
import {
  REFERENCE_FIELD, TOP_DOWN, buildEntity, entityKey, find, parentOf, preferredProvenance, valueFields, type Entity,
} from './merge-fields.ts'
import { buildGeometry } from './merge-geometry.ts'

/**
 * 장면 단위 3방향 병합(VC-6, 계획 2.2, M5-1a 보고서 3장). 입력은 공통 조상 base, 받는 쪽 ours(대상 브랜치의 작업본),
 * 보내는 쪽 theirs(보내는 브랜치의 마지막 커밋). 세 장면은 parseScene을 통과하고 MISSING_REFERENCE가 없다고 본다.
 *
 * - 필드 단위. 묶음은 FIELD_GROUPS와 `provenance.<필드>`. 한쪽만 바꾸면 그쪽, 같게 바꾸면 그 값, 다르게 바꾸면 충돌.
 *   값이 같고 출처만 다르면 충돌이 아니고 사용자 출처를 남긴다(PROVENANCE_KEPT).
 * - 삭제: 한쪽이 지운 요소와 그 딸린 요소 중 하나라도 다른 쪽이 고치거나 더했으면 "지우기/살리기" 충돌 하나. 기본은 살리기.
 *   딸린 요소의 부모 참조가 충돌이거나 남긴 쪽이 지워질 부모로 옮겼으면 그것도 이 선택에 넣는다.
 * - 기하 묶음: merge-geometry.ts. 사용자 결정 B대로 먼저 필드별로 합쳐 보고, 구조 문제가 새로 생길 때만 묶음 전체를 묻는다.
 * - 가구 사본은 합집합. 어느 한쪽이 지웠고 결과의 배치가 쓰지 않으면 뺀다.
 * - 사용자 결정 D: 필드·기하 충돌에는 기본 선택이 없다. 고르지 않은 충돌이 남으면 결과를 만들지 않는다.
 */

export type MergeSide = 'ours' | 'theirs'
/** 계산 안에서만 쓰는 선택. 'base'는 충돌을 조상 값으로 두는 것으로, 엇갈린 병합의 가상 조상을 만들 때만 쓴다. */
export type InternalSide = MergeSide | 'base'
export type From = 'B' | 'O' | 'T'
export type GroupPick = { from: From } | { conflict: string }

export interface MergeConflictItem {
  kind: Kind
  id: string
  /** 묶음의 필드(값 필드 뒤에 출처). null이면 요소 전체(있음과 없음)다. */
  fields: string[] | null
  /** 그 묶음의 값(필드 순서대로) 또는 요소 전체. 없으면 undefined */
  base: unknown
  ours: unknown
  theirs: unknown
}

export interface MergeConflict {
  /** 같은 세 장면이면 같은 키. 'field:<종류>:<id>:<첫 필드>' | 'delete:<종류>:<id>' | 'geometry:<노드>' */
  key: string
  /**
   * - field: 같은 묶음을 서로 다르게 바꿨다.
   * - delete: 한쪽은 지우고 한쪽은 고치거나 딸린 요소를 더했다. deletedBy가 지운 쪽이다.
   * - geometry: 이어진 벽 끝·문 위치를 양쪽이 바꿔 함께 골라야 한다. reason을 본다.
   */
  type: 'field' | 'delete' | 'geometry'
  deletedBy?: MergeSide
  /** 삭제 충돌에만 있다(살리기 = 남긴 쪽). 필드·기하 충돌은 사용자가 반드시 고른다(사용자 결정 D). */
  defaultSide?: MergeSide
  /**
   * 기하 충돌의 이유.
   * - both: 같은 끝(또는 문·창 위치)을 양쪽이 다르게 옮겼다. 이어진 끝끼리는 한 선택이다.
   * - structure: 필드별로 합치면 그 묶음에 구조 문제(issues)가 새로 생겨 묶음 전체를 묻는다. 고른 쪽의 값을 묶음 전체에 쓴다.
   */
  reason?: 'both' | 'structure'
  /** reason이 structure일 때, 필드별로 합치면 새로 생기는 문제 */
  issues?: Issue[]
  items: MergeConflictItem[]
}

export type MergeNote =
  /** 값이 같고 출처만 달라 side 쪽 출처를 남겼다 */
  | { code: 'PROVENANCE_KEPT'; kind: Kind; id: string; fields: string[]; side: MergeSide }
  /** 양쪽이 이어진 벽 끝을 서로 다르게(다른 끝을) 옮겼고, 필드별로 합쳐도 구조 문제가 없어 묻지 않았다 */
  | { code: 'GEOMETRY_MERGED'; items: { kind: Kind; id: string; field: string; side: MergeSide }[] }

export type MergeResolution =
  | {
    status: 'ok'
    scene: Scene
    /** 삭제 충돌에서 지우기를 골라 함께 지운 요소(충돌 항목으로 미리 알린 것) */
    removedWithParent: { kind: Kind; id: string }[]
    /** 부모가 없어 함께 지운 요소 중 충돌 항목으로 알리지 않은 것. 규칙이 맞으면 비어 있다(시험이 확인한다). */
    dropped: { kind: Kind; id: string }[]
  }
  /** 고르지 않은 필드·기하 충돌이 남아 결과를 만들 수 없다(사용자 결정 D). */
  | { status: 'unresolved'; unresolved: string[] }

export interface MergePlan {
  /** 키 순서 */
  conflicts: MergeConflict[]
  notes: MergeNote[]
  /**
   * 고른 쪽으로 결과를 만든다. 삭제 충돌은 고르지 않으면 기본(살리기)을 쓰고, 필드·기하 충돌을 하나라도 고르지 않았으면
   * unresolved다. 없는 키는 무시한다.
   */
  resolve(choices?: Readonly<Record<string, MergeSide>>): MergeResolution
}

export interface MergeOptions {
  /** false면 기하 묶음을 만들지 않는다. 묶음이 왜 필요한지 보이는 비교 시험용이다. */
  geometry?: boolean
}

export interface GroupPlan { group: string[]; pick: GroupPick }
export type EntityPlan =
  | { mode: 'whole'; from: 'O' | 'T' | 'absent' }
  | { mode: 'whole-conflict'; conflict: string; deleter: MergeSide }
  | { mode: 'fields'; groups: GroupPlan[] }
export type Plans = Map<string, { kind: Kind; id: string; plan: EntityPlan }>
export type Scenes = Record<From, Scene>

const ENTITY_KINDS = kinds.filter((k) => k !== 'furnitureVersions')

/** 계산 결과 전체. resolveInternal과 가상 조상이 쓴다. */
export interface PlanState {
  scenes: Scenes
  plans: Plans
  conflicts: Map<string, MergeConflict>
  /** 삭제 충돌에서 지우기를 고르면 갈 곳이 없어 함께 지워지는 요소 → 그 충돌 */
  announced: Map<string, string>
  notes: MergeNote[]
}

export function planMerge(base: Scene, ours: Scene, theirs: Scene, options: MergeOptions = {}): MergePlan {
  const state = computePlan(base, ours, theirs, options)
  const conflicts = [...state.conflicts.values()].sort((a, b) => (a.key < b.key ? -1 : 1))
  return {
    conflicts,
    notes: state.notes,
    resolve(choices = {}) {
      const unresolved = conflicts.filter((c) => c.defaultSide === undefined && !isSide(choices[c.key])).map((c) => c.key)
      if (unresolved.length > 0) return { status: 'unresolved', unresolved }
      return { status: 'ok', ...resolveInternal(state, (key) => (isSide(choices[key]) ? choices[key] : state.conflicts.get(key)!.defaultSide!)) }
    },
  }
}

const isSide = (value: unknown): value is MergeSide => value === 'ours' || value === 'theirs'

/**
 * 충돌을 모두 조상 값으로 둔 결과. 엇갈린 병합의 가상 조상(M5-1a 결정)을 만들 때만 쓴다.
 * 저장하지 않으므로 parseScene을 통과하지 않아도 된다.
 */
export function mergeToBase(base: Scene, ours: Scene, theirs: Scene): Scene {
  return resolveInternal(computePlan(base, ours, theirs), () => 'base').scene
}

export function computePlan(base: Scene, ours: Scene, theirs: Scene, options: MergeOptions = {}): PlanState {
  const scenes: Scenes = { B: base, O: ours, T: theirs }
  const plans: Plans = new Map()
  const conflicts = new Map<string, MergeConflict>()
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
        let pick: GroupPick
        if (sameEntity(vo, vt)) pick = { from: 'O' }
        else if (sameEntity(vo, vb)) pick = { from: 'T' }
        else if (sameEntity(vt, vb)) pick = { from: 'O' }
        else if (sameEntity(groupValue(o, valueFields(group)), groupValue(t, valueFields(group)))) {
          const side = preferredProvenance(o, t, group)
          pick = { from: side }
          notes.push({ code: 'PROVENANCE_KEPT', kind, id, fields: valueFields(group), side: side === 'O' ? 'ours' : 'theirs' })
        } else {
          const key = `field:${kind}:${id}:${group[0]}`
          conflicts.set(key, { key, type: 'field', items: [{ kind, id, fields: group, base: vb, ours: vo, theirs: vt }] })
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

  // 2. 삭제. 위(층)에서 아래(문·창, 사진)로 보며, 이미 위 요소의 묶음에 든 것은 다시 보지 않는다.
  // 종류와 id 순서로 보고 어느 쪽이 지웠는지는 그 안에서 본다. 받는 쪽과 보내는 쪽을 바꿔도 같은 요소가 같은 순서로
  // 처리되어야 결과가 같다(양쪽이 각자 상대가 지운 방으로 사진을 옮긴 경우, M5-1a 시드 2874).
  const covered = new Set<string>()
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
        const changed = lost.some((m) => !sameEntity(find(base, m.kind, m.id), find(Y, m.kind, m.id))) || risky.length > 0
        for (const m of lost) covered.add(entityKey(m.kind, m.id))
        if (!changed) {
          for (const m of lost) plans.set(entityKey(m.kind, m.id), { ...m, plan: { mode: 'whole', from: 'absent' } })
          continue
        }
        const key = `delete:${kind}:${id}`
        const deletedBy: MergeSide = deleter === 'O' ? 'ours' : 'theirs'
        const conflict: MergeConflict = {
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
          absorb(conflicts, r.kind, r.id, r.g, key)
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

  const state: PlanState = { scenes, plans, conflicts, announced, notes }
  if (options.geometry !== false) buildGeometry(state)
  return state
}

/** 묶음 충돌에서 그 묶음을 빼 다른 충돌로 옮긴다. 빈 충돌은 지운다. */
export function absorb(conflicts: Map<string, MergeConflict>, kind: Kind, id: string, g: GroupPlan, into: string) {
  release(conflicts, kind, id, g)
  g.pick = { conflict: into }
}

/** 묶음을 지금 든 필드 충돌에서 뺀다. 빈 충돌은 지운다. */
export function release(conflicts: Map<string, MergeConflict>, kind: Kind, id: string, g: GroupPlan) {
  if (!('conflict' in g.pick)) return
  const old = conflicts.get(g.pick.conflict)
  if (!old) return
  old.items = old.items.filter((i) => !(i.kind === kind && i.id === id && i.fields?.[0] === g.group[0]))
  if (old.items.length === 0) conflicts.delete(old.key)
}

const fromSide = (side: InternalSide): From => (side === 'ours' ? 'O' : side === 'theirs' ? 'T' : 'B')

/**
 * 요소마다 정한 대로 장면을 만든다. only를 주면 그 종류만 만든다(기하 묶음 검사가 선만 볼 때).
 * 가구 사본과 부모 없는 요소 정리는 하지 않는다.
 */
export function buildEntities(state: PlanState, sideOf: (key: string) => InternalSide, only?: ReadonlySet<Kind>): Scene {
  const { scenes, plans } = state
  const scene: Scene = { ...emptyScene(), schemaVersion: scenes.O.schemaVersion }
  const put = (kind: Kind, entity: Entity) => { (scene[kind] as Record<string, Entity>)[entity.id] = entity }
  // 받는 쪽(작업본)의 순서를 따르고 보내는 쪽에서 더한 것을 뒤에 둔다. 장면의 키 순서가 바뀌면 같은 장면이어도 검사 결과가
  // 달라질 수 있고(겹친 벽 중 어느 것을 열린 끝으로 보는지), 작업본과의 차이도 읽기 어려워진다.
  for (const kind of ENTITY_KINDS) {
    if (only && !only.has(kind)) continue
    for (const id of new Set([...Object.keys(scenes.O[kind]), ...Object.keys(scenes.T[kind]), ...Object.keys(scenes.B[kind])])) {
      const entry = plans.get(entityKey(kind, id))
      if (entry) putPlanned(kind, id, entry.plan)
    }
  }
  return scene

  function putPlanned(kind: Kind, id: string, plan: EntityPlan) {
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
}

export function resolveInternal(state: PlanState, sideOf: (key: string) => InternalSide) {
  const { scenes, conflicts, announced } = state
  const scene = buildEntities(state, sideOf)
  const put = (kind: Kind, entity: Entity) => { (scene[kind] as Record<string, Entity>)[entity.id] = entity }

  // 가구 사본은 합집합. 한쪽이 지웠고(정리 함수) 결과의 배치가 쓰지 않으면 뺀다. 엄격한 3방향으로 하면 한쪽이 정리한 사본을
  // 다른 쪽 새 배치가 쓸 때 사본 없는 배치가 생긴다.
  const used = new Set(Object.values(scene.placements).flatMap((p) => (p.item.type === 'furniture' ? [p.item.variantVersionId] : [])))
  const versionIds = [...new Set([...Object.keys(scenes.O.furnitureVersions), ...Object.keys(scenes.T.furnitureVersions)])].sort()
  for (const id of versionIds) {
    const [b, o, t] = (['B', 'O', 'T'] as const).map((s) => find(scenes[s], 'furnitureVersions', id))
    const removedBySide = b !== undefined && (!o || !t)
    if (removedBySide && !used.has(id)) continue
    put('furnitureVersions', (o ?? t)!)
  }

  // 부모가 없는 요소를 함께 지운다. 위에서 아래로 보므로 벽과 그 문·창이 한 번에 정리된다.
  const dropped: { kind: Kind; id: string }[] = []
  const removedWithParent: { kind: Kind; id: string }[] = []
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
