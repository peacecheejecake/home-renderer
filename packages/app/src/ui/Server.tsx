import type { PendingStore, TabCoordinator, Transport } from '@home-renderer/collab'
import type { LibraryStore } from '@home-renderer/furniture'
import type { AssetStore, DocumentStore, FilePicker } from '@home-renderer/platform'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { documentName, parseHome } from '../state/homes.ts'
import type { Account } from '../state/server/account.ts'
import type { ServerApi, ServerSpace, TrashedSpace } from '../state/server/api.ts'
import { moveLibrary } from '../state/server/library-move.ts'
import { READER_TEXT } from '../state/server/live-text.ts'
import { MoveMismatchError, listMoveRecords, moveHome, type ImageProblem, type ImageUse, type MemoMove, type MoveProgress, type MoveRecord } from '../state/server/move.ts'
import { ServerLibrary, serverMessage } from '../state/server/server-library.ts'
import { useStore } from '../state/store.ts'
import { Modal } from './Modal.tsx'
import { InAppNotice } from './ShareEntry.tsx'
import { WithdrawalCancelled, WithdrawalDialog } from './Withdrawal.tsx'
import { notify } from './toasts.tsx'

/** 서버 쪽 연결. main.tsx에서 탭마다 하나 만든다. */
export interface ServerSide {
  api: ServerApi
  account: Account
  /** 서버가 있는 지역. 옮기기 전에 알린다(M3-13 기준 6). */
  region: string
  /** 메모 옮기기. 없으면 메모를 옮기지 않는다. */
  memos?: MemoMove | undefined
  /** 서버 집의 실시간 편집(M3-14): 보내지 못한 변경의 저장소와 탭 조율. 탭마다 하나를 모든 집이 나눠 쓴다. 없으면 서버 집을 열지 않는다. */
  live?: { store: PendingStore; tabs: TabCoordinator; transport?: (spaceId: string, branchId: string) => Transport } | undefined
}

/** 서버에 있는 내 집. 옮기는 중인 공간은 moving이다. */
export interface ServerHome extends ServerSpace { moving: boolean }

/**
 * 로그인했을 때의 서버 집 목록과 이 기기의 집을 옮긴 기록. 로그인하지 않았거나 서버에 닿지 않으면 비어 있다.
 * 서버 목록을 읽지 못해도 이 기기의 집 목록에는 영향이 없다.
 */
export function useServerHomes(server: ServerSide, documents: DocumentStore) {
  const account = useStore(server.account)
  const [homes, setHomes] = useState<ServerHome[] | null>(null)
  const [records, setRecords] = useState<Map<string, MoveRecord>>(new Map())
  const [problem, setProblem] = useState<string | null>(null)
  const userId = account.status === 'signedIn' ? account.user.id : null
  const load = useEffectEvent(async () => {
    if (!userId) {
      setHomes(null)
      setRecords(new Map())
      return
    }
    setRecords(await listMoveRecords(documents, userId).catch(() => new Map<string, MoveRecord>()))
    try {
      const [spaces, moves] = await Promise.all([server.api.spaces(), server.api.moves()])
      const pending = new Set(moves.filter((m) => m.state === 'pending').map((m) => m.spaceId))
      setHomes(spaces.map((s) => ({ ...s, moving: pending.has(s.id) })))
      setProblem(null)
    } catch (error) {
      setProblem(serverMessage(error))
    }
  })
  useEffect(() => { void load() }, [userId])
  return { account, homes, records, problem, reload: () => load() }
}

const ROLE: Record<ServerSpace['role'], string> = { owner: '소유자', writer: '쓰기', reader: '읽기' }

