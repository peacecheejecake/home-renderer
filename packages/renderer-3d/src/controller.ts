import { faceContains, interiorPoint, type Point, type Viewpoint } from '@home-renderer/scene-core'
import { EchoFilter, sameViewpoint } from './echo.ts'
import type { LevelModel } from './model.ts'
import {
  advance, fieldOfView, fitBounds, normalizeHeading, orbitBy, panBy, pivotDistance, slide, tiltWithin,
  type Lens, type ViewMode,
} from './view-math.ts'
import { pushOut, walk } from './walker.ts'

/** 1인칭의 기본 눈높이(mm) */
export const DEFAULT_EYE_HEIGHT = 1500
/** 걷는 속도(mm/s). Shift를 누르면 두 배 */
const WALK_SPEED = 1500
/** 키로 돌 때의 속도(도/s) */
const TURN_SPEED = 80
/** 화면을 1px 끌 때 도는 각도 */
const DRAG_TURN = 0.3
const MIN_DISTANCE = 500
const MAX_DISTANCE = 200_000

const EMPTY_BOUNDS = { min: { x: -3000, y: -3000 }, max: { x: 3000, y: 3000 }, height: 2300 }

type Pose = { view: Viewpoint; distance: number }

/**
 * 카메라의 현재 시점과 조작. 화면 요소나 Three.js를 몰라 그대로 시험할 수 있다.
 * 조작은 시점만 바꾸고 다음 프레임을 요청한다. 프레임마다 tick을 부르고 카메라를 맞춘 뒤 takeReport로 알린다.
 */
export class CameraController {
  view: Viewpoint
  mode: ViewMode
  /** 궤도 시점에서 회전 중심까지의 거리(mm) */
  distance = 10_000
  /** 눌려 있는 키의 물리적 위치(KeyboardEvent.code). 한글 입력 상태에서도 같다. */
  readonly keys = new Set<string>()
  /** 조이스틱. x는 오른쪽, y는 앞쪽이며 크기는 1 이하 */
  stick: Point = { x: 0, y: 0 }
  requestFrame: () => void = () => {}

  private model: LevelModel
  private lens: Lens = { width: 1, height: 1, fov: 45 }
  private started = false
  private received: Viewpoint | null = null
  private unreported = false
  /** 알리지 않은 시점이 스스로 옮긴 것(모드·층 전환, 화면 크기에 맞춤)뿐이다. 사용자가 움직이면 false가 된다. */
  private automatic = false
  /** 마지막 takeReport의 시점을 사용자가 움직였는지 */
  reportedByUser = false
  /** 아직 아무도 움직이지 않은 기본 시점. 화면 크기가 바뀌면 다시 맞춘다. */
  private untouched = false
  private kept: { [M in ViewMode]?: Pose } = {}
  private readonly echo = new EchoFilter()

  constructor(levelId: string, mode: ViewMode, model: LevelModel) {
    this.mode = mode
    this.model = model
    this.view = { levelId, position: { x: 0, y: 0 }, eyeHeight: DEFAULT_EYE_HEIGHT, heading: 0, pitch: 0 }
  }

  get fov() { return this.lens.fov }

  resize(width: number, height: number) {
    this.lens = { width, height, fov: fieldOfView(this.mode, width, height) }
    if (this.started && this.untouched && this.mode === 'orbit') this.adjust(() => this.reset())
    this.requestFrame()
  }

  setModel(model: LevelModel) {
    if (model === this.model) return
    const wasEmpty = !this.model.bounds
    this.model = model
    // 빈 장면에 내용이 처음 들어온 경우에만 새로 맞춘다.
    if (this.started && this.untouched && wasEmpty && model.bounds) this.adjust(() => this.reset())
    this.requestFrame()
  }

  /** 속성으로 받은 값을 반영한다. 시점은 값이 바뀌었고 내가 알린 것이 아닐 때만 따른다. */
  sync(levelId: string, mode: ViewMode, viewpoint: Viewpoint | null, now: number) {
    const changed = !sameViewpoint(viewpoint, this.received)
    this.received = viewpoint
    const echoed = changed && viewpoint !== null && this.echo.isEcho(viewpoint, now)
    const first = !this.started || levelId !== this.view.levelId
    // 층이 바뀔 때는 시점이 먼저 와 있었을 수 있으므로, 이미 받은 값이라도 새 층의 것이면 따른다.
    const given = (first || (changed && !echoed)) && viewpoint?.levelId === levelId ? viewpoint : null
    const switched = mode !== this.mode
    this.started = true

    if (first) this.kept = {}
    else if (switched) this.kept[this.mode] = { view: this.view, distance: this.distance }
    if (first || switched) {
      const left = this.mode
      this.mode = mode
      this.stick = { x: 0, y: 0 }
      this.lens.fov = fieldOfView(mode, this.lens.width, this.lens.height)
      if (!given) {
        this.view = { ...this.view, levelId }
        const kept = this.kept[mode]
        this.adjust(() => {
          if (kept) this.setPose(kept)
          else if (mode === 'first-person' && !first && left === 'orbit') this.setPose(this.entrance(this.pivot(), this.view.heading))
          else this.reset()
        })
      }
      this.requestFrame()
    }
    if (given) {
      this.view = given
      this.distance = pivotDistance(given, this.distance)
      this.untouched = false
      // 받은 시점은 이미 밖에서 아는 값이다.
      this.unreported = false
      this.requestFrame()
    }
  }

