import {
  bodyOutline, findEntity, openingOutline, signedArea, wallOutline, type Emphasis, type EmphasisGhost, type EmphasisTone, type Kind,
  type Point, type Scene, type Wall,
} from '@home-renderer/scene-core'
import { elementName, type Plan } from './plan.ts'

/** 강조의 색과 이름. 비교 목록과 범례가 같은 색과 글을 쓰도록 내보낸다. */
export const emphasisTones: Record<EmphasisTone, { label: string; color: string }> = {
  added: { label: '추가', color: '#15803d' },
  changed: { label: '변경', color: '#c2410c' },
  moved: { label: '이동', color: '#c2410c' },
  removed: { label: '삭제', color: '#b91c1c' },
  // 신뢰도가 낮은 것과 늘 확인할 것(AI가 넣은 설비)을 함께 가리키므로 '확인 필요'라 부른다.
  uncertain: { label: '확인 필요', color: '#a21caf' },
}

/** 강조 하나를 그릴 모양. 넓이가 있는 것은 평면 좌표의 다각형, 선은 두 점, 열린 방과 방 유령은 기준점이다. */
export type EmphasisForm =
  | { type: 'area'; loops: Point[][]; evenOdd: boolean }
  | { type: 'line'; start: Point; end: Point }
  | { type: 'point'; at: Point }

export interface EmphasisShape {
  kind: Kind
  id: string
  tone: EmphasisTone
  /** 지금 장면에 없는 요소(지워진 것, 옮기기 전 자리) */
  ghost: boolean
  form: EmphasisForm
  /** 화면 낭독기와 마우스를 올렸을 때 보일 글. 예: '삭제: 소파' */
  title: string
}

/** 옮긴 요소의 옛 자리에서 지금 자리로 잇는 선 */
export interface EmphasisLink {
  kind: Kind
  id: string
  from: Point
  to: Point
}

export interface EmphasisMarks {
  shapes: EmphasisShape[]
  links: EmphasisLink[]
}

const kindNames: Partial<Record<Kind, string>> = {
  walls: '벽', dividers: '경계선', rooms: '방', fixtures: '설비', placements: '가구', openings: '문·창',
}

const ghostName = ({ kind, entity }: EmphasisGhost) => {
  const name = 'name' in entity && typeof entity.name === 'string' ? entity.name : ''
  return name || kindNames[kind] || '요소'
}

function center(form: EmphasisForm): Point {
  if (form.type === 'point') return form.at
  if (form.type === 'line') return { x: (form.start.x + form.end.x) / 2, y: (form.start.y + form.end.y) / 2 }
  const loop = form.loops[0]!
  return { x: loop.reduce((s, p) => s + p.x, 0) / loop.length, y: loop.reduce((s, p) => s + p.y, 0) / loop.length }
}

/** 지금 장면에서 이 층에 그려진 요소의 모양. 다른 층이나 2D에 그리지 않는 종류면 null */
function presentForm(plan: Plan, kind: Kind, id: string): EmphasisForm | null {
  if (kind === 'walls') {
    const wall = plan.walls.find((w) => w.wall.id === id)
    return wall ? { type: 'area', loops: wall.pieces, evenOdd: false } : null
  }
  if (kind === 'dividers') {
    const divider = plan.dividers.find((d) => d.id === id)
    return divider ? { type: 'line', start: divider.start, end: divider.end } : null
  }
  if (kind === 'rooms') {
    const found = plan.rooms.find((r) => r.room.id === id)
    if (!found) return null
    const { room, face } = found
    if (!face) return { type: 'point', at: room.anchor }
    // 벽 두께보다 좁아 바닥이 없는 방은 벽 중심선의 영역을 쓴다(선택 표시와 같다).
    const loops = face.inner.length > 0 ? face.inner.flatMap((p) => [p.outline, ...p.holes]) : [face.outline, ...face.holes]
    const shown = loops.filter((l) => signedArea(l) !== 0)
    return shown.length > 0 ? { type: 'area', loops: shown, evenOdd: true } : { type: 'point', at: room.anchor }
  }
  if (kind === 'openings' || kind === 'fixtures' || kind === 'placements') {
    const item = plan.stack.find((s) => s.kind === kind && s.entity.id === id)
    return item ? { type: 'area', loops: [item.outline], evenOdd: false } : null
  }
  return null
}

