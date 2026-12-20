import {
  TOLERANCE, distance, distanceToSegment, emptyScene, findEntity, groupValue, issueKey, levelOutlines, sameEntity,
  validateScene, type Issue, type IssueCode, type Kind, type Point, type Scene,
} from '@home-renderer/scene-core'
import { entityKey, find, isLineKind } from './merge-fields.ts'
import {
  absorb, buildEntities, type From, type GroupPlan, type MergeConflict, type MergeSide, type PlanState,
} from './merge.ts'
import { valueFields } from './merge-fields.ts'

/**
 * 기하 묶음(M5-1a 보고서 3.4와 사용자 결정 B).
 *
 * 1. 노드: 세 장면에 모두 있는 벽·경계선의 start·end와 문·창의 position 중 어느 한쪽이라도 바꾼 것.
 * 2. 묶기: B·O·T 각 장면에서 바뀐 끝이 다른 선의 끝과 같은 점이거나 선 위에 닿아 있으면 묶는다. 문·창은 그 벽의 두 끝과 묶는다.
 *    한 끝이 양쪽 변경이 섞인 묶음에 들고 다른 끝도 바뀌었으면, 또 어떤 선택으로든 길이 0이 될 수 있으면 두 끝을 묶는다.
 * 3. 양쪽이 함께 바꾼 묶음(후보)은 먼저 필드별로 합쳐 본다(결정 B).
 *    - 같은 노드를 양쪽이 다르게 바꾼 것(C)은 그대로 충돌이다. 이어진 C 노드끼리는 한 선택이다(reason 'both').
 *    - C를 모두 받는 쪽, 모두 보내는 쪽으로 합쳐 본 기하 장면(층, 선, 문·창)에 그 묶음의 새 OPEN_END·
 *      ZERO_LENGTH·OVERLAPPING_LINES, 그 묶음 문·창의 새 OPENING_OUTSIDE_WALL·OPENINGS_OVERLAP이 생기면 묶음 전체가
 *      충돌 하나다(reason 'structure'). 고른 쪽의 값을 묶음의 모든 노드에 쓴다.
 *      C를 섞어 고른 경우는 미리 보지 않는다. 번갈아 둔 경우를 더 봐도 무작위 병합 1만 5천여 건에서 결과가 같았고,
 *      섞어 고른 결과의 구조 문제는 병합 검사(checkMerge)가 알린다.
 *    - 그 밖에는 묻지 않고 노드마다 바꾼 쪽 값을 쓴다(GEOMETRY_MERGED 알림).
 */

const GEOMETRY_KINDS: ReadonlySet<Kind> = new Set<Kind>(['levels', 'walls', 'dividers', 'openings'])
/**
 * 묶음 전체를 묻게 하는 문·창 문제. 결정 B의 세 코드에 더해, 묶음에는 문·창 위치도 들므로 합친 결과가 그 문·창을
 * 벽 밖으로 내보내거나 서로 겹치게 하는 것도 그 묶음의 기하를 깨는 것으로 본다(main thread 해석, 2026-12-21).
 */
const OPENING_CODES: ReadonlySet<IssueCode> = new Set<IssueCode>(['OPENING_OUTSIDE_WALL', 'OPENINGS_OVERLAP'])

interface Node {
  key: string
  kind: Kind
  id: string
  field: string
  g: GroupPlan
  /** 받는 쪽, 보내는 쪽이 조상에서 바꿨는지, 두 쪽 값(출처 제외)이 같은지 */
  o: boolean
  t: boolean
  agree: boolean
}

