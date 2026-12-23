import { formatCommitTime, MAIN_BRANCH, type Commit } from '@home-renderer/history'
import type { Scene } from '@home-renderer/scene-core'
import { LINK_LIMITS, SHARE_NOTICES, shareUrl, type ShareOptions } from '@home-renderer/sharing'
import { useContext, useEffect, useEffectEvent, useId, useState } from 'react'
import type { ServerApi, ServerRole, ShareBlock, ShareLinkInfo, SpaceMember } from '../state/server/api.ts'
import { serverMessage } from '../state/server/server-library.ts'
import { publicOrigin } from '../target.ts'
import { loadCommitScene } from './History.tsx'
import { Links } from './links.ts'
import { Modal } from './Modal.tsx'
import { notify } from './toasts.tsx'

const DAY = 24 * 60 * 60 * 1000
const ROLE: Record<ServerRole, string> = { owner: '소유자', writer: '쓰기', reader: '읽기' }
const STATUS: Record<ShareLinkInfo['status'], string> = { active: '살아 있음', expired: '만료됨', revoked: '폐기함' }
const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium' })

/** 만료일 고르기. 'date'면 고른 날의 끝(그 지역 시각 23:59)까지다. */
type Expiry = 'none' | '1' | '7' | '30' | 'date'

function expiryOf(choice: Expiry, date: string, now = Date.now()): number | null | 'invalid' {
  if (choice === 'none') return null
  if (choice !== 'date') return now + Number(choice) * DAY
  const [y, m, d] = date.split('-').map(Number)
  if (!y || !m || !d) return 'invalid'
  const at = new Date(y, m - 1, d, 23, 59, 0).getTime()
  if (!(at > now) || at > now + LINK_LIMITS.maxLifetimeMs) return 'invalid'
  return at
}