/** 유령의 모양. 문·창은 같은 목록에 있는 벽의 옛 자리를, 없으면 지금 벽을 쓴다. */
function ghostForm(ghost: EmphasisGhost, levelId: string, wallOf: (id: string) => Wall | undefined): EmphasisForm | null {
  switch (ghost.kind) {
    case 'walls': {
      const outline = ghost.entity.levelId === levelId ? wallOutline(ghost.entity) : []
      return outline.length > 0 ? { type: 'area', loops: [outline], evenOdd: false } : null
    }
    case 'dividers':
      return ghost.entity.levelId === levelId ? { type: 'line', start: ghost.entity.start, end: ghost.entity.end } : null
    case 'rooms':
      return ghost.entity.levelId === levelId ? { type: 'point', at: ghost.entity.anchor } : null
    case 'fixtures':
    case 'placements':
      return ghost.entity.levelId === levelId ? { type: 'area', loops: [bodyOutline(ghost.entity)], evenOdd: false } : null
    case 'openings': {
      const wall = wallOf(ghost.entity.position.wallId)
      const outline = wall?.levelId === levelId ? openingOutline(wall, ghost.entity) : []
      return outline.length > 0 ? { type: 'area', loops: [outline], evenOdd: false } : null
    }
    default:
      return null
  }
}

/**
 * 강조와 유령을 이 층에 그릴 모양으로 바꾼다. 이 층에 없거나 2D에 그리지 않는 종류(층, 사진, 가구 사본)는 뺀다.
 * 지금 장면에 없는 요소를 가리키는 강조도 뺀다. 같은 요소의 유령이 있으면 그것으로 보인다.
 */
export function emphasisMarks(
  plan: Plan, scene: Scene, levelId: string,
  emphasis: readonly Emphasis[] = [], ghosts: readonly EmphasisGhost[] = [],
): EmphasisMarks {
  const shapes: EmphasisShape[] = []
  const links: EmphasisLink[] = []
  for (const { kind, id, tone } of emphasis) {
    const form = presentForm(plan, kind, id)
    if (!form) continue
    const name = kind === 'levels' ? null : elementName(scene, { kind, id } as Parameters<typeof elementName>[1])
    shapes.push({ kind, id, tone, ghost: false, form, title: `${emphasisTones[tone].label}: ${name ?? kindNames[kind] ?? '요소'}` })
  }
  const oldWalls = new Map<string, Wall>()
  for (const ghost of ghosts) if (ghost.kind === 'walls') oldWalls.set(ghost.entity.id, ghost.entity)
  const wallOf = (id: string) => oldWalls.get(id) ?? findEntity(scene, 'walls', id)
  for (const ghost of ghosts) {
    const form = ghostForm(ghost, levelId, wallOf)
    if (!form) continue
    const { kind, entity: { id }, tone } = ghost
    shapes.push({ kind, id, tone, ghost: true, form, title: `${emphasisTones[tone].label}: ${ghostName(ghost)}${tone === 'moved' ? '의 옛 자리' : ''}` })
    if (tone !== 'moved') continue
    const now = presentForm(plan, kind, id)
    if (!now) continue
    const [from, to] = [center(form), center(now)]
    if (Math.hypot(to.x - from.x, to.y - from.y) >= 1) links.push({ kind, id, from, to })
  }
  return { shapes, links }
}

/** 유령의 점. 전체 보기에 지워진 요소도 들어오게 한다. */
export const ghostPoints = ({ shapes }: EmphasisMarks): Point[] =>
  shapes.filter((s) => s.ghost).flatMap(({ form }) =>
    form.type === 'area' ? form.loops.flat() : form.type === 'line' ? [form.start, form.end] : [form.at])