/** 첫 화면의 서버 부분: 로그인 상태와 서버의 집 목록 */
export function ServerSection({ server, state, onMoveLibrary, onOpen, onView, onAgentTokens }: {
  server: ServerSide
  state: ReturnType<typeof useServerHomes>
  onMoveLibrary(): void
  /** 서버 집의 편집 화면을 연다(M3-14). */
  onOpen(spaceId: string): void
  /** 읽기 권한인 집의 보기 화면(마지막 커밋)을 연다(M3-15). */
  onView(spaceId: string): void
  /** 에이전트 토큰 창을 연다(M3-15). */
  onAgentTokens(): void
}) {
  const { account, homes, problem } = state
  if (account.status === 'checking') return null
  if (account.status === 'offline') {
    return (
      <section aria-labelledby="server" className="server">
        <h2 id="server">서버의 집</h2>
        <p>서버에 닿지 않습니다. 이 기기에 저장된 집은 그대로 열고 고칠 수 있습니다.</p>
        <div><button type="button" onClick={() => void server.account.refresh()}>다시 확인</button></div>
      </section>
    )
  }
  if (account.status === 'signedOut') {
    return (
      <section aria-labelledby="server" className="server">
        <h2 id="server">서버의 집</h2>
        <p>Google로 로그인하면 집을 {server.region}에 있는 서버로 옮겨 다른 기기와 사람과 함께 볼 수 있습니다. 로그인하지 않아도 이 기기의 집은 그대로 씁니다.</p>
        <div><button type="button" className="main" onClick={() => void server.account.signIn()}>Google로 로그인</button></div>
        <InAppNotice url={location.href} />
      </section>
    )
  }
  const { user } = account
  return (
    <section aria-labelledby="server" className="server">
      <h2 id="server">서버의 집</h2>
      <p className="server-account">
        <span>{user.name ?? '이름 없음'}{user.email ? ` (${user.email})` : ''}로 로그인했습니다.</span>
        <button type="button" onClick={() => {
          server.account.signOut().catch((error: unknown) => notify(serverMessage(error), { error: true }))
        }}>로그아웃</button>
        <WithdrawButton server={server} />
      </p>
      <WithdrawalCancelled server={server} userId={user.id} onRestored={() => void state.reload()} />
      {problem && <p role="alert">서버의 집 목록을 읽지 못했습니다. {problem} <button type="button" onClick={() => void state.reload()}>다시 읽기</button></p>}
      {homes && homes.length === 0 && <p>아직 서버에 집이 없습니다. 위의 집 목록에서 ‘서버로’를 누르면 옮길 수 있습니다.</p>}
      {homes && homes.length > 0 && (
        <ul className="homes server-homes" aria-label="서버의 집 목록">
          {homes.map((home) => {
            const reader = home.role === 'reader'
            const openable = !home.moving && (reader || server.live !== undefined)
            const detail = home.moving ? '옮기는 중입니다. 옮기던 기기에서 이어서 옮길 수 있습니다'
              : reader ? READER_TEXT : '눌러서 함께 편집'
            const body = <><b>{home.name}</b><span>{ROLE[home.role]} · {detail}</span></>
            return (
              <li key={home.id}>
                {openable
                  ? <button type="button" className="home-open" aria-label={`${home.name} 열기`} onClick={() => (reader ? onView(home.id) : onOpen(home.id))}>{body}</button>
                  : <div className="home-open">{body}</div>}
              </li>
            )
          })}
        </ul>
      )}
      <TrashList server={server} onRestored={() => void state.reload()} />
      <div>
        <button type="button" onClick={onMoveLibrary}>이 기기의 가구 라이브러리를 서버로 옮기기</button>
        <button type="button" onClick={onAgentTokens}>에이전트 토큰</button>
      </div>
    </section>
  )
}

const dayFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium' })

function WithdrawButton({ server }: { server: ServerSide }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="quiet" onClick={() => setOpen(true)}>탈퇴</button>
      {open && <WithdrawalDialog server={server} onClose={() => setOpen(false)} />}
    </>
  )
}

