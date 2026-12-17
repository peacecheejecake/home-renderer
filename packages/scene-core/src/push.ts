import { SceneError } from './errors.ts'
import type { Point } from './schema.ts'
import { TOLERANCE, distance, distanceToSegment, roundPoint } from './topology.ts'

/**
 * 벽 밀기의 기하 계산. 장면을 모르고 선만 다룬다. 명령은 commands.ts의 pushWalls다.
 *
 * 한 직선 위의 벽들을 직각 방향으로 밀면, 만나는 벽은 제 선을 따라 늘거나 줄기만 하고 어떤 벽도 기울지 않는다.
 * moveLine은 만나는 끝을 모두 끌고 가므로, 같은 직선으로 이어진 옆방의 벽이 기운다.
 */

export interface PushLine {
  kind: 'walls' | 'dividers'
  id: string
  start: Point
  end: Point
  thickness: number
}
type End = 'start' | 'end'
const ENDS = ['start', 'end'] as const

/** 이보다 작은 각으로 만나면 한 직선으로 본다(sin 값). */
const PARALLEL = 1e-3
/** 좌표를 정수로 맞추면서 생기는 오차의 여유 */
const SLACK = 2 * TOLERANCE

const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x
const add = (p: Point, d: Point, t: number): Point => ({ x: p.x + d.x * t, y: p.y + d.y * t })
const unit = (a: Point, b: Point): Point => {
  const length = distance(a, b) || 1
  return { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
}
const near = (a: Point, b: Point) => distance(a, b) <= TOLERANCE
const on = (p: Point, line: Pick<PushLine, End>) => distanceToSegment(p, line) <= TOLERANCE
const isParallel = (a: Pick<PushLine, End>, b: Pick<PushLine, End>) =>
  Math.abs(cross(unit(a.start, a.end), unit(b.start, b.end))) < PARALLEL
  // 좌표가 정수라 짧은 선은 같은 직선 위에 그려도 방향이 조금 다르다.
  || [[a, b], [b, a]].some(([p, q]) => ENDS.every((e) => {
    const u = unit(q!.start, q!.end)
    return Math.abs(cross(u, minus(p![e], q!.start))) <= TOLERANCE
  }))

/** p를 지나는 u 방향의 직선과 line을 늘인 직선이 만나는 점 */
function meeting(p: Point, u: Point, line: Pick<PushLine, End>): Point {
  const v = unit(line.start, line.end)
  return add(p, u, cross(minus(line.start, p), v) / cross(u, v))
}

/** 두 선이 만나는 곳들. 끝이 닿은 곳이 있으면 그 끝이고, 없으면 중간끼리 가로지르는 점이다. */
function contacts(a: PushLine, b: PushLine): Point[] {
  const ends = [...ENDS.map((e) => a[e]).filter((p) => on(p, b)), ...ENDS.map((e) => b[e]).filter((p) => on(p, a))]
  if (ends.length > 0 || isParallel(a, b)) return ends
  const p = meeting(a.start, unit(a.start, a.end), b)
  return distanceToSegment(p, a) < 1e-6 && distanceToSegment(p, b) < 1e-6 ? [p] : []
}

/** 선들이 놓인 직선. t는 직선을 따라, n은 직각 방향으로 잰 거리다. */
interface Axis {
  origin: Point
  u: Point
  normal: Point
}
function axisOf(run: readonly PushLine[]): Axis {
  const points = run.flatMap((l) => [l.start, l.end])
  // 가장 먼 두 점으로 정해야 짧은 벽의 반올림 오차가 방향을 흔들지 않는다.
  const [a, b] = points.flatMap((p, i) => points.slice(i + 1).map((q) => [p, q] as const))
    .reduce((best, pair) => (distance(...pair) > distance(...best) ? pair : best))
  const u = unit(a, b)
  return { origin: a, u, normal: { x: -u.y, y: u.x } }
}
const along = ({ origin, u }: Axis, p: Point) => dot(minus(p, origin), u)
const across = ({ origin, normal }: Axis, p: Point) => dot(minus(p, origin), normal)

/** p에서 run의 벽을 받쳐 줄 수 있는, 가로지르는 선. 벽은 벽만 받친다. */
const supports = (run: readonly PushLine[], others: readonly PushLine[], p: Point, forWall: boolean) =>
  others.filter((o) => (!forWall || o.kind === 'walls') && on(p, o) && !run.some((r) => isParallel(r, o)))

/**
 * named와 한 직선으로 이어져 있어 함께 움직여야 하는 선들. named도 들어 있다.
 * 가로지르는 벽이 있는 곳에서는 그 벽이 늘거나 줄면 되므로 거기서 끊는다.
 */
export function straightRun(lines: readonly PushLine[], named: readonly PushLine[]): PushLine[] {
  const run = [...named]
  for (const member of run) {
    const reach = [member.start, member.end]
    for (const other of lines) {
      if (run.includes(other) || !isParallel(member, other)) continue
      const touching = contacts(member, other)
      if (touching.length === 0) continue
      const atEnds = touching.every((p) => reach.some((q) => near(p, q)) && [other.start, other.end].some((q) => near(p, q)))
        // 서로 겹쳐 놓인 선은 한쪽만 남길 수 없다.
        && distance(touching[0]!, touching.at(-1)!) <= TOLERANCE
      const forWall = member.kind === 'walls' && other.kind === 'walls'
      const rest = lines.filter((l) => l !== member && l !== other)
      if (atEnds && supports([member], rest, touching[0]!, forWall).length > 0) continue
      run.push(other)
    }
  }
  return run
}

export interface Push {
  /** 달라진 선의 새 자리. 이름을 댄 선과 따라 움직인 선이 섞여 있다. */
  moved: Map<PushLine, Pick<PushLine, End>>
}

const refuse = (message: string): never => { throw new SceneError('INVALID', message) }

/**
 * run은 straightRun을 거쳐, 함께 움직여야 할 선이 모두 들어 있어야 한다. 거절할 때는 얼마까지 밀 수 있는지도 알린다.
 * measure가 false면 그 거리를 찾지 않고 이유만 알린다. 찾는 데 열 번 넘게 밀어 본다.
 */
export function planPush(lines: readonly PushLine[], run: readonly PushLine[], delta: Point, measure = true): Push {
  const axis = axisOf(run)
  if (run.some((l) => ENDS.some((e) => Math.abs(across(axis, l[e])) > SLACK))) refuse('한 직선 위에 있는 벽만 함께 밀 수 있습니다')
  if (straightRun(lines, [run[0]!]).length < run.length && !isConnected(run)) refuse('서로 이어진 벽만 함께 밀 수 있습니다')
  const sign = Math.sign(dot(delta, axis.normal)) || 1
  const forward = { x: axis.normal.x * sign, y: axis.normal.y * sign }
  try {
    return tryPush(lines, run, axis, forward, delta)
  } catch (error) {
    if (!measure || !(error instanceof SceneError)) throw error
    // 걸리는 이유가 여러 가지라 거리를 식으로 구하면 알려준 만큼 밀어도 또 거절될 수 있다. 실제로 밀리는 거리를 찾는다.
    const fits = (size: number) => {
      try {
        return tryPush(lines, run, axis, forward, roundPoint({ x: forward.x * size, y: forward.y * size })) !== null
      } catch (e) {
        if (e instanceof SceneError) return false
        throw e
      }
    }
    let [most, over] = [0, Math.ceil(dot(delta, forward))]
    while (over - most > 1) {
      const middle = Math.floor((most + over) / 2)
      if (fits(middle)) most = middle
      else over = middle
    }
    // 벽끼리 닿는 것을 SLACK까지 봐주고, 기울어진 벽에서는 호출하는 쪽이 좌표를 맞추면서 1mm쯤 더 밀 수 있다.
    most = Math.max(0, most - SLACK - 1)
    return refuse(`${error.message}. 이 방향으로는 ${most > 0 ? `최대 ${most.toLocaleString('ko-KR')}mm까지 밀 수 있습니다` : '더 밀 수 없습니다'}`)
  }
}

function tryPush(lines: readonly PushLine[], run: readonly PushLine[], axis: Axis, forward: Point, delta: Point): Push {
  const shift = roundPoint({ x: forward.x * dot(delta, forward), y: forward.y * dot(delta, forward) })
  const depth = dot(shift, forward)
  const moved: Push['moved'] = new Map()
  if (shift.x === 0 && shift.y === 0) return { moved }
  const ahead = (p: Point) => dot(minus(p, axis.origin), forward)
  const others = lines.filter((l) => !run.includes(l))
  const touching = new Set(others.filter((o) => run.some((r) => contacts(r, o).length > 0)))
  const crossingLines = [...touching].filter((o) => !run.some((r) => isParallel(r, o)))
  const wallRun = run.some((r) => r.kind === 'walls')
  const now = (l: PushLine) => moved.get(l) ?? l
  const put = (line: PushLine, end: End, to: Point) => {
    if (distance(now(line)[end], to) > 0) moved.set(line, { start: now(line).start, end: now(line).end, [end]: to })
  }
  const target = (p: Point, line: PushLine) => roundPoint(meeting({ x: p.x + shift.x, y: p.y + shift.y }, axis.u, line))
  /** 경계선은 가상의 선이라 벽을 늘이거나 줄이지 않는다. */
  const mayResize = (line: PushLine) => wallRun || line.kind === 'dividers'
  const half = Math.max(...run.map((r) => r.thickness)) / 2

  /** 이동을 막는 것들. 가장 먼저 걸리는 것을 알린다. */
  const blocks: { what: string; most: number }[] = []
  for (const line of crossingLines) {
    const tip = Math.max(ahead(line.start), ahead(line.end))
    if (tip > SLACK && tip <= depth + Math.max(half, SLACK)) blocks.push({ what: `${line.id}의 끝을 지나칩니다`, most: tip - Math.max(half, SLACK) - 1 })
  }

  /** p에서 만나는 선들 가운데 새 자리를 정하는 것. 이미 그 자리를 지나는 선을 먼저 쓰고, 없으면 하나를 늘인다. */
  const anchorAt = (p: Point, forWall: boolean) => {
    const found = supports(run, crossingLines, p, forWall)
    const steepness = (l: PushLine) => Math.abs(dot(unit(l.start, l.end), forward))
    const sorted = found.toSorted((a, b) => steepness(b) - steepness(a))
    return sorted.find((l) => on(target(p, l), l)) ?? sorted.find((l) => ENDS.some((e) => near(l[e], p)))
  }

  const nodes: { p: Point; to: Point; anchor: PushLine | undefined }[] = []
  for (const line of run) {
    for (const end of ENDS) {
      const p = line[end]
      let node = nodes.find((n) => near(n.p, p))
      if (!node) {
        const members = run.filter((r) => ENDS.some((e) => near(r[e], p)))
        const anchor = anchorAt(p, members.some((r) => r.kind === 'walls')) ?? anchorAt(p, false)
        if (!anchor && supports(run, crossingLines, p, false).length > 0) {
          const most = Math.max(...supports(run, crossingLines, p, false).flatMap((l) => [ahead(l.start), ahead(l.end)]))
          blocks.push({ what: '닿아 있던 벽의 끝을 벗어납니다', most })
        }
        node = { p, to: anchor ? target(p, anchor) : { x: p.x + shift.x, y: p.y + shift.y }, anchor }
        nodes.push(node)
      }
      put(line, end, node.to)
    }
  }
  findObstacles()
  const first = blocks.toSorted((a, b) => a.most - b.most)[0]
  if (first) refuse(first.what)
  for (const line of run) {
    const { start, end } = now(line)
    if (dot(minus(end, start), unit(line.start, line.end)) <= TOLERANCE) refuse(`이만큼 밀면 ${line.id}의 길이가 남지 않습니다`)
  }

  /** 기울어진 벽에서는 좌표를 맞추면서 끝이 상대 벽을 1mm 남짓 넘어가 있을 수 있다. 그것도 거기서 끝난 것으로 본다. */
  const endsOnRun = (p: Point) => run.some((r) => distanceToSegment(p, r) <= SLACK)
  // 만나는 선을 제 선을 따라 늘이거나 줄인다. 늘이는 것을 먼저 해야 줄여도 되는지 알 수 있다.
  const grown: { line: PushLine; from: Point; to: Point }[] = []
  for (const line of crossingLines) {
    for (const end of ENDS) {
      const p = line[end]
      if (!endsOnRun(p)) continue
      const node = nodes.find((n) => near(n.p, p))
      const to = node?.anchor === line ? node.to : target(p, line)
      const inside = dot(minus(to, p), minus(line[end === 'start' ? 'end' : 'start'], p)) > 0
      if (inside) continue
      // 그 자리에 남는 다른 선에 닿아 있으면 늘이지 않아도 이어져 있다.
      const held = node?.anchor && node.anchor !== line && (line.kind === 'dividers' || node.anchor.kind === 'walls')
      if (held) continue
      const through = !node && crossingLines.find((o) => o !== line && on(p, o) && on(target(p, o), o)
        && (line.kind === 'dividers' || o.kind === 'walls'))
      if (through) continue
      if (!mayResize(line)) refuse(`경계선을 밀면 ${line.id}의 끝이 떨어집니다`)
      put(line, end, to)
      grown.push({ line, from: p, to })
      // 벽이 늘어난 자리에 있던 경계선은 벽이 대신한다.
      for (const divider of crossingLines) {
        if (divider === line || divider.kind === 'walls') continue
        for (const [close, far] of [['start', 'end'], ['end', 'start']] as const) {
          if (!near(divider[close], p)) continue
          if (on(divider[far], { start: p, end: to })) refuse(`벽을 밀면서 늘어나는 ${line.id}가 ${divider.id}를 모두 덮습니다`)
          // 기울어진 벽에서는 반올림 때문에 긴 벽과 짧은 경계선의 방향이 조금 달라, 늘어난 끝이 경계선에서 몇 mm 벗어난다.
          const aligned = Math.abs(cross(unit(divider.start, divider.end), unit(p, to))) < 0.01
          if (on(to, divider) || (aligned && distanceToSegment(to, divider) <= 10)) put(divider, close, to)
        }
      }
    }
  }
  for (const line of crossingLines) {
    for (const end of ENDS) {
      const p = line[end]
      if (!mayResize(line) || moved.get(line) || !endsOnRun(p)) continue
      const to = nodes.find((n) => n.anchor === line && near(n.p, p))?.to ?? target(p, line)
      const far = line[end === 'start' ? 'end' : 'start']
      if (dot(minus(to, p), minus(far, p)) <= 0) continue
      // 잘려 나갈 부분에 닿아 있는 선이 있으면 거기까지는 남긴다.
      const v = unit(far, p)
      const reach = (q: Point) => dot(minus(q, far), v)
      const needed = others.flatMap((o) => {
        if (o === line) return []
        const still = { ...o, ...now(o) }
        return contacts(line, o).filter((q) => on(q, still) && reach(q) > reach(to) + TOLERANCE)
      })
      const last = needed.reduce<Point | null>((best, q) => (!best || reach(q) > reach(best) ? q : best), null)
      if (!last) put(line, end, to)
      else if (!near(last, p)) put(line, end, roundPoint(last))
    }
  }

  checkGrown()
  reglue()
  checkTogether(lines, run, moved)
  checkJoints(lines, run, moved)
  return { moved }

  /** 미는 벽이 지나가거나 새로 닿는 선. 지나치면 방이 사라지거나 벽이 엇갈린다. */
  function findObstacles() {
    for (const line of run) {
      const { start, end } = now(line)
      const ends = [along(axis, line.start), along(axis, line.end)]
      const later = [along(axis, start), along(axis, end)]
      for (const other of others) {
        if (touching.has(other)) continue
        // 벽이 움직이는 동안 양 끝은 가로지르는 선을 따라 미끄러지므로 자리마다 폭이 다르다.
        const reach = (line.thickness + other.thickness) / 2 + depth
        const inWay = clip([other.start, other.end], (p) => ahead(p) - SLACK)
        const within = inWay && clip(inWay, (p) => reach - ahead(p) - SLACK)
        const bound = (pair: number[], pick: 'min' | 'max') => Math[pick](...pair)
        const edge = (p: Point, pick: 'min' | 'max') => {
          const r = Math.min(1, ahead(p) / depth)
          return bound(ends, pick) * (1 - r) + bound(later, pick) * r
        }
        const left = within && clip(within, (p) => along(axis, p) - edge(p, 'min') - SLACK)
        const inside = left && clip(left, (p) => edge(p, 'max') - along(axis, p) - SLACK)
        if (!inside) continue
        const first = Math.min(ahead(inside[0]), ahead(inside[1]))
        blocks.push({ what: `${other.id}에 걸립니다`, most: first - (line.thickness + other.thickness) / 2 - 1 })
      }
    }
  }

  function checkGrown() {
    for (const { line, from, to } of grown) {
      const piece = { ...line, start: from, end: to }
      for (const other of others) {
        if (other === line || on(from, other) || other.kind === 'dividers' && line.kind === 'dividers') continue
        const gap = (a: PushLine, b: PushLine) => contacts(a, b).length > 0 ? 0
          : Math.min(...ENDS.flatMap((e) => [distanceToSegment(a[e], b), distanceToSegment(b[e], a)]))
        const body = (line.thickness + other.thickness) / 2 - TOLERANCE
        if (gap(piece, other) === 0 || (gap(piece, other) < body && gap(line, other) >= body)) {
          refuse(`벽을 밀면서 늘어나는 ${line.id}가 ${other.id}에 부딪힙니다`)
        }
      }
    }
  }

  /** 기울어진 벽은 새 끝을 정수로 맞추면서 살짝 꺾인다. 그 벽에 닿아 있던 끝이 떨어지면 다시 붙인다. */
  function reglue() {
    const queue = [...moved.keys()]
    const fixed = new Set<string>()
    for (const host of queue) {
      for (const line of lines) {
        if (line === host) continue
        for (const end of ENDS) {
          const p = now(line)[end]
          const key = `${line.id} ${end}`
          if (fixed.has(key) || !on(line[end], host) || on(p, now(host))) continue
          // 함께 미는 벽들 사이에서는 끝이 옆 벽으로 옮겨 갔을 수 있다. 지금 가장 가까운 벽에 붙인다.
          const target = run.includes(host) && !run.includes(line)
            ? run.map(now).reduce((best, r) => (distanceToSegment(p, r) < distanceToSegment(p, best) ? r : best)) : now(host)
          if (on(p, target)) continue
          // 민 벽에 닿아 있다가 제자리에 남은 끝은 떨어지는 것이 맞다.
          if (run.includes(host) && distance(p, line[end]) === 0) continue
          const { start, end: last } = target
          const u = unit(start, last)
          const t = Math.max(0, Math.min(distance(start, last), dot(minus(p, start), u)))
          const to = roundPoint(add(start, u, t))
          // 멀리 있으면 떨어진 것이지 반올림 때문이 아니다. 아래에서 거절한다.
          if (distance(to, p) > SLACK) continue
          fixed.add(key)
          put(line, end, to)
          queue.push(line)
        }
      }
    }
  }

  /** 두 점 사이에서 inside가 0보다 큰 부분. 없으면 null */
  function clip([a, b]: readonly [Point, Point], inside: (p: Point) => number): [Point, Point] | null {
    const [p, q] = [inside(a), inside(b)]
    if (p <= 0 && q <= 0) return null
    if (p > 0 && q > 0) return [a, b]
    const m = add(a, minus(b, a), p / (p - q))
    return p > 0 ? [a, m] : [m, b]
  }
}

function isConnected(run: readonly PushLine[]): boolean {
  const seen = [run[0]!]
  for (const line of seen) for (const other of run) if (!seen.includes(other) && contacts(line, other).length > 0) seen.push(other)
  return seen.length === run.length
}

/**
 * 닿아 있던 선들이 그대로 이어져 있는지 본다. 민 벽과 제자리에 남은 벽은 떨어지지만,
 * 그 사이를 가로지르는 선에 둘 다 닿아 있어야 한다. 벽끼리는 벽을 거쳐 이어져야 한다.
 * 앞의 계산이 맞으면 걸릴 일이 없다. 놓친 경우에 벽이 떨어진 집을 만드는 대신 거절하기 위한 마지막 확인이다.
 */
function checkTogether(lines: readonly PushLine[], run: readonly PushLine[], moved: Push['moved']) {
  const after = new Map(lines.map((l) => [l, { ...l, ...moved.get(l) }]))
  const touch = (a: PushLine, b: PushLine) => contacts(after.get(a)!, after.get(b)!).length > 0
  for (const a of moved.keys()) {
    for (const b of lines) {
      if (a === b || contacts(a, b).length === 0 || touch(a, b)) continue
      const walls = a.kind === 'walls' && b.kind === 'walls'
      // 함께 미는 벽들은 한 직선이라, 비스듬한 선의 끝이 한 벽에서 옆 벽으로 옮겨 가도 이어진 것이다.
      const slid = (one: PushLine, other: PushLine) => run.includes(one)
        && run.some((r) => r !== other && (!walls || r.kind === 'walls') && touch(r, other))
      if (slid(a, b) || slid(b, a)) continue
      const linked = lines.some((c) => c !== a && c !== b && (!walls || c.kind === 'walls')
        && contacts(a, c).length > 0 && contacts(b, c).length > 0 && touch(a, c) && touch(b, c))
      if (!linked) refuse(`${a.id}와 ${b.id}가 떨어집니다`)
    }
  }
}

/**
 * 모든 선을 새 자리에 놓고, 새로 엇갈리거나 열린 끝이 없는지 본다.
 * checkGrown은 늘어난 부분을 다른 선의 옛 자리와 견주므로, 함께 늘어난 이웃을 뚫고 나가는 것을 놓친다.
 */
function checkJoints(lines: readonly PushLine[], run: readonly PushLine[], moved: Push['moved']) {
  const after = new Map(lines.map((l) => [l, { ...l, ...moved.get(l) }]))
  // 기울어진 집은 좌표를 맞추느라 이음매가 처음부터 1mm 넘게 떠 있기도 하다. 그런 곳이 닿는 것은 새로 엇갈린 것이 아니다.
  const apart = (a: PushLine, b: PushLine) => contacts(a, b).length === 0
    && Math.min(...ENDS.flatMap((e) => [distanceToSegment(a[e], b), distanceToSegment(b[e], a)])) > 2 * SLACK
  // 끝과 끝이 만나면 새 모서리다. 물러났던 벽을 옆방의 벽과 다시 나란히 맞출 때 그렇게 된다.
  const atEnds = (a: PushLine, b: PushLine, p: Point) => [a, b].every((l) => ENDS.some((e) => near(l[e], p)))
  // 함께 미는 벽들은 한 직선으로 본다. 그중 하나에 닿아 있던 선이 옆 벽으로 옮겨 가 닿는 것은 새로 엇갈린 것이 아니다.
  const touchedRun = new Set(lines.filter((l) => !run.includes(l) && run.some((r) => contacts(r, l).length > 0)))
  const known = (a: PushLine, b: PushLine) => (run.includes(a) && touchedRun.has(b)) || (run.includes(b) && touchedRun.has(a))
  for (const a of moved.keys()) {
    const now = after.get(a)!
    for (const b of lines) {
      const other = after.get(b)!
      if (a !== b && contacts(now, other).some((p) => !atEnds(now, other, p)) && apart(a, b) && !known(a, b)) refuse(`벽을 밀면서 늘어나는 ${a.id}가 ${b.id}에 부딪힙니다`)
    }
  }
  // 경계선만 밀 때는 벽을 줄이지 않으므로, 경계선에 닿아 있던 벽이 그 너머로 나와 열린 끝이 될 수 있다.
  if (run.every((l) => l.kind === 'dividers')) return
  const all = [...after.values()]
  for (const line of moved.keys()) {
    for (const host of lines) {
      // 움직인 선과 거기 닿아 있던 선만 달라진다.
      if (host !== line && contacts(line, host).length === 0) continue
      const now = after.get(host)!
      for (const end of ENDS) {
        if (all.some((o) => o !== now && on(now[end], o)) || !lines.some((o) => o !== host && on(host[end], o))) continue
        refuse(`${host.id}의 끝이 이어져 있던 벽을 벗어납니다`)
      }
    }
  }
}
