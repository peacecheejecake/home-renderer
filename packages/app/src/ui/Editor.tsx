import { PlanEditor, PresenceLayer, type EditorTool, type PlanEditorHandle } from '@home-renderer/editor-2d'
import type { FilePicker } from '@home-renderer/platform'
import { itemFromVersion, LibraryError } from '@home-renderer/furniture'
import { useLibrary } from '@home-renderer/furniture/ui'
import {
  createId, findEntity, updateEntity, validateScene, type Change, type ElementRef, type FurnitureVersion, type Kind, type Scene, type SceneDiffEntry, type Selection,
} from '@home-renderer/scene-core'
import { placeOf } from '@home-renderer/mcp'
import type { MemoNavigation, MemoStore } from '@home-renderer/memo/core'
import { createHttpMemoStore } from '@home-renderer/server/memo-client'
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { threeViewSize } from '../state/capture.ts'
import type { HomeLibrary, OpenHome, Workspace } from '../state/desk.ts'
import { errorMessage } from '../state/errors.ts'
import { guideSteps, placeUnderlay, type GuideStep } from '../state/guide.ts'
import { uncertainEmphasis } from '../state/ai/uncertain.ts'
import { MAX_TITLE, saveCopy } from '../state/homes.ts'
import { levelOfEntity, sceneOfEntry, type CompareView } from '../state/compare.ts'
import { comparePair, mergePair, pairLevel } from '../state/pair.ts'
import type { HomeImages } from '../state/images.ts'
import { newConflicts, placementsUsing, replaceAll } from '../state/library-sync.ts'
import { elementName, isFurnitureIssue, isSelectable, issueText, type IssueText } from '../state/names.ts'
import { addPhotos, photosOf, removeElement } from '../state/properties.ts'
import { photosToSend, savedPhotoColor, SURFACE_KEYS } from '../state/ai/photo.ts'
import { aiScope } from '../state/ai/local-store.ts'
import type { HomeSession, SaveState } from '../state/session.ts'
import type { AccountState } from '../state/server/account.ts'
import { changeSettings, settings } from '../state/settings.ts'
import { Store, useStore } from '../state/store.ts'
import { walkStart } from '../state/walk.ts'
import { hasLevel, MEMO_JUMP_MS, memoJump, memoPermissions, selectionOfTarget, viewpointToward } from '../state/memos.ts'
import { routeOf, viewRouteOf } from '../state/route.ts'
import { serverMessage } from '../state/server/server-library.ts'
import { AgentMenu, useAgentLink } from './Agent.tsx'
import { AiDialogs, AiFinishedNotices, isAiDialog, type AiDialog } from './Ai.tsx'
import { FloorplanAiAction } from './FloorplanAi.tsx'
import { PhotoColorAiAction } from './PhotoColorAi.tsx'
import { editLocks, undoAction as undoNotice } from './undo-action.ts'
import { surfaceName, type Surface } from './ColorSection.tsx'
import { NumberField } from './fields.tsx'
import { DialogGuard } from './DialogGuard.tsx'
import { FurnitureDialog, type FurnitureTask, type PlaceRequest } from './Furniture.tsx'
import { Guard } from './Guard.tsx'
import { Guide, type GuideActions } from './Guide.tsx'
import { HistoryDialog, PastBanner, type PastView } from './History.tsx'
import { CompareBanner, ComparePanel, CompareSetup, LocalCompareSetup, type CompareChoice } from './Compare.tsx'
import { CommitSourceDialog, DeleteBranchQuestion, MergeBanner, MergeSidePanel, useMergeFlow } from './Merge.tsx'
import { conflictRefs, focusMarks, issueRefs, mergeBlockedReason, mergeMarks, mergeScene } from '../state/server/merge.ts'
import { Icon } from './icons.tsx'
import { PairStage, PairToggle } from './Pair.tsx'
import { useMatch, WIDE } from './media.ts'
import { LazyPart, lazyPart } from './LazyPart.tsx'
import { LicensesDialog } from './Licenses.tsx'
import {
  FollowNotice, ForbiddenScreen, LiveNotices, LiveStatus, PeopleMenu, useFollow, useLive, usePresence, useSendViewpoint,
} from './Live.tsx'
import type { FollowTarget } from '../state/follow.ts'
import { Menu } from './Menu.tsx'
import { MemoDialog } from './Memos.tsx'
import { Modal } from './Modal.tsx'
import type { ServerSide } from './Server.tsx'
import { AgentBatchesDialog, AgentTokensDialog } from './ServerAgents.tsx'
import { ShareDialog } from './Share.tsx'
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
  | { type: 'history' | 'share' | 'memos' | 'tokens' | 'batches' | 'trash' | 'compare' | 'merge-local' }
  | AiDialog
  | null

/** 속성이 아래에서 펼쳐지는 화면. app.css의 '좁은 화면'과 같은 조건이다. 휴대폰을 눕히면 펼쳐 두었어도 속성이 옆으로 옮겨 간다. */
const SHEET = '(max-width: 800px) and (min-height: 481px), (max-width: 560px)'
const MAX_ISSUES = 100
/** 서버 쪽이 없을 때(시험 등) 쓰는 로그아웃 상태 */
const NO_ACCOUNT = new Store<AccountState>({ status: 'signedOut' })