/** 공간 휴지통(M3-10): 소유자가 지운 집. 완전히 지우기 전까지 복구할 수 있다. 비어 있으면 보이지 않는다. */
function TrashList({ server, onRestored }: { server: ServerSide; onRestored(): void }) {
  const [spaces, setSpaces] = useState<TrashedSpace[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const load = useEffectEvent(async () => {
    setSpaces(await server.api.trash().catch(() => []))
  })
  useEffect(() => { void load() }, [])
  if (spaces.length === 0) return null
  return (
    <details className="trash">
      <summary>지운 집 {spaces.length}개</summary>
      <ul className="share-list">
        {spaces.map((space) => (
          <li key={space.id} className="share-member">
            <div><b>{space.name}</b><span>{dayFormat.format(space.purgeAfter)}에 완전히 지웁니다</span></div>
            <button type="button" disabled={busy !== null} aria-label={`${space.name} 복구`} onClick={async () => {
              setBusy(space.id)
              try {
                await server.api.restoreSpace(space.id)
                notify(`‘${space.name}’을(를) 복구했습니다.`)
                onRestored()
                await load()
              } catch (error) {
                notify(serverMessage(error), { error: true })
              } finally {
                setBusy(null)
              }
            }}>복구</button>
          </li>
        ))}
      </ul>
    </details>
  )
}

const USE: Record<ImageUse, string> = { underlay: '평면도 배경', photo: '방 사진', furniture: '가구 대표 사진' }
const REASON: Record<ImageProblem['reason'], string> = {
  missing: '이 기기에서 찾을 수 없음',
  rejected: '서버가 받지 않음',
  deleted: '서버 집에서 완전히 지운 사진',
}
const STEP: Record<MoveProgress['step'], string> = {
  prepare: '옮길 내용을 확인하는 중', images: '이미지를 보내는 중', scene: '집을 보내는 중', memos: '메모를 보내는 중',
  finish: '첫 기록을 남기는 중', verify: '서버의 내용을 확인하는 중',
}

interface Summary { title: string; rooms: number; images: Record<ImageUse, number>; memos: number | null }

async function summarize(documents: DocumentStore, homeId: string, memos: MemoMove | undefined): Promise<Summary> {
  const stored = await documents.load(documentName(homeId))
  if (!stored) throw new Error('없는 집')
  const { title, scene } = parseHome(stored.data)
  const images: Record<ImageUse, number> = {
    underlay: Object.values(scene.levels).filter((l) => l.underlay).length,
    photo: Object.keys(scene.photos).length,
    furniture: Object.values(scene.furnitureVersions).filter((v) => v.image).length,
  }
  const count = memos ? (await memos.local.list({ homeId }).catch(() => null))?.length ?? null : null
  return { title, rooms: Object.keys(scene.rooms).length, images, memos: count }
}

type Phase =
  | { type: 'confirm' }
  | { type: 'running'; progress: MoveProgress }
  | { type: 'decide'; problems: ImageProblem[] }
  /** mismatch: 서버의 집이 이 기기의 집과 다르다. 이어서 할 수 없고 새로 옮겨야 한다. */
  | { type: 'failed'; message: string; mismatch?: boolean }

/**
 * 집 옮기기 창. 무엇을 어느 지역의 서버로 보내는지 먼저 알리고(기준 6), 옮길 수 없는 이미지가 있으면 사용자가 정한다(기준 4).
 * 끊기거나 실패하면 이어서 할 수 있다(기준 2). 창을 닫아도 이 기기의 집은 그대로다.
 */
export function MoveDialog({ server, documents, assets, homeId, moved, onClose, onDone }: {
  server: ServerSide
  documents: DocumentStore
  assets: AssetStore
  homeId: string
  /** 이미 옮긴 집이면 그 기록. 다시 옮기면 서버에 새 집을 만든다. */
  moved?: MoveRecord | undefined
  onClose(): void
  onDone(spaceId: string): void
}) {
  const account = useStore(server.account)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [phase, setPhase] = useState<Phase>({ type: 'confirm' })
  const drop = useRef(new Set<string>())
  const here = useRef(true)
  // 이미 옮긴 집을 다시 옮기거나 대조에 실패했을 때, 다음 한 번은 기록을 버리고 새로 시작한다.
  const fresh = useRef(moved?.state === 'done')
  // 두 번 눌러 서버 집이 둘 생기지 않게 막는다. 상태 갱신은 다음 그리기까지 늦으므로 ref로 본다.
  const busy = useRef(false)
  useEffect(() => {
    here.current = true
    summarize(documents, homeId, server.memos).then(setSummary, () => setPhase({ type: 'failed', message: '이 집을 읽지 못했습니다.' }))
    return () => { here.current = false }
  }, [])

  const run = async () => {
    if (account.status !== 'signedIn' || busy.current) return
    busy.current = true
    setPhase({ type: 'running', progress: { step: 'prepare' } })
    try {
      const restart = fresh.current
      fresh.current = false
      const outcome = await moveHome(
        { documents, assets, api: server.api, user: account.user, memos: server.memos },
        homeId,
        { drop: drop.current, fresh: restart, onProgress: (progress) => { if (here.current) setPhase({ type: 'running', progress }) } },
      )
      if (!here.current) return
      if (outcome.status === 'needsDecision') return setPhase({ type: 'decide', problems: outcome.problems })
      const extra = [
        outcome.dropped.length > 0 ? `이미지 ${outcome.dropped.length}장은 빼고 옮겼습니다.` : '',
        outcome.skippedMemos > 0 ? `다른 사람이 쓴 메모 ${outcome.skippedMemos}개는 옮기지 않았습니다.` : '',
      ].filter(Boolean).join(' ')
      notify(`‘${summary?.title ?? '집'}’을(를) 서버로 옮겼습니다. 이 기기의 집도 그대로 있습니다.${extra ? ` ${extra}` : ''}`)
      onDone(outcome.spaceId)
    } catch (error) {
      const mismatch = error instanceof MoveMismatchError
      if (mismatch) fresh.current = true
      if (here.current) setPhase({ type: 'failed', message: serverMessage(error), mismatch })
    } finally {
      busy.current = false
    }
  }

  const title = `‘${summary?.title ?? '집'}’을(를) 서버로 옮기기`
  if (phase.type === 'running') {
    const { step, done, total } = phase.progress
    return (
      <Modal title={title} onClose={() => {}}>
        <p role="status">{STEP[step]}{total ? ` (${done ?? 0}/${total})` : ''}…</p>
        <p className="hint">창을 닫거나 새로 고쳐도 다음에 이어서 옮깁니다.</p>
      </Modal>
    )
  }
  if (phase.type === 'decide') {
    return (
      <Modal title="옮길 수 없는 이미지가 있습니다" onClose={onClose} actions={(
        <>
          <button type="button" onClick={onClose}>그만두기</button>
          <button type="button" className="main" onClick={() => {
            for (const p of phase.problems) drop.current.add(p.imageId)
            void run()
          }}>빼고 옮기기</button>
        </>
      )}>
        <p>아래 이미지는 서버로 옮길 수 없습니다. 빼고 옮기면 서버의 집에서 그 자리가 빠집니다(평면도 배경은 없어지고, 방 사진은 지워지고, 가구는 사진 없이 남습니다). 이 기기의 집은 그대로입니다.</p>
        <ul className="move-problems">
          {phase.problems.map((p) => (
            <li key={p.imageId}>{p.uses.map((u) => USE[u]).join(', ')}: {REASON[p.reason]}</li>
          ))}
        </ul>
      </Modal>
    )
  }
  const failed = phase.type === 'failed'
  const again = fresh.current
  return (
    <Modal title={title} onClose={onClose} actions={(
      <>
        <button type="button" autoFocus onClick={onClose}>취소</button>
        <button type="button" className="main" disabled={!summary || account.status !== 'signedIn'} onClick={() => void run()}>{again ? '새로 옮기기' : failed ? '이어서 옮기기' : '옮기기'}</button>
      </>
    )}>
      {failed && <p role="alert">{phase.message}{phase.mismatch ? '' : ' 지금까지 보낸 것은 그대로 두고 이어서 옮길 수 있습니다.'}</p>}
      {again && (
        <p>
          {phase.type === 'failed' && phase.mismatch
            ? '새로 옮기면 서버에 집을 하나 더 만듭니다. 앞서 만든 서버의 집은 그대로 둡니다.'
            : `이 집은 ${moved?.movedAt ? new Date(moved.movedAt).toLocaleString('ko-KR') + '에 ' : ''}이미 서버로 옮겼습니다. 다시 옮기면 지금 이 기기의 내용으로 서버에 집을 하나 더 만듭니다. 앞서 옮긴 서버의 집은 그대로 둡니다.`}
        </p>
      )}
      {summary && account.status === 'signedIn' && (
        <>
          <p>
            다음 내용을 <b>{server.region}</b>에 있는 서버로 보내 <b>{account.user.email ?? account.user.name ?? '로그인한 계정'}</b> 계정의 집으로 만듭니다.
          </p>
          <ul className="move-contents">
            <li>집 이름, 층, 벽, 문과 창, 방 {summary.rooms}개, 놓은 가구와 그 모양</li>
            <li>이미지: 평면도 배경 {summary.images.underlay}장, 방 사진 {summary.images.photo}장, 가구 대표 사진 {summary.images.furniture}장. 위치 같은 부가 정보는 빼고 보냅니다.</li>
            {summary.memos !== null && <li>메모 {summary.memos}개</li>}
          </ul>
          <p className="hint">이 기기의 집은 지우지 않고 그대로 둡니다. 옮긴 뒤에 이 기기에서 고친 것은 서버의 집에 반영되지 않습니다. 에이전트가 한 일의 기록은 옮기지 않습니다.</p>
        </>
      )}
    </Modal>
  )
}

/** 가구 라이브러리 옮기기 창 */
export function LibraryMoveDialog({ server, local, assets, files, onClose }: {
  server: ServerSide
  local: LibraryStore
  assets: AssetStore
  files: FilePicker
  onClose(): void
}) {
  const account = useStore(server.account)
  const [state, setState] = useState<'confirm' | { done: number; total: number } | { message: string }>('confirm')
  const run = async () => {
    setState({ done: 0, total: 0 })
    try {
      const target = new ServerLibrary(server.api, files)
      const result = await moveLibrary({ local, assets, api: server.api, server: target.store }, (done, total) => setState({ done, total }))
      const parts = [`가구 ${result.moved}개를 서버 라이브러리로 옮겼습니다.`]
      if (result.kept > 0) parts.push(`${result.kept}개는 서버에 이미 있어 서버 것을 두었습니다.`)
      if (result.droppedPhotos > 0) parts.push(`사진 ${result.droppedPhotos}장은 옮기지 못해 뺐습니다.`)
      if (result.failed.length > 0) parts.push(`${result.failed.length}개는 옮기지 못했습니다.`)
      notify(parts.join(' '), { error: result.failed.length > 0 })
      onClose()
    } catch (error) {
      setState({ message: serverMessage(error) })
    }
  }
  if (typeof state === 'object' && 'done' in state) {
    return <Modal title="가구 라이브러리 옮기기" onClose={() => {}}><p role="status">옮기는 중… ({state.done}/{state.total})</p></Modal>
  }
  return (
    <Modal title="가구 라이브러리 옮기기" onClose={onClose} actions={(
      <>
        <button type="button" autoFocus onClick={onClose}>취소</button>
        <button type="button" className="main" disabled={account.status !== 'signedIn'} onClick={() => void run()}>{state === 'confirm' ? '옮기기' : '이어서 옮기기'}</button>
      </>
    )}>
      {typeof state === 'object' && <p role="alert">{state.message} 이미 옮긴 가구는 다음에 건너뜁니다.</p>}
      <p>이 기기의 가구 라이브러리(가구 정보와 상품 사진)를 <b>{server.region}</b>에 있는 서버의 내 라이브러리로 보냅니다. 사진의 위치 같은 부가 정보는 빼고 보냅니다. 서버에 같은 가구가 있으면 서버 것을 둡니다. 이 기기의 라이브러리는 그대로 둡니다.</p>
    </Modal>
  )
}
