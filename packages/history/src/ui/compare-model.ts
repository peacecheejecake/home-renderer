import {
  MOVE_FIELDS, diffScenes, fieldGroups, fieldNames, findEntity, groupValue, roomAt, roomRegions, sameEntity,
  type EntityOf, type Issue, type IssueCode, type Kind, type Opening, type Room, type Scene, type SceneDiffEntry,
} from '@home-renderer/scene-core'
import type { MergeConflict, MergeConflictItem, MergeSide } from '../merge.ts'

/**
 * 비교 목록과 병합 창이 쓰는 글과 묶음(VC-5, VC-6, VC-7). React 없이 시험한다.
 * 요소 이름과 문제 설명은 app(state/names.ts)과 같은 말을 쓴다. 기능 모듈끼리 참조할 수 없어 따로 둔다.
 */

export type ElementRef = { kind: Kind; id: string }
type Entity = EntityOf<Kind>
type Fields = Record<string, unknown>

export const KIND_LABEL: Record<Kind, string> = {
  levels: '층', walls: '벽', openings: '문·창', dividers: '경계선', rooms: '방', fixtures: '설비', placements: '가구',
  photos: '사진', furnitureVersions: '가구 정보',
}

export const CHANGE_LABEL: Record<SceneDiffEntry['type'], string> = {
  added: '추가', removed: '삭제', moved: '이동', changed: '변경',
}

export const ROOM_TYPE_LABEL: Record<Room['type'], string> = {
  living: '거실', bedroom: '침실', kitchen: '주방', bathroom: '욕실', balcony: '발코니', entrance: '현관',
  utility: '다용도실', dressing: '드레스룸', study: '서재', shaft: '설비 공간', other: '기타',
}

const OPENING_LABEL: Record<Opening['kind'], string> = {
  door: '문', 'sliding-door': '미닫이문', window: '창', passage: '개구부',
}

const FIXTURE_LABEL: Record<EntityOf<'fixtures'>['kind'], string> = {
  'kitchen-counter': '주방 조리대', 'tall-cabinet': '키큰장', toilet: '변기', washbasin: '세면대', bathtub: '욕조',
  'shower-partition': '샤워 칸막이', 'built-in-storage': '붙박이 수납', other: '기타 설비',
}

/** 필드 이름. 표에 없는 필드(스키마에 새로 더한 것)는 이름 그대로 보인다. */
export const FIELD_LABEL: Record<string, string> = {
  name: '이름', elevation: '바닥 높이', ceilingHeight: '천장고', underlay: '평면도 배경', levelId: '층', start: '시작점',
  end: '끝점', thickness: '두께', height: '높이', position: '위치', kind: '종류', width: '폭', sillHeight: '바닥에서 높이',
  swing: '열림 방향', type: '방 종류', anchor: '방 기준점', floorColor: '바닥 색', wallColor: '벽 색', ceilingColor: '천장 색',
  rotation: '회전', size: '크기', item: '가구', roomId: '방', imageId: '이미지',
}
const LENGTH_FIELDS = new Set(['elevation', 'ceilingHeight', 'thickness', 'height', 'width', 'sillHeight'])

export const fieldLabel = (field: string) => FIELD_LABEL[field] ?? field

const numberFormat = new Intl.NumberFormat('ko-KR')
const num = (n: number) => numberFormat.format(n)
const mm = (n: number) => `${num(n)} mm`

/**
 * 사람이나 에이전트가 정한 이름을 한 줄로 줄인다. 글자 방향을 바꾸는 문자로 옆의 글이 다르게 보이게 하지 못한다.
 * app의 plainText와 같은 규칙이다.
 */
export function plainName(text: string, max = 40): string {
  const plain = text.replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, '').replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim()
  return plain.length > max ? `${plain.slice(0, max)}…` : plain
}

const findIn = (scenes: readonly (Scene | null | undefined)[], kind: Kind, id: string): Entity | undefined => {
  for (const scene of scenes) {
    const entity = scene ? findEntity(scene, kind, id) : undefined
    if (entity) return entity
  }
  return undefined
}

/** 요소의 이름만(종류 없이). 이름이 없는 종류는 null */
function ownName(kind: Kind, entity: Entity): string | null {
  const name = (entity as Fields).name
  if (typeof name === 'string' && plainName(name)) return plainName(name)
  if (kind === 'rooms') return ROOM_TYPE_LABEL[(entity as Room).type]
  return null
}

