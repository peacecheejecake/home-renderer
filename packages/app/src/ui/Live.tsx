import type { PresenceSight, PresenceUser } from '@home-renderer/collab'
import type { PresenceMark as PlanMark } from '@home-renderer/editor-2d'
import type { BodyGhost, PresenceMark as SceneMark } from '@home-renderer/renderer-3d'
import type { FileSaver, Lifecycle } from '@home-renderer/platform'
import type { ElementRef, Selection, Viewpoint } from '@home-renderer/scene-core'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { FollowController, type FollowTarget } from '../state/follow.ts'
import { Store, useStore } from '../state/store.ts'
import type { ThreeState } from './ThreePane.tsx'
import { downloadUnsent } from '../browser.ts'
import type { LiveControls, LiveSnapshot } from '../state/server/live-session.ts'
import { blockedText, statusLabel, strandedText, upcomingText, upcomingTitle } from '../state/server/live-text.ts'
import { Menu } from './Menu.tsx'
import { notify, notifyError } from './toasts.tsx'
import { OUTDATED } from '../state/server/outdated.ts'

/** 화면을 가렸다가 이만큼 지나 다시 보이면 연결된 것으로 보여도 새로 연결한다(휴대폰 화면 끄기, 기준 5). */
const STALE_AFTER_HIDDEN_MS = 3_000

/** 다른 사람이 끄는 것과 커서는 자주 바뀌므로 한 프레임에 한 번만 다시 그린다. */
function usePresenceTick(live: LiveControls | undefined): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!live) return
    let frame = 0
    const bump = () => {
      if (frame) return
      frame = requestAnimationFrame(() => { frame = 0; setTick((t) => t + 1) })
    }
    const stopPresence = live.client.presence.on(bump)
    const stopClient = live.client.on((event) => { if (event.type === 'change' || event.type === 'status') bump() })
    return () => { stopPresence(); stopClient(); cancelAnimationFrame(frame) }
  }, [live])
  return tick
}

export interface PresenceView {
  /** 평면도의 다른 사람 커서·선택(editor-2d PresenceLayer) */
  plan: PlanMark[]
  /** 3D의 다른 사람 선택(renderer-3d SceneView marks) */
  three: SceneMark[]
  /** 다른 사람이 끄는 중인 물체(PlanEditor·SceneView ghosts) */
  ghosts: BodyGhost[]
  /** 지금 층에 있는 다른 사람의 3D 시점(미니맵 viewers, SceneView viewers. M5-11) */
  viewers: SightMark[]
  /** 모든 층의 다른 사람 3D 시점. 따라가기 목록에 쓴다. */
  sights: PresenceSight[]
  users: PresenceUser[]
}

/** 다른 사람의 시점. editor-2d의 MinimapViewer, renderer-3d의 PresenceViewer와 같은 모양이다. */
export interface SightMark {
  key: string
  name: string | null
  color: string
  viewpoint: Viewpoint
}

const EMPTY: PresenceView = { plan: [], three: [], ghosts: [], viewers: [], sights: [], users: [] }

/** 접속 상태를 화면 부품의 모양으로 바꾼다. 지금 층의 것만 */
export function usePresence(live: LiveControls | undefined, levelId: string): PresenceView {
  const tick = usePresenceTick(live)
  return useMemo(() => {
    if (!live) return EMPTY
    const { presence } = live.client
    const plan = new Map<string, PlanMark>()
    for (const c of presence.cursors(levelId)) plan.set(c.clientId, { key: c.clientId, name: c.name, color: c.color, cursor: c.point })
    const three: SceneMark[] = []
    for (const s of presence.selections(levelId)) {
      const selection = s.selection as NonNullable<Selection>
      const old = plan.get(s.clientId)
      plan.set(s.clientId, { ...(old ?? { key: s.clientId, name: s.name, color: s.color }), selection })
      three.push({ key: s.clientId, name: s.name, color: s.color, selection })
    }
    const sights = presence.viewpoints()
    const viewers = sights.filter((s) => s.viewpoint.levelId === levelId).map(({ clientId, name, color, viewpoint }) => {
      const { mode: _, ...view } = viewpoint
      return { key: clientId, name, color, viewpoint: view }
    })
    return { plan: [...plan.values()], three, ghosts: presence.ghosts(levelId), viewers, sights, users: presence.users() }
  }, [live, levelId, tick])
}

/**
 * 서버 집에서만 하는 일: 사건 알림, 내 접속 상태 보내기, 화면이 다시 보이거나 온라인이 되면 다시 연결하기.
 * 이 기기의 집(live 없음)에서는 아무것도 하지 않는다.
 */