const toDateInput = (time: number) => {
  const d = new Date(time)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 읽기 링크의 받는 사람이 볼 마지막 커밋과 그 안의 이미지·메모 수 */
interface Recipient {
  commit: Commit | null
  rooms: number
  placements: number
  photos: number
  furniturePhotos: number
  underlays: number
  memos: number | null
}

async function readRecipient(api: ServerApi, spaceId: string): Promise<Recipient> {
  const branches = await api.branches(spaceId)
  const head = branches.find((b) => b.id === MAIN_BRANCH)?.head ?? null
  const memos = await api.spaceMemos(spaceId).then((list) => list.length, () => null)
  if (!head) return { commit: null, rooms: 0, placements: 0, photos: 0, furniturePhotos: 0, underlays: 0, memos }
  const { commit, scene } = await loadCommitScene(api, spaceId, head)
  return { commit, memos, ...countOf(scene) }
}

const countOf = (scene: Scene) => ({
  rooms: Object.keys(scene.rooms).length,
  placements: Object.keys(scene.placements).length,
  photos: Object.keys(scene.photos).length,
  furniturePhotos: Object.values(scene.furnitureVersions).filter((v) => v.image).length,
  underlays: Object.values(scene.levels).filter((l) => l.underlay).length,
})

/**
 * 링크를 만들기 전에 받는 사람이 볼 내용을 항목별로 보여준다(M3-15 기준 2, SH-6).
 * 읽기 링크는 main의 마지막 커밋만 보이고 커밋하지 않은 편집은 보이지 않는다(M3-11 기준 1).
 */
function RecipientPreview({ kind, include, recipient, problem }: {
  kind: 'read' | 'write'
  include: ShareOptions
  recipient: Recipient | null
  problem: string | null
}) {
  if (kind === 'write') {
    return (
      <ul className="share-preview" aria-label="받는 사람이 볼 내용">
        <li>로그인하기 전에는 집 내용을 보여주지 않습니다.</li>
        <li>로그인하면 이 집의 쓰기 구성원이 되어 사진, 평면도 배경, 메모를 포함한 모든 내용을 보고 함께 고칩니다. 커밋, 브랜치, 되돌리기도 합니다.</li>
        <li>구성원 목록에서 사람마다 내보낼 수 있습니다.</li>
      </ul>
    )
  }
  if (problem) return <p role="alert">받는 사람이 볼 내용을 확인하지 못했습니다. {problem}</p>
  if (!recipient) return <p role="status">받는 사람이 볼 내용을 확인하는 중…</p>
  const yes = (on: boolean) => (on ? '함께 보냄' : '빼고 보냄')
  const { commit } = recipient
  return (
    <ul className="share-preview" aria-label="받는 사람이 볼 내용">
      {commit
        ? <li>집: main의 마지막 커밋 ‘{commit.message}’({formatCommitTime(commit.createdAt)})의 3D, 평면도, 이력. 방 {recipient.rooms}개, 가구와 빈 공간 {recipient.placements}개. 커밋하지 않은 편집은 보이지 않습니다.</li>
        : <li><b>아직 main에 커밋이 없어 받는 사람에게 보일 집이 없습니다.</b> 먼저 이력에서 커밋해 주세요.</li>}
      <li>방 사진 {recipient.photos}장, 가구 대표 사진 {recipient.furniturePhotos}장: {yes(include.photos)}</li>
      <li>평면도 배경 {recipient.underlays}장: {yes(include.underlay)}</li>
      <li>메모{recipient.memos === null ? '' : ` ${recipient.memos}개`}: {include.memos ? '읽기만 하도록 함께 보냄' : '빼고 보냄'}</li>
      <li>구성원, 이메일, 접속한 사람: 보내지 않음</li>
      <li>로그인 없이 링크만 있으면 누구나 볼 수 있습니다. 링크는 받은 사람이 다른 사람에게 넘길 수도 있습니다.</li>
    </ul>
  )
}

/** 만든 링크의 주소. 이 화면에서 한 번만 보인다. */
function CreatedLink({ url, onDone }: { url: string; onDone(): void }) {
  const id = useId()
  const links = useContext(Links)
  const share = async () => {
    try {
      const result = await links!.shareLink({ url, title: '우리 집 3D 공유 링크' })
      if (result === 'unsupported') notify('공유 창을 열 수 없습니다. 주소를 복사해 보내 주세요.', { error: true })
    } catch {
      notify('공유하지 못했습니다. 주소를 복사해 보내 주세요.', { error: true })
    }
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      notify('주소를 복사했습니다.')
    } catch {
      notify('복사하지 못했습니다. 주소 칸을 길게 눌러 직접 복사해 주세요.', { error: true })
    }
  }
  return (
    <div className="share-created" role="status">
      <label htmlFor={id}><b>링크를 만들었습니다.</b> 이 주소는 지금만 보입니다. 잃으면 새 링크를 만드세요.</label>
      <input id={id} className="wide-input" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
      <div>
        <button type="button" className="main" onClick={() => void copy()}>주소 복사</button>
        {links?.canShareLink() && <button type="button" onClick={() => void share()}>공유</button>}
        <button type="button" onClick={onDone}>확인</button>
      </div>
    </div>
  )
}