  /** 처음 시점으로 돌아간다. 궤도에서는 층 전체가 보이고, 1인칭에서는 층 가운데의 방에 선다. */
  reset() {
    const bounds = this.model.bounds ?? EMPTY_BOUNDS
    this.setPose(this.mode === 'orbit'
      ? fitBounds(this.view.levelId, bounds, this.lens)
      : this.entrance({ x: (bounds.min.x + bounds.max.x) / 2, y: (bounds.min.y + bounds.max.y) / 2 }, 0))
    this.untouched = true
  }

  private setPose({ view, distance }: Pose) {
    this.distance = distance
    this.change(view)
  }

  /** 사용자가 아니라 스스로 시점을 옮긴다. 이미 알리지 않은 사용자의 움직임이 있으면 그대로 사용자 것으로 둔다. */
  private adjust(move: () => void) {
    const userPending = this.unreported && !this.automatic
    move()
    this.automatic = !userPending
  }

  private change(view: Viewpoint) {
    this.view = { ...view, position: { x: view.position.x + 0, y: view.position.y + 0 } }
    this.unreported = true
    this.automatic = false
    this.untouched = false
    this.requestFrame()
  }

  private pivot = (): Point => advance(this.view, this.distance).position

  /** p에 가까운 방 안에 선 시점. p가 어느 방에도 없으면 가장 가까운 방의 안쪽으로 간다. */
  private entrance(p: Point, heading: number): Pose {
    const { faces, blockers } = this.model
    let position = p
    if (!faces.some((f) => faceContains(f, p))) {
      const inside = faces.map(interiorPoint).filter((q) => q !== null)
      const gap = (q: Point) => Math.hypot(q.x - p.x, q.y - p.y)
      position = inside.reduce<Point | null>((a, b) => (a && gap(a) <= gap(b) ? a : b), null) ?? p
    }
    return {
      view: {
        levelId: this.view.levelId, position: pushOut(blockers, position),
        eyeHeight: DEFAULT_EYE_HEIGHT, heading, pitch: 0,
      },
      distance: this.distance,
    }
  }

  /** 화면을 끌었다. 장면을 잡아 돌리는 방향이다. */
  drag(dx: number, dy: number) {
    if (this.mode === 'orbit') this.change(orbitBy(this.view, this.distance, dx * DRAG_TURN, -dy * DRAG_TURN))
    else this.look(-dx * DRAG_TURN, dy * DRAG_TURN)
  }

  pan(dx: number, dy: number) {
    if (this.mode === 'orbit') this.change(panBy(this.view, this.distance, this.lens, dx, dy))
    else this.drag(dx, dy)
  }

  /** 회전 중심까지의 거리를 factor배로 한다. 1보다 작으면 다가간다. */
  zoom(factor: number) {
    const distance = Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, this.distance * factor))
    const view = advance(this.view, this.distance - distance)
    this.distance = distance
    this.change(view)
  }

  private look(turn: number, tilt: number) {
    this.change({
      ...this.view,
      heading: normalizeHeading(this.view.heading + turn),
      pitch: tiltWithin(this.view.pitch, tilt, -85, 85),
    })
  }

  /** 보는 방향을 기준으로 걷는다(mm). 막혀서 제자리면 시점이 바뀐 것이 아니다. */
  walk(right: number, forward: number) {
    const { position, heading } = this.view
    const next = walk(this.model.blockers, position, slide(heading, right, forward))
    if (next.x !== position.x || next.y !== position.y) this.change({ ...this.view, position: next })
  }

  /** 누르고 있는 키와 조이스틱만큼 움직인다. 계속 움직여야 하면 true */
  tick(seconds: number): boolean {
    const held = (...codes: string[]) => (codes.some((c) => this.keys.has(c)) ? 1 : 0)
    const shift = held('ShiftLeft', 'ShiftRight')
    const strafe = held('KeyD') - held('KeyA')
    const ahead = held('KeyW') - held('KeyS')
    const arrowX = held('ArrowRight') - held('ArrowLeft')
    const arrowY = held('ArrowUp') - held('ArrowDown')
    const turn = TURN_SPEED * seconds

    if (this.mode === 'first-person') {
      const spin = arrowX + held('KeyE') - held('KeyQ')
      const x = strafe + this.stick.x
      const y = ahead + arrowY + this.stick.y
      if (spin) this.look(spin * turn, 0)
      const size = Math.hypot(x, y)
      if (size > 0) {
        const step = (WALK_SPEED * (1 + shift) * seconds) / Math.max(1, size)
        this.walk(x * step, y * step)
      }
      return spin !== 0 || size > 0
    }

    const closer = held('Equal', 'NumpadAdd') - held('Minus', 'NumpadSubtract')
    const [panX, panY] = shift ? [arrowX + strafe, arrowY + ahead] : [strafe, ahead]
    const pixels = this.lens.height * 0.6 * seconds
    if (!shift && (arrowX || arrowY)) {
      this.change(orbitBy(this.view, this.distance, -arrowX * turn, -arrowY * turn))
    }
    if (panX || panY) this.pan(-panX * pixels, panY * pixels)
    if (closer) this.zoom(Math.exp(-closer * 1.2 * seconds))
    return Boolean(arrowX || arrowY || panX || panY || closer)
  }

  /** 조작으로 바뀐 시점을 한 번만 돌려준다. 밖에서 받은 시점은 돌려주지 않는다. */
  takeReport(now: number): Viewpoint | null {
    if (!this.unreported) return null
    this.unreported = false
    this.reportedByUser = !this.automatic
    this.automatic = false
    this.echo.send(this.view, now)
    return this.view
  }
}