/**
 * 요소를 사람이 알아볼 이름으로. scenes에서 처음 찾은 것을 쓴다(지금 장면을 먼저 준다).
 * 이름이 있으면 "소파 (가구)", 없으면 종류와 치수("벽 · 길이 3,000 mm")다.
 */
export function entityLabel(scenes: readonly (Scene | null | undefined)[], { kind, id }: ElementRef): string {
  const entity = findIn(scenes, kind, id)
  if (!entity) return KIND_LABEL[kind]
  if (kind === 'openings') {
    const o = entity as Opening
    return `${OPENING_LABEL[o.kind]} · 폭 ${mm(o.width)}`
  }
  if (kind === 'walls' || kind === 'dividers') {
    const { start, end } = entity as EntityOf<'walls'>
    return `${KIND_LABEL[kind]} · 길이 ${mm(Math.round(Math.hypot(end.x - start.x, end.y - start.y)))}`
  }
  if (kind === 'photos') {
    const room = findIn(scenes, 'rooms', (entity as EntityOf<'photos'>).roomId)
    return room ? `사진 · ${ownName('rooms', room)}` : '사진'
  }
  const name = ownName(kind, entity)
  return name ? `${name} (${KIND_LABEL[kind]})` : KIND_LABEL[kind]
}

const point = (p: { x: number; y: number }) => `(${num(p.x)}, ${num(p.y)})`

/** 필드 하나의 값을 사람이 읽을 글로. scene은 다른 요소를 가리키는 값(층, 방, 벽, 가구 사본)의 이름을 찾는 데 쓴다. */
export function formatValue(kind: Kind, field: string, value: unknown, scenes: readonly (Scene | null | undefined)[]): string {
  if (value === undefined || value === null) return '없음'
  const v = value as Fields
  switch (field) {
    case 'levelId': return entityLabel(scenes, { kind: 'levels', id: String(value) })
    case 'roomId': return entityLabel(scenes, { kind: 'rooms', id: String(value) })
    case 'start': case 'end': case 'anchor': return point(v as { x: number; y: number })
    case 'position':
      if (kind === 'openings') return `${entityLabel(scenes, { kind: 'walls', id: String(v.wallId) })} 위 ${point(v as { x: number; y: number })}`
      return `${point(v as { x: number; y: number })}${v.elevation ? `, 바닥에서 ${mm(v.elevation as number)}` : ''}`
    case 'size': {
      const s = v as { width: number; depth: number; height: number }
      return `${num(s.width)} × ${num(s.depth)} × ${num(s.height)} mm`
    }
    case 'rotation': return `${num(value as number)}°`
    case 'swing': {
      const s = v as { hinge: string; side: string }
      return `경첩 ${s.hinge === 'start' ? '시작' : '끝'} 쪽, ${s.side === 'left' ? '왼쪽' : '오른쪽'}으로 열림`
    }
    case 'item': {
      if (v.type === 'void') return '빈 공간'
      const version = findIn(scenes, 'furnitureVersions', String(v.variantVersionId))
      return version ? plainName((version as EntityOf<'furnitureVersions'>).name) : '가구'
    }
    case 'underlay': return '있음'
    case 'imageId': return '이미지'
    case 'type': if (kind === 'rooms') return ROOM_TYPE_LABEL[value as Room['type']] ?? String(value); break
    case 'kind':
      if (kind === 'openings') return OPENING_LABEL[value as Opening['kind']] ?? String(value)
      if (kind === 'fixtures') return FIXTURE_LABEL[value as EntityOf<'fixtures'>['kind']] ?? String(value)
      break
  }
  if (typeof value === 'number') return LENGTH_FIELDS.has(field) ? mm(value) : num(value)
  if (typeof value === 'string') return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : `“${plainName(value)}”`
  if (typeof value === 'boolean') return value ? '예' : '아니오'
  return plainName(JSON.stringify(value), 60)
}