export function buildGeometry(state: PlanState) {
  const { scenes, plans, conflicts } = state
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
    // 다른 벽으로 옮긴 문·창은 기하가 아니라 부모 바꾸기다. 묶어서 반대쪽을 고르면 지워진 벽으로 돌아갈 수 있다(M5-1a 시드 255).
    if (kind === 'openings') {
      const walls = (['B', 'O', 'T'] as const).map((s) => (find(scenes[s], kind, id) as { position: { wallId: string } } | undefined)?.position.wallId)
      if (new Set(walls.filter((w) => w !== undefined)).size > 1) return
    }
    const [vb, vo, vt] = (['B', 'O', 'T'] as const).map((s) => groupValue(find(scenes[s], kind, id), g.group))
    const values = valueFields(g.group)
    const key = `${kind}:${id}:${field}`
    nodes.set(key, {
      key, kind, id, field, g, o: !sameEntity(vb, vo), t: !sameEntity(vb, vt),
      // 값이 같고 출처만 다르면 필드 규칙이 출처를 골라 두었다. 기하로는 같은 자리다.
      agree: sameEntity(groupValue(find(scenes.O, kind, id), values), groupValue(find(scenes.T, kind, id), values)),
    })
  }
  for (const { kind, id, plan } of [...plans.values()].sort((a, b) => (entityKey(a.kind, a.id) < entityKey(b.kind, b.id) ? -1 : 1))) {
    if (plan.mode !== 'fields') continue
    if (isLineKind(kind)) {
      lines.push({ kind, id })
      addNode(kind, id, 'start')
      addNode(kind, id, 'end')
    } else if (kind === 'openings') addNode(kind, id, 'position')
  }
  const changed = [...nodes.values()].filter((n) => n.o || n.t)
  if (changed.length === 0) return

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
  /** scene에서 노드 n이 닿아 있는 노드의 키. 문·창은 그 벽의 두 끝이다. */
  const touching = (n: Node, scene: Scene, segs: Seg[]): string[] => {
    if (n.kind === 'openings') {
      const op = find(scene, 'openings', n.id) as { position: { wallId: string } } | undefined
      return op ? [`walls:${op.position.wallId}:start`, `walls:${op.position.wallId}:end`] : []
    }
    const line = find(scene, n.kind, n.id) as Seg | undefined
    if (!line) return []
    const p = n.field === 'start' ? line.start : line.end
    const out: string[] = []
    for (const s of segs) {
      if (s.levelId !== line.levelId || (s.kind === n.kind && s.id === n.id)) continue
      const base = `${s.kind}:${s.id}`
      if (distance(p, s.start) <= TOLERANCE) out.push(`${base}:start`)
      else if (distance(p, s.end) <= TOLERANCE) out.push(`${base}:end`)
      else if (distanceToSegment(p, s) <= TOLERANCE) out.push(`${base}:start`, `${base}:end`)
    }
    return out
  }
  const segsBySide = new Map<From, Seg[]>()
  for (const side of ['B', 'O', 'T'] as const) {
    const scene = scenes[side]
    const segs = lines.flatMap(({ kind, id }) => {
      const e = find(scene, kind, id) as Seg | undefined
      return e ? [{ ...e, kind, id }] : []
    })
    segsBySide.set(side, segs)
    for (const n of changed) for (const other of touching(n, scene, segs)) union(n.key, other)
  }

  const valueOf = (from: From, n: Node) => groupValue(find(scenes[from], n.kind, n.id), n.g.group)?.[0] as Point | undefined
  const members = () => {
    const out = new Map<string, Node[]>()
    for (const n of nodes.values()) {
      const r = root(n.key)
      out.set(r, [...(out.get(r) ?? []), n])
    }
    return out
  }
  /** 받는 쪽만의 변경과 보내는 쪽만의 변경이 함께 있는 묶음 */
  const contested = (group: readonly Node[]) => group.some((n) => n.o && !n.agree) && group.some((n) => n.t && !n.agree)

  // 한 끝만 후보 묶음에 들고 다른 끝도 바뀐 선, 또는 어떤 선택으로든 길이가 0이 될 수 있는 선은 두 끝을 묶는다.
  // 묶음 수는 줄기만 하므로 끝난다. 따로 정하면 아무도 그리지 않은 비스듬한 벽이 생겨 다른 벽을 가로지르고 끝이 열린다
  // (M5-1a 코너 시험 시드 221, 368).
  for (;;) {
    const hot = new Set<string>()
    for (const [r, group] of members()) if (contested(group)) hot.add(r)
    const moved = (n: Node) => n.o || n.t
    const options = (n: Node): Point[] => {
      if (hot.has(root(n.key))) return [valueOf('O', n)!, valueOf('T', n)!]
      const pick = !n.o && !n.t ? 'B' : n.agree || n.o ? 'O' : 'T'
      return [valueOf(pick, n) ?? valueOf('O', n)!]
    }
    let joined = false
    for (const { kind, id } of lines) {
      const [s, e] = [nodes.get(`${kind}:${id}:start`), nodes.get(`${kind}:${id}:end`)]
      if (!s || !e || root(s.key) === root(e.key)) continue
      const inHot = (n: Node) => hot.has(root(n.key))
      if ((inHot(s) && moved(e)) || (inHot(e) && moved(s)) || options(s).some((a) => options(e).some((b) => distance(a, b) === 0))) {
        union(s.key, e.key)
        joined = true
      }
    }
    if (!joined) break
  }

  // 후보 묶음을 결정 B대로 판정한다.
  interface Bundle { root: string; nodes: Node[]; lines: Set<string>; openings: Set<string>; both: Node[][]; wide: boolean; issues: Issue[] }
  const bundles: Bundle[] = []
  for (const [r, group] of [...members()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!contested(group)) continue
    const both = group.filter((n) => n.o && n.t && !n.agree)
    bundles.push({
      root: r, nodes: group, lines: new Set(group.filter((n) => n.kind !== 'openings').map((n) => entityKey(n.kind, n.id))),
      openings: new Set(group.filter((n) => n.kind === 'openings').map((n) => n.id)),
      both: splitBoth(both, (n) => [...new Set((['B', 'O', 'T'] as const)
        .flatMap((side) => touching(n, scenes[side], segsBySide.get(side)!)))]), wide: false, issues: [],
    })
  }
  if (bundles.length === 0) return

  const original = new Map([...nodes.values()].map((n) => [n.key, n.g.pick]))
  /**
   * 묶음 안 노드를 정한 대로 두고(넓힌 묶음과 양쪽이 바꾼 노드는 side, 그 밖은 필드 규칙대로 바꾼 쪽) 기하 장면을
   * 만들어, 두 부모 어느 쪽에도 없던 선 문제가 그 묶음의 선에 생기면 묶음을 넓힌다. 다른 충돌은 모두 side로 둔다.
   */
  const before = new Set([...geometryProblems(scenes.O).keys(), ...geometryProblems(scenes.T).keys()])
  const tryOut = (side: MergeSide): boolean => {
    const from = side === 'ours' ? 'O' : 'T'
    for (const b of bundles) {
      for (const n of b.nodes) n.g.pick = b.wide ? { from } : original.get(n.key)!
      if (!b.wide) for (const part of b.both) for (const n of part) n.g.pick = { from }
    }
    const scene = buildEntities(state, () => side, GEOMETRY_KINDS)
    // 문·창은 그 자신이 묶음에 들었거나 그 벽이 묶음의 선이면 그 묶음의 문제다. 뒤의 갈래(문은 그대로이고 벽만 묶음에 듦)는
    // 편집 명령이 벽을 옮길 때 문 위치도 함께 고치므로 시험으로 만들기 어렵다. 직접 고친 장면(AI 결과 등)에 대비해 둔다.
    const touches = (b: Bundle, t: { kind: Kind; id: string }) => t.kind === 'openings'
      ? b.openings.has(t.id) || b.lines.has(entityKey('walls', scene.openings[t.id]?.position.wallId ?? ''))
      : b.lines.has(entityKey(t.kind, t.id))
    let grew = false
    for (const [key, issue] of geometryProblems(scene)) {
      if (before.has(key)) continue
      for (const b of bundles) {
        if (b.wide || !issue.targets.some((t) => touches(b, t))) continue
        b.wide = true
        b.issues.push(issue)
        grew = true
      }
    }
    return grew
  }
  // 넓힌 묶음이 생기면 다른 묶음의 결과도 달라질 수 있어 더 넓힐 것이 없을 때까지 되풀이한다.
  for (let grew = true; grew;) {
    grew = false
    for (const side of ['ours', 'theirs'] as const) {
      if (tryOut(side)) grew = true
    }
  }
  for (const n of nodes.values()) n.g.pick = original.get(n.key)!

  for (const b of bundles) {
    if (b.wide) {
      const key = `geometry:${b.root}`
      const conflict: MergeConflict = { key, type: 'geometry', reason: 'structure', issues: b.issues, items: [] }
      for (const n of b.nodes) {
        if (!n.o && !n.t) continue
        absorb(conflicts, n.kind, n.id, n.g, key)
        conflict.items.push(item(state, n))
      }
      conflicts.set(key, conflict)
      continue
    }
    for (const part of b.both) {
      const key = `geometry:${part[0]!.key}`
      const conflict: MergeConflict = { key, type: 'geometry', reason: 'both', items: [] }
      for (const n of part) {
        absorb(conflicts, n.kind, n.id, n.g, key)
        conflict.items.push(item(state, n))
      }
      conflicts.set(key, conflict)
    }
    // 같은 노드를 양쪽이 다르게 바꾼 것 말고는 노드마다 바꾼 쪽 값을 쓴다. 필드 규칙이 이미 그렇게 정해 두었다.
    const merged = b.nodes.filter((n) => (n.o || n.t) && !n.agree && !(n.o && n.t))
    if (merged.length > 0) {
      state.notes.push({
        code: 'GEOMETRY_MERGED',
        items: merged.map((n) => ({ kind: n.kind, id: n.id, field: n.field, side: n.o ? 'ours' : 'theirs' })),
      })
    }
  }
}

