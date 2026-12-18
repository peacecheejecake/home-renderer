import { PlanEditor, PresenceLayer, type EditorTool, type PlanEditorHandle } from '@home-renderer/editor-2d'
import type { FilePicker } from '@home-renderer/platform'
import { itemFromVersion, LibraryError } from '@home-renderer/furniture'
import { useLibrary } from '@home-renderer/furniture/ui'
import {
  createId, findEntity, updateEntity, validateScene, type Change, type ElementRef, type FurnitureVersion, type Selection,
} from '@home-renderer/scene-core'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { threeViewSize } from '../state/capture.ts'
import type { HomeLibrary, OpenHome, Workspace } from '../state/desk.ts'
import { errorMessage } from '../state/errors.ts'
import { guideSteps, placeUnderlay, type GuideStep } from '../state/guide.ts'
import { MAX_TITLE } from '../state/homes.ts'
import type { HomeImages } from '../state/images.ts'
import { newConflicts, placementsUsing, replaceAll } from '../state/library-sync.ts'
import { elementName, isFurnitureIssue, issueText, type IssueText } from '../state/names.ts'
import { addPhotos, photosOf, removeElement } from '../state/properties.ts'
import type { HomeSession, SaveState } from '../state/session.ts'
import { changeSettings, settings } from '../state/settings.ts'
import { Store, useStore } from '../state/store.ts'
import { walkStart } from '../state/walk.ts'
import { AgentMenu, useAgentLink } from './Agent.tsx'
import { surfaceName, type Surface } from './ColorSection.tsx'
import { NumberField } from './fields.tsx'
import { DialogGuard } from './DialogGuard.tsx'
import { FurnitureDialog, type FurnitureTask, type PlaceRequest } from './Furniture.tsx'
import { Guard } from './Guard.tsx'
import { Guide, type GuideActions } from './Guide.tsx'
import { Icon } from './icons.tsx'
import { LazyPart, lazyPart } from './LazyPart.tsx'
import { LicensesDialog } from './Licenses.tsx'
import { ForbiddenScreen, LiveNotices, LiveStatus, PeopleMenu, useLive, usePresence } from './Live.tsx'
import { Menu } from './Menu.tsx'
import { PhotoColorPicker, PhotoViewer, pickPhotos, storePhotos, useImages } from './Photos.tsx'
import { LevelFields, Properties, type Apply, type FurnitureActions } from './Properties.tsx'
import { SaveNotice } from './SaveNotice.tsx'
import type { ThreeState } from './ThreePane.tsx'
import { Toolbar } from './Toolbar.tsx'
import type { PlanImage } from './Upload.tsx'
import { UploadDialog, pickPlan } from './UploadDialog.tsx'
import { notify, notifyError } from './toasts.tsx'

const ThreePane = lazyPart(() => import('./ThreePane.tsx'))
// 그리는 코드와 PDF 처리기를 함께 싣는다. 창을 열 때만 받는다.
const CaptureDialog = lazyPart(() => import('./Capture.tsx'))

type View = 'plan' | '3d' | 'split'
type Dialog =
  | { type: 'upload'; file: File }
  | { type: 'photo'; roomId: string; photoId: string }
  | { type: 'color'; roomId: string; surface: Surface }
  | { type: 'licenses' }
  | { type: 'furniture'; task: FurnitureTask }
  | { type: 'capture'; screen: { width: number; height: number } }
  | null

/** 나란히 보려면 두 화면이 모두 쓸 만한 폭이어야 한다. CSS의 경계와 같다. */
const WIDE = '(min-width: 1100px)'
/** 속성이 아래에서 펼쳐지는 화면. app.css의 '좁은 화면'과 같은 조건이다. 휴대폰을 눕히면 펼쳐 두었어도 속성이 옆으로 옮겨 간다. */
const SHEET = '(max-width: 800px) and (min-height: 481px), (max-width: 560px)'
const MAX_ISSUES = 100

function useMatch(query: string) {
  const list = useMemo(() => matchMedia(query), [query])
  return useSyncExternalStore(
    useCallback((notify) => {
      list.addEventListener('change', notify)
      return () => list.removeEventListener('change', notify)
    }, [list]),
    () => list.matches,
  )
}