/** 두 요소에서 값이 다른 필드(출처 제외, 묶음 단위로 펼침) */
function changedFields(kind: Kind, a: Entity, b: Entity): string[] {
  const out: string[] = []
  for (const group of fieldGroups(kind, fieldNames(a, b))) {
    const values = group.filter((f) => !f.startsWith('provenance.'))
    if (!sameEntity(groupValue(a, values), groupValue(b, values))) out.push(...values)
  }
  return out
}

/** 충돌 항목 한쪽의 값을 글로. 요소 전체 항목(fields가 null)은 지움, 새로 더함, 고친 필드로 말한다. */
export function describeConflictSide(
  item: MergeConflictItem, side: MergeSide, scenes: readonly (Scene | null | undefined)[],
): string {
  const value = item[side]
  if (item.fields === null) {
    // 조상에도 없던 것(다른 쪽이 지워진 부모에 새로 더한 딸린 요소)은 이쪽이 지운 것이 아니라 부모와 함께 사라진다.
    if (value === undefined) return item.base === undefined ? '함께 지워짐' : '지움'
    if (item.base === undefined) return '새로 더함'
    const changed = changedFields(item.kind, item.base as Entity, value as Entity)
    return changed.length === 0 ? '그대로 둠' : `고침: ${changed.map(fieldLabel).join(', ')}`
  }
  if (value === undefined) return '없음'
  const values = value as unknown[]
  const parts = item.fields.flatMap((field, i) =>
    field.startsWith('provenance.') ? [] : [`${fieldLabel(field)} ${formatValue(item.kind, field, values[i], scenes)}`])
  return parts.join(' · ') || '없음'
}

/** 충돌이 왜 생겼는지. sideName은 받는 쪽(ours)과 보내는 쪽(theirs)의 브랜치 이름이다. */
export function conflictReason(conflict: MergeConflict, sideName: Record<MergeSide, string>): string {
  if (conflict.type === 'delete') {
    const deleter = conflict.deletedBy ?? 'ours'
    const keeper: MergeSide = deleter === 'ours' ? 'theirs' : 'ours'
    // 첫 항목이 지운 요소 자체다. 그것은 그대로이고 딸린 요소만 고치거나 더했으면 그렇게 말한다.
    const root = conflict.items[0]
    const rootChanged = root?.fields === null && root.base !== undefined && root[keeper] !== undefined
      && changedFields(root.kind, root.base as Entity, root[keeper] as Entity).length > 0
    return rootChanged
      ? `${sideName[deleter]} 쪽은 지웠고 ${sideName[keeper]} 쪽은 고쳤습니다.`
      : `${sideName[deleter]} 쪽은 지웠고 ${sideName[keeper]} 쪽은 거기에 딸린 것을 고치거나 더했습니다.`
  }
  if (conflict.type === 'field') {
    const fields = conflict.items[0]?.fields?.filter((f) => !f.startsWith('provenance.')) ?? []
    return `양쪽이 ${fields.map(fieldLabel).join(', ')}을(를) 서로 다르게 바꿨습니다.`
  }
  if (conflict.reason === 'structure') return '이어진 벽을 양쪽이 고쳤고, 따로 합치면 벽이 어긋나 한쪽을 통째로 고릅니다.'
  return '이어진 벽 끝이나 문·창 자리를 양쪽이 서로 다르게 옮겼습니다.'
}

/** 고르는 단추의 글. 삭제 충돌은 지우기·살리기로 말한다. */
export function choiceLabel(conflict: MergeConflict, side: MergeSide, sideName: Record<MergeSide, string>): string {
  if (conflict.type !== 'delete') return `${sideName[side]} 쪽`
  return side === conflict.deletedBy ? `지우기 (${sideName[side]} 쪽)` : `살리기 (${sideName[side]} 쪽)`
}

/** 충돌의 제목: 첫 항목의 요소 이름과 항목 수 */
export function conflictTitle(conflict: MergeConflict, scenes: readonly (Scene | null | undefined)[]): string {
  const refs = new Map(conflict.items.map((i) => [`${i.kind}:${i.id}`, i]))
  const first = conflict.items[0]
  if (!first) return '충돌'
  const name = entityLabel(scenes, first)
  return refs.size > 1 ? `${name} 외 ${refs.size - 1}개` : name
}