type Seg = { kind: Kind; id: string; start: Point; end: Point; levelId: string }

/**
 * 기하 장면(층, 선, 문·창)의 OPEN_END, ZERO_LENGTH, OVERLAPPING_LINES와 문·창의 OPENING_OUTSIDE_WALL, OPENINGS_OVERLAP.
 * 선 문제는 끝 단위로 센다. validateScene의 문제 키(코드와 선)로 비교하면
 * 이미 한 끝이 열린 선의 다른 끝이 새로 열린 것을 놓치므로, 열린 끝은 선과 그 끝(start·end)으로 구별한다.
 */
function geometryProblems(full: Scene): Map<string, Issue> {
  const scene: Scene = {
    ...emptyScene(), schemaVersion: full.schemaVersion, levels: full.levels, walls: full.walls, dividers: full.dividers, openings: full.openings,
  }
  const out = new Map<string, Issue>()
  for (const issue of validateScene(scene)) if (OPENING_CODES.has(issue.code)) out.set(issueKey(issue), issue)
  const kindOf = (id: string): Kind => (findEntity(scene, 'walls', id) ? 'walls' : 'dividers')
  const line = (id: string) => (findEntity(scene, 'walls', id) ?? findEntity(scene, 'dividers', id))!
  for (const kind of ['walls', 'dividers'] as const) {
    for (const e of Object.values(scene[kind])) {
      if (distance(e.start, e.end) === 0) out.set(`ZERO_LENGTH|${kind}:${e.id}`, { code: 'ZERO_LENGTH', severity: 'error', targets: [{ kind, id: e.id }] })
    }
  }
  for (const levelId of Object.keys(scene.levels)) {
    const { openEnds, overlaps } = levelOutlines(scene, levelId)
    for (const { id, point } of openEnds) {
      const l = line(id)
      const end = distance(point, l.start) <= distance(point, l.end) ? 'start' : 'end'
      out.set(`OPEN_END|${kindOf(id)}:${id}:${end}`, { code: 'OPEN_END', severity: 'warning', targets: [{ kind: kindOf(id), id }] })
    }
    for (const pair of overlaps) {
      const [a, b] = [...pair].sort()
      out.set(`OVERLAPPING_LINES|${a}|${b}`, {
        code: 'OVERLAPPING_LINES', severity: 'warning', targets: [{ kind: kindOf(a!), id: a! }, { kind: kindOf(b!), id: b! }],
      })
    }
  }
  return out
}