/** 글자를 고치는 곳에서는 실행 취소와 삭제 키가 글자에 먼저 쓰여야 한다. */
const isTextInput = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement
  || (target instanceof HTMLInputElement && !['checkbox', 'range', 'color', 'button'].includes(target.type))

const saveText: Record<SaveState['type'], string> = { saved: '저장됨', saving: '저장 중', failed: '저장 안 됨', conflict: '저장 멈춤' }

export function Editor({
  home: { session, images, tool: firstTool, library: homeLibrary }, workspace, files, temporary, onExport, onReload, onLeave, onMoved, onSignIn, onOpenBranch, server, memos,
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
  /** 서버 쪽 연결. 서버 집의 이력, 공유, 메모, 에이전트 화면이 쓴다. */
  server?: ServerSide | undefined
  /** 이 기기의 집의 메모 저장소. 서버 집은 그 집의 서버 저장소를 쓴다. */
  memos: MemoStore
}) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const { title, undo, redo, save, agentLast, live: liveState } = snapshot
  /** 서버 집이면 실시간 편집(M3-14). 이 기기의 집이면 없다. */
  const { live } = session
  /**
   * 이력에서 연 과거 시점(M3-4 기준 2). 그 커밋의 장면을 쥐고 보여주므로 다른 사람의 편집이 이 화면을 바꾸지 않는다.
   * 과거 시점에서 고른 것은 지금 장면의 선택과 따로 둔다. 지금 장면에 없는 요소일 수 있다.
   */
  const [past, setPast] = useState<PastView | null>(null)
  /**
   * 비교(VC-5, M5-7). 연 때의 두 장면을 쥐고 이후 장면을 그리며 달라진 곳을 색으로 보인다.
   * 과거 시점처럼 지금 장면의 선택과 따로 고르고, 닫으면 열기 전의 시점(층, 보기, 과거 시점)으로 돌아간다.
   */
  const [compare, setCompare] = useState<CompareView | null>(null)
  /** 비교 고르기 창에서 지난번에 고른 것. 다시 열면 그대로 보인다. */
  const [compareChoice, setCompareChoice] = useState<CompareChoice | null>(null)
  const [pastSelection, setPastSelection] = useState<Selection>(null)
  /** 비교 목록에서 고른 지운 요소. 이후 장면에 없어 선택할 수 없으므로 목록에서만 눌린 상태로 보인다. */
  const [compareFocus, setCompareFocus] = useState<ElementRef | null>(null)
  /**
   * 병합(M5-8). 미리보기의 결과(고를 것이 남았으면 받는 쪽 작업본)를 읽기 전용으로 그리고, 병합 창은 속성 자리에 둔다.
   * 열 때 비교와 과거 시점은 닫고, 닫으면 열기 전의 시점으로 돌아간다.
   */
  const beforeMerge = useRef<{ past: PastView | null; pastSelection: Selection; level: string; view: View } | null>(null)
  const mergeFlow = useMergeFlow({
    api: server?.api ?? null, live: live ?? null, role: live?.role ?? null,
    onOpenBranch: (branchId) => { if (live) onOpenBranch?.(live.spaceId, branchId) },
    onOpened: () => {
      beforeMerge.current = { past, pastSelection, level: chosenLevel, view: chosenView }
      setPaired(false)
      setCompare(null)
      beforeCompare.current = null
      setPast(null)
      setPastSelection(null)
      setCompareFocus(null)
      setMergeFocus(null)
      setTool({ type: 'select' })
      setDialog(null)
      // 휴대폰에서는 병합 창이 아래 시트에 있으므로 펼쳐 둔다.
      setSheet(true)
      requestAnimationFrame(() => plan.current?.fitAll())
    },
    onClosed: () => {
      const back = beforeMerge.current
      beforeMerge.current = null
      setMergeFocus(null)
      setPaired(false)
      setPast(back?.past ?? null)
      setPastSelection(back?.pastSelection ?? null)
      if (back) {
        setChosenLevel(back.level)
        setView(back.view)
      }
      setSheet(false)
      requestAnimationFrame(() => plan.current?.fitAll())
    },
  })
  const merging = mergeFlow.state
  /**
   * 나란히 비교(VC-8, M5-9). 비교나 병합 화면에서 두 장면을 옆에 두고 시점을 함께 쓴다. 겹쳐 보기와 바꿔 가며 본다.
   * 비교·병합 화면을 닫으면 꺼진다.
   */
  const [paired, setPaired] = useState(false)
  /** 병합 창에서 '자리 보기'로 고른 충돌 묶음이나 문제의 대상. 2D·3D에서 이것만 칠한다. */
  const [mergeFocus, setMergeFocus] = useState<readonly { kind: Kind; id: string }[] | null>(null)
  const mergeShown = merging ? mergeScene(merging.preview) : null
  const mergeOverlay = useMemo(() => {
    if (!merging || !mergeShown) return null
    return mergeFocus
      ? focusMarks(mergeShown, [merging.preview.scenes.ours, merging.preview.scenes.theirs], mergeFocus)
      : mergeMarks(merging.preview)
  }, [merging, mergeShown, mergeFocus])
  /** 2D·3D에 칠할 것: 병합 화면, 비교 화면 순 */
  const overlay = mergeOverlay ?? compare
  const frozenScene: Scene | null = mergeShown ?? compare?.after ?? past?.scene ?? null
  const pair = useMemo(() => {
    if (!paired) return null
    if (merging) return mergePair(merging.preview, merging.direction.target.name, mergeFocus)
    return compare ? comparePair(compare) : null
  }, [paired, merging, mergeFocus, compare])
  const scene = frozenScene ?? snapshot.scene
  const selection = frozenScene ? (pastSelection && findEntity(frozenScene, pastSelection.kind, pastSelection.id) ? pastSelection : null) : snapshot.selection
  /** 끊겼거나 권한이 없거나(M3-14) 과거 시점이거나 비교 중이면 고칠 수 없다. 속성 창, 단축키, 도구를 모두 막는다. */
  const readOnly = (liveState !== undefined && !liveState.canEdit) || frozenScene !== null
  // 잠그기 전에 뜬 알림의 '실행 취소'도 잠긴 동안에는 통하지 않게 한다.
  const frozenNow = useRef(false)
  frozenNow.current = frozenScene !== null
  useEffect(() => {
    editLocks.set(session, () => frozenNow.current)
    return () => { editLocks.delete(session) }
  }, [session])
  // 이 기기의 집은 로그인 상태와 관계없다. 로그인 확인이 끝날 때 편집 화면을 다시 그리지 않게 서버 집에서만 구독한다.
  const account = useStore((live && server?.account) || NO_ACCOUNT)
  const userId = account.status === 'signedIn' ? account.user.id : null
  const memoStore = useMemo(() => (live
    ? createHttpMemoStore({ spaceId: live.spaceId, branch: () => live.branchId, retryFor: 5_000 })
    : memos), [live, memos])
  const role = live?.role ?? null
  /** 볼 권한이 없어진 서버 집. 장면을 보여 주거나 꺼낼 수 있는 것은 모두 감춘다(기준 4). */
  const sealed = liveState?.status === 'forbidden'
  // 편집 중에 읽기 권한으로 바뀌면 편집 연결은 막히지만 마지막 커밋은 볼 수 있다. 막힌 뒤 지금 역할을 물어 보기 화면으로 안내한다.
  const [readerNow, setReaderNow] = useState(false)
  useEffect(() => {
    if (!sealed || !live || !server) return
    let alive = true
    server.api.space(live.spaceId).then((space) => { if (alive) setReaderNow(space.role === 'reader') }, () => {})
    return () => { alive = false }
  }, [sealed, live, server])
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
  if (sealed && compare) setCompare(null)
  useEffect(() => { if (sealed && mergeFlow.state) mergeFlow.close() }, [sealed, mergeFlow.state])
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
    setCompareFocus(null)
    if (frozenScene) setPastSelection(next)
    else session.select(next)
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
  // ── 비교 ──
  /** 비교를 열기 전의 시점. 닫으면 여기로 돌아간다(M5-7 기준 3). */
  const beforeCompare = useRef<{ past: PastView | null; pastSelection: Selection; level: string; view: View } | null>(null)
  const openCompare = (next: CompareView) => {
    if (!compare) beforeCompare.current = { past, pastSelection, level: chosenLevel, view: chosenView }
    setCompare(next)
    setPastSelection(null)
    setCompareFocus(null)
    setTool({ type: 'select' })
    setDialog(null)
    setSheet(false)
    requestAnimationFrame(() => plan.current?.fitAll())
  }
  const closeCompare = () => {
    const back = beforeCompare.current
    beforeCompare.current = null
    setCompare(null)
    setCompareFocus(null)
    setPaired(false)
    setPast(back?.past ?? null)
    setPastSelection(back?.pastSelection ?? null)
    if (back) {
      setChosenLevel(back.level)
      setView(back.view)
    }
    setSheet(false)
    requestAnimationFrame(() => plan.current?.fitAll())
  }
  /** 비교 목록에서 누른 항목으로 간다: 그 요소의 층을 열고 2D에서 고른다. 지운 것은 옛 자리의 유령이 있는 층으로 간다. */
  const goToEntry = (entry: SceneDiffEntry) => {
    if (!compare) return
    const at = sceneOfEntry(compare, entry)
    const target = { kind: entry.kind, id: entry.id } as ElementRef
    const level = levelOfEntity(at, target)
    // 나란히 보면 지운 층도 이전 쪽에서 볼 수 있다.
    if (level && (findEntity(compare.after, 'levels', level) || (paired && findEntity(compare.before, 'levels', level)))) setChosenLevel(level)
    setTool({ type: 'select' })
    if (entry.type === 'removed' || !findEntity(compare.after, entry.kind, entry.id) || entry.kind === 'levels' || entry.kind === 'furnitureVersions') {
      setPastSelection(null)
      setCompareFocus(target)
    } else {
      setPastSelection(target)
      setCompareFocus(null)
    }
    if (chosenView === '3d') setView('plan')
    setSheet(false)
    requestAnimationFrame(() => plan.current?.fitAll())
  }
  /**
   * 병합 창의 충돌 묶음이나 문제의 자리로 간다(M5-4에서 넘긴 것). 대상 전체를 칠하고, 첫 대상의 층을 열어 평면도로 전체 보기를 맞춘다.
   * 묶음 안 벽은 이름이 같을 수 있어 목록 대신 2D 강조로 어느 것인지 보인다.
   */
  const showMergeRefs = (refs: readonly { kind: Kind; id: string }[]) => {
    if (!merging || !mergeShown) return
    const { ours, theirs } = merging.preview.scenes
    setMergeFocus(refs)
    const level = refs.map((r) => [mergeShown, ours, theirs].map((at) => levelOfEntity(at, r)).find((l) => l !== null) ?? null)
      .find((l) => l !== null && findEntity(mergeShown, 'levels', l))
    if (level) setChosenLevel(level)
    const target = refs.find((r) => r.kind !== 'levels' && isSelectable(r.kind) && findEntity(mergeShown, r.kind, r.id))
    setPastSelection(target ? target as ElementRef : null)
    setTool({ type: 'select' })
    if (chosenView === '3d') setView('plan')
    setSheet(false)
    requestAnimationFrame(() => plan.current?.fitAll())
  }
  /** 이 기기의 집의 지금 상태를 사본으로 남긴다. 요소 id가 같아 나중에 이 집과 비교할 수 있다. 이 집은 계속 연다. */
  const makeCopy = async () => {
    try {
      const { scene: now, title: name } = session.getSnapshot()
      const copy = await saveCopy(workspace.platform.documents, { title: name, scene: now })
      notify(`‘${copy.title}’을(를) 만들었습니다. 메뉴의 ‘비교’로 이 집과 견줄 수 있습니다.`, { action: { label: '사본 열기', run: () => { location.hash = routeOf(copy.id) } } })
    } catch (error) {
      notifyError(error)
    }
  }
  useLive(live, { levelId, selection, show, lifecycle: workspace.platform.lifecycle })
  // AI 작업(M4-5). 서버 집은 공간, 이 기기의 집은 집 id로 작업을 나눈다.
  // 신뢰도 낮음 표시(FP-6). 장면의 출처 기록에서 구하므로 따로 저장하지 않는다(state/ai/uncertain.ts).
  const uncertain = useMemo(() => uncertainEmphasis(scene, levelId), [scene, levelId])
  const aiHome = useMemo(() => (live ? { kind: 'server' as const, spaceId: live.spaceId } : { kind: 'local' as const, homeId: snapshot.id }), [live, snapshot.id])
  const presence = usePresence(live, levelId)
  // 3D 시점 보내기와 따라가기(M5-11). 나란히 비교에서는 3D 보기일 때만 3D가 있다.
  const threeShown = !sealed && (pair ? view === '3d' : view !== 'plan')
  useSendViewpoint(live, three, threeShown)
  const follow = useFollow(live, { three, levelId, chooseLevel: setChosenLevel })
  const startFollow = (target: FollowTarget) => {
    follow.start(target)
    if (!threeShown) {
      setSheet(false)
      setView(wide && !pair ? 'split' : '3d')
    }
  }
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
  const undoAction = () => undoNotice(session)
  const deleteSelection = () => {
    if (!selection || readOnly) return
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
    follow.stop()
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

  // ── 메모 ──
  /**
   * 메모 목록에서 누른 곳으로 간다(M3-15 기준 3): 그 층을 열고 대상을 고른 뒤 3D 걷기로 그 위치를 바라본다.
   * 지금 브랜치에 대상이 없으면(다른 브랜치에만 있거나 지워짐) '대상 없음'을 알리고 마지막으로 알던 위치로 간다.
   */
  const goToMemo = (navigation: MemoNavigation) => {
    follow.stop()
    setDialog(null)
    setPast(null)
    setCompare(null)
    mergeFlow.close()
    const now = session.getSnapshot().scene
    const { target } = navigation.memo
    const found = target.kind === 'home' ? null : placeOf(now, target)
    const missing = target.kind !== 'home' && found === null
    const at = found?.place ? { levelId: found.place.levelId, point: found.place.point } : navigation.at
    if (missing) notify('대상 없음: 메모를 단 것이 지금 브랜치에 없습니다. 다른 브랜치에만 있거나 지워졌습니다.' + (at ? ' 마지막으로 알던 위치로 갑니다.' : ''), { error: true })
    session.select(found ? selectionOfTarget(target) : null)
    if (!at || !hasLevel(now, at.levelId)) return
    setChosenLevel(at.levelId)
    three.set({ mode: 'first-person', viewpoint: viewpointToward(now, at.levelId, at.point) })
    entered.current = true
    setSheet(false)
    setView(wide ? 'split' : '3d')
  }
  // 모든 메모 화면에서 누르고 이 집을 열었으면 그 메모로 간다.
  const jumpKey = live ? `server:${live.spaceId}/${live.branchId}` : `home:${snapshot.id}`
  const jump = useStore(memoJump)
  useEffect(() => {
    if (!jump || jump.key !== jumpKey) return
    memoJump.set(null)
    if (Date.now() - jump.at <= MEMO_JUMP_MS) goToMemo(jump.navigation)
  }, [jump, jumpKey])

  // ── 단축키 ──
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isTextInput(event.target) || document.querySelector('dialog[open]')) return
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      // 한글 입력 상태에서도 통하도록 글자가 아니라 키의 위치를 본다.
      if (event.code !== 'KeyZ' && !(event.code === 'KeyY' && !event.shiftKey)) return
      event.preventDefault()
      // 과거 시점이나 고칠 수 없는 상태에서는 지금 장면을 바꾸는 단축키가 통하지 않는다.
      if (readOnly) return
      if (event.code === 'KeyZ') (event.shiftKey ? session.redo : session.undo)()
      else session.redo()
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && selection && !readOnly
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
  const guideCard = guide && current && !readOnly && <Guide list={steps} current={current} actions={guideActions} />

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
        <TitleInput title={title} onRename={session.rename} readOnly={readOnly}
          hint={merging ? '병합을 확인하는 동안에는 이름을 바꿀 수 없습니다' : compare ? '비교하는 동안에는 이름을 바꿀 수 없습니다' : past ? '과거 시점에서는 이름을 바꿀 수 없습니다' : readOnly ? '지금은 이 집을 고칠 수 없어 이름도 바꿀 수 없습니다' : undefined} />
        {!sealed && <div className="segments views" role="group" aria-label="보기">
          <button type="button" aria-pressed={pair ? view !== '3d' : view === 'plan'} onClick={() => setView('plan')}>평면도</button>
          {wide && !pair && <button type="button" aria-pressed={view === 'split'} onClick={() => setView('split')}>나란히</button>}
          <button type="button" aria-pressed={view === '3d'} onClick={() => { setSheet(false); setView('3d') }}>3D</button>
        </div>}
        {liveState ? <LiveStatus live={liveState} /> : (
          <p className="save" role="status" data-state={temporary ? 'temporary' : save.type}>{temporary ? '저장 안 함' : saveText[save.type]}</p>
        )}
        {live && <PeopleMenu users={presence.users} sights={presence.sights} follow={{ ...follow, start: startFollow }} />}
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
        {!live && <AgentMenu session={session} snapshot={snapshot} onShow={show} readOnly={frozenScene !== null} />}
        {!sealed && <>
        <button type="button" className="icon undo" aria-label="실행 취소" title={undo ? `실행 취소: ${undo}` : '실행 취소'} disabled={!undo || readOnly} onClick={session.undo}><Icon name="undo" /></button>
        <button type="button" className="icon" aria-label="다시 실행" title={redo ? `다시 실행: ${redo}` : '다시 실행'} disabled={!redo || readOnly} onClick={session.redo}><Icon name="redo" /></button>
        </>}
        <Menu label="메뉴" className="end" button={<Icon name="menu" />}>
          {(close) => (
            <>
              {live && server && !sealed && <button type="button" onClick={() => { close(); setDialog({ type: 'history' }) }}>이력: 커밋, 브랜치, 되돌리기</button>}
              {!sealed && <button type="button" disabled={merging !== null} title={merging ? '병합 화면을 닫은 뒤에 비교할 수 있습니다' : undefined}
                onClick={() => { close(); setDialog({ type: 'compare' }) }}>{live ? '비교: 두 시점의 차이' : '비교: 이 집과 사본'}</button>}
              {!live && <button type="button" onClick={() => { close(); void makeCopy() }}>사본 만들기</button>}
              {!live && <button type="button" onClick={() => { close(); setDialog({ type: 'merge-local' }) }}>병합</button>}
              {live && server && role === 'owner' && !sealed && <button type="button" onClick={() => { close(); setDialog({ type: 'share' }) }}>공유: 링크와 구성원</button>}
              {!sealed && (!live || role !== 'reader') && <button type="button" onClick={() => { close(); setDialog({ type: 'memos' }) }}>메모</button>}
              {live && server && !sealed && role !== 'reader' && <button type="button" onClick={() => { close(); setDialog({ type: 'batches' }) }}>에이전트가 바꾼 것</button>}
              {live && server && !sealed && <button type="button" onClick={() => { close(); setDialog({ type: 'tokens' }) }}>에이전트 토큰</button>}
              {!sealed && <button type="button" onClick={() => { close(); setDialog({ type: 'ai' }) }}>AI 작업과 사용량</button>}
              {!sealed && <button type="button" onClick={() => { close(); setSheet(false); setDialog({ type: 'capture', screen: threeViewSize() }) }}>이미지·PDF로 저장</button>}
              {!live && <button type="button" onClick={() => { close(); void onExport() }}>백업 파일로 내보내기</button>}
              {!sealed && <button type="button" onClick={() => { close(); changeSettings({ guide: !guide }); setSkipped([]) }}>{guide ? '다음 할 일 안내 끄기' : '다음 할 일 안내 켜기'}</button>}
              {!live && agent && <button type="button" onClick={() => { close(); agent.dialog.set(true) }}>에이전트 연결</button>}
              <button type="button" onClick={() => { close(); setDialog({ type: 'licenses' }) }}>오픈소스 라이선스</button>
              {live && server && role === 'owner' && !sealed && <button type="button" className="danger" onClick={() => { close(); setDialog({ type: 'trash' }) }}>이 집 지우기</button>}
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
      <div className="editor-notices">
      {live && liveState && (
        <LiveNotices live={liveState} controls={live} title={title} saver={workspace.platform.saver} onLeave={onLeave} onSignIn={onSignIn}
          onOpenBranch={onOpenBranch && ((branchId) => onOpenBranch(live.spaceId, branchId))} />
      )}
      {live && !sealed && <FollowNotice follow={follow} />}
      {merging ? <MergeBanner state={merging} onClose={mergeFlow.close} pair={<PairToggle paired={paired} onChange={setPaired} />} />
        : compare ? <CompareBanner view={compare} onChange={() => setDialog({ type: 'compare' })} onClose={closeCompare} pair={<PairToggle paired={paired} onChange={setPaired} />} />
        : past && <PastBanner past={past} onClose={() => { setPast(null); setPastSelection(null) }} onHistory={() => setDialog({ type: 'history' })} />}
      </div>

      {live && liveState?.status === 'forbidden' ? (
        <ForbiddenScreen live={liveState} controls={live} title={title} saver={workspace.platform.saver} onLeave={onLeave}
          onView={readerNow ? () => { location.hash = viewRouteOf(live.spaceId) } : undefined} />
      ) : (<>
      <div className="stage">
        {pair ? (
          <PairStage pair={pair} view={view === '3d' ? '3d' : 'plan'} levelId={pairLevel(pair, chosenLevel, levelId)}
            onLevel={(id) => { select(null); setChosenLevel(id) }}
            selected={compareFocus ?? pastSelection} three={three} onMode={setMode} onOwnMove={follow.stop} underlayUrl={getImage} underlayOpacity={underlayOpacity} planRef={plan}
            onSelect={(next, side) => {
              // 이전 쪽에만 있는 것(지운 것)은 이후 장면에서 고를 수 없으므로 목록에서 눌린 것처럼 둔다.
              if (side === 'before' && next && frozenScene && !findEntity(frozenScene, next.kind, next.id)) {
                setPastSelection(null)
                setCompareFocus(next)
              } else select(next)
            }} />
        ) : <>
        <div className="pane plan" hidden={view === '3d'}>
          <Guard what="평면도">
          {underlay && underlayUrl === undefined ? <p className="part-message" role="status">평면도를 불러오는 중입니다…</p> : (
            <PlanEditor ref={plan} scene={scene} levelId={levelId} selection={selection} onSelect={select}
              tool={tool.type === 'wall' ? { type: 'wall', thickness } : tool} onExitTool={() => setTool({ type: 'select' })} detailsShown={sheet && sheetLayout}
              onChange={(changes, { label }) => onArrange(changes, label)} readOnly={readOnly} onMoving={sendMoving} ghosts={overlay ? overlay.ghosts : live ? presence.ghosts : undefined}
              snap={{ enabled: snap }} underlayUrl={getImage} underlayOpacity={underlayOpacity}
              emphasis={overlay ? overlay.emphasis : uncertain.length > 0 ? uncertain : undefined}>
              {live && !overlay && <PresenceLayer marks={presence.plan} onCursor={(point) => live.client.presence.setLocal({ cursor: point })} />}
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
                readOnly={readOnly} onMoving={sendMoving} ghosts={overlay ? overlay.ghosts : live ? presence.ghosts : undefined}
                marks={live && !overlay ? presence.three : undefined} emphasis={overlay?.emphasis}
                viewers={live && !overlay ? presence.viewers : undefined} onOwnMove={follow.stop} />
            </LazyPart>
          </div>
        )}
        </>}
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
          {merging ? <><b>병합</b><span>{sheet ? '닫기' : `충돌 ${merging.preview.conflicts.length}개 · 병합 창 열기`}</span></>
            : compare ? <><b>비교 목록</b><span>{sheet ? '닫기' : `달라진 것 ${compare.entries.length}개`}</span></>
            : <><b>{name ?? '층 설정'}</b><span>{sheet ? '닫기' : name ? '이름·크기·색 고치기' : '천장 높이'}</span></>}
        </button>
        {guideCard}
        {wallOptions && <div className="wall-options">{wallOptions}</div>}
        {/* 고칠 수 없으면 속성을 보기만 한다(M3-14에서 넘어온 것: 브랜치가 지워졌거나 새 버전이 필요할 때도). 층 고르기와 사진 보기는 된다. */}
        <div className="side-body">
          {/* 다른 것을 고르면 새로 그린다. */}
          <Guard key={merging ? 'merge' : compare ? 'compare' : selection ? `${selection.kind}:${selection.id}` : levelId} what={merging ? '병합 창' : compare ? '비교 목록' : '속성'}>
          {merging ? (
            <MergeSidePanel flow={mergeFlow} blockedReason={liveState ? mergeBlockedReason({ ...liveState, role, comparing: false }) : null}
              onShowConflict={(conflict) => showMergeRefs(conflictRefs(conflict))} onShowIssue={(issue) => showMergeRefs(issueRefs(issue))}
              onShowEntity={(ref) => showMergeRefs([ref])} />
          ) : compare ? (
            <ComparePanel view={compare} selected={compareFocus ?? selection} onSelect={goToEntry} paired={pair !== null} />
          ) : selection ? (
            <>
              <h2>{name}</h2>
              <Properties furniture={furniture} scene={scene} levelId={levelId} selection={selection} apply={apply} images={images} photoProgress={photoProgress}
                onAddPhotos={(roomId) => void choosePhotos(roomId)} onDelete={deleteSelection}
                onOpenPhoto={(roomId, photoId) => setDialog({ type: 'photo', roomId, photoId })}
                onColorFromPhoto={(roomId, surface) => setDialog({ type: 'color', roomId, surface })} readOnly={readOnly}
                roomColorAi={readOnly || sealed ? undefined : (roomId, surface) => (
                  <PhotoColorAiAction server={server} home={aiHome} roomId={roomId} images={photosToSend(scene, roomId)} readOnly={readOnly}
                    onStart={(request) => setDialog({ type: 'ai-start', request })} onPickFromPhoto={() => setDialog({ type: 'color', roomId, surface })}
                    onSignIn={onSignIn ?? (server && (() => void server.account.signIn()))} />
                )} />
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
              <fieldset className="properties" disabled={readOnly}>
                <LevelFields key={levelId} scene={scene} levelId={levelId} apply={apply} />
              </fieldset>
              <p className="hint">벽, 문, 방, 설비를 누르면 여기에서 크기와 이름을 고칠 수 있습니다.</p>
              {uncertain.length > 0 && (
                <p className="hint ai-uncertain-hint">자주색 점무늬 {uncertain.length}개는 AI가 넣은 것 가운데 확인이 필요한 것(신뢰도가 낮거나 설비)입니다. 확인하고 고치면 표시가 사라집니다.</p>
              )}
              {underlay && !readOnly && !sealed && (
                <FloorplanAiAction server={server} home={aiHome} underlay={underlay} readOnly={readOnly}
                  onStart={(request) => setDialog({ type: 'ai-start', request })} onDrawWalls={() => chooseTool({ type: 'wall' })}
                  onSignIn={onSignIn ?? (server && (() => void server.account.signIn()))} />
              )}
            </>
          )}
          </Guard>
        </div>
      </aside>
      </>)}

      {!sealed && <AiFinishedNotices server={server} home={aiHome} onResult={(jobId) => setDialog({ type: 'ai-result', jobId })} />}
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
            ai={{ server, home: aiHome, onSignIn: onSignIn ?? (server && (() => void server.account.signIn())) }}
            onPlace={(request) => void startPlacing(request)} onReplace={onReplaceChosen} onClose={() => setDialog(null)} />
        )}
        {dialog?.type === 'photo' && findEntity(scene, 'rooms', dialog.roomId) && (
          <PhotoViewer photos={photosOf(scene, dialog.roomId)} start={dialog.photoId} room={scene.rooms[dialog.roomId]!.name || '방'} images={images}
            onClose={() => setDialog(null)} onDelete={readOnly ? undefined : (id) => {
              session.edit([{ type: 'remove', kind: 'photos', id }], '사진 지우기')
              notify('사진을 지웠습니다.', { action: undoAction() })
              if (photosOf(session.getSnapshot().scene, dialog.roomId).length === 0) setDialog(null)
            }} />
        )}
        {dialog?.type === 'color' && findEntity(scene, 'rooms', dialog.roomId) && (
          <PhotoColorPicker scene={scene} roomId={dialog.roomId} surface={surfaceName(dialog.surface)} images={images}
            suggestion={savedPhotoColor(aiHome, dialog.roomId, SURFACE_KEYS[dialog.surface], aiScope(aiHome, userId))}
            onClose={() => setDialog(null)} onAdd={() => void choosePhotos(dialog.roomId)} onPick={(color) => {
              apply((s) => ({ changes: updateEntity(s, 'rooms', dialog.roomId, { [dialog.surface]: color }) }), `${surfaceName(dialog.surface)} 색 바꾸기`)
              setDialog(null)
            }} />
        )}
        {dialog?.type === 'history' && live && liveState && server && (
          <HistoryDialog api={server.api} live={live} liveState={liveState} role={role} viewing={past?.commit.id ?? null} comparing={compare !== null} merging={merging !== null}
            mergeBlocked={mergeBlockedReason({ ...liveState, role, comparing: compare !== null })}
            onMerge={(direction) => void mergeFlow.start(direction)}
            onView={(next) => {
              // 과거 시점을 열면 병합 화면은 닫는다.
              if (next && merging) mergeFlow.close()
              // 과거 시점을 열면 비교는 닫는다. 비교를 닫을 때 돌아갈 곳도 그 과거 시점이 된다.
              if (next) {
                setCompare(null)
                beforeCompare.current = null
              }
              setPast(next)
              setPastSelection(null)
              setTool({ type: 'select' })
              // 과거 시점을 보는 동안에는 창을 닫아 화면을 보이게 한다. 위의 알림 줄에서 다시 열거나 닫는다.
              if (next) setDialog(null)
            }}
            onSwitchBranch={(branchId) => {
              setDialog(null)
              onOpenBranch?.(live.spaceId, branchId)
            }} onClose={() => setDialog(null)} />
        )}
        {dialog?.type === 'compare' && (live && server ? (
          <CompareSetup api={server.api} spaceId={live.spaceId} initial={compareChoice}
            // 작업본은 편집할 수 있는 사람만 고른다(계획 2.4). 고르는 때의 장면을 쥐므로 그 뒤의 편집은 비교에 들지 않는다.
            work={role !== 'reader' ? { branchId: live.branchId, scene: () => session.getSnapshot().scene } : null}
            onCompare={(view, choice) => { setCompareChoice(choice); openCompare(view) }} onClose={() => setDialog(null)} />
        ) : !live && (
          <LocalCompareSetup documents={workspace.platform.documents} homeId={snapshot.id} title={title} scene={() => session.getSnapshot().scene}
            onCompare={openCompare} onClose={() => setDialog(null)} />
        ))}
        {dialog?.type === 'merge-local' && (
          // 이 기기의 집은 이력이 없어 병합하지 않는다(계획 2.8, 결정 5). 비교는 사본과 한다.
          <Modal title="병합" onClose={() => setDialog(null)} actions={(
            <>
              <button type="button" onClick={() => setDialog(null)}>닫기</button>
              {!temporary && (
                <button type="button" className="main" onClick={() => {
                  setDialog(null)
                  notify(`목록에서 ‘${title}’의 ‘서버로 옮기기’를 누르면 서버로 옮깁니다. 로그인이 필요합니다.`)
                  onLeave()
                }}>서버로 옮기러 가기</button>
              )}
            </>
          )}>
            <p>병합은 서버로 옮긴 집에서 할 수 있습니다. 이 기기의 집은 커밋과 브랜치 같은 이력이 없기 때문입니다.</p>
            <p className="hint">이 기기에서는 ‘사본 만들기’로 사본을 만들어 고친 뒤 ‘비교: 이 집과 사본’으로 차이를 볼 수 있습니다.</p>
          </Modal>
        )}
        {dialog?.type === 'share' && live && server && (
          <ShareDialog api={server.api} spaceId={live.spaceId} title={title} me={userId} onClose={() => setDialog(null)} />
        )}
        {dialog?.type === 'memos' && (
          <MemoDialog store={memoStore} homeId={live ? live.spaceId : snapshot.id} title={title} scene={scene} selection={frozenScene ? null : selection}
            permissions={live ? memoPermissions(userId, role) : undefined} canWrite={!frozenScene && (!live || (role !== 'reader' && liveState?.status !== 'forbidden'))}
            onNavigate={goToMemo} onClose={() => setDialog(null)} />
        )}
        {dialog?.type === 'batches' && live && server && (
          <AgentBatchesDialog api={server.api} spaceId={live.spaceId} branchId={live.branchId} me={userId} role={role} frozen={frozenScene !== null} onClose={() => setDialog(null)} />
        )}
        {dialog?.type === 'tokens' && live && server && (
          <AgentTokensDialog api={server.api} homes={{ [live.spaceId]: title }} currentSpaceId={live.spaceId} onClose={() => setDialog(null)} />
        )}
        {isAiDialog(dialog) && !sealed && (
          <AiDialogs dialog={dialog} server={server} home={aiHome} session={session} scene={scene} levelId={levelId} images={images}
            readOnly={readOnly} onDialog={setDialog} onSignIn={onSignIn ?? (server && (() => void server.account.signIn()))} />
        )}
        {dialog?.type === 'trash' && live && server && (
          <TrashSpaceDialog title={title} onClose={() => setDialog(null)} onDelete={async () => {
            try {
              const purgeAfter = await server.api.deleteSpace(live.spaceId)
              notify(`‘${title}’을(를) 휴지통에 넣었습니다. ${new Date(purgeAfter).toLocaleDateString('ko-KR')}까지 첫 화면의 ‘지운 집’에서 복구할 수 있습니다.`)
              location.hash = routeOf(null)
            } catch (error) {
              notify(serverMessage(error), { error: true })
            }
          }} />
        )}
      </DialogGuard>
      {mergeFlow.committing && merging && liveState && (
        <CommitSourceDialog flow={mergeFlow} blockedReason={mergeBlockedReason({ ...liveState, role, comparing: false })} />
      )}
      {mergeFlow.question && live && <DeleteBranchQuestion flow={mergeFlow} editing={live.branchId} />}
    </div>
  )
}

