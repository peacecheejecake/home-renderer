import { useEffect, useEffectEvent, useId, useState } from 'react'
import type { AgentBatchInfo, AgentTokenInfo, ServerApi, ServerRole } from '../state/server/api.ts'
import { serverMessage } from '../state/server/server-library.ts'
import { Modal } from './Modal.tsx'
import { notify } from './toasts.tsx'

const timeFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
const ACCESS = { read: '읽기', write: '읽고 쓰기' } as const
const LIBRARY = { none: '쓰지 않음', read: '읽기', write: '읽고 쓰기' } as const

/** 머리글 파일과 등록 명령(docs/agent-setup.md 8장과 같다. <사용자>는 사용자가 바꾼다). 비밀값은 이 화면에서 한 번만 보인다. */
function setupText(secret: string, mcpUrl: string) {
  return [
    'mkdir -p ~/.config/home-renderer',
    `( umask 077; printf '{"Authorization":"Bearer %s"}\\n' '${secret}' > ~/.config/home-renderer/server-agent-headers.json )`,
    '',
    '# Claude Code',
    `claude mcp add-json --scope user home-renderer-server '{"type":"http","url":"${mcpUrl}","headersHelper":"cat /Users/<사용자>/.config/home-renderer/server-agent-headers.json"}'`,
    '',
    '# Codex (~/.codex/config.toml)',
    '[mcp_servers.home-renderer-server]',
    `url = "${mcpUrl}"`,
    'http_headers_helper = "cat /Users/<사용자>/.config/home-renderer/server-agent-headers.json"',
  ].join('\n')
}

function TokenItem({ token, homes, onRevoke }: { token: AgentTokenInfo; homes: Readonly<Record<string, string>>; onRevoke(): void }) {
  const [asking, setAsking] = useState(false)
  const now = Date.now()
  const state = token.revokedAt !== null ? '회수함' : token.expiresAt <= now ? '만료됨' : `${timeFormat.format(token.expiresAt)}까지`
  const scope = token.homes === 'all' ? '모든 집' : token.homes.map((id) => homes[id] ?? '알 수 없는 집').join(', ')
  return (
    <li className="share-member">
      <div>
        <b>{token.name}</b>
        <span>{scope} · {ACCESS[token.access]} · 원본 사진 {token.photos ? '허용' : '안 줌'} · 라이브러리 {LIBRARY[token.library]} · {state}{token.lastUsedAt ? ` · 마지막 사용 ${timeFormat.format(token.lastUsedAt)}` : ''}</span>
      </div>
      {token.revokedAt === null && (asking ? (
        <div className="share-actions">
          <button type="button" className="danger" onClick={onRevoke}>회수하기</button>
          <button type="button" onClick={() => setAsking(false)}>그만두기</button>
        </div>
      ) : <button type="button" className="danger" aria-label={`${token.name} 회수`} onClick={() => setAsking(true)}>회수</button>)}
    </li>
  )
}

/**
 * 에이전트 토큰(M3-16 연결, M3-15 화면): 만들기(비밀값은 한 번만 보임), 목록, 회수.
 * 토큰은 사람마다 있고 집을 골라 줄 수 있다. 고를 수 있는 집은 내가 쓰기 이상인 서버 집이다.
 */