/** scene-core에 검사가 늘면 여기서 형식 검사가 실패해 설명을 빠뜨리지 않는다(app의 설명과 같다). */
export const ISSUE_TEXT: Record<IssueCode, string> = {
  MISSING_REFERENCE: '딸려 있던 벽이나 방이 없어졌습니다.',
  ZERO_LENGTH: '길이가 0입니다.',
  OPEN_END: '끝이 다른 벽에 닿지 않았습니다.',
  OVERLAPPING_LINES: '같은 자리에 선이 겹쳐 있습니다.',
  OPENING_OUTSIDE_WALL: '벽 밖으로 나가 있습니다.',
  OPENING_TOO_TALL: '벽보다 높습니다.',
  OPENINGS_OVERLAP: '다른 문이나 창과 겹칩니다.',
  OPENING_BLOCKED: '다른 벽이 문이나 창을 가로막고 있습니다.',
  ROOM_NOT_ENCLOSED: '방을 둘러싼 벽이 끊겨 있습니다.',
  ROOMS_SHARE_REGION: '한 공간에 방이 둘 이상 있습니다.',
  FURNITURE_VERSION_MISSING: '가구의 모양 정보가 없어 상자로 보입니다.',
  FURNITURE_SIZE_MISMATCH: '가구의 크기가 가구 정보와 다릅니다.',
  FURNITURE_COLLISION: '다른 가구나 설비와 부딪힙니다.',
  FURNITURE_IN_WALL: '벽을 파고듭니다.',
  VOID_OVERLAP: '빈 공간이 다른 것과 겹칩니다.',
  DOOR_SWING_BLOCKED: '문이 열리는 자리에 있습니다.',
  OPENING_OBSTRUCTED: '문이나 창, 출입구를 가립니다.',
}

export function issueLabel(issue: Issue, scenes: readonly (Scene | null | undefined)[]): { title: string; detail: string } {
  return { title: issue.targets.map((t) => entityLabel(scenes, t)).join(', ') || '장면', detail: ISSUE_TEXT[issue.code] }
}

/** 화면에 기본으로 숨기는 항목: 출처만 바뀐 것과 가구 사본(계획 2.6) */
export function hiddenReason(entry: SceneDiffEntry): 'provenance' | 'furnitureVersions' | null {
  if (entry.kind === 'furnitureVersions') return 'furnitureVersions'
  if (entry.type === 'changed' && entry.fields.length === 0) return 'provenance'
  return null
}

/**
 * 병합에서 "자동으로 정한 것": 받는 쪽 작업본에서 결과로 달라지는 것 중 사용자가 고른 충돌 항목을 뺀 것(M5-3 결정).
 * 한 요소의 일부 필드만 충돌이면 그 필드만 빼고, 남은 필드로 이동·변경을 다시 정한다.
 */
export function autoDecisions(ours: Scene, result: Scene, conflicts: readonly MergeConflict[]): SceneDiffEntry[] {
  const whole = new Set<string>()
  const fields = new Map<string, Set<string>>()
  for (const conflict of conflicts) {
    for (const item of conflict.items) {
      const key = `${item.kind}:${item.id}`
      if (item.fields === null) whole.add(key)
      else {
        const set = fields.get(key) ?? new Set<string>()
        for (const f of item.fields) set.add(f.startsWith('provenance.') ? f.slice('provenance.'.length) : f)
        fields.set(key, set)
      }
    }
  }
  return diffScenes(ours, result).flatMap((entry) => {
    const key = `${entry.kind}:${entry.id}`
    if (whole.has(key)) return []
    const chosen = fields.get(key)
    if (!chosen || entry.type === 'added' || entry.type === 'removed') return [entry]
    const rest = entry.fields.filter((f) => !chosen.has(f))
    const provenanceOnly = entry.provenanceOnly.filter((f) => !chosen.has(f))
    if (rest.length === 0 && provenanceOnly.length === 0) return []
    const moves = MOVE_FIELDS[entry.kind] ?? []
    const type = rest.length > 0 && rest.every((f) => moves.includes(f)) ? 'moved' : 'changed'
    return [{ ...entry, type, fields: rest, provenanceOnly }]
  })
}

export interface CompareGroup {
  /** room:<id> | outside:<층> | structure:<층> | levels | furnitureVersions */
  key: string
  label: string
  entries: SceneDiffEntry[]
  /** 방 묶음이고 양쪽에 영역이 있을 때 두 장면의 면적(㎡, 소수 한 자리). 같으면 없다 */
  area?: { before: number | null; after: number | null }
}