/** 글자를 고치는 곳에서는 실행 취소와 삭제 키가 글자에 먼저 쓰여야 한다. */
const isTextInput = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement
  || (target instanceof HTMLInputElement && !['checkbox', 'range', 'color', 'button'].includes(target.type))

const saveText: Record<SaveState['type'], string> = { saved: '저장됨', saving: '저장 중', failed: '저장 안 됨', conflict: '저장 멈춤' }

export function Editor({
  home: { session, images, tool: firstTool, library: homeLibrary }, workspace, files, temporary, onExport, onReload, onLeave, onMoved, onSignIn, onOpenBranch,
}: {
  home: OpenHome
  /** 집을 두는 곳. 가구 라이브러리도 여기에 있다. */
  workspace: Workspace
  files: FilePicker
  /** 저장소 없이 메모리에만 있는 집이다. */
  temporary: boolean
  onExport(): Promise<void>
  onReload(): Promise<void>
  onLeave(): void
  onMoved(id: string): void
  /** 서버 집에서 로그인이 풀렸을 때 다시 로그인한다. */
  onSignIn?: (() => void) | undefined
  /** 서버 집의 다른 브랜치(되돌리기 전 자동 커밋 등)를 연다. */
  onOpenBranch?: ((spaceId: string, branchId: string) => void) | undefined
}) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const { title, scene, selection, undo, redo, save, agentLast, live: liveState } = snapshot
  /** 서버 집이면 실시간 편집(M3-14). 이 기기의 집이면 없다. */
  const { live } = session
  const readOnly = liveState !== undefined && !liveState.canEdit
  /** 볼 권한이 없어진 서버 집. 장면을 보여 주거나 꺼낼 수 있는 것은 모두 감춘다(기준 4). */
  const sealed = liveState?.status === 'forbidden'
  const agent = useAgentLink()
  const { snap, underlayOpacity, guide, walked } = useStore(settings)
  const getImage = useImages(images)
  const wide = useMatch(WIDE)

  const levels = Object.values(scene.levels)
  const [chosenLevel, setChosenLevel] = useState(levels[0]!.id)
  const levelId = findEntity(scene, 'levels', chosenLevel) ? chosenLevel : levels[0]!.id
  const underlay = scene.levels[levelId]!.underlay

  const [tool, setTool] = useState<EditorTool>({ type: firstTool })
  const [thickness, setThickness] = useState(100)
  const [chosenView, setView] = useState<View>('plan')
  const view = chosenView === 'split' && !wide ? 'plan' : chosenView
  const [three] = useState(() => new Store<ThreeState>({ mode: 'orbit', viewpoint: null }))
  const [sheet, setSheet] = useState(false)
  const sheetLayout = useMatch(SHEET)
  const [dialog, setDialog] = useState<Dialog>(null)
  // 권한이 회수되면 열려 있던 창(이미지·PDF 저장, 가구, 사진 등)도 닫는다. 라이선스 창만 장면과 무관하다.
  if (sealed && dialog && dialog.type !== 'licenses') setDialog(null)
  const [skipped, setSkipped] = useState<readonly GuideStep[]>([])
  const [photoProgress, setPhotoProgress] = useState<string | null>(null)
  const plan = useRef<PlanEditorHandle>(null)
  const library: HomeLibrary = homeLibrary ?? workspace.library
  const libraryKey = useStore(library.changes)
  const libraryState = useLibrary(library.store, libraryKey)
  const libraryItems = useMemo(() => new Map(libraryState.items.map((s) => [s.id, s.item])), [libraryState.items])

  useEffect(() => { document.title = `${title} - 우리 집 3D` }, [title])

  // ── 편집 ──
  const apply: Apply = (make, label) => {
    const result = make(session.getSnapshot().scene)
    if ('problem' in result) return result.problem
    session.edit(result.changes, label)
    return null
  }
  const select = (next: Selection) => {
    session.select(next)
    if (!next) setSheet(false)
  }
  const show = (target: ElementRef) => {
    const entity = findEntity(scene, target.kind, target.id)
    const onLevel = entity && 'position' in entity && 'wallId' in entity.position ? findEntity(scene, 'walls', entity.position.wallId) : entity
    if (target.kind === 'levels') setChosenLevel(target.id)
    else if (onLevel && 'levelId' in onLevel) setChosenLevel(onLevel.levelId)
    setTool({ type: 'select' })
    select(target)
    // 확대해 둔 화면 밖에 있으면 선택해도 보이지 않는다.
    plan.current?.fitAll()
  }
  useLive(live, { levelId, selection, show })
  const presence = usePresence(live, levelId)
  const sendMoving = live ? (bodies: readonly { kind: 'fixtures' | 'placements'; id: string; position: { x: number; y: number; elevation: number }; rotation: number; size: { width: number; depth: number; height: number } }[]) => live.client.presence.setLocal({ moving: [...bodies] }) : undefined
  /** 서버 집에 가구를 놓거나 바꾸기 전에 그 대표 사진을 공간에 잇는다(M3-6). 이 기기의 집은 그대로다. */
  const withImage = async (version: FurnitureVersion): Promise<FurnitureVersion | null> => {
    if (!live) return version
    try {
      return await session.hold(() => live.prepareVersion(version))
    } catch (error) {
      notifyError(error)
      return null
    }
  }

  const chooseTool = (next: EditorTool) => {
    setTool(next)
    setSheet(false)
    if (view === '3d' && next.type !== 'select') setView('plan')
  }
  /** 알림의 실행 취소. 알림이 떠 있는 동안 다른 편집을 했으면 엉뚱한 것을 되돌리지 않는다. */
  const undoAction = () => {
    const after = session.getSnapshot().scene
    return {
      label: '실행 취소',
      run: () => {
        if (session.closed) notify('이미 나온 집이라 되돌리지 못했습니다.', { error: true })
        else if (session.getSnapshot().scene === after) session.undo()
        else notify('그 뒤에 다른 편집을 했습니다. 위쪽의 실행 취소 버튼으로 차례로 되돌려 주세요.')
      },
    }
  }
  const deleteSelection = () => {
    if (!selection) return
    const name = elementName(scene, selection)
    const before = Object.keys(scene.openings).length
    session.edit(removeElement(scene, selection), `${name} 삭제`)
    const openings = before - Object.keys(session.getSnapshot().scene.openings).length - (selection.kind === 'openings' ? 1 : 0)
    notify(openings > 0 ? `${name}과 딸린 문·창 ${openings}개를 지웠습니다.` : `${name}: 지웠습니다.`, { action: undoAction() })
    setSheet(false)
  }

  // 배경을 깔거나 크기를 맞추면 그림의 크기가 크게 달라져 화면 밖으로 나갈 수 있다. 그때만 전체 보기로 맞춘다.
  const fitKey = underlay && `${underlay.imageId}/${underlay.mmPerPixel}`
  const fitted = useRef(fitKey)
  useEffect(() => {
    if (fitted.current === fitKey) return
    fitted.current = fitKey
    if (fitKey) plan.current?.fitAll()
  }, [fitKey])

  // 사진을 보거나 색을 찍는 동안 에이전트가 그 방을 없애면 창이 닫혀 하던 일을 잃는다.
  const dialogRoom = dialog && 'roomId' in dialog ? dialog.roomId : null
  useEffect(() => (dialogRoom === null ? undefined : session.use({ kind: 'rooms', id: dialogRoom })), [session, dialogRoom])

  // 빈 집에 에이전트가 처음 그린 것은 지금 보는 범위 밖일 수 있다. 사용자가 그리던 중이면 화면을 움직이지 않는다.
  const blank = Object.keys(scene.walls).length === 0
  const wasBlank = useRef(blank)
  useEffect(() => {
    if (wasBlank.current && !blank && agentLast && tool.type === 'select') plan.current?.fitAll()
    wasBlank.current = blank
  }, [blank])

  // 나란히 보면 평면도의 폭이 절반이 된다. 3D에 다녀온 것만으로는 확대해 둔 곳을 잃지 않는다.
  const planView = useRef(view)
  useEffect(() => {
    if (view === '3d' || planView.current === view) return
    planView.current = view
    const frame = requestAnimationFrame(() => plan.current?.fitAll())
    return () => cancelAnimationFrame(frame)
  }, [view])

  // ── 가구 ──
  const ceiling = scene.levels[levelId]!.ceilingHeight
  const openFurniture = (task: FurnitureTask) => {
    setSheet(false)
    setDialog({ type: 'furniture', task })
  }
  /** 고른 가구나 빈 공간을 놓을 자리를 고르게 한다. 3D를 보고 있으면 3D에서, 아니면 평면도에서 놓는다. */
  const startPlacing = async (request: PlaceRequest) => {
    setDialog(null)
    select(null)
    if (request.type === 'void') return setTool({ type: 'place', item: { type: 'void', size: request.size, name: request.name } })
    const version = await withImage(request.version)
    if (version) setTool({ type: 'place', item: { type: 'furniture', version }, elevation: request.elevation })
  }
  /** 2D나 3D에서 끝난 동작. 놓기가 끝나면 놓은 것을 고른 채로 선택 도구로 돌아간다. */
  const onArrange = (changes: Change[], label: string) => {
    session.edit(changes, label)
    if (tool.type === 'place' && changes.some((c) => c.type === 'put' && c.kind === 'placements')) setTool({ type: 'select' })
  }
  const replacePlacements = async (ids: readonly string[], chosen: FurnitureVersion, rotate: number, label: string) => {
    const version = await withImage(chosen)
    if (!version) return
    const before = session.getSnapshot().scene
    const live = ids.filter((id) => findEntity(before, 'placements', id))
    if (live.length === 0) return notify('이미 지워진 가구입니다.', { error: true })
    const changes = replaceAll(before, live, version, rotate)
    if (changes.length === 0) return
    session.edit(changes, label)
    const conflicts = newConflicts(before, session.getSnapshot().scene, live)
    notify(conflicts > 0 ? `${label}: 바꾼 뒤 부딪히거나 문을 막는 곳이 ${conflicts}곳 생겼습니다. 위쪽의 확인할 곳에서 볼 수 있습니다.` : `${label}: 바꿨습니다.`,
      { error: conflicts > 0, action: undoAction() })
  }
  const furnitureTask = dialog?.type === 'furniture' ? dialog.task : null
  const onReplaceChosen = (version: FurnitureVersion, rotate: number) => {
    if (!furnitureTask || furnitureTask.type === 'place') return
    setDialog(null)
    void replacePlacements([furnitureTask.placementId], version, rotate,
      furnitureTask.type === 'variant' ? '변형 바꾸기' : furnitureTask.type === 'fit' ? '빈 공간에 가구 넣기' : '가구 바꾸기')
  }
  const furniture: FurnitureActions = {
    items: libraryItems,
    onReplace: (id) => openFurniture({ type: 'replace', placementId: id, name: elementName(scene, { kind: 'placements', id }) }),
    onVariant: (id, itemId, selection) => openFurniture({ type: 'variant', placementId: id, itemId, selection }),
    onFit: (id) => {
      const placement = findEntity(scene, 'placements', id)
      if (placement) openFurniture({ type: 'fit', placementId: id, space: placement.size, name: elementName(scene, { kind: 'placements', id }) })
    },
    onUpdate: (id, next, all) => {
      const placement = findEntity(scene, 'placements', id)
      if (placement?.item.type !== 'furniture') return
      const ids = all ? placementsUsing(scene, placement.item.variantVersionId).map((p) => p.id) : [id]
      void replacePlacements(ids, next, 0, all ? `같은 가구 ${ids.length}개 갱신` : '라이브러리 내용으로 갱신')
    },
    onAddToLibrary: async (version) => {
      try {
        // 사본의 가구 id를 그대로 써야 넣은 뒤 이 배치가 라이브러리의 가구와 이어진다(바뀜 알림, 버튼 감추기).
        // 그 id가 이미 있으면(그사이 다른 탭이 넣은 경우 등) 덮어쓰지 않고 새 id로 넣는다.
        try {
          await library.store.save(itemFromVersion(version, version.furnitureId), null)
        } catch (error) {
          if (!(error instanceof LibraryError && error.code === 'CONFLICT')) throw error
          await library.store.save(itemFromVersion(version, createId()), null)
        }
        library.changed()
        notify(`${version.name}: 내 라이브러리에 넣었습니다.`)
      } catch (error) {
        notifyError(error)
      }
    },
  }

  // ── 평면도 그림 ──
  const choosePlan = async () => {
    try {
      const file = await pickPlan(files)
      if (file) setDialog({ type: 'upload', file })
    } catch (error) {
      notifyError(error)
    }
  }
  const placePlan = async ({ blob, width, height }: PlanImage) => {
    try {
      const imageId = await session.hold(() => images.add(blob))
      if (session.closed) return notify('집에서 나와 평면도를 올리지 못했습니다. 다시 올려 주세요.', { error: true })
      session.edit(placeUnderlay(session.getSnapshot().scene, levelId, { imageId, width, height }), '평면도 올리기')
      setDialog(null)
      chooseTool({ type: 'scale' })
    } catch (error) {
      notifyError(error)
    }
  }

  // ── 사진 ──
  const choosePhotos = async (roomId: string) => {
    let list: File[]
    try {
      list = await pickPhotos(files)
    } catch (error) {
      return notifyError(error)
    }
    if (list.length === 0) return
    const lost = () => notify('집에서 나와 사진을 붙이지 못했습니다. 집을 열고 다시 올려 주세요.', { error: true })
    if (session.closed) return lost()
    const release = session.use({ kind: 'rooms', id: roomId })
    try {
      const stored = await session.hold(() => storePhotos(list, images, {
        stopped: () => session.closed,
        progress: (done) => setPhotoProgress(`올리는 중 ${done + 1}/${list.length}`),
        failed: (file, error) => notify(`${file.name}: ${errorMessage(error)}`, { error: true }),
      }))
      if (session.closed) return lost()
      if (stored.length === 0) return
      // 올리는 동안 다른 편집을 했을 수 있으므로 지금 장면에 붙인다.
      const now = session.getSnapshot().scene
      if (!findEntity(now, 'rooms', roomId)) return notify('사진을 올리는 동안 방이 지워져 붙이지 못했습니다.', { error: true })
      session.edit(addPhotos(now, roomId, stored), `사진 ${stored.length}장 올리기`)
    } catch (error) {
      notifyError(error)
    } finally {
      release()
      setPhotoProgress(null)
    }
  }

  // ── 3D ──
  const entered = useRef(false)
  const setMode = (mode: ThreeState['mode']) => {
    if (three.get().mode !== mode) {
      const start = mode === 'first-person' && !entered.current ? walkStart(scene, levelId, selection) : null
      three.set({ viewpoint: start ?? three.get().viewpoint, mode })
    }
    if (mode === 'first-person') entered.current = true
    if (mode === 'first-person' && !settings.get().walked) changeSettings({ walked: true })
  }
  const showThree = () => {
    setSheet(false)
    setView(wide ? 'split' : '3d')
  }

  // ── 단축키 ──
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isTextInput(event.target) || document.querySelector('dialog[open]')) return
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      // 한글 입력 상태에서도 통하도록 글자가 아니라 키의 위치를 본다.
      if (event.code === 'KeyZ') (event.shiftKey ? session.redo : session.undo)()
      else if (event.code === 'KeyY' && !event.shiftKey) session.redo()
      else return
      event.preventDefault()
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && selection
      && event.target instanceof Element && (event.target === document.body || event.target.closest('.three'))) {
      event.preventDefault()
      deleteSelection()
    }
  })
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [])

  // ── 안내와 문제 ──
  // 공간의 문제(벽, 방, 문·창)를 먼저 보이고 가구 경고는 따로 묶는다. 가구가 많아도 공간의 문제가 묻히지 않는다.
  const issues = useMemo(() => {
    const all = validateScene(scene)
    const order = (list: typeof all) => list.map((issue) => issueText(scene, issue))
      .sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'))
    return { space: order(all.filter((i) => !isFurnitureIssue(i.code))), furniture: order(all.filter((i) => isFurnitureIssue(i.code))) }
  }, [scene])
  const issueCount = issues.space.length + issues.furniture.length
  const steps = guideSteps(scene, levelId, walked)
  const current = steps.find(({ step, done }) => !done && !skipped.includes(step))?.step
  const guideActions: GuideActions = {
    upload: () => void choosePlan(),
    tool: chooseTool,
    pickRoom: () => {
      const room = Object.values(scene.rooms).find((r) => r.levelId === levelId)
      chooseTool({ type: 'select' })
      if (room) select({ kind: 'rooms', id: room.id })
      setSheet(true)
    },
    walk: () => {
      setMode('first-person')
      showThree()
    },
    skip: (step) => setSkipped([...skipped, step]),
    hide: () => changeSettings({ guide: false }),
  }
  const guideCard = guide && current && <Guide list={steps} current={current} actions={guideActions} />

  const underlayUrl = underlay ? getImage(underlay.imageId) : null
  const name = selection && elementName(scene, selection)
  const wallOptions = tool.type === 'wall' && view !== '3d' && (
    <NumberField label="새 벽 두께" value={thickness} min={10} max={2000} commit={(value) => { setThickness(value); return null }} />
  )

  return (
    <div className="editor" data-view={view} data-sheet={sheet || undefined} data-drawing={(tool.type !== 'select' && view !== '3d') || undefined}
      // 손가락으로 다른 곳을 누르면 선택이 바뀐 뒤에야 포커스가 옮겨져, 적던 값이 확정되지 않고 사라진다.
      onPointerDownCapture={(event) => {
        const active = document.activeElement
        if (active instanceof HTMLInputElement && isTextInput(active) && active !== event.target) active.blur()
      }}>
      <header className="top">
        <button type="button" className="icon" aria-label="내 집 목록으로" title="내 집 목록으로" onClick={onLeave}><Icon name="back" /></button>
        <TitleInput title={title} onRename={session.rename} readOnly={live !== undefined} />
        {!sealed && <div className="segments views" role="group" aria-label="보기">
          <button type="button" aria-pressed={view === 'plan'} onClick={() => setView('plan')}>평면도</button>
          {wide && <button type="button" aria-pressed={view === 'split'} onClick={() => setView('split')}>나란히</button>}
          <button type="button" aria-pressed={view === '3d'} onClick={() => { setSheet(false); setView('3d') }}>3D</button>
        </div>}
        {liveState ? <LiveStatus live={liveState} /> : (
          <p className="save" role="status" data-state={temporary ? 'temporary' : save.type}>{temporary ? '저장 안 함' : saveText[save.type]}</p>
        )}
        {live && <PeopleMenu users={presence.users} />}
        {issueCount > 0 && !sealed && (
          <Menu label={`확인할 곳 ${issueCount}개`} className="issues" button={<><Icon name="warning" size={18} />{issueCount}</>}>
            {(close) => {
              const list = (items: readonly IssueText[]) => (
                <>
                  {items.slice(0, MAX_ISSUES).map(({ title, detail, severity, target }, i) => (
                    <button key={i} type="button" data-severity={severity} disabled={!target} onClick={() => {
                      if (target) show(target)
                      close()
                    }}><b>{title}</b><span>{detail}</span></button>
                  ))}
                  {items.length > MAX_ISSUES && <p className="hint">이 밖에 {items.length - MAX_ISSUES}개가 더 있습니다.</p>}
                </>
              )
              return (
                <>
                  {issues.space.length > 0 && <p className="menu-title">공간 {issues.space.length}개</p>}
                  {list(issues.space)}
                  {issues.furniture.length > 0 && <p className="menu-title">가구 배치 {issues.furniture.length}개</p>}
                  {list(issues.furniture)}
                </>
              )
            }}
          </Menu>
        )}
        {!sealed && <button type="button" className="furniture-open" aria-label="가구" title="가구를 등록하고 골라 놓습니다" disabled={readOnly} onClick={() => openFurniture({ type: 'place' })}>
          <Icon name="furniture" /><span>가구</span>
        </button>}
        {!live && <AgentMenu session={session} snapshot={snapshot} onShow={show} />}
        {!sealed && <>
        <button type="button" className="icon undo" aria-label="실행 취소" title={undo ? `실행 취소: ${undo}` : '실행 취소'} disabled={!undo} onClick={session.undo}><Icon name="undo" /></button>
        <button type="button" className="icon" aria-label="다시 실행" title={redo ? `다시 실행: ${redo}` : '다시 실행'} disabled={!redo} onClick={session.redo}><Icon name="redo" /></button>
        </>}
        <Menu label="메뉴" className="end" button={<Icon name="menu" />}>
          {(close) => (
            <>
              {!sealed && <button type="button" onClick={() => { close(); setSheet(false); setDialog({ type: 'capture', screen: threeViewSize() }) }}>이미지·PDF로 저장</button>}
              {!live && <button type="button" onClick={() => { close(); void onExport() }}>백업 파일로 내보내기</button>}
              {!sealed && <button type="button" onClick={() => { close(); changeSettings({ guide: !guide }); setSkipped([]) }}>{guide ? '다음 할 일 안내 끄기' : '다음 할 일 안내 켜기'}</button>}
              {!live && <button type="button" onClick={() => { close(); agent.dialog.set(true) }}>에이전트 연결</button>}
              <button type="button" onClick={() => { close(); setDialog({ type: 'licenses' }) }}>오픈소스 라이선스</button>
            </>
          )}
        </Menu>
      </header>

      {temporary && (
        <div className="notice temporary" role="note">
          <p><b>저장되지 않습니다.</b> 이 창을 닫거나 새로 고치면 집이 사라집니다.</p>
          <div><button type="button" onClick={() => void onExport()}>백업 파일로 내보내기</button></div>
        </div>
      )}
      <SaveNotice session={session} save={save} onExport={onExport} onReload={onReload} onMoved={onMoved} onLeave={onLeave} />
      {live && liveState && (
        <LiveNotices live={liveState} controls={live} title={title} onLeave={onLeave} onSignIn={onSignIn}
          onOpenBranch={onOpenBranch && ((branchId) => onOpenBranch(live.spaceId, branchId))} />
      )}

      {live && liveState?.status === 'forbidden' ? <ForbiddenScreen live={liveState} controls={live} title={title} onLeave={onLeave} /> : (<>
      <div className="stage">
        <div className="pane plan" hidden={view === '3d'}>
          <Guard what="평면도">
          {underlay && underlayUrl === undefined ? <p className="part-message" role="status">평면도를 불러오는 중입니다…</p> : (
            <PlanEditor ref={plan} scene={scene} levelId={levelId} selection={selection} onSelect={select}
              tool={tool.type === 'wall' ? { type: 'wall', thickness } : tool} onExitTool={() => setTool({ type: 'select' })} detailsShown={sheet && sheetLayout}
              onChange={(changes, { label }) => onArrange(changes, label)} readOnly={readOnly} onMoving={sendMoving} ghosts={live ? presence.ghosts : undefined}
              snap={{ enabled: snap }} underlayUrl={getImage} underlayOpacity={underlayOpacity}>
              {live && <PresenceLayer marks={presence.plan} onCursor={(point) => live.client.presence.setLocal({ cursor: point })} />}
            </PlanEditor>
          )}
          {underlay && underlayUrl === null && (
            <p className="missing" role="alert">
              {images.deleted?.(underlay.imageId) ? '평면도 그림은 소유자가 완전히 지운 사진입니다(삭제된 사진).' : '평면도 그림을 찾을 수 없습니다.'} ‘평면도’ 메뉴에서 다시 올려 주세요.
            </p>
          )}
          </Guard>
        </div>
        {view !== 'plan' && (
          <div className="pane">
            <LazyPart what="3D 화면" waiting="3D 화면을 준비하는 중입니다…">
              <ThreePane scene={scene} levelId={levelId} selection={selection} onSelect={select} view={three} onMode={setMode}
                onEmpty={() => chooseTool({ type: 'wall' })} tool={tool.type === 'place' ? tool : { type: 'select' }} snap={snap}
                onChange={onArrange} onExitTool={() => setTool({ type: 'select' })}
                readOnly={readOnly} onMoving={sendMoving} ghosts={live ? presence.ghosts : undefined} marks={live ? presence.three : undefined} />
            </LazyPart>
          </div>
        )}
      </div>

      {view !== '3d' && !readOnly && (
        <Toolbar tool={tool} onTool={chooseTool} hasUnderlay={underlay !== undefined} onUpload={() => void choosePlan()}
          onRemoveUnderlay={() => {
            apply((s) => ({ changes: updateEntity(s, 'levels', levelId, { underlay: undefined }) }), '평면도 그림 빼기')
            if (tool.type === 'scale' || tool.type === 'underlay') setTool({ type: 'select' })
          }} />
      )}

      <aside className="side" aria-label="속성과 안내">
        {/* 좁은 화면에서는 이 줄만 보이고, 누르면 아래에서 펼쳐진다. */}
        <button type="button" className="sheet-toggle" aria-expanded={sheet} onClick={() => setSheet(!sheet)}>
          <b>{name ?? '층 설정'}</b><span>{sheet ? '닫기' : name ? '이름·크기·색 고치기' : '천장 높이'}</span>
        </button>
        {guideCard}
        {wallOptions && <div className="wall-options">{wallOptions}</div>}
        <div className="side-body">
          {/* 다른 것을 고르면 새로 그린다. */}
          <Guard key={selection ? `${selection.kind}:${selection.id}` : levelId} what="속성">
          {selection ? (
            <>
              <h2>{name}</h2>
              <Properties furniture={furniture} scene={scene} levelId={levelId} selection={selection} apply={apply} images={images} photoProgress={photoProgress}
                onAddPhotos={(roomId) => void choosePhotos(roomId)} onDelete={deleteSelection}
                onOpenPhoto={(roomId, photoId) => setDialog({ type: 'photo', roomId, photoId })}
                onColorFromPhoto={(roomId, surface) => setDialog({ type: 'color', roomId, surface })} />
            </>
          ) : (
            <>
              <h2>층 설정</h2>
              {levels.length > 1 && (
                <div className="field">
                  <label htmlFor="level">층</label>
                  <select id="level" value={levelId} onChange={(e) => { select(null); setChosenLevel(e.target.value) }}>
                    {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                </div>
              )}
              <LevelFields key={levelId} scene={scene} levelId={levelId} apply={apply} />
              <p className="hint">벽, 문, 방, 설비를 누르면 여기에서 크기와 이름을 고칠 수 있습니다.</p>
            </>
          )}
          </Guard>
        </div>
      </aside>
      </>)}

      <DialogGuard current={dialog} onClose={() => setDialog(null)}>
        {dialog?.type === 'upload' && <UploadDialog file={dialog.file} onDone={placePlan} onCancel={() => setDialog(null)} />}
        {dialog?.type === 'licenses' && <LicensesDialog onClose={() => setDialog(null)} />}
        {dialog?.type === 'capture' && (
          // 받는 동안의 안내와 받지 못한 안내를 띄워서 보여준다. 편집 화면의 배치를 밀어내지 않는다.
          <div className="floating-part">
            <LazyPart what="저장 창" waiting="저장 창을 여는 중입니다…" close={{ label: '닫기', run: () => setDialog(null) }}>
              <CaptureDialog session={session} levelId={levelId} three={three} screen={dialog.screen} initialView={view === '3d' ? '3d' : 'plan'}
                saver={workspace.platform.saver} onClose={() => setDialog(null)} />
            </LazyPart>
          </div>
        )}
        {dialog?.type === 'furniture' && (
          <FurnitureDialog workspace={workspace} library={homeLibrary} files={files} task={dialog.task} ceiling={ceiling}
            onPlace={(request) => void startPlacing(request)} onReplace={onReplaceChosen} onClose={() => setDialog(null)} />
        )}
        {dialog?.type === 'photo' && findEntity(scene, 'rooms', dialog.roomId) && (
          <PhotoViewer photos={photosOf(scene, dialog.roomId)} start={dialog.photoId} room={scene.rooms[dialog.roomId]!.name || '방'} images={images}
            onClose={() => setDialog(null)} onDelete={(id) => {
              session.edit([{ type: 'remove', kind: 'photos', id }], '사진 지우기')
              notify('사진을 지웠습니다.', { action: undoAction() })
              if (photosOf(session.getSnapshot().scene, dialog.roomId).length === 0) setDialog(null)
            }} />
        )}
        {dialog?.type === 'color' && findEntity(scene, 'rooms', dialog.roomId) && (
          <PhotoColorPicker scene={scene} roomId={dialog.roomId} surface={surfaceName(dialog.surface)} images={images}
            onClose={() => setDialog(null)} onAdd={() => void choosePhotos(dialog.roomId)} onPick={(color) => {
              apply((s) => ({ changes: updateEntity(s, 'rooms', dialog.roomId, { [dialog.surface]: color }) }), `${surfaceName(dialog.surface)} 색 바꾸기`)
              setDialog(null)
            }} />
        )}
      </DialogGuard>
    </div>
  )
}

function TitleInput({ title, onRename, readOnly = false }: { title: string; onRename(title: string): void; readOnly?: boolean }) {
  // 적는 동안 에이전트가 이름을 바꿔도 적던 글을 지킨다. 적지 않는 동안에는 언제나 지금 이름을 보여준다.
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft?.trim()) onRename(draft)
    setDraft(null)
  }
  return (
    <input className="title" aria-label="집 이름" value={draft ?? title} maxLength={MAX_TITLE} readOnly={readOnly}
      title={readOnly ? '서버 집의 이름은 아직 여기서 바꿀 수 없습니다' : undefined} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') e.currentTarget.blur()
        else if (e.key === 'Escape') setDraft(null)
      }} />
  )
}
