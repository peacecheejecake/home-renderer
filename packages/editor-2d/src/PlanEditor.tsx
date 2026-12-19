import {
  DEFAULT_SNAP, applyChanges, bodyOutline, containsPoint, createId, distance, distanceToSegment, dragAxis, findEntity, openingSpan,
  stackedOn, underlayToPlan, wallLengths, type AxisLock, type BodyFace, type Change, type ElementRef, type EmphasisGhost, type Point, type Scene,
  type Selection, type Size, type SnapSettings,
} from '@home-renderer/scene-core'
import {
  useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref,
} from 'react'
import { fixtureCatalog, openingCatalog, withParticle, type FixtureKind, type OpeningKind } from './edit/catalog.ts'
import { clearanceOf, clearanceText, conflictText, faceNames, levelConflicts } from './edit/clearance.ts'
import { ClearanceLayer, GhostLayer, type BodyGhost } from './edit/Clearance.tsx'
import {
  attachBodyEdit, dragEdit, drawEdit, duplicateEdit, flipDoorEdit, formatLength, gapEdit, lengthsText, openingsOn, placeFixtureEdit,
  placeItemEdit, placeItemName, placeOpeningEdit, removeEdit, scaleEdit, stackDownEdit, stackUpEdit, turnBodyEdit, underlayPixel,
  type BodyKind, type DrawEdit, type Edit, type EditContext, type LengthBasis, type PlaceItem, type Target,
} from './edit/edits.ts'
import { HANDLE_REACH, handleAt, handlesOf } from './edit/handles.ts'
import { Overlay } from './edit/Overlay.tsx'
import { Panel, panelSize, parseLength, type LengthField, type PanelAction, type PanelSize } from './edit/Panel.tsx'
import { onlyBodiesChange } from './labels.ts'
import { elementName, planObjects } from './plan.ts'
import { PlanView, usePlanViewport, type PlanPointerEvent, type PlanTool, type PlanViewProps } from './PlanView.tsx'
import type { PlanViewport } from './camera.ts'
import { IconButton, type ViewportHandle } from './Viewport.tsx'

/** 지금 쓰는 도구. 앱의 도구 모음이 고른다. */
export type EditorTool =
  /** 선택하고, 끌어 옮기고, 손잡이로 고친다. */
  | { type: 'select' }
  /** thickness는 새 벽의 두께(mm). 기본값은 100이다. */
  | { type: 'wall'; thickness?: number }
  | { type: 'divider' }
  | { type: 'opening'; kind: OpeningKind }
  | { type: 'fixture'; kind: FixtureKind }
  /**
   * 가구나 빈 공간을 놓는다. 가구는 장면에 넣을 확정 사본으로 받는다(가구 목록에서 고른 변형).
   * elevation은 바닥에서의 높이(mm)이며 기본은 0이다. 벽걸이 가구의 높이는 고르는 쪽이 정한다.
   */
  | { type: 'place'; item: PlaceItem; elevation?: number | undefined }
  /** 배경의 두 점과 실제 길이로 축척을 맞춘다. */
  | { type: 'scale' }
  /** 배경 이미지를 끌어 옮긴다. */
  | { type: 'underlay' }

export type { BodyGhost, BodyKind, PlaceItem }

/** 끌고 있는 설비나 가구의 지금 자리. 위에 얹혀 함께 움직이는 것도 들어 있다. */
export interface MovingBody {
  kind: BodyKind
  id: string
  position: { x: number; y: number; elevation: number }
  rotation: number
  size: Size
}

export interface EditorSnapSettings extends SnapSettings {
  /** 맞춤 거리(화면의 px). 손가락은 이보다 넓게 잡는다. */
  distance: number
}

export interface EditInfo {
  /** 실행 취소 목록 등에 보여줄 이름. 예: '벽 그리기' */
  label: string
}

export interface PlanEditorHandle extends ViewportHandle {
  /** 그리던 벽이나 경계선을 끝낸다. 이미 그린 구간은 남는다. */
  finish(): void
  /** 선택한 요소를 지운다. 벽이면 딸린 문·창도 함께 지운다. */
  removeSelection(): void
}

export interface PlanEditorProps extends Omit<PlanViewProps, 'tool' | 'hint' | 'insetTop' | 'settle' | 'ref' | 'holdRoomLabels' | 'ghosts'> {
  tool: EditorTool
  /**
   * 끝난 동작 하나의 변경. 한 번에 적용하고 한 번에 취소한다. 벽은 한 구간이 한 동작이다.
   * 끄거나 그리는 도중에는 부르지 않는다.
   */
  onChange(changes: Change[], info: EditInfo): void
  /** 빠진 값은 기본값을 쓴다. Alt 키를 누르는 동안에는 모두 꺼진다. */
  snap?: Partial<EditorSnapSettings> | undefined
  /** 할 일이 없는 도구에서 Esc를 눌렀을 때. 보통 선택 도구로 바꾼다. */
  onExitTool?: (() => void) | undefined
  /**
   * 고른 요소의 이름, 크기, 삭제 버튼을 앱이 펼쳐 보여주고 있는지. 휴대폰에서는 그만큼 평면도가 낮아지므로,
   * 선택 도구의 안내를 벽의 길이와 오류만 남기고 감춘다. 화면 낭독기는 그대로 읽는다.
   */
  detailsShown?: boolean | undefined
  /** 보기만 한다. 고르고 화면을 옮길 수 있지만 장면을 바꾸는 조작과 손잡이가 없다. 도구는 선택으로 본다. */
  readOnly?: boolean | undefined
  /**
   * 설비나 가구를 끄는(방향키로 옮기는 것 포함) 동안 그 자리가 바뀔 때마다 알린다. 끝나거나 취소하면 빈 목록이다.
   * 장면은 바뀌지 않으며, 놓을 때의 변경은 onChange로 따로 온다. 다른 사람에게 실시간으로 보여줄 때 쓴다.
   */
  onMoving?: ((bodies: MovingBody[]) => void) | undefined
  /**
   * 밖에서 받은 임시 위치. 장면은 바뀌지 않는다. BodyGhost는 다른 사람이 끄는 중인 자리를 그 사람의 색 점선으로,
   * EmphasisGhost는 비교에서 지워진 요소와 옮기기 전 자리를 PlanView의 ghosts처럼 그린다. 둘 다 고를 수 없다.
   */
  ghosts?: readonly (BodyGhost | EmphasisGhost)[] | undefined
  ref?: Ref<PlanEditorHandle> | undefined
}

