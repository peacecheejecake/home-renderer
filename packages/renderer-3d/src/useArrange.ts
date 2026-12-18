import {
  createId, findEntity, type AxisLock, type Change, type Scene, type Selection, type SnapGuide,
} from '@home-renderer/scene-core'
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  dragLock, duplicateChanges, moveBody, moveChanges, placeAt, placeChanges, placeItemName, placementName, reachOf,
  removeChanges, snapSettings, turnChanges,
  type EditInfo, type EditorSnapSettings, type MovingBody, type PlacePreview, type SceneTool,
} from './arrange.ts'
import type { Probe } from './CameraRig.tsx'
import type { ItemDrag } from './gestures.ts'
import type { Pose } from './model.ts'

/** 3D 화면에서 가구를 끌거나 놓는 동안 그릴 것 */
export interface ArrangeView {
  /** 끄는 동안 장면 대신 쓸 배치의 자리 */
  poses: ReadonlyMap<string, Pose> | null
  guides: readonly SnapGuide[]
  /** 기준선을 그릴 바닥에서의 높이(mm) */
  guideElevation: number
  /** 놓을 자리. 놓기 도구에서만 있다. */
  draft: PlacePreview | null
}

export interface ArrangeInputs {
  scene: Scene
  levelId: string
  selection: Selection
  tool: SceneTool
  readOnly: boolean
  snap: Partial<EditorSnapSettings> | undefined
  onChange: ((changes: Change[], info: EditInfo) => void) | undefined
  onSelect: ((selection: Selection) => void) | undefined
  onMoving: ((bodies: MovingBody[]) => void) | undefined
  onExitTool: (() => void) | undefined
  /** 지금 눈의 바닥에서의 높이(mm). 머리 위를 잡은 채 끌 때 면을 눈 아래로 내리는 데 쓴다. */
  eyeHeight: () => number
}

/** 화면 좌표(-1에서 1, 위가 양수) */
type Screen = { x: number; y: number }
type Keys = { shift: boolean; alt: boolean }

/** 머리 위의 면은 시선을 내려서는 닿지 않으므로, 잡은 높이를 눈보다 이만큼(mm) 아래로 제한한다. */
const BELOW_EYE = 300

const NO_KEYS: Keys = { shift: false, alt: false }

/**
 * 가구를 끌어 옮기고, 새로 놓고, 돌리고, 복제하고, 지우는 조작. 장면은 바꾸지 않고 끝난 동작 하나마다 onChange를 한 번 부른다.
 * 끄는 동안의 자리는 onMoving으로 알리고, 끝나거나 취소하면 빈 목록을 한 번 알린다.
 */