function NewLinkForm({ api, spaceId, onCreated }: { api: ServerApi; spaceId: string; onCreated(): void }) {
  const [kind, setKind] = useState<'read' | 'write'>('read')
  const [label, setLabel] = useState('')
  const [expiry, setExpiry] = useState<Expiry>('30')
  const [date, setDate] = useState(() => toDateInput(Date.now() + 7 * DAY))
  const [include, setInclude] = useState<ShareOptions>({ photos: false, underlay: false, memos: false })
  const [recipient, setRecipient] = useState<Recipient | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<string | null>(null)
  const ids = { label: useId(), expiry: useId(), date: useId() }
  useEffect(() => {
    readRecipient(api, spaceId).then(setRecipient, (error: unknown) => setProblem(serverMessage(error)))
  }, [api, spaceId])
  const expiresAt = expiryOf(expiry, date)

  const create = async () => {
    if (expiresAt === 'invalid' || busy) return
    setBusy(true)
    try {
      const { token } = await api.createLink(spaceId, {
        kind, label: label.trim() || null, expiresAt, ...(kind === 'read' && { include }),
      })
      setCreated(shareUrl(publicOrigin(), token))
      setLabel('')
      onCreated()
    } catch (error) {
      notify(serverMessage(error), { error: true })
    } finally {
      setBusy(false)
    }
  }

  if (created) return <CreatedLink url={created} onDone={() => setCreated(null)} />
  return (
    <form className="share-new" aria-label="새 링크" onSubmit={(e) => { e.preventDefault(); void create() }}>
      <fieldset>
        <legend>링크 종류</legend>
        <label><input type="radio" name="kind" checked={kind === 'read'} onChange={() => setKind('read')} /> 읽기: 로그인 없이 마지막 커밋을 봅니다</label>
        <label><input type="radio" name="kind" checked={kind === 'write'} onChange={() => setKind('write')} /> 쓰기: 로그인한 뒤 함께 고칩니다</label>
      </fieldset>
      {kind === 'read' && (
        <fieldset>
          <legend>함께 보낼 것(기본은 모두 뺍니다)</legend>
          <label><input type="checkbox" checked={include.photos} onChange={(e) => setInclude({ ...include, photos: e.target.checked })} /> 방 사진과 가구 대표 사진</label>
          <label><input type="checkbox" checked={include.underlay} onChange={(e) => setInclude({ ...include, underlay: e.target.checked })} /> 평면도 배경</label>
          <label><input type="checkbox" checked={include.memos} onChange={(e) => setInclude({ ...include, memos: e.target.checked })} /> 메모(읽기만)</label>
          <p className="hint">사진에는 지인의 얼굴이나 알림이 찍혀 있을 수 있습니다. 만든 뒤에는 바꿀 수 없어 새 링크를 만들어야 합니다.</p>
        </fieldset>
      )}
      <div className="field">
        <label htmlFor={ids.label}>링크 이름(나만 봄)</label>
        <input id={ids.label} value={label} maxLength={LINK_LIMITS.label} placeholder="예: 엄마에게" onChange={(e) => setLabel(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={ids.expiry}>만료</label>
        <select id={ids.expiry} value={expiry} onChange={(e) => setExpiry(e.target.value as Expiry)}>
          <option value="1">1일 뒤</option>
          <option value="7">7일 뒤</option>
          <option value="30">30일 뒤</option>
          <option value="date">날짜 고르기</option>
          <option value="none">만료 없음</option>
        </select>
      </div>
      {expiry === 'date' && (
        <div className="field">
          <label htmlFor={ids.date}>만료일(그날 끝까지)</label>
          <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      )}
      {expiresAt === 'invalid' && <p role="alert">만료일은 오늘 뒤부터 1년 안이어야 합니다.</p>}
      <h4>받는 사람이 볼 내용</h4>
      <RecipientPreview kind={kind} include={include} recipient={recipient} problem={problem} />
      <div><button type="submit" className="main" disabled={busy || expiresAt === 'invalid'}>{busy ? '만드는 중…' : `${kind === 'read' ? '읽기' : '쓰기'} 링크 만들기`}</button></div>
    </form>
  )
}

function LinkItem({ link, api, spaceId, onChanged }: { link: ShareLinkInfo; api: ServerApi; spaceId: string; onChanged(): void }) {
  const [revoking, setRevoking] = useState(false)
  const [removeJoined, setRemoveJoined] = useState(true)
  const [editing, setEditing] = useState(false)
  const [date, setDate] = useState(() => toDateInput(link.expiresAt ?? Date.now() + 30 * DAY))
  const dateId = useId()
  const included = link.kind === 'read'
    ? [link.options.photos && '사진', link.options.underlay && '평면도 배경', link.options.memos && '메모'].filter(Boolean).join(', ') || '집 모양만'
    : '구성원으로 들어옴'
  const run = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work()
      notify(done)
      onChanged()
    } catch (error) {
      notify(serverMessage(error), { error: true })
    }
  }
  const title = link.label ?? `${link.kind === 'read' ? '읽기' : '쓰기'} 링크`
  return (
    <li className="share-link" data-status={link.status}>
      <div>
        <b>{title}</b>
        <span>{link.kind === 'read' ? '읽기' : '쓰기'} · {STATUS[link.status]} · {included} · {link.expiresAt === null ? '만료 없음' : `${dateFormat.format(link.expiresAt)} 만료`}</span>
      </div>
      {link.joined && link.joined.length > 0 && (
        <p className="hint">이 링크로 들어온 사람: {link.joined.map((j) => `${j.name ?? '이름 없음'}${j.blocked ? '(내보냄)' : j.role ? '' : '(나감)'}`).join(', ')}</p>
      )}
      {link.status !== 'revoked' && (
        <div className="share-actions">
          {editing ? (
            <>
              <label htmlFor={dateId}>새 만료일</label>
              <input id={dateId} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              <button type="button" onClick={() => {
                const at = expiryOf('date', date)
                if (at === 'invalid' || at === null) return notify('만료일은 오늘 뒤부터 1년 안이어야 합니다.', { error: true })
                void run(() => api.setLinkExpiry(spaceId, link.id, at), '만료일을 바꿨습니다.').then(() => setEditing(false))
              }}>바꾸기</button>
              <button type="button" onClick={() => void run(() => api.setLinkExpiry(spaceId, link.id, null), '만료를 없앴습니다.').then(() => setEditing(false))}>만료 없애기</button>
              <button type="button" onClick={() => setEditing(false)}>그만두기</button>
            </>
          ) : <button type="button" aria-label={`${title} 만료일 바꾸기`} onClick={() => setEditing(true)}>만료일</button>}
          {!revoking && <button type="button" className="danger" aria-label={`${title} 폐기`} onClick={() => setRevoking(true)}>폐기</button>}
        </div>
      )}
      {revoking && (
        <div className="share-confirm" role="group" aria-label={`${title} 폐기 확인`}>
          {link.kind === 'write' && (
            <label><input type="checkbox" checked={removeJoined} onChange={(e) => setRemoveJoined(e.target.checked)} /> {SHARE_NOTICES.removeJoined}</label>
          )}
          <p className="hint">{SHARE_NOTICES.revoke}</p>
          <div>
            <button type="button" className="danger" onClick={() => void run(async () => {
              const result = await api.revokeLink(spaceId, link.id, link.kind === 'write' && removeJoined)
              if (result.removed.length > 0) notify(`이 링크로 들어온 ${result.removed.length}명을 함께 내보냈습니다.`)
            }, '링크를 폐기했습니다.').then(() => setRevoking(false))}>폐기하기</button>
            <button type="button" onClick={() => setRevoking(false)}>그만두기</button>
          </div>
        </div>
      )}
    </li>
  )
}