export function useLive(live: LiveControls | undefined, { levelId, selection, show, lifecycle }: {
  levelId: string
  selection: Selection
  show(target: ElementRef): void
  /** 화면이 가려지거나 다시 보일 때(platform). */
  lifecycle: Lifecycle
}) {
  const onNotice = useEffectEvent((text: string, error: boolean, target: ElementRef | undefined) => {
    notify(text, { error, ...(target && { action: { label: '이동', run: () => show(target) } }) })
  })
  useEffect(() => live?.onNotice((n) => onNotice(n.text, n.error ?? false, n.target)), [live])

  useEffect(() => { live?.client.presence.setLocal({ levelId }) }, [live, levelId])
  const selected = selection && isPresenceKind(selection.kind) ? selection : null
  const key = selected ? `${selected.kind}:${selected.id}` : ''
  useEffect(() => { live?.client.presence.setLocal({ selection: selected }) }, [live, key])

  useEffect(() => {
    if (!live) return
    let hiddenAt: number | null = null
    const stopPause = lifecycle.onPause(() => {
      hiddenAt = Date.now()
      // 내 커서와 끄던 것은 화면을 가린 동안 다른 사람에게 남지 않게 지운다.
      live.client.presence.setLocal({ cursor: null, moving: [] })
    })
    const stopResume = lifecycle.onResume(({ restored }) => {
      if (restored) return live.reconnect(true)
      const stale = hiddenAt !== null && Date.now() - hiddenAt > STALE_AFTER_HIDDEN_MS
      hiddenAt = null
      live.reconnect(stale)
    })
    const onOnline = () => live.reconnect(false)
    window.addEventListener('online', onOnline)
    return () => {
      stopPause()
      stopResume()
      window.removeEventListener('online', onOnline)
    }
  }, [live, lifecycle])
}

/**
 * 내 3D 시점을 접속 상태로 보낸다(M5-11). 3D 화면이 보일 때만 보내고, 닫으면 지운다.
 * 시점은 움직이는 동안 프레임마다 바뀌지만 접속 상태가 sendIntervalMs마다 마지막 것만 보낸다.
 */
export function useSendViewpoint(live: LiveControls | undefined, three: Store<ThreeState>, shown: boolean) {
  useEffect(() => {
    if (!live) return
    const presence = live.client.presence
    if (!shown) {
      presence.setLocal({ viewpoint: null })
      return
    }
    const send = () => {
      const { mode, viewpoint } = three.get()
      presence.setLocal({ viewpoint: viewpoint ? { ...viewpoint, mode } : null })
    }
    send()
    const stop = three.subscribe(send)
    return () => {
      stop()
      presence.setLocal({ viewpoint: null })
    }
  }, [live, three, shown])
}

export interface Follow {
  target: FollowTarget | null
  start(target: FollowTarget): void
  /** 그만 따라간다. 내가 움직였거나 보기 방법을 바꿨을 때 부른다. 따라가지 않으면 아무것도 하지 않는다. */
  stop(): void
}

/** 다른 사람의 시점 따라가기(M5-11, RT-4). 규칙은 state/follow.ts의 FollowController에 있다. */
export function useFollow(live: LiveControls | undefined, { three, levelId, chooseLevel }: {
  three: Store<ThreeState>
  levelId: string
  chooseLevel(levelId: string): void
}): Follow {
  const level = useRef(levelId)
  const choose = useEffectEvent((id: string) => chooseLevel(id))
  const lost = useEffectEvent((who: FollowTarget) => {
    notify(`${who.name ?? '이름 없음'} 님이 3D 화면을 닫았거나 나가서 따라가기를 멈췄습니다.`)
  })
  const controller = useMemo(() => live && new FollowController({
    presence: live.client.presence, three, level: () => level.current, chooseLevel: (id) => choose(id), onLost: (who) => lost(who),
  }), [live, three])
  useEffect(() => () => controller?.stop(), [controller])
  useEffect(() => {
    level.current = levelId
    controller?.levelChanged(levelId)
  }, [controller, levelId])
  const target = useStore(controller?.target ?? NO_TARGET)
  return {
    target,
    start: (next) => controller?.start(next),
    stop: () => controller?.stop(),
  }
}

const NO_TARGET = new Store<FollowTarget | null>(null)