/** 서버 집 지우기(소유자). 바로 지우지 않고 휴지통에 넣으며, 구성원의 연결도 닫힌다. */
function TrashSpaceDialog({ title, onDelete, onClose }: { title: string; onDelete(): Promise<void>; onClose(): void }) {
  const [busy, setBusy] = useState(false)
  return (
    <Modal title={`‘${title}’을(를) 지울까요?`} onClose={onClose} actions={(
      <>
        <button type="button" autoFocus onClick={onClose}>취소</button>
        <button type="button" className="danger" disabled={busy} onClick={() => {
          setBusy(true)
          void onDelete().finally(() => setBusy(false))
        }}>휴지통에 넣기</button>
      </>
    )}>
      <p>모든 구성원이 이 집을 더 볼 수 없게 되고, 공유 링크도 열리지 않습니다. 정해진 기간 안에는 첫 화면의 ‘지운 집’에서 복구할 수 있습니다.</p>
    </Modal>
  )
}

function TitleInput({ title, onRename, readOnly = false, hint }: { title: string; onRename(title: string): void; readOnly?: boolean; hint?: string | undefined }) {
  // 적는 동안 에이전트가 이름을 바꿔도 적던 글을 지킨다. 적지 않는 동안에는 언제나 지금 이름을 보여준다.
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft?.trim()) onRename(draft)
    setDraft(null)
  }
  return (
    <input className="title" aria-label="집 이름" value={draft ?? title} maxLength={MAX_TITLE} readOnly={readOnly}
      title={readOnly ? hint : undefined} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') e.currentTarget.blur()
        else if (e.key === 'Escape') setDraft(null)
      }} />
  )
}