function MemberItem({ member, me, api, spaceId, onChanged }: {
  member: SpaceMember; me: string | null; api: ServerApi; spaceId: string; onChanged(): void
}) {
  const [removing, setRemoving] = useState(false)
  const roleId = useId()
  const name = member.name ?? '이름 없는 사용자'
  const run = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work()
      notify(done)
      onChanged()
    } catch (error) {
      notify(serverMessage(error), { error: true })
    }
  }
  return (
    <li className="share-member">
      <div><b>{name}{member.userId === me ? ' (나)' : ''}</b><span>{member.withdrawing ? '탈퇴 예정 · 다시 로그인하면 돌아옵니다' : ''}{member.withdrawing && member.email ? ' · ' : ''}{member.email ?? ''}</span></div>
      <div className="share-actions">
        <label htmlFor={roleId} className="sr-only">{name} 역할</label>
        <select id={roleId} value={member.role} onChange={(e) => void run(() => api.setMemberRole(spaceId, member.userId, e.target.value as ServerRole), `${name}: 역할을 바꿨습니다.`)}>
          {(['owner', 'writer', 'reader'] as const).map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}
        </select>
        {member.userId !== me && !removing && <button type="button" className="danger" aria-label={`${name} 내보내기`} onClick={() => setRemoving(true)}>내보내기</button>}
      </div>
      {removing && (
        <div className="share-confirm" role="group" aria-label={`${name} 내보내기 확인`}>
          <p className="hint">내보내면 편집 연결과 에이전트 토큰도 이 집에서 끊기고, 같은 쓰기 링크로 다시 들어오지 못합니다. {SHARE_NOTICES.revoke}</p>
          <div>
            <button type="button" className="danger" onClick={() => void run(() => api.removeMember(spaceId, member.userId), `${name}: 내보냈습니다.`).then(() => setRemoving(false))}>내보내기</button>
            <button type="button" onClick={() => setRemoving(false)}>그만두기</button>
          </div>
        </div>
      )}
    </li>
  )
}