const SNAP_DISTANCE = 10
/** 손가락은 정확히 누르기 어려워 맞춤 거리를 넓힌다. */
const TOUCH_REACH = 1.6
const DEFAULT_THICKNESS = 100
/** 방향키로 한 걸음 옮긴 자리에 벽을 놓을 수 없을 때 더 가 보는 거리(mm) */
const NUDGE_MORE = 6
const DRAG_THRESHOLD = { mouse: 4, touch: 8 }
/**
 * 안내가 덮는 높이. 전체 보기에서 비워 둔다. 안내의 높이가 바뀔 때마다 화면이 움직이지 않도록 고정한다.
 * 휴대폰에서는 맨 위 요소의 바깥으로 벌려 놓은 손잡이가 들어갈 자리도 둔다. 낮은 화면에는 그럴 여유가 없다.
 */
const PANEL_HEIGHT: Record<PanelSize, number> = { wide: 64, small: 80, short: 44 }
/** 손잡이의 가운데에서 가장자리까지(px) */
const HANDLE_SIZE = 12

interface Pointer {
  point: Point
  screen: Point
  touch: boolean
  scale: number
}

/** 그리던 선의 점. 첫 점에는 ids가 없다. */
interface ChainNode {
  point: Point
  /** 이 구간으로 만든 선들. 실행 취소 등으로 모두 없어지면 앞의 점으로 돌아간다. */
  ids: string[]
  /** 이 점에 닿은 선과 그 끝. 그 선이 옮겨지면 점도 따라간다. */
  line: { id: string; end: 'start' | 'end' } | null
  /** 변경을 알리던 때의 장면. 앱이 아직 적용하지 않은 것과 없어진 것을 구분한다. */
  base: Scene | null
}

type Drag = Pointer & {
  from: Point
  fromScreen: Point
  moved: boolean
  /** 축척을 맞추는 점이면 몇 번째인지 */
  target: Target | { type: 'mark'; index: number }
}

interface State {
  key: string
  /** 누르지 않은 커서, 또는 놓을 자리를 맞추는 손가락 */
  cursor: Pointer | null
  drag: Drag | null
  /** 방향키로 옮긴 거리. 키를 놓을 때 한 번에 적용한다. */
  nudge: { target: Target; delta: Point } | null
  chain: ChainNode[]
  /** 축척을 맞추려고 찍은 점. 배경의 픽셀 좌표라 배경이 움직여도 같은 곳을 가리킨다. */
  marks: Point[]
  text: string
  message: { text: string; error: boolean } | null
  alt: boolean
  /** 끄는 동안 Shift를 누르고 있는지. 많이 움직인 쪽으로 방향을 고정한다. */
  shift: boolean
  /** 간격 숫자를 눌러 입력하고 있는 면 */
  gap: { id: string; face: BodyFace } | null
  /** 놓을 문·창이나 설비의 id */
  draftId: string
}

const initialState = (key: string): State => ({
  key, cursor: null, drag: null, nudge: null, chain: [], marks: [], text: '', message: null, alt: false, shift: false, gap: null,
  draftId: createId(),
})

const isTouch = (type: PlanPointerEvent['pointerType']) => type === 'touch' || type === 'pen'

/** 장면에서 없어진 구간을 걷어낸 사슬. 남은 점은 그 선의 지금 끝으로 맞춘다. */
function liveChain(chain: ChainNode[], scene: Scene): ChainNode[] {
  const line = (id: string) => findEntity(scene, 'walls', id) ?? findEntity(scene, 'dividers', id)
  let length = chain.length
  while (length > 1) {
    const { ids, base } = chain[length - 1]!
    if (ids.length === 0 || base === scene || ids.some(line)) break
    length -= 1
  }
  return chain.slice(0, length).map((node) => {
    const point = node.line === null || node.base === scene ? undefined : line(node.line.id)?.[node.line.end]
    return point ? { ...node, point } : node
  })
}

const steps: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
}

/** 요소 전체를 옮기는 대상. 방과 층은 이 편집기에서 끌지 않는다. */
function bodyTarget(ref: ElementRef | null): Target | null {
  if (!ref) return null
  const { kind, id } = ref
  if (kind === 'walls' || kind === 'dividers') return { type: 'line', kind, id }
  if (kind === 'openings') return { type: 'opening', id }
  if (kind === 'placements') return { type: 'placement', id }
  return kind === 'fixtures' ? { type: 'fixture', id } : null
}

/** 설비나 가구를 통째로 옮기는 대상. 방향 고정은 이것에만 쓴다. */
const movesBody = (target: Target | { type: 'mark' }) => target.type === 'fixture' || target.type === 'placement'
const placementOf = (target: Target | { type: 'mark' } | undefined) =>
  target && (target.type === 'placement' || target.type === 'placement-side' || target.type === 'placement-rotate') ? target.id : null

/** 0도 받는 간격 입력 */
const parseGap = (text: string) => (/^\s*0+(\.0*)?\s*(mm)?\s*$/i.test(text) ? 0 : parseLength(text))

const lockNames: Record<'none' | 'x' | 'y', string> = { none: '방향 고정: 없음', x: '방향 고정: 가로로만', y: '방향 고정: 세로로만' }
const lockIcons: Record<'none' | 'x' | 'y', string> = {
  none: 'M9 2v14M2 9h14M9 2l-2 2M9 2l2 2M9 16l-2-2M9 16l2-2M2 9l2-2M2 9l2 2M16 9l-2-2M16 9l-2 2',
  x: 'M2 9h14M2 9l3-3M2 9l3 3M16 9l-3-3M16 9l-3 3',
  y: 'M9 2v14M9 2L6 5M9 2l3 3M9 16l-3-3M9 16l3-3',
}

const sameRef = (a: ElementRef | null, b: ElementRef | null) => a?.kind === b?.kind && a?.id === b?.id

/**
 * 편집 도구를 얹은 평면도. PlanView를 감싸고 도구의 그림, 손잡이, 숫자 입력, 안내를 더한다.
 * 장면과 선택, 도구는 앱이 가진다. 하던 조작은 이 컴포넌트만 알고, 끝난 동작만 onChange로 알린다.
 */
