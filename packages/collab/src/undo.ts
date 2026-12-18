import {
  emptyScene, findEntity, isImmutableKind, readField, sameValue,
  type Change, type EntityOf, type Expect, type Kind, type Scene, type WireChange,
} from '@home-renderer/scene-core'

/**
 * 사용자별 실행 취소(FP-8). 확정된 내 묶음의 앞뒤 장면을 비교해 되돌리는 조건부 변경을 만든다.
 * scene-core의 invertChanges는 그사이 남이 고친 값까지 되돌리므로 쓰지 않는다.
 *
 * - 고친 요소: 바뀐 필드와 출처를 예전 값으로. "지금 값이 묶음 뒤 값일 때만"(expect)
 * - 더한 요소: 지운다. "묶음 뒤 내용 그대로이고 남이 딸린 요소를 더하지 않았을 때만"
 * - 지운 요소: 다시 넣는다(부모 먼저). 부모가 없으면 checkBatch가 묶음째 거절한다
 * - 가구 사본: 넣은 것은 되돌리지 않는다. 배치를 되살리거나 예전 가구로 돌릴 때는 그 사본의 put을 맨 앞에 싣는다.
 *   그사이 정리 함수가 사본을 지웠어도 되살릴 수 있고, 이미 있으면 checkBatch가 SAME_VERSION으로 넘어간다.
 *
 * - 사본이 없는 옛 배치(M2-2 전의 장면)를 지운 것은 되살리지 못한다. 사본 없는 새 배치 put을 checkBatch가 거절하기 때문이며,
 *   사본 없는 배치를 다시 만들지 않는 쪽을 택했다.
 *
 * 다시 실행도 같은 함수로, 실행 취소 묶음의 앞뒤 장면에서 만든다.
 * 남이 같은 값으로 바꾼 필드는 "내가 넣은 값"과 구분하지 않고 되돌린다(계획 2.3의 정의).
 */

/** 다시 넣을 때 부모가 먼저 오는 순서. 지울 때는 반대 순서다. */
const ORDER: readonly Kind[] = [
  'levels', 'walls', 'dividers', 'rooms', 'furnitureVersions', 'openings', 'fixtures', 'placements', 'photos',
]

export interface EntityKey { kind: Kind; id: string }

/** 변경이 건드린 요소. 확정 메시지의 changes(적용 시점의 딸린 삭제가 들어 있다)를 넘긴다. */
export function touchedKeys(changes: readonly Change[]): EntityKey[] {
  const seen = new Map<string, EntityKey>()
  for (const c of changes) {
    const id = c.type === 'put' ? c.entity.id : c.id
    seen.set(`${c.kind} ${id}`, { kind: c.kind, id })
  }
  return [...seen.values()]
}

/**
 * 장면에서 keys의 요소와 그 배치가 쓰는 가구 사본만 남긴 장면. 변경 기록에 앞뒤 값을 작게 남길 때 쓴다.
 * undoStep에 장면 전체 대신 넘겨도 결과가 같다.
 */
export function pickEntities(scene: Scene, keys: readonly EntityKey[]): Scene {
  const picked = emptyScene()
  const put = (kind: Kind, entity: EntityOf<Kind>) => { (picked[kind] as Record<string, EntityOf<Kind>>)[entity.id] = entity }
  for (const { kind, id } of keys) {
    const entity = findEntity(scene, kind, id)
    if (!entity) continue
    put(kind, entity)
    if (kind === 'placements') {
      const { item } = entity as EntityOf<'placements'>
      const version = item.type === 'furniture' ? findEntity(scene, 'furnitureVersions', item.variantVersionId) : undefined
      if (version) put('furnitureVersions', version)
    }
  }
  return picked
}

const versionOf = (scenes: readonly Scene[], item: EntityOf<'placements'>['item']) => {
  if (item.type !== 'furniture') return undefined
  for (const scene of scenes) {
    const version = findEntity(scene, 'furnitureVersions', item.variantVersionId)
    if (version) return version
  }
  return undefined
}

/** before → after로 바꾼 묶음을 되돌리는 조건부 변경. keys는 그 묶음이 건드린 요소(touchedKeys)다. */
export function undoStep(before: Scene, after: Scene, keys: readonly EntityKey[]): WireChange[] {
  const puts: WireChange[] = []
  const patches: WireChange[] = []
  const removes: WireChange[] = []
  const versionPuts = new Map<string, WireChange>()
  const needVersion = (item: EntityOf<'placements'>['item']) => {
    const version = versionOf([before, after], item)
    if (version) versionPuts.set(version.id, { type: 'put', kind: 'furnitureVersions', entity: version })
  }
  for (const { kind, id } of keys) {
    if (isImmutableKind(kind)) continue
    const [b, a] = [findEntity(before, kind, id), findEntity(after, kind, id)]
    if (b && !a) {
      puts.push({ type: 'put', kind, entity: b })
      if (kind === 'placements') needVersion((b as EntityOf<'placements'>).item)
    } else if (!b && a) {
      removes.push({ type: 'remove', kind, id, expect: { entity: a, children: [] } })
    } else if (b && a) {
      const names = new Set<string>()
      for (const e of [b, a]) {
        for (const f of Object.keys(e)) if (f !== 'id' && f !== 'provenance') names.add(f)
        for (const f of Object.keys(e.provenance ?? {})) names.add(`provenance.${f}`)
      }
      const set: Record<string, unknown> = {}
      const unset: string[] = []
      const expect: Expect = {}
      for (const field of names) {
        const [old, now] = [readField(b, field), readField(a, field)]
        if (sameValue(old, now)) continue
        if (old === undefined) unset.push(field)
        else set[field] = old
        expect[field] = now === undefined ? [] : [now]
        if (kind === 'placements' && field === 'item') needVersion(old as EntityOf<'placements'>['item'])
      }
      if (unset.length + Object.keys(set).length > 0) patches.push({ type: 'patch', kind, id, set, unset, expect })
    }
  }
  const rank = (c: WireChange) => ORDER.indexOf(c.kind)
  puts.sort((x, y) => rank(x) - rank(y))
  removes.sort((x, y) => rank(y) - rank(x))
  return [...versionPuts.values(), ...puts, ...patches, ...removes]
}