/**
 * 공유 창(M3-15 기준 2, SH-1~6): 링크 만들기(종류, 만료일, 포함 항목, 받는 사람이 볼 내용 미리보기), 링크 목록과 폐기,
 * 구성원의 역할 바꾸기와 회수, 회수한 사람 다시 허용. 소유자만 연다.
 */
export function ShareDialog({ api, spaceId, title, me, onClose }: {
  api: ServerApi
  spaceId: string
  title: string
  me: string | null
  onClose(): void
}) {
  const [links, setLinks] = useState<ShareLinkInfo[] | null>(null)
  const [members, setMembers] = useState<SpaceMember[] | null>(null)
  const [blocks, setBlocks] = useState<ShareBlock[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const load = useEffectEvent(async () => {
    try {
      const [l, m, b] = await Promise.all([api.links(spaceId), api.members(spaceId), api.blocks(spaceId)])
      setLinks(l)
      setMembers(m)
      setBlocks(b)
      setProblem(null)
    } catch (error) {
      setProblem(serverMessage(error))
    }
  })
  useEffect(() => { void load() }, [spaceId])
  const reload = () => void load()
  const live = links?.filter((l) => l.status !== 'revoked') ?? []
  const old = links?.filter((l) => l.status === 'revoked') ?? []
  return (
    <Modal title={`‘${title}’ 공유`} className="panel share" onClose={onClose} actions={<button type="button" onClick={onClose}>닫기</button>}>
      {problem && <p role="alert">{problem} <button type="button" onClick={reload}>다시 읽기</button></p>}
      <section aria-labelledby="share-new">
        <h3 id="share-new">새 링크</h3>
        <NewLinkForm api={api} spaceId={spaceId} onCreated={reload} />
      </section>
      <section aria-labelledby="share-links">
        <h3 id="share-links">링크 {live.length}개</h3>
        {links && live.length === 0 && <p className="hint">살아 있는 링크가 없습니다.</p>}
        <ul className="share-list">{live.map((l) => <LinkItem key={l.id} link={l} api={api} spaceId={spaceId} onChanged={reload} />)}</ul>
        {old.length > 0 && (
          <details>
            <summary>폐기한 링크 {old.length}개</summary>
            <ul className="share-list">{old.map((l) => <LinkItem key={l.id} link={l} api={api} spaceId={spaceId} onChanged={reload} />)}</ul>
          </details>
        )}
      </section>
      <section aria-labelledby="share-members">
        <h3 id="share-members">구성원 {members?.length ?? ''}</h3>
        <ul className="share-list">{members?.map((m) => <MemberItem key={m.userId} member={m} me={me} api={api} spaceId={spaceId} onChanged={reload} />)}</ul>
      </section>
      {blocks.length > 0 && (
        <section aria-labelledby="share-blocks">
          <h3 id="share-blocks">내보낸 사람 {blocks.length}명</h3>
          <p className="hint">내보낸 사람은 쓰기 링크로 다시 들어오지 못합니다. 다시 허용해도 구성원으로 되돌리지는 않으며, 살아 있는 쓰기 링크를 다시 열어야 들어옵니다.</p>
          <ul className="share-list">
            {blocks.map((b) => (
              <li key={b.userId} className="share-member">
                <div><b>{b.name ?? '이름 없는 사용자'}</b><span>{dateFormat.format(b.blockedAt)} 내보냄</span></div>
                <button type="button" aria-label={`${b.name ?? '이름 없는 사용자'} 다시 허용`} onClick={async () => {
                  try {
                    await api.unblock(spaceId, b.userId)
                    notify('다시 허용했습니다. 살아 있는 쓰기 링크로 다시 들어올 수 있습니다.')
                    reload()
                  } catch (error) {
                    notify(serverMessage(error), { error: true })
                  }
                }}>다시 허용</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Modal>
  )
}