const roundArea = (mm2: number) => Math.round(mm2 / 100_000) / 10

/**
 * 비교 항목을 방별로 묶는다(계획 2.6). 가구·설비는 놓인 자리의 방, 사진은 붙은 방, 방은 자기 묶음이다.
 * 벽·문·창·경계선은 여러 방에 걸치므로 층마다 "벽·문·창" 묶음에 둔다. 요소는 after에 있으면 after에서, 없으면 before에서 본다.
 * 순서: 방(이름순), 방 밖, 벽·문·창, 층, 가구 정보.
 */
export function groupByRoom(before: Scene, after: Scene, entries: readonly SceneDiffEntry[]): CompareGroup[] {
  const regions = new Map<string, ReturnType<typeof roomRegions>>()
  const regionsOf = (scene: Scene, levelId: string) => {
    const key = `${scene === after ? 'a' : 'b'}:${levelId}`
    let r = regions.get(key)
    if (!r) { r = roomRegions(scene, levelId); regions.set(key, r) }
    return r
  }
  const levelCount = new Set([...Object.keys(before.levels), ...Object.keys(after.levels)]).size
  const scenes = [after, before]
  const levelName = (levelId: string) => {
    const level = findIn(scenes, 'levels', levelId) as EntityOf<'levels'> | undefined
    return level ? plainName(level.name) || '층' : '층'
  }
  const onLevel = (label: string, levelId: string) => (levelCount > 1 ? `${label} · ${levelName(levelId)}` : label)

  const groups = new Map<string, CompareGroup>()
  const order: Record<string, number> = { room: 0, outside: 1, structure: 2, levels: 3, furnitureVersions: 4 }
  const add = (key: string, label: string, entry: SceneDiffEntry) => {
    let g = groups.get(key)
    if (!g) { g = { key, label, entries: [] }; groups.set(key, g) }
    g.entries.push(entry)
  }
  const roomGroup = (roomId: string, entry: SceneDiffEntry) => {
    const room = findIn(scenes, 'rooms', roomId) as Room | undefined
    add(`room:${roomId}`, room ? onLevel(ownName('rooms', room)!, room.levelId) : '방', entry)
  }

  for (const entry of entries) {
    const inAfter = findEntity(after, entry.kind, entry.id)
    const scene = inAfter ? after : before
    const entity = (inAfter ?? findEntity(before, entry.kind, entry.id)) as Fields | undefined
    if (!entity) continue
    switch (entry.kind) {
      case 'rooms': roomGroup(entry.id, entry); break
      case 'photos': roomGroup(String(entity.roomId), entry); break
      case 'placements': case 'fixtures': {
        const levelId = String(entity.levelId)
        const room = roomAt(regionsOf(scene, levelId), entity.position as { x: number; y: number })
        if (room) roomGroup(room, entry)
        else add(`outside:${levelId}`, onLevel('방 밖', levelId), entry)
        break
      }
      case 'walls': case 'dividers': add(`structure:${String(entity.levelId)}`, onLevel('벽·문·창', String(entity.levelId)), entry); break
      case 'openings': {
        const wall = findIn([scene, after, before], 'walls', String((entity.position as Fields).wallId)) as EntityOf<'walls'> | undefined
        const levelId = wall?.levelId ?? ''
        add(`structure:${levelId}`, wall ? onLevel('벽·문·창', levelId) : '벽·문·창', entry)
        break
      }
      case 'levels': add('levels', '층', entry); break
      case 'furnitureVersions': add('furnitureVersions', '가구 정보', entry); break
    }
  }

  for (const group of groups.values()) {
    if (!group.key.startsWith('room:')) continue
    const id = group.key.slice('room:'.length)
    const areaIn = (scene: Scene) => {
      const room = scene.rooms[id]
      if (!room) return null
      const face = regionsOf(scene, room.levelId).regions.get(id)
      return face ? roundArea(face.area) : null
    }
    const [a, b] = [areaIn(before), areaIn(after)]
    if (a !== b) group.area = { before: a, after: b }
  }

  const rank = (g: CompareGroup) => order[g.key.split(':')[0]!] ?? 9
  return [...groups.values()].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label, 'ko'))
}