export function useArrange(inputs: ArrangeInputs, probe: RefObject<Probe | null>) {
  const live = useRef(inputs)
  useLayoutEffect(() => { live.current = inputs })
  const [view, setView] = useState<ArrangeView>({ poses: null, guides: [], guideElevation: 0, draft: null })
  const [lockMode, setLockMode] = useState<AxisLock>(null)
  const lock = useRef(lockMode)
  useLayoutEffect(() => { lock.current = lockMode })

  const editable = () => !live.current.readOnly && !!live.current.onChange
  const reported = useRef('[]')
  const report = (bodies: MovingBody[]) => {
    const text = JSON.stringify(bodies)
    if (text === reported.current) return
    reported.current = text
    live.current.onMoving?.(bodies)
  }
  const commit = (changes: Change[], label: string) => {
    if (changes.length > 0) live.current.onChange?.(changes, { label })
  }

  /** 지금 끄는 것. 장면이 바뀌거나 시점이 움직이면 같은 입력으로 다시 계산한다. */
  const active = useRef<{ refresh(): void; cancel(): void } | null>(null)
  const draft = useRef<PlacePreview | null>(null)
  const showDraft = (next: PlacePreview | null) => {
    draft.current = next
    setView((v) => ({ ...v, draft: next, guides: next?.guides ?? [], guideElevation: next?.position.elevation ?? 0 }))
  }

  /** 끄던 것을 그만두고 원래 그림으로 돌린다. */
  const settle = () => {
    active.current = null
    setView((v) => ({ ...v, poses: null, guides: [] }))
    report([])
  }

  const contextFor = (pixelsPerMm: number, touch: boolean, alt: boolean) => {
    const { scene, levelId, snap } = live.current
    const settings = snapSettings(snap)
    return { scene, levelId, snap: { ...settings, enabled: settings.enabled && !alt }, reach: reachOf(settings, touch, pixelsPerMm) }
  }

  const startMove = (id: string, at: Screen, height: number, touch: boolean): ItemDrag | null => {
    const body = findEntity(live.current.scene, 'placements', id)
    const plane = Math.max(0, Math.min(height, live.current.eyeHeight() - BELOW_EYE))
    const start = body && probe.current?.floor(at.x, at.y, plane)
    if (!body || !start) return null
    const from = start.point
    let pointer = at
    let to = from
    let scale = start.pixelsPerMm
    let keys = NO_KEYS
    let done = false
    let moved = false
    const compute = () => moveBody(contextFor(scale, touch, keys.alt), id, from, to, dragLock(lock.current, keys.shift, from, to))
    const update = () => {
      if (done || !moved) return
      const preview = compute()
      // 끄는 동안 다른 곳에서 지워졌거나 다른 층으로 갔다. 반쯤 된 변경을 남기지 않고 그만둔다.
      if (!preview) return cancel()
      const poses = new Map(preview.bodies.map((b) => [b.id, { ...b.position, rotation: b.rotation }]))
      setView((v) => ({ ...v, poses, guides: preview.guides, guideElevation: preview.position.elevation }))
      report(preview.bodies)
    }
    const aim = (screen: Screen) => {
      pointer = screen
      const found = probe.current?.floor(screen.x, screen.y, plane)
      // 벽 너머나 지평선 위를 가리키면 마지막 자리에 머문다. 위에서 볼 때는 벽이 가리지 않으므로,
      // 방 안에서 잡았으면 집 밖을 가리키는 것도 벽 너머로 본다.
      if (found && (found.inRoom || !start.inRoom)) {
        to = found.point
        scale = found.pixelsPerMm
      }
    }
    const cancel = () => {
      if (done) return
      done = true
      settle()
    }
    const drag: ItemDrag & { refresh(): void } = {
      move: (cx, cy, k) => {
        moved = true
        keys = k
        aim(toScreen(cx, cy))
        update()
      },
      keys: (k) => {
        keys = k
        update()
      },
      refresh: () => {
        aim(pointer)
        update()
      },
      cancel,
      drop: (wasMoved) => {
        if (done) return wasMoved
        if (!wasMoved || !moved) {
          cancel()
          return false
        }
        const preview = compute()
        done = true
        settle()
        const scene = live.current.scene
        if (preview?.moved) commit(moveChanges(scene, id, preview.position), `${placementName(scene.placements[id]!)} 옮기기`)
        return true
      },
    }
    active.current = drag
    return drag
  }

  const previewPlace = (at: Screen, touch: boolean): PlacePreview | null => {
    const { tool } = live.current
    if (tool.type !== 'place') return null
    const elevation = Math.max(0, Math.round(tool.elevation ?? 0))
    const found = probe.current?.floor(at.x, at.y, elevation)
    // 집 밖이나 벽 너머에는 놓지 않고 마지막으로 보여준 자리에 머문다.
    if (!found || !found.inRoom) return draft.current
    const next = placeAt(contextFor(found.pixelsPerMm, touch, false), tool.item, found.point, elevation)
    showDraft(next)
    return next
  }

  const place = (at: PlacePreview | null) => {
    const { tool, scene, levelId } = live.current
    if (tool.type !== 'place' || !at || !editable()) return
    const id = createId()
    commit(placeChanges(scene, levelId, tool.item, id, at), `${placeItemName(tool.item)} 놓기`)
    live.current.onSelect?.({ kind: 'placements', id })
    showDraft(null)
  }

  const startPlace = (at: Screen): ItemDrag => {
    let shown = previewPlace(at, true)
    let done = false
    const drag: ItemDrag & { refresh(): void } = {
      move: (cx, cy) => { if (!done) shown = previewPlace(toScreen(cx, cy), true) },
      keys: () => {},
      refresh: () => {},
      cancel: () => {
        done = true
        active.current = null
        showDraft(null)
      },
      drop: () => {
        if (done) return true
        done = true
        active.current = null
        place(shown)
        return true
      },
    }
    active.current = drag
    return drag
  }

  /** 화면 요소의 크기로 바꾼 좌표. SceneView가 채운다. */
  const toScreen = (cx: number, cy: number): Screen => screenOf.current(cx, cy)
  const screenOf = useRef<(cx: number, cy: number) => Screen>(() => ({ x: 0, y: 0 }))

  const selected = () => {
    const { selection, scene, levelId } = live.current
    if (selection?.kind !== 'placements') return null
    const body = findEntity(scene, 'placements', selection.id)
    return body && body.levelId === levelId ? body : null
  }

  const actions = {
    /** 이미 선택한 가구를 누르면 그 가구를 끈다. 놓기 도구에서는 손가락으로 놓을 자리를 끈다(마우스는 가리키기만 해도 보인다). */
    grab: (cx: number, cy: number, pointerType: string): ItemDrag | null => {
      if (!editable() || active.current) return null
      const at = toScreen(cx, cy)
      const touch = pointerType !== 'mouse'
      if (live.current.tool.type === 'place') return touch ? startPlace(at) : null
      const body = selected()
      const hit = body && probe.current?.pick(at.x, at.y)
      if (!body || hit?.ref?.kind !== 'placements' || hit.ref.id !== body.id) return null
      return startMove(body.id, at, hit.height, touch)
    },
    hover: (cx: number, cy: number) => {
      if (editable() && !active.current) previewPlace(toScreen(cx, cy), false)
    },
    /** 놓기 도구에서 누른 곳에 놓는다. 처리했으면 true */
    tap: (cx: number, cy: number): boolean => {
      if (live.current.tool.type !== 'place' || !editable()) return false
      place(previewPlace(toScreen(cx, cy), false))
      return true
    },
    /** Enter: 놓기 도구에서는 화면 가운데에 놓는다. 처리했으면 true */
    tapCenter: (): boolean => {
      if (live.current.tool.type !== 'place' || !editable()) return false
      place(previewPlace({ x: 0, y: 0 }, false))
      return true
    },
    key: (e: KeyboardEvent): boolean => {
      if (!editable()) return false
      const { tool } = live.current
      if (tool.type === 'place') {
        if (e.code !== 'Escape') return false
        showDraft(null)
        live.current.onExitTool?.()
        return true
      }
      const command = e.ctrlKey || e.metaKey
      if (e.code === 'KeyD' && command && !e.altKey && !e.repeat) return duplicate()
      if (command || e.altKey) return false
      if (e.code === 'KeyR') return rotate(e.shiftKey ? -90 : 90)
      if (e.key === 'Delete' || e.key === 'Backspace') return remove()
      return false
    },
  }

  const rotate = (degrees: number): boolean => {
    const body = selected()
    if (!body || !editable() || active.current) return false
    commit(turnChanges(live.current.scene, body.id, body.rotation + degrees), `${placementName(body)} 돌리기`)
    return true
  }
  const duplicate = (): boolean => {
    const body = selected()
    if (!body || !editable() || active.current) return false
    const id = createId()
    const changes = duplicateChanges(live.current.scene, body.id, id)
    commit(changes, `${placementName(body)} 복제`)
    if (changes.length > 0) live.current.onSelect?.({ kind: 'placements', id })
    return true
  }
  const remove = (): boolean => {
    const body = selected()
    if (!body || !editable() || active.current) return false
    commit(removeChanges(live.current.scene, body.id), `${placementName(body)} 삭제`)
    live.current.onSelect?.(null)
    return true
  }

  /** 그래픽 연결이 끊기는 등 밖의 이유로 끄던 것을 그만둔다. */
  const cancel = useCallback(() => active.current?.cancel(), [])
  /** 장면이나 시점이 바뀌었다. 끄는 중이면 같은 포인터 자리로 다시 계산한다. */
  const refresh = useCallback(() => active.current?.refresh(), [])

  // 놓기 도구가 아니게 되면 미리 보던 자리를 지운다.
  const placing = inputs.tool.type === 'place' && editable()
  useLayoutEffect(() => {
    if (!placing && draft.current) showDraft(null)
  }, [placing])

  return {
    view, actions, cancel, refresh, screenOf, lockMode, setLockMode,
    rotate, duplicate, remove, editable,
  }
}