export function PlanEditor({
  scene, levelId, selection, onSelect, tool: given, onChange, snap, onExitTool, detailsShown = false, readOnly = false, onMoving, ghosts,
  children, ref, ...viewProps
}: PlanEditorProps) {
  const tool: EditorTool = readOnly ? { type: 'select' } : given
  const [bodyGhosts, emphasisGhosts] = useMemo(() => {
    const all = ghosts ?? []
    const emphasis = all.filter((g): g is EmphasisGhost => 'entity' in g)
    return [all.filter((g): g is BodyGhost => !('entity' in g)), emphasis.length > 0 ? emphasis : undefined] as const
  }, [ghosts])
  const what = 'kind' in tool ? tool.kind : tool.type === 'place' ? (tool.item.type === 'furniture' ? tool.item.version.id : 'void') : ''
  const key = [levelId, tool.type, what, readOnly ? 'read' : ''].join('/')
  const [stored, setStored] = useState(() => initialState(key))
  // 평면도 하나를 옮기는 동안 기준은 대개 같으므로 도구를 바꿔도 남긴다.
  const [basis, setBasis] = useState<LengthBasis>('center')
  // 터치로도 쓸 수 있도록 버튼으로 정하는 방향 고정. 끄는 동안 Shift를 누르면 이것이 없을 때 많이 움직인 쪽으로 고정한다.
  const [lockMode, setLockMode] = useState<AxisLock>(null)
  // 위에 얹힌 가구를 함께 옮길지. 따로 옮기려면 끈다.
  const [carry, setCarry] = useState(true)
  // 도구나 층이 바뀌면 하던 조작은 버린다. 남겨 두면 원래 도구로 돌아왔을 때 되살아난다.
  let state = stored
  if (state.key !== key) {
    state = initialState(key)
    setStored(state)
  }
  // 한 번 그리기 전에 입력이 여러 번 들어올 수 있으므로 최신 값은 ref로 이어서 계산한다.
  const live = useRef(state)
  /** 누르고 있는 포인터가 하는 일. 취소한 뒤에도 놓을 때까지는 다른 일로 바뀌지 않는다. */
  const captured = useRef<'drag' | 'place' | 'none' | null>(null)
  const view = useRef<ViewportHandle>(null)
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (live.current.key !== key) live.current = state
  })
  const [size, setSize] = useState<PanelSize>('wide')
  useLayoutEffect(() => {
    const measure = () => {
      const { clientWidth, clientHeight } = root.current!
      // 3D만 보는 동안에는 숨겨져 있어 크기가 0이다.
      if (clientWidth > 0 && clientHeight > 0) setSize(panelSize(clientHeight))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root.current!)
    return () => observer.disconnect()
  }, [])
  const update = (patch: Partial<State>) => {
    live.current = { ...live.current, ...patch }
    setStored(live.current)
  }

  const settings: EditorSnapSettings = { ...DEFAULT_SNAP, distance: SNAP_DISTANCE, ...snap }
  const editing = !readOnly && (tool.type === 'select' || tool.type === 'opening' || tool.type === 'fixture' || tool.type === 'place')
  const drawing = tool.type === 'wall' ? 'walls' : tool.type === 'divider' ? 'dividers' : null
  const underlay = findEntity(scene, 'levels', levelId)?.underlay
  const thickness = (tool.type === 'wall' && tool.thickness) || DEFAULT_THICKNESS

  const contextFor = (pointer: Pick<Pointer, 'touch' | 'scale'>, alt: boolean, lock: AxisLock = null): EditContext => ({
    scene, levelId, snap: { ...settings, enabled: settings.enabled && !alt },
    reach: (settings.distance * (pointer.touch ? TOUCH_REACH : 1)) / pointer.scale, lock, carry,
  })
  /** 끄는 동안의 방향 고정 */
  const lockOf = (s: State): AxisLock => {
    if (!s.drag || !movesBody(s.drag.target)) return null
    return lockMode ?? (s.shift && s.drag.moved ? dragAxis(s.drag.from, s.drag.point) : null)
  }
  /** 놓기 도구에서 누른 자리에 이미 있는 같은 종류의 요소. 새로 놓는 대신 그것을 고른다. */
  const occupant = (p: Point): ElementRef | null => {
    if (tool.type === 'fixture') {
      const found = Object.values(scene.fixtures).findLast((f) => f.levelId === levelId && containsPoint(bodyOutline(f), p))
      return found ? { kind: 'fixtures', id: found.id } : null
    }
    const found = Object.values(scene.openings).find((o) => {
      const wall = findEntity(scene, 'walls', o.position.wallId)
      return wall?.levelId === levelId && distanceToSegment(p, openingSpan(wall, o)) <= wall.thickness / 2
    })
    return found ? { kind: 'openings', id: found.id } : null
  }
  const drawAt = (s: State, pointer: Pointer, length: number | null, context = contextFor(pointer, s.alt)): DrawEdit => {
    const chain = liveChain(s.chain, scene)
    const [last, before] = [chain.at(-1), chain.at(-2)]
    const d = last && before ? distance(before.point, last.point) : 0
    return drawEdit(context, {
      kind: drawing!, thickness, raw: pointer.point, length, basis, path: chain.map((n) => n.point),
      anchor: last?.point ?? null, start: chain.length > 2 ? chain[0]!.point : null,
      previous: d > 0 ? { x: (last!.point.x - before!.point.x) / d, y: (last!.point.y - before!.point.y) / d } : null,
    })
  }
  /** 방금 찍은 점 위에 있는지. 여기를 다시 누르면(두 번 누르기) 그리기를 끝낸다. */
  const onLastPoint = (s: State, { point, scale, touch }: Pointer) => {
    const last = liveChain(s.chain, scene).at(-1)
    return last !== undefined && distance(last.point, point) * scale <= (touch ? 10 : 4)
  }
  const keyContext = { touch: false, scale: view.current?.getView()?.scale ?? 1 }
  /** 지금 입력을 그대로 끝냈을 때의 변경 */
  const currentEdit = (s: State): Edit | DrawEdit | null => {
    if (s.nudge) return dragEdit(contextFor(keyContext, true), s.nudge.target, { x: 0, y: 0 }, s.nudge.delta)
    if (s.drag) {
      const { target, from, point, moved } = s.drag
      return moved && target.type !== 'mark' ? dragEdit(contextFor(s.drag, s.alt, lockOf(s)), target, from, point) : null
    }
    if (!s.cursor) return null
    if (drawing) {
      const length = parseLength(s.text)
      return length === null && onLastPoint(s, s.cursor) ? null : drawAt(s, s.cursor, length)
    }
    if (tool.type !== 'opening' && tool.type !== 'fixture' && tool.type !== 'place') return null
    const onHandle = !s.cursor.touch && handleAt(handles(s), s.cursor.screen, HANDLE_REACH.mouse, true)
    // 가구는 다른 가구 위(식탁 위의 화분 등)에도 놓을 수 있어 누른 자리의 것을 고르지 않는다.
    if (onHandle || (tool.type !== 'place' && occupant(s.cursor.point))) return null
    const context = contextFor(s.cursor, s.alt)
    if (tool.type === 'place') return placeItemEdit(context, tool.item, s.cursor.point, s.draftId, tool.elevation)
    return tool.type === 'opening'
      ? placeOpeningEdit(context, tool.kind, s.cursor.point, s.draftId)
      : placeFixtureEdit(context, tool.kind, s.cursor.point, s.draftId)
  }
  const markPoints = (s: State): Point[] => {
    if (!underlay) return []
    return s.marks.map((pixel) => underlayToPlan(underlay, pixel))
  }
  function handles(s: State) {
    const current = view.current?.getView()
    return editing && current && !s.drag && !s.nudge ? handlesOf(scene, levelId, selection, current) : []
  }

  const { cursor, drag, nudge, alt, shift, text, draftId, chain: storedChain } = state
  const stack = useMemo(() => planObjects(scene, levelId).stack, [scene, levelId])
  const edit = useMemo(() => currentEdit(state), [
    cursor, drag, nudge, alt, shift, text, draftId, storedChain, scene, levelId, key, thickness, basis, selection, JSON.stringify(settings),
    lockMode, carry, tool.type === 'place' ? tool.item : null, tool.type === 'place' ? tool.elevation : null,
  ])
  // 결과가 같으면 변경도 같은 객체라, 포인터가 조금 움직일 때마다 평면도를 다시 계산하지 않는다.
  const changes = edit?.changes
  const preview = useMemo(() => (changes && changes.length > 0 ? applyChanges(scene, changes) : scene), [changes, scene])
  // 물체만 움직이는 미리보기(끌기, 방향키, 놓을 자리)에서는 방 이름표를 다시 구하지 않는다.
  const bodiesOnly = onlyBodiesChange(changes)

  const say = (text: string, error = false) => update({ message: { text, error } })
  const commit = (result: Edit | null): boolean => {
    if (!result) return false
    if (result.problem) {
      say(result.problem, true)
      return false
    }
    update({ message: result.notice ? { text: result.notice, error: true } : null })
    if (result.changes.length > 0) {
      onChange(result.changes, { label: result.label })
      if (result.select) onSelect(result.select)
    }
    return true
  }
  const focusCanvas = () => root.current?.querySelector<SVGSVGElement>('svg[role=application]')?.focus({ preventScroll: true })

  const finish = () => update({ chain: [], text: '' })
  const extendChain = (result: DrawEdit) => {
    const chain = liveChain(live.current.chain, scene)
    if (chain.length === 0) return update({ chain: [{ point: result.point, ids: [], line: null, base: null }], text: '', message: null })
    if (!commit(result)) return
    const added = result.changes.flatMap((c) => (c.type === 'put' && c.kind === drawing && 'start' in c.entity ? [c.entity] : []))
    const touching = (end: 'start' | 'end', p: Point): ChainNode['line'] => {
      const found = added.find((l) => l[end].x === p.x && l[end].y === p.y)
      return found ? { id: found.id, end } : null
    }
    // 닫을 시작점도 첫 벽을 따라가야 한다.
    const before = chain.length === 1 ? [{ ...chain[0]!, line: touching('start', chain[0]!.point), base: scene }] : chain
    // 경계선은 벽에 닿으면 할 일을 다 한 것이다.
    const typed = drawing === 'walls' && parseLength(live.current.text) !== null
    const done = result.closes || (drawing === 'dividers' && result.lands)
    update({
      chain: done ? [] : [...before, { point: result.point, ids: added.map((l) => l.id), line: touching('end', result.point), base: scene }],
      text: '',
      // 커서가 없는 화면에서 방향 버튼으로 그리면 미리보기가 없으므로 어느 기준으로 그렸는지 남긴다.
      ...(typed && !live.current.cursor && basis !== 'center' && { message: { text: `그린 벽: ${result.summary}`, error: false } }),
      ...(result.covered && { message: { text: '이미 벽이나 경계선이 있는 자리라 새로 만들지 않았습니다.', error: false } }),
    })
  }
  /** 숫자를 누르자마자 길이 입력으로 넘어간다. */
  const typeLength = (digit: string) => {
    update({ text: digit })
    input.current?.focus()
  }
  /** 숫자로 입력한 길이만큼 그린다. direction이 없으면 커서가 있는 쪽이다. */
  const drawByLength = (direction: Point | null) => {
    const s = live.current
    const length = parseLength(s.text)
    const anchor = liveChain(s.chain, scene).at(-1)?.point
    if (!anchor) return
    if (length === null) {
      say('벽의 길이를 mm 단위의 숫자로 입력해 주세요.', true)
      return input.current?.focus()
    }
    if (direction) {
      const point = { x: anchor.x + direction.x * length, y: anchor.y + direction.y * length }
      extendChain(drawAt(s, { point, screen: point, touch: false, scale: 1 }, length, contextFor(keyContext, true)))
    } else if (s.cursor) extendChain(drawAt(s, s.cursor, length))
    else return say('화살표 버튼으로 그릴 방향을 골라 주세요.', true)
    focusCanvas()
  }

  const applyNudge = () => {
    const s = live.current
    if (!s.nudge) return
    const result = currentEdit(s)
    update({ nudge: null })
    // 방향키를 누르고 있다가 막혔으면 그 이유가 키를 놓은 뒤에도 남아야 읽을 수 있다.
    if (commit(result) && s.message?.error) update({ message: s.message })
  }
  const removeSelection = () => {
    if (!selection || readOnly) return
    const result = removeEdit(scene, selection, elementName(scene, selection) ?? '요소')
    if (!commit(result)) return
    onSelect(null)
    say(result!.caption)
  }
  const duplicate = () => {
    if (selection?.kind !== 'placements' || readOnly) return
    const result = duplicateEdit(scene, selection.id, createId())
    if (commit(result)) say(result!.caption)
  }
  /** 간격 숫자를 눌러 입력한 값만큼 그 면의 방향으로 옮긴다. */
  const applyGap = () => {
    const { gap, text } = live.current
    if (!gap) return
    const wanted = parseGap(text)
    const now = clearanceOf(scene, gap.id, carry)?.gaps.find((g) => g.face === gap.face)
    if (wanted === null) {
      say('간격을 mm 단위의 숫자로 입력해 주세요.', true)
      return input.current?.focus()
    }
    if (!now || now.distance === null) {
      update({ gap: null, text: '' })
      return say('이 면은 닿는 것이 없거나 겹쳐 있어 간격을 맞출 수 없습니다.', true)
    }
    if (!commit(gapEdit(scene, gap.id, gap.face, now.distance, wanted, carry))) return
    update({ gap: null, text: '' })
    focusCanvas()
  }

  const applyScale = () => {
    const { marks, text } = live.current
    const length = parseLength(text)
    if (marks.length < 2) return
    if (length === null) {
      say('두 점 사이의 실제 길이를 mm 단위의 숫자로 입력해 주세요.', true)
      return input.current?.focus()
    }
    if (!commit(scaleEdit(scene, levelId, marks[0]!, marks[1]!, length))) return
    update({ marks: [], text: '' })
    say('축척을 맞췄습니다. 이미 그린 벽은 바뀌지 않습니다.')
    focusCanvas()
  }
  const addMark = (pointer: Pointer) => {
    const { marks } = live.current
    const pixel = underlayPixel(scene, levelId, pointer.point)
    if (!underlay) return say('배경 이미지가 없습니다.', true)
    if (!pixel) return say('배경 이미지 위를 눌러 주세요.', true)
    if (marks.length >= 2) return say('찍은 점을 끌어 고치거나, 다시 찍기를 눌러 주세요.')
    const [first] = markPoints(live.current)
    if (first && distance(first, pointer.point) * pointer.scale < 8) return say('첫 점에서 더 떨어진 곳을 눌러 주세요.', true)
    update({ marks: [...marks, pixel], message: null })
  }
  // 두 점을 찍으면 바로 길이를 적을 수 있게 한다.
  const measured = tool.type === 'scale' && state.marks.length === 2
  useEffect(() => {
    if (measured) input.current?.focus({ preventScroll: true })
  }, [measured])

  const pointerOf = ({ point, screen, pointerType, view }: PlanPointerEvent): Pointer =>
    ({ point, screen, touch: isTouch(pointerType), scale: view.scale })
  /** 누르거나 키보드로 정한 자리에 도구를 쓴다. */
  const place = (pointer: Pointer) => {
    const s = live.current
    if (drawing) {
      if (onLastPoint(s, pointer)) return finish()
      return extendChain(drawAt(s, pointer, parseLength(s.text)))
    }
    if (tool.type === 'scale') return addMark(pointer)
    if (tool.type !== 'opening' && tool.type !== 'fixture' && tool.type !== 'place') return
    const existing = tool.type === 'place' ? null : occupant(pointer.point)
    if (existing) {
      update({ message: null })
      return onSelect(existing)
    }
    if (commit(currentEdit({ ...s, cursor: pointer }))) update({ draftId: createId() })
  }

  /**
   * 누른 자리에서 고를 것. 이미 고른 설비나 가구를 다시 누르면 그 아래에 겹친 것을 차례로 고른다.
   * 위에 얹힌 작은 가구가 먼저 골라지므로, 아래의 큰 가구는 이렇게 고른다.
   */
  const pick = (event: PlanPointerEvent): Selection => {
    const hit = event.hit()
    if (!hit || !selection || (hit.kind !== 'fixtures' && hit.kind !== 'placements')) return hit
    const under = bodiesAt(event.point)
    const index = under.findIndex((r) => sameRef(r, selection))
    if (under.length < 2 || index < 0 || !under.some((r) => sameRef(r, hit))) return hit
    return under[(index + 1) % under.length]!
  }
  /** 이 점에 겹쳐 있는 설비와 가구. 위에 보이는 것부터 */
  function bodiesAt(p: Point): ElementRef[] {
    return stack
      .filter((item) => item.kind !== 'openings' && containsPoint(item.outline, p))
      .map((item) => ({ kind: item.kind, id: item.entity.id }))
      .reverse()
  }

  /** 누른 자리에서 끌 수 있는 것 */
  const grab = (event: PlanPointerEvent): Drag['target'] | null => {
    const touch = isTouch(event.pointerType)
    const reach = touch ? HANDLE_REACH.touch : HANDLE_REACH.mouse
    if (tool.type === 'underlay') return underlay ? { type: 'underlay' } : null
    if (tool.type === 'scale') {
      const marks = markPoints(live.current).map((p, index) => ({ at: event.view.toScreen(p), index }))
      const mark = handleAt(marks, event.screen, reach)
      return mark && { type: 'mark', index: mark.index }
    }
    if (!editing) return null
    const handle = handleAt(handles(live.current), event.screen, reach, !touch)
    if (handle) return handle.target
    const hit = event.hit()
    const chosen = sameRef(hit, selection)
    // 손가락으로는 화면을 옮기려다 요소를 끄는 일이 잦으므로, 먼저 선택한 것만 끈다.
    if (!chosen && (touch || tool.type !== 'select')) return null
    // 선택한 선의 끝은 손잡이로 잡는다. 여기서 또 보면 짧은 벽은 몸통을 잡을 수 없다.
    if (!chosen && hit && (hit.kind === 'walls' || hit.kind === 'dividers')) {
      const line = findEntity(scene, hit.kind, hit.id)
      const ends = line ? (['start', 'end'] as const).map((end) => ({ at: event.view.toScreen(line[end]), end })) : []
      const corner = handleAt(ends, event.screen, reach)
      if (corner) return { type: 'corner', kind: hit.kind, id: hit.id, end: corner.end }
    }
    return bodyTarget(hit)
  }

  const planTool: PlanTool = {
    id: key,
    cursor: tool.type === 'select' ? undefined : tool.type === 'underlay' ? 'move' : 'crosshair',
    onPointerDown: (event) => {
      applyNudge()
      const pointer = pointerOf(event)
      const target = grab(event)
      if (target) {
        captured.current = 'drag'
        update({
          drag: { ...pointer, from: event.point, fromScreen: event.screen, moved: false, target },
          cursor: null, message: null, alt: event.altKey, shift: event.shiftKey, gap: null,
        })
        return true
      }
      // 손가락은 누른 채로 자리를 맞추고 떼는 순간에 놓는다. 화면은 두 손가락으로 옮긴다.
      if (!pointer.touch || tool.type === 'select' || tool.type === 'underlay') return false
      captured.current = 'place'
      update({ cursor: pointer, message: null, alt: event.altKey })
      return true
    },
    onPointerMove: (event) => {
      const pointer = pointerOf(event)
      const { drag } = live.current
      if (captured.current === 'drag') {
        if (!drag) return
        const threshold = pointer.touch ? DRAG_THRESHOLD.touch : DRAG_THRESHOLD.mouse
        const moved = drag.moved || distance(drag.fromScreen, event.screen) > threshold
        update({ drag: { ...drag, ...pointer, moved }, alt: event.altKey, shift: event.shiftKey })
        if (drag.target.type === 'mark' && moved) {
          const pixel = underlayPixel(scene, levelId, event.point)
          const { index } = drag.target
          if (pixel) update({ marks: live.current.marks.map((old, i) => (i === index ? pixel : old)) })
        }
      } else if (captured.current !== 'none' && tool.type !== 'select' && tool.type !== 'underlay') {
        update({ cursor: pointer, alt: event.altKey })
      }
    },
    onPointerUp: (event) => {
      const work = captured.current
      captured.current = null
      const { drag } = live.current
      const pointer = pointerOf(event)
      if (work === 'place') {
        update({ cursor: pointer, alt: event.altKey })
        place(pointer)
        update({ cursor: null })
      } else if (work === 'drag' && drag) {
        const ended = { ...live.current, drag: { ...drag, ...pointer }, alt: event.altKey, shift: event.shiftKey }
        update({ drag: null })
        if (drag.target.type === 'mark' || drag.target.type === 'underlay' && !drag.moved) return
        if (!drag.moved) return onSelect(pick(event))
        const result = currentEdit(ended)
        if (result) commit(result)
        else say('끌던 요소가 없어져 적용하지 않았습니다.', true)
      }
    },
    onPointerCancel: () => {
      const { drag, marks } = live.current
      captured.current = null
      // 끌던 축척 점은 처음 자리로 되돌린다.
      const restored = drag?.target.type === 'mark' && underlay
        ? marks.map((old, i) => (drag.target.type === 'mark' && i === drag.target.index ? underlayPixel(scene, levelId, drag.from) ?? old : old))
        : marks
      update({ drag: null, cursor: null, marks: restored })
    },
    onPointerLeave: () => {
      // 벽을 그리는 중에는 방향을 남겨, 길이를 숫자로 입력할 수 있게 한다.
      if (!captured.current && !(drawing && live.current.chain.length > 0)) update({ cursor: null })
    },
    onTap: (event) => {
      if (tool.type === 'select' || tool.type === 'underlay') {
        update({ message: null, gap: null })
        if (tool.type === 'select') onSelect(pick(event))
        return true
      }
      update({ alt: event.altKey })
      place(pointerOf(event))
      return true
    },
    onKeyDown: (event) => onKeyDown(event),
  }

  function onKeyDown(event: KeyboardEvent): boolean {
    const s = live.current
    // Windows에서 Alt가 브라우저 메뉴로 포커스를 옮기지 않게 한다.
    if (event.key === 'Alt') return true
    if (event.key === 'Escape') {
      if (s.drag || captured.current === 'place') {
        // 배경이 아닌 축척 점을 끌고 있었다면 처음 자리로 돌아간다.
        planTool.onPointerCancel!()
        captured.current = 'none'
      } else if (s.nudge) update({ nudge: null })
      else if (s.chain.length > 0) finish()
      else if (s.marks.length > 0) update({ marks: [], text: '' })
      else if (tool.type !== 'select' && onExitTool) onExitTool()
      else return false
      return true
    }
    if (!captured.current && editing && selection?.kind === 'placements' && event.code === 'KeyD' && (event.ctrlKey || event.metaKey)
      && !event.altKey && !event.shiftKey) {
      if (!event.repeat) duplicate()
      return true
    }
    if (captured.current || event.ctrlKey || event.metaKey || event.altKey) return false
    if (editing && selection && (event.key === 'Delete' || event.key === 'Backspace')) {
      if (!event.repeat) removeSelection()
      return true
    }
    if (editing && (selection?.kind === 'fixtures' || selection?.kind === 'placements') && event.code === 'KeyR') {
      const body = findEntity(scene, selection.kind, selection.id)
      if (body) commit(turnBodyEdit(scene, selection.kind, body.id, body.rotation + (event.shiftKey ? -90 : 90), carry))
      return true
    }
    if (drawing && s.chain.length > 0 && /^\d$/.test(event.key)) {
      typeLength(event.key)
      return true
    }
    const step = steps[event.key]
    const target: Target | null = tool.type === 'underlay' ? (underlay ? { type: 'underlay' } : null) : editing ? bodyTarget(selection) : null
    if (!step || !target) return false
    const size = event.shiftKey ? 1 : 10
    const old = s.nudge?.delta ?? { x: 0, y: 0 }
    const tryStep = (length: number) => {
      const next = { target, delta: { x: old.x + step.x * length, y: old.y + step.y * length } }
      const result = currentEdit({ ...s, nudge: next })
      return result && { next, blocked: result.problem ?? result.notice }
    }
    const first = tryStep(size)
    if (!first) return false
    let chosen = first
    // 벽이 좌표를 맞추느라 몇 mm만 안 되는 자리에 걸려 그 너머로 못 가는 일이 없게, 조금 더 가 본다.
    for (let more = 1; chosen.blocked && target.type === 'line' && more <= NUDGE_MORE; more++) {
      const longer = tryStep(size + more)
      if (longer && !longer.blocked) chosen = longer
    }
    if (chosen.blocked) say(chosen.blocked, true)
    else update({ nudge: chosen.next, message: null })
    return true
  }

  useEffect(() => {
    const onAlt = (event: globalThis.KeyboardEvent) => {
      const pressed = event.type === 'keydown'
      if (event.key === 'Alt' && live.current.alt !== pressed) update({ alt: pressed })
      // Shift는 끄는 동안에만 뜻이 있다. 방향키의 Shift(1mm)와는 상관없다.
      if (event.key === 'Shift' && live.current.drag && live.current.shift !== pressed) update({ shift: pressed })
    }
    const onBlur = () => { if (live.current.alt || live.current.shift) update({ alt: false, shift: false }) }
    window.addEventListener('keydown', onAlt)
    window.addEventListener('keyup', onAlt)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onAlt)
      window.removeEventListener('keyup', onAlt)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  useImperativeHandle(ref, () => ({
    fitAll: () => view.current?.fitAll(),
    zoomBy: (factor) => view.current?.zoomBy(factor),
    getView: () => view.current?.getView() ?? null,
    finish,
    removeSelection,
  }))

  const quiet = size !== 'wide' && detailsShown && tool.type === 'select'
  /** 시트가 열리고 닫힐 때 고른 요소의 손잡이가 안내와 시트 사이에 보이게 한다. 다 들어가지 않으면 위쪽을 먼저 보인다. */
  const settle = (next: PlanViewport): number => {
    const ys = editing ? handlesOf(scene, levelId, selection, next).map((h) => h.at.y) : []
    if (ys.length === 0) return 0
    const above = Math.min(...ys) - HANDLE_SIZE - (!quiet ? 52 : selection?.kind === 'walls' ? 36 : 0)
    const below = Math.max(...ys) + HANDLE_SIZE - next.height
    if (below > 0) return Math.max(0, Math.min(below, above))
    return above < 0 ? Math.max(above, below) : 0
  }

  // ── 안내와 입력 ──
  const chain = liveChain(state.chain, scene)
  /** 손가락으로 자리를 맞추는 동안에는 입력을 감춰 화면을 넓게 쓴다. */
  const touching = cursor?.touch === true
  const busy = drag !== null || nudge !== null || touching
  const actions: PanelAction[] = []
  const run = (label: string, make: () => Edit | null) => actions.push({ label, onPress: () => { commit(make()) } })
  if (editing && selection && selection.kind !== 'levels' && findEntity(scene, selection.kind, selection.id)) {
    const { kind, id } = selection
    if (kind === 'openings' && findEntity(scene, kind, id)!.kind === 'door') {
      run('경첩 반대로', () => flipDoorEdit(scene, id, 'hinge'))
      run('여는 쪽 반대로', () => flipDoorEdit(scene, id, 'side'))
    }
    if (kind === 'fixtures' || kind === 'placements') {
      const body = findEntity(scene, kind, id)!
      run('90° 돌리기', () => turnBodyEdit(scene, kind, id, body.rotation + 90, carry))
      run('벽에 붙이기', () => attachBodyEdit(scene, kind, id, carry))
      if (kind === 'placements') {
        // 좁은 화면에서는 자리가 모자라 자주 쓰지 않는 것을 '더 보기'에 둔다.
        actions.at(-1)!.extra = true
        actions.push({ label: '복제', onPress: duplicate, extra: true })
        if (body.position.elevation > 0) run('바닥에 내리기', () => stackDownEdit(scene, id))
        else run('아래 가구 위에 올리기', () => stackUpEdit(scene, id))
        actions.at(-1)!.extra = true
      }
      const stacked = stackedOn(scene, id).length
      if (stacked > 0) {
        actions.push({
          label: carry ? `얹힌 ${stacked}개 함께 옮기기` : `얹힌 ${stacked}개 두고 옮기기`, note: '(눌러서 바꾸기)', onPress: () => setCarry(!carry), extra: true,
        })
      }
      const under = bodiesAt(body.position)
      if (under.length > 1) {
        const index = under.findIndex((r) => sameRef(r, selection))
        actions.push({ label: '겹친 것 고르기', onPress: () => onSelect(under[(index + 1) % under.length]!), extra: true })
      }
    }
    const count = kind === 'walls' ? openingsOn(scene, id) : 0
    actions.push({ label: '삭제', note: count > 0 ? `(딸린 문·창 ${count}개 포함)` : undefined, onPress: removeSelection, danger: true })
  }
  const textField = (rest: Pick<LengthField, 'label' | 'placeholder' | 'onSubmit'> & { submit?: string }): LengthField => ({
    ...rest, text, ref: input, onChange: (text) => update({ text, message: null }),
    onEscape: () => {
      update({ text: '', message: null, gap: null })
      focusCanvas()
    },
  })
  let field: LengthField | undefined
  const marks = markPoints(state)
  const measuredNow = marks.length === 2 ? distance(marks[0]!, marks[1]!) : 0
  if (drawing && chain.length > 0) {
    field = textField({ label: '길이', placeholder: '숫자', onSubmit: () => drawByLength(null) })
    if (drawing === 'walls') field.basis = { value: basis, onChange: setBasis, onDigit: typeLength }
  } else if (measured && underlay) {
    field = textField({ label: '실제 길이', placeholder: String(Math.round(measuredNow)), submit: '적용', onSubmit: applyScale })
    actions.push({ label: '다시 찍기', onPress: () => update({ marks: [], text: '', message: null }) })
  }
  // 끌고 있는 것은 선택한 것이 아닐 수 있다.
  const moving = drag?.moved ? drag.target : nudge?.target

  // 끄거나 방향키로 옮기는 동안 그 요소가 다른 곳(다른 사람의 편집)에서 지워지면 그만두고 알린다(M3-9 기준 4).
  // 놓을 때까지 두면 지워진 요소를 끄는 것처럼 보이고, 놓아도 아무 일이 없다.
  const held = drag?.target ?? nudge?.target
  const heldGone = !!held && !targetExists(scene, held)
  useEffect(() => {
    if (!heldGone) return
    if (live.current.drag) captured.current = 'none'
    update({ drag: null, nudge: null })
    say('끌던 요소가 다른 곳에서 없어져 그만두었습니다.', true)
  }, [heldGone])

  // ── 간격과 충돌 ──
  const subjectId = placementOf(moving)
    ?? (moving ? null
      : tool.type === 'place' ? (cursor && edit && !edit.problem ? draftId : null)
      : selection?.kind === 'placements' && tool.type === 'select' ? selection.id : null)
  const clearance = useMemo(() => (subjectId ? clearanceOf(preview, subjectId, carry) : null), [preview, subjectId, carry])
  const conflicts = useMemo(() => levelConflicts(preview, levelId), [preview, levelId])
  const gapNow = state.gap && editing && selection?.kind === 'placements' && selection.id === state.gap.id && !busy && clearance?.id === state.gap.id
    ? state.gap : null
  if (gapNow) {
    const current = clearance!.gaps.find((g) => g.face === gapNow.face)?.distance
    field = textField({
      label: `${faceNames[gapNow.face]} 간격`, placeholder: current === null || current === undefined ? '' : String(current), submit: '적용', onSubmit: applyGap,
    })
  }
  const gapKey = gapNow ? `${gapNow.id}/${gapNow.face}` : ''
  useEffect(() => {
    if (gapKey) input.current?.focus({ preventScroll: true })
  }, [gapKey])

  // 끄는 동안 움직이는 설비와 가구의 자리를 알린다. 같은 자리면 다시 알리지 않는다.
  const movingBodies = useMemo((): MovingBody[] => {
    if (!moving || !changes) return []
    const seen = new Set<string>()
    return changes.flatMap((c) => {
      if (c.kind !== 'fixtures' && c.kind !== 'placements') return []
      const id = c.type === 'put' ? c.entity.id : c.id
      const body = findEntity(preview, c.kind, id)
      if (!body || seen.has(`${c.kind}:${id}`)) return []
      seen.add(`${c.kind}:${id}`)
      return [{ kind: c.kind, id, position: { ...body.position }, rotation: body.rotation, size: { ...body.size } }]
    })
  }, [moving, changes, preview])
  const told = useRef('[]')
  useEffect(() => {
    const text = JSON.stringify(movingBodies)
    if (text === told.current) return
    told.current = text
    onMoving?.(movingBodies)
  })

  const lockable = editing && (selection?.kind === 'fixtures' || selection?.kind === 'placements' || (drag !== null && movesBody(drag.target)))
  const drawEditNow = drawing && edit && 'lengths' in edit ? edit : null
  const measuredId = moving && 'kind' in moving && moving.kind === 'walls' ? moving.id
    : editing && !moving && selection?.kind === 'walls' ? selection.id : null
  const measuredWall = measuredId === null ? undefined : findEntity(preview, 'walls', measuredId)
  const bodyStatus = clearance ? [clearanceText(preview, clearance), conflictText(preview, conflicts, clearance.id)].filter(Boolean).join(' · ') : ''
  const lengths = drawEditNow ? drawEditNow.lengths
    : measuredWall ? lengthsText(measuredWall, wallLengths(preview, measuredWall, [measuredWall.id]))
    : bodyStatus || null
  const name = selection && elementName(scene, selection)
  const guide = {
    select: readOnly ? (name ? `${name} 선택됨. 보기 전용이라 고칠 수 없습니다.` : '보기 전용입니다. 요소를 눌러 선택하세요.')
      : name ? `${name} 선택됨. 끌어서 옮길 수 있습니다.` : '요소를 눌러 선택하세요.',
    wall: chain.length === 0 ? '벽의 시작점을 누르세요.' : '다음 점이나 길이를 정하세요.',
    divider: chain.length === 0 ? '경계선의 시작점을 누르세요.' : '경계선의 끝점을 누르세요.',
    opening: tool.type === 'opening' ? `${withParticle(openingCatalog[tool.kind].label, '을', '를')} 놓을 벽을 누르세요.` : '',
    fixture: tool.type === 'fixture' ? `${withParticle(fixtureCatalog[tool.kind].label, '을', '를')} 놓을 자리를 누르세요. 벽 가까이에서는 벽에 붙습니다.` : '',
    scale: !underlay ? '축척을 맞출 배경 이미지가 없습니다.'
      : marks.length === 2 ? '두 점 사이의 실제 길이를 입력하세요. 이미 그린 벽은 바뀌지 않습니다.'
      : `배경에서 길이를 아는 곳의 ${marks.length === 0 ? '한쪽' : '반대쪽'} 끝을 누르세요.`,
    underlay: underlay ? '배경을 끌어 벽에 맞추세요. 이미 그린 벽은 움직이지 않습니다.' : '옮길 배경 이미지가 없습니다.',
    place: tool.type === 'place' ? `${withParticle(placeItemName(tool.item), '을', '를')} 놓을 자리를 누르세요. 벽 가까이에서는 벽에 붙고 앞면이 방을 봅니다.` : '',
  }[tool.type]
  const problem = edit?.problem && (busy || drawing) && !(drawing && cursor && !cursor.touch && chain.length === 0) ? edit.problem : busy ? edit?.notice ?? null : null
  const hint = {
    select: readOnly ? '방향키 이동, +/- 확대·축소, 0 전체 보기, Enter 선택, Esc 선택 해제'
      : 'Enter 선택, 선택한 뒤 방향키로 옮기기(Shift 1mm), Delete 삭제, R 돌리기, Ctrl+D 가구 복제, Esc 선택 해제, 끄는 동안 Alt 맞춤 끄기·Shift 방향 고정',
    wall: '방향키로 화면을 옮겨 가운데 십자를 맞추고 Enter로 점 찍기, 숫자로 길이 입력, 기준에서 중심선과 안목 고르기, Alt 맞춤 끄기, Esc 끝내기',
    divider: '방향키로 화면을 옮겨 가운데 십자를 맞추고 Enter로 점 찍기, 숫자로 길이 입력, Alt 맞춤 끄기, Esc 끝내기',
    opening: '방향키로 화면을 옮겨 가운데 십자를 벽에 맞추고 Enter로 놓기, 놓은 뒤 방향키로 옮기기',
    fixture: '방향키로 화면을 옮겨 가운데 십자를 맞추고 Enter로 놓기, 놓은 뒤 방향키로 옮기기, R 돌리기',
    scale: '방향키로 화면을 옮겨 가운데 십자를 맞추고 Enter로 점 찍기',
    underlay: '방향키로 배경 옮기기(Shift 1mm)',
    place: '방향키로 화면을 옮겨 가운데 십자를 맞추고 Enter로 놓기, 놓은 뒤 방향키로 옮기기, R 돌리기',
  }[tool.type]
  const finger = drag?.touch && drag.moved ? drag : cursor?.touch ? cursor : null
  const movingLines = (edit?.moving ?? []).flatMap(({ kind, id }) => {
    const line = findEntity(preview, kind, id)
    return line ? [{ id, start: line.start, end: line.end, thickness: 'thickness' in line ? line.thickness : 0 }] : []
  })
  const drawFocus = edit?.focus ?? (drag?.target.type === 'mark' ? marks[drag.target.index] : undefined) ?? finger?.point ?? null

  return (
    <div ref={root} style={{ position: 'relative', width: '100%', height: '100%' }}
      onKeyUp={(event) => { if (steps[event.key]) applyNudge() }} onBlur={applyNudge}>
      <PlanView {...viewProps} ghosts={emphasisGhosts} ref={view} scene={preview} levelId={levelId} selection={selection} onSelect={onSelect} holdRoomLabels={bodiesOnly}
        tool={planTool} hint={hint} insetTop={PANEL_HEIGHT[size]} settle={size === 'wide' ? undefined : settle}
        controls={lockable && (
          // 손가락으로 끌 때는 Shift가 없으므로 버튼으로 고정한다. 누를 때마다 없음, 가로, 세로 차례로 바뀐다.
          <IconButton label={lockNames[lockMode ?? 'none']} path={lockIcons[lockMode ?? 'none']} pressed={lockMode !== null}
            onClick={() => setLockMode(lockMode === null ? 'x' : lockMode === 'x' ? 'y' : null)} />
        )}>
        <EditorOverlay scene={scene} levelId={levelId} selection={editing && !drag && !nudge ? selection : null} edit={edit} moving={movingLines}
          chain={chain.map((n) => n.point)} marks={marks} markText={measuredNow > 0 ? `지금 축척으로 ${formatLength(measuredNow)}` : ''}
          finger={finger?.screen ?? null} focus={drawFocus} drawing={drawing !== null}
          face={edit?.problem ? null : drawEditNow?.face ?? null} />
        <ClearanceLayer scene={preview} clearance={clearance} conflicts={conflicts} editing={gapNow?.face ?? null}
          onGap={editing && !busy && clearance && selection?.kind === 'placements' && clearance.id === selection.id
            ? (face) => update({ gap: { id: clearance.id, face }, text: '', message: null }) : undefined} />
        {bodyGhosts.length > 0 && <GhostLayer scene={scene} ghosts={bodyGhosts} />}
        {children}
      </PlanView>
      <Panel size={size} quiet={quiet} guide={guide} caption={edit?.problem ? '' : edit?.caption ?? ''}
        lengths={edit?.problem ? null : lengths}
        message={problem ? { text: problem, error: true } : state.message} field={busy ? undefined : field}
        onDirection={!busy && drawing && chain.length > 0 ? drawByLength : undefined} actions={busy || quiet ? [] : actions}
        finish={!busy && drawing && chain.length > 0 ? { label: '완료', onPress: finish } : undefined}
        onResize={(height) => root.current?.style.setProperty('--hr2d-hint-top', `${height + 16}px`)} />
    </div>
  )
}

/** 확대 정도에 따라 손잡이 자리가 달라지므로 PlanView 안에서 계산한다. */
function EditorOverlay({ scene, levelId, selection, ...rest }: {
  scene: Scene; levelId: string; selection: Selection
} & Omit<Parameters<typeof Overlay>[0], 'handles'>) {
  const view = usePlanViewport()
  return <Overlay {...rest} handles={handlesOf(scene, levelId, selection, view)} />
}

/** 끌던 대상이 장면에 아직 있는지. 배경과 축척 점은 요소가 아니므로 늘 있다고 본다. */
function targetExists(scene: Scene, target: Target | { type: 'mark'; index: number }): boolean {
  switch (target.type) {
    case 'line': case 'corner': return !!findEntity(scene, target.kind, target.id)
    case 'opening': case 'opening-end': return !!findEntity(scene, 'openings', target.id)
    case 'fixture': case 'fixture-side': case 'fixture-rotate': return !!findEntity(scene, 'fixtures', target.id)
    case 'placement': case 'placement-side': case 'placement-rotate': return !!findEntity(scene, 'placements', target.id)
    case 'underlay': case 'mark': return true
  }
}