/** 따라가는 동안 위쪽에 보이는 안내(M5-11). */
export function FollowNotice({ follow }: { follow: Follow }) {
  if (!follow.target) return null
  return (
    <div className="notice follow" role="status">
      <p><b>{follow.target.name ?? '이름 없음'} 님의 시점을 따라가는 중입니다.</b> 화면을 움직이면 멈춥니다.</p>
      <div><button type="button" onClick={follow.stop}>그만 따라가기</button></div>
    </div>
  )
}

const PRESENCE_KINDS = new Set(['levels', 'walls', 'openings', 'dividers', 'rooms', 'fixtures', 'placements'])
const isPresenceKind = (kind: string): kind is 'walls' => PRESENCE_KINDS.has(kind)

/** 위쪽 막대의 연결 표시(기준 2). 이 기기의 집의 '저장됨' 자리에 둔다. */
export function LiveStatus({ live }: { live: LiveSnapshot }) {
  const label = statusLabel(live, live.signedOut)
  return <p className="save live" role="status" data-state={label.tone} title={label.detail} aria-label={`${label.text}. ${label.detail}`}>{label.text}</p>
}

/**
 * 접속자 목록(RT-2). 같은 사람의 탭 여러 개는 한 사람으로 묶는다.
 * 3D를 보고 있는 다른 사람에게는 따라가기 단추를 둔다(M5-11). 탭이 여럿이면 3D를 보는 마지막 탭을 따라간다.
 */