export function AgentTokensDialog({ api, homes, currentSpaceId, onClose }: {
  api: ServerApi
  /** 고를 수 있는 서버 집(id → 이름) */
  homes: Readonly<Record<string, string>>
  /** 편집 화면에서 열었으면 그 집. 처음에 '이 집만'으로 고른다. */
  currentSpaceId?: string | undefined
  onClose(): void
}) {
  const [tokens, setTokens] = useState<AgentTokenInfo[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [made, setMade] = useState<{ secret: string; mcpUrl: string; name: string } | null>(null)
  const [name, setName] = useState('')
  const [scope, setScope] = useState<'all' | 'chosen'>(currentSpaceId ? 'chosen' : 'all')
  const [chosen, setChosen] = useState<string[]>(currentSpaceId ? [currentSpaceId] : [])
  const [access, setAccess] = useState<'read' | 'write'>('write')
  const [photos, setPhotos] = useState(false)
  const [library, setLibrary] = useState<'none' | 'read' | 'write'>('none')
  const [days, setDays] = useState(30)
  const [busy, setBusy] = useState(false)
  const ids = { name: useId(), access: useId(), library: useId(), days: useId(), setup: useId() }
  const load = useEffectEvent(async () => {
    try {
      setTokens((await api.agentTokens()).tokens)
      setProblem(null)
    } catch (error) {
      setProblem(serverMessage(error))
    }
  })
  useEffect(() => { void load() }, [])

  const create = async () => {
    if (busy || !name.trim() || (scope === 'chosen' && chosen.length === 0)) return
    setBusy(true)
    try {
      const result = await api.createAgentToken({
        name: name.trim(), homes: scope === 'all' ? 'all' : chosen, access, photos, library, expiresInDays: days,
      })
      setMade({ secret: result.secret, mcpUrl: result.mcpUrl, name: result.token.name })
      setName('')
      void load()
    } catch (error) {
      notify(serverMessage(error), { error: true })
    } finally {
      setBusy(false)
    }
  }
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      notify('복사했습니다.')
    } catch {
      notify('복사하지 못했습니다. 글을 골라 직접 복사해 주세요.', { error: true })
    }
  }

  return (
    <Modal title="에이전트 토큰" className="panel agents" onClose={onClose} actions={<button type="button" onClick={onClose}>닫기</button>}>
      <p className="hint">Claude Code나 Codex가 서버의 집을 직접 읽고 고칠 때 쓰는 열쇠입니다. 토큰의 권한은 토큰 범위와 내 지금 역할 중 약한 쪽입니다.</p>
      {made ? (
        <div className="share-created" role="status">
          <label htmlFor={ids.setup}><b>‘{made.name}’ 토큰을 만들었습니다.</b> 비밀값은 지금만 보입니다. 잃으면 회수하고 새로 만드세요. 명령의 &lt;사용자&gt;는 이 컴퓨터의 사용자 이름으로 바꿉니다.</label>
          <textarea id={ids.setup} className="wide-input setup" readOnly rows={10} value={setupText(made.secret, made.mcpUrl)} onFocus={(e) => e.currentTarget.select()} />
          <div>
            <button type="button" className="main" onClick={() => void copy(made.secret)}>비밀값만 복사</button>
            <button type="button" onClick={() => void copy(setupText(made.secret, made.mcpUrl))}>등록 명령 복사</button>
            <button type="button" onClick={() => setMade(null)}>확인</button>
          </div>
        </div>
      ) : (
        <form className="share-new" aria-label="새 토큰" onSubmit={(e) => { e.preventDefault(); void create() }}>
          <div className="field">
            <label htmlFor={ids.name}>이름</label>
            <input id={ids.name} value={name} maxLength={60} placeholder="예: 노트북의 Claude Code" onChange={(e) => setName(e.target.value)} />
          </div>
          <fieldset>
            <legend>집</legend>
            <label><input type="radio" name={`${ids.name}-scope`} checked={scope === 'all'} onChange={() => setScope('all')} /> 모든 집(새 집 만들기 포함)</label>
            <label><input type="radio" name={`${ids.name}-scope`} checked={scope === 'chosen'} onChange={() => setScope('chosen')} /> 고른 집만</label>
            {scope === 'chosen' && Object.entries(homes).map(([id, home]) => (
              <label key={id} className="indent"><input type="checkbox" checked={chosen.includes(id)}
                onChange={(e) => setChosen(e.target.checked ? [...chosen, id] : chosen.filter((c) => c !== id))} /> {home}</label>
            ))}
          </fieldset>
          <div className="field">
            <label htmlFor={ids.access}>권한</label>
            <select id={ids.access} value={access} onChange={(e) => setAccess(e.target.value as 'read' | 'write')}>
              <option value="write">읽고 쓰기</option>
              <option value="read">읽기만(메모도 다루지 못함)</option>
            </select>
          </div>
          <label><input type="checkbox" checked={photos} onChange={(e) => setPhotos(e.target.checked)} /> 방 사진과 평면도 배경이 있다는 것을 알려 주기(그림 내용은 주지 않습니다)</label>
          <div className="field">
            <label htmlFor={ids.library}>가구 라이브러리</label>
            <select id={ids.library} value={library} onChange={(e) => setLibrary(e.target.value as 'none' | 'read' | 'write')}>
              <option value="none">쓰지 않음</option>
              <option value="read">읽기</option>
              <option value="write">읽고 쓰기</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={ids.days}>기간(일)</label>
            <input id={ids.days} type="number" min={1} max={365} value={days} onChange={(e) => setDays(Math.max(1, Math.min(365, Math.round(Number(e.target.value) || 1))))} />
          </div>
          <div><button type="submit" className="main" disabled={busy || !name.trim() || (scope === 'chosen' && chosen.length === 0)}>토큰 만들기</button></div>
        </form>
      )}
      {problem && <p role="alert">{problem}</p>}
      <h3>내 토큰</h3>
      {tokens && tokens.length === 0 && <p className="hint">만든 토큰이 없습니다.</p>}
      <ul className="share-list">
        {tokens?.map((t) => (
          <TokenItem key={t.id} token={t} homes={homes} onRevoke={async () => {
            try {
              await api.revokeAgentToken(t.id)
              notify(`${t.name}: 회수했습니다. 다음 요청부터 막힙니다.`)
              void load()
            } catch (error) {
              notify(serverMessage(error), { error: true })
            }
          }} />
        ))}
      </ul>
    </Modal>
  )
}