function item(state: PlanState, n: Node) {
  const [base, ours, theirs] = (['B', 'O', 'T'] as const).map((s) => groupValue(find(state.scenes[s], n.kind, n.id), n.g.group))
  return { kind: n.kind, id: n.id, fields: n.g.group, base, ours, theirs }
}

/**
 * 양쪽이 다르게 바꾼 노드를, 서로 닿아 있거나 한 선의 두 끝인 것끼리 나눈다. 나눈 것마다 한 선택이다.
 * 키 순서로 정렬해 첫 노드의 키가 충돌 키가 된다.
 */
function splitBoth(both: readonly Node[], touches: (n: Node) => string[]): Node[][] {
  const keys = new Set(both.map((n) => n.key))
  const parent = new Map<string, string>()
  const root = (k: string): string => {
    let r = k
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!
    parent.set(k, r)
    return r
  }
  const union = (a: string, b: string) => {
    if (!keys.has(a) || !keys.has(b)) return
    const [ra, rb] = [root(a), root(b)]
    if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb)
  }
  for (const n of both) {
    for (const other of touches(n)) union(n.key, other)
    if (n.kind !== 'openings') union(n.key, `${n.kind}:${n.id}:${n.field === 'start' ? 'end' : 'start'}`)
  }
  const groups = new Map<string, Node[]>()
  for (const n of [...both].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const r = root(n.key)
    groups.set(r, [...(groups.get(r) ?? []), n])
  }
  return [...groups.values()]
}