export function PeopleMenu({ users, sights = [], follow }: { users: readonly PresenceUser[]; sights?: readonly PresenceSight[]; follow?: Follow | undefined }) {
  if (users.length === 0) return null
  return (
    <Menu label={`접속 중 ${users.length}명`} className="people" button={(
      <span className="people-dots" aria-hidden="true">
        {users.slice(0, 4).map((u) => <span key={u.userId} className="person-dot" style={{ background: u.color }}>{(u.name ?? '?').slice(0, 1)}</span>)}
        {users.length > 4 && <span className="person-more">+{users.length - 4}</span>}
      </span>
    )}>
      {(close) => (
        <>
          <p className="menu-title">접속 중 {users.length}명</p>
          <ul className="people-list" aria-label="접속자 목록">
            {users.map((u) => {
              const sight = u.self ? undefined : sights.findLast((s) => s.userId === u.userId)
              const following = !!follow?.target && u.tabs.some((t) => t.clientId === follow.target!.clientId)
              return (
                <li key={u.userId}>
                  <span className="person-dot" style={{ background: u.color }} aria-hidden="true" />
                  <span>{u.name ?? '이름 없음'}{u.self ? ' (나)' : ''}{u.tabs.length > 1 ? ` · 탭 ${u.tabs.length}개` : ''}</span>
                  {follow && following && (
                    <button type="button" className="follow" aria-pressed="true" onClick={() => { close(); follow.stop() }}>그만 따라가기</button>
                  )}
                  {follow && !following && sight && (
                    <button type="button" className="follow" aria-pressed="false" aria-label={`${u.name ?? '이름 없음'} 님 시점 따라가기`}
                      onClick={() => { close(); follow.start({ clientId: sight.clientId, name: sight.name }) }}>따라가기</button>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </Menu>
  )
}

/** 보낼 수 없게 된 변경의 처리(파일로 저장, 되돌리기 전 브랜치로 옮기기, 버리기). 조용히 버리지 않는다(M3-8 기준 6). */
function StrandedActions({ live, controls, title, saver, onOpenBranch }: {
  live: LiveSnapshot
  controls: LiveControls
  title: string
  saver: FileSaver
  onOpenBranch?: ((branchId: string) => void) | undefined
}) {
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const [saved, setSaved] = useState(false)
  if (live.stranded === 0 || !live.strandedReason) return null
  const move = async () => {
    setBusy(true)
    try {
      const result = await controls.moveStranded()
      const parts = [`보내지 못한 변경 ${result.moved}개를 되돌리기 전 브랜치로 옮겼습니다.`]
      if (result.waiting > 0) parts.push(`${result.waiting}개는 그 브랜치를 열면 이어서 보냅니다.`)
      if (result.kept > 0) parts.push(`${result.kept}개는 그 브랜치에도 맞지 않아 남겼습니다. 파일로 저장하거나 버려 주세요.`)
      notify(parts.join(' '), {
        error: result.kept > 0,
        ...(onOpenBranch && { action: { label: '그 브랜치 열기', run: () => onOpenBranch(result.branchId) } }),
      })
    } catch (error) {
      notifyError(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="notice stranded" role="alert">
      <p><b>보내지 못한 변경</b> {strandedText(live.stranded, live.strandedReason, live.canMove, live.strandedCause ?? undefined)}</p>
      <div>
        <button type="button" disabled={busy} onClick={() => {
          downloadUnsent(saver, controls.exportStranded(), title)
          setSaved(true)
        }}>파일로 저장</button>
        {live.canMove && <button type="button" disabled={busy} onClick={() => void move()}>되돌리기 전 브랜치로 옮기기</button>}
        {asking ? (
          <>
            <span>{saved ? '저장한 파일은 남습니다. 버릴까요?' : '파일로 저장하지 않았습니다. 정말 버릴까요?'}</span>
            <button type="button" className="danger" disabled={busy} onClick={() => { setAsking(false); void controls.discardStranded() }}>버리기</button>
            <button type="button" onClick={() => setAsking(false)}>그만두기</button>
          </>
        ) : <button type="button" className="danger" disabled={busy} onClick={() => setAsking(true)}>버리기</button>}
      </div>
    </div>
  )
}

/** 편집 화면 위쪽에 계속 보이는 실시간 편집 안내: 예고, 새 버전, 로그인 풀림, 브랜치 없음, 보내지 못한 변경 */
export function LiveNotices({ live, controls, title, saver, onLeave, onSignIn, onOpenBranch }: {
  live: LiveSnapshot
  controls: LiveControls
  title: string
  saver: FileSaver
  onLeave(): void
  onSignIn?: (() => void) | undefined
  onOpenBranch?: ((branchId: string) => void) | undefined
}) {
  const [, setNow] = useState(0)
  const { upcoming } = live
  useEffect(() => {
    if (!upcoming) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [upcoming])
  const blocked = live.status === 'forbidden' ? null : blockedText(live.status)
  return (
    <div className="live-notices">
      {upcoming && (
        <div className="notice upcoming" role="alert">
          <p><b>{upcomingTitle(upcoming.action, upcoming.cause)}</b> {upcomingText(upcoming.action, Math.max(0, Math.ceil((upcoming.at - Date.now()) / 1000)), upcoming.cause)}</p>
        </div>
      )}
      {live.signedOut && live.status === 'offline' && (
        <div className="notice" role="alert">
          <p><b>로그인이 풀렸습니다.</b> 고친 것은 이 브라우저에 남아 있고, 다시 로그인하면 이어서 보냅니다.</p>
          {onSignIn && <div><button type="button" className="main" onClick={onSignIn}>다시 로그인</button></div>}
        </div>
      )}
      {blocked && (
        <div className="notice" role="alert">
          <p><b>고칠 수 없습니다.</b> {blocked}</p>
          <div>
            {live.status === 'outdated' && OUTDATED.reload && <button type="button" className="main" onClick={() => location.reload()}>새로 고치기</button>}
            {live.status === 'branch-gone' && <button type="button" onClick={onLeave}>내 집 목록으로</button>}
          </div>
        </div>
      )}
      {live.status !== 'forbidden' && <StrandedActions live={live} controls={controls} title={title} saver={saver} onOpenBranch={onOpenBranch} />}
    </div>
  )
}

/**
 * 편집하던 중 권한이 회수되면 집을 더 보여주지 않고(기준 4), 보내지 못한 변경을 어떻게 할지 묻는다.
 * 권한이 없으면 다른 브랜치로 옮길 수 없으므로 파일로 저장하거나 버린다.
 */
export function ForbiddenScreen({ live, controls, title, saver, onLeave, onView }: {
  live: LiveSnapshot
  controls: LiveControls
  title: string
  saver: FileSaver
  onLeave(): void
  /** 읽기 권한으로 바뀌었으면 마지막 커밋 보기 화면으로 간다(M3-15). 볼 수 없으면 없다. */
  onView?: (() => void) | undefined
}) {
  return (
    <div className="part-message forbidden" role="alert">
      <h2>이 집을 더 볼 수 없습니다</h2>
      <p>소유자가 권한을 회수했거나, 읽기 권한으로 바뀌었거나, 집이 지워졌습니다.</p>
      <StrandedActions live={live} controls={controls} title={title} saver={saver} />
      {onView && <p>읽기 권한으로 바뀌어 마지막 커밋은 볼 수 있습니다.</p>}
      {onView && <button type="button" className="main" onClick={onView}>마지막 커밋 보기</button>}
      <button type="button" className={onView ? '' : 'main'} onClick={onLeave}>내 집 목록으로</button>
    </div>
  )
}