const KIND: Record<string, string> = {
  levels: '층', walls: '벽', openings: '문·창', dividers: '경계선', rooms: '방', fixtures: '설비', placements: '가구', photos: '사진',
  furnitureVersions: '가구 모양',
}
const CHANGE = { added: '더함', removed: '지움', changed: '바꿈' } as const

/** 에이전트가 MCP clientInfo로 밝힌 이름 중 알려진 것을 읽기 쉬운 이름으로 보인다. 원래 값은 옆에 작게 둔다. */
const KNOWN_AGENTS: Record<string, string> = { 'claude-code': 'Claude Code', 'codex-mcp-client': 'Codex' }
export const agentName = (agent: string) => KNOWN_AGENTS[agent] ?? agent

/** 값을 짧게 보인다. 사람이나 에이전트가 적은 글이라 그대로 글자로만 보인다. */
function short(value: unknown): string {
  if (value === undefined) return '없음'
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > 80 ? `${text.slice(0, 77)}…` : text
}

/**
 * 에이전트가 바꾼 것(M3-16 기준 6): 에이전트 이름, 바꾼 요소, 이전 값과 새 값을 보고 묶음째 되돌린다.
 * 되돌려도 그 뒤 사람이 고친 값은 남는다. 토큰 주인과 소유자만 되돌린다.
 */
export function AgentBatchesDialog({ api, spaceId, branchId, me, role, frozen = false, onClose }: {
  api: ServerApi
  /** 과거 시점이나 비교를 보는 중이라 작업본을 고치는 되돌리기를 막는다. */
  frozen?: boolean
  spaceId: string
  branchId: string
  me: string | null
  role: ServerRole | null
  onClose(): void
}) {
  const [batches, setBatches] = useState<AgentBatchInfo[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const load = useEffectEvent(async () => {
    try {
      setBatches(await api.agentBatches(spaceId, branchId))
      setProblem(null)
    } catch (error) {
      setProblem(serverMessage(error))
    }
  })
  useEffect(() => { void load() }, [spaceId, branchId])
  const undo = async (batch: AgentBatchInfo) => {
    setBusy(batch.batchId)
    try {
      const result = await api.undoAgentBatch(spaceId, branchId, batch.batchId)
      const kept = result.notes.length
      notify(kept > 0 ? `‘${batch.label}’을(를) 되돌렸습니다. 그 뒤 사람이 고친 ${kept}곳은 남겼습니다.` : `‘${batch.label}’을(를) 되돌렸습니다.`)
      await load()
    } catch (error) {
      notify(serverMessage(error), { error: true })
    } finally {
      setBusy(null)
    }
  }
  return (
    <Modal title="에이전트가 바꾼 것" className="panel agents" onClose={onClose} actions={<button type="button" onClick={onClose}>닫기</button>}>
      {problem && <p role="alert">{problem}</p>}
      {!batches && !problem && <p role="status">읽는 중…</p>}
      {batches?.length === 0 && <p className="hint">이 브랜치에서 에이전트가 바꾼 것이 없습니다.</p>}
      {frozen && <p className="hint">과거 시점이나 비교를 보는 동안에는 되돌릴 수 없습니다. 닫은 뒤에 되돌려 주세요.</p>}
      <ol className="agent-batches">
        {batches?.map((b) => {
          const mayUndo = b.undoable && (b.userId === me || role === 'owner')
          return (
            <li key={b.batchId}>
              <p><b>{agentName(b.agent)}</b>{agentName(b.agent) !== b.agent && <small> ({b.agent})</small>}: {b.label} <small>{timeFormat.format(b.at)}{b.undoneAt ? ' · 되돌림' : ''}</small></p>
              <ul>
                {b.items.map((item) => (
                  <li key={`${item.kind}:${item.id}`}>
                    {KIND[item.kind] ?? item.kind} {item.name ? `‘${item.name}’` : ''} {CHANGE[item.change]}
                    {item.fields.filter((f) => !f.field.startsWith('provenance')).map((f) => (
                      <span key={f.field} className="agent-field"><code>{f.field}</code> {short(f.before)} → {short(f.after)}</span>
                    ))}
                  </li>
                ))}
              </ul>
              {mayUndo && <button type="button" disabled={busy !== null || frozen} onClick={() => void undo(b)}>{busy === b.batchId ? '되돌리는 중…' : '묶음째 되돌리기'}</button>}
              {b.undoable && !mayUndo && <p className="hint">토큰 주인이나 소유자만 되돌릴 수 있습니다.</p>}
            </li>
          )
        })}
      </ol>
    </Modal>
  )
}
