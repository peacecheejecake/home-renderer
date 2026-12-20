import { fixtureCatalog, openingCatalog } from '@home-renderer/editor-2d'
import { findEntity, type ElementRef, type Scene } from '@home-renderer/scene-core'
import { useEffect, useRef, useState } from 'react'
import type { AgentChange, ChangedField, ChangedItem } from '../state/agent-record.ts'
import { isSelectable, plainText, roomTypeNames } from '../state/names.ts'
import type { HomeSession, SessionSnapshot } from '../state/session.ts'
import { formatTime } from './time.ts'

const SHOWN = 6

/** 에이전트가 이 집에서 바꾼 것. 새것이 위에 온다. 이름과 설명은 에이전트가 정한 글이라 글자로만 보여준다. */
export default function AgentChanges({ session, snapshot, status, needs, onShow, onSettings, readOnly = false }: {
  session: HomeSession
  /** 비교 중에는 이 집을 고치는 단추를 감춘다. */
  readOnly?: boolean
  snapshot: SessionSnapshot
  status: string
  needs: boolean
  onShow(target: ElementRef): void
  onSettings(): void
}) {
  const { agentLog, agentLast, scene, title } = snapshot
  const list = agentLog.toReversed()
  const unsaved = new Set(snapshot.save.type === 'failed' || snapshot.save.type === 'conflict' ? session.unstoredAgentChanges.map(({ id }) => id) : [])
  const root = useRef<HTMLDivElement>(null)
  // 처음 열 때는 이 내용이 늦게 와서, 메뉴가 첫 버튼 대신 목록에 포커스를 두었다.
  useEffect(() => {
    if (document.activeElement === root.current!.closest('.menu-list')) root.current!.querySelector('button')!.focus({ preventScroll: true })
  }, [])
  return (
    <div ref={root} className="agent-changes">
      <div className="agent-head" data-needs={needs || undefined}>
        <p><b>에이전트</b> {status}</p>
        <button type="button" onClick={onSettings}>연결 설정</button>
      </div>
      {list.length === 0 && <p className="hint">아직 에이전트가 이 집에서 바꾼 것이 없습니다. 바꾸면 여기에 누가 무엇을 바꿨는지 나옵니다.</p>}
      <ol>
        {list.map((change) => (
          <li key={change.id} data-undone={change.undone}>
            <Change change={change} scene={scene} onShow={onShow} />
            {unsaved.has(change.id) && <p className="agent-unsaved">아직 저장하지 못했습니다</p>}
            {change.undone ? <p className="agent-undone">{change.undoneBy === undefined ? '내가 되돌렸습니다' : <><bdi>{plainText(change.undoneBy)}</bdi>: 되돌렸습니다</>}</p>
              : readOnly ? null
              : change.id === agentLast?.id ? <button type="button" className="agent-undo" onClick={session.undo}>이 묶음 되돌리기</button>
              : change.title && change.title.to === title && <button type="button" className="agent-undo" onClick={() => session.rename(change.title!.from)}>이전 이름으로</button>}
          </li>
        ))}
      </ol>
      {list.some((c) => c.type === 'edited' && !c.undone && c.id !== agentLast?.id) && (
        <p className="hint">뒤에 다른 편집이 있는 묶음은 위쪽의 실행 취소로 나중 것부터 차례로 되돌립니다. 새로 고치거나 집에서 나가기 전의 편집은 되돌릴 수 없습니다.</p>
      )}
    </div>
  )
}

function Change({ change: { agent, label, at, items, more, title }, scene, onShow }: { change: AgentChange; scene: Scene; onShow(target: ElementRef): void }) {
  const [all, setAll] = useState(false)
  // 사용자 값을 덮어쓴 것은 접지 않는다. 사용자가 확인해야 하는 것이다.
  const overwritten = items.filter((i) => i.user || i.fields.some(isOverwritten)).length
  const shown = all ? items : items.slice(0, Math.max(SHOWN, overwritten))
  return (
    <>
      <p className="agent-who"><b><bdi>{plainText(agent)}</bdi></b> <span>{formatTime(at)}</span></p>
      <h3><bdi>{plainText(label)}</bdi></h3>
      {title && <p className="agent-value">이름 <s><bdi>{plainText(title.from)}</bdi></s> → <b><bdi>{plainText(title.to)}</bdi></b></p>}
      {shown.length > 0 && (
        <ul>
          {shown.map((item) => <Item key={`${item.kind} ${item.id}`} item={item} scene={scene} onShow={onShow} />)}
        </ul>
      )}
      {shown.length < items.length && <button type="button" className="quiet" onClick={() => setAll(true)}>{items.length - shown.length}개 더 보기</button>}
      {all && more > 0 && <p className="hint">이 밖에 {more}개가 더 있습니다.</p>}
    </>
  )
}

const isOverwritten = (f: ChangedField) => f.user === true && !f.followed
const actions: Record<ChangedItem['type'], string> = { added: '추가', updated: '고침', removed: '지움' }

function Item({ item: { type, kind, id, name, fields, user }, scene, onShow }: { item: ChangedItem; scene: Scene; onShow(target: ElementRef): void }) {
  // 그 뒤에 지워졌거나, 사진처럼 평면도에서 고를 수 없는 것이면 눌러도 갈 곳이 없다.
  const target = isSelectable(kind) && findEntity(scene, kind, id) !== undefined ? { kind, id } : null
  const moved = fields.length > 0 && fields.every((f) => f.followed)
  const values = fields.flatMap((field) => describe(field, kind))
  return (
    <li>
      <button type="button" disabled={!target} data-type={type} onClick={() => target && onShow(target)}>
        <b>{plainText(name)}</b> <span>{moved ? '따라 움직임' : actions[type]}{!target && type !== 'removed' && ' (지금은 없음)'}</span>
        {user && <> <em>내가 만들거나 고친 것</em></>}
        {values.map(({ label, from, to, mine }) => (
          <span key={label} className="agent-value" data-mine={mine || undefined}>
            {mine && <em>내가 정한 값을 바꿈</em>} {label} <s>{from}</s> → <b>{to}</b>
          </span>
        ))}
      </button>
    </li>
  )
}

interface Value { label: string; from: string; to: string; mine: boolean }

const labels: Record<string, string> = {
  name: '이름', type: '종류', kind: '종류', thickness: '두께', height: '높이', width: '폭', sillHeight: '바닥에서의 높이', ceilingHeight: '천장 높이',
  start: '시작점', end: '끝점', position: '위치', rotation: '각도', size: '크기', swing: '여는 방향', floorColor: '바닥 색', wallColor: '벽 색', ceilingColor: '천장 색',
}

function describe(field: ChangedField, kind: ChangedItem['kind']): Value[] {
  const label = labels[field.field]
  if (!label) return []
  return [{ label, from: show(field.field, field.from, kind), to: show(field.field, field.to, kind), mine: isOverwritten(field) }]
}

const nameOf = (names: Record<string, string | { label: string }>, value: unknown) => {
  const found = typeof value === 'string' && Object.hasOwn(names, value) ? names[value] : undefined
  return typeof found === 'object' ? found.label : found
}

function show(field: string, value: unknown, kind: ChangedItem['kind']): string {
  if (value === undefined) return field === 'height' && kind === 'walls' ? '천장까지' : '없음'
  if (field === 'type') return nameOf(roomTypeNames, value) ?? '기타'
  if (field === 'kind') return nameOf(kind === 'openings' ? openingCatalog : fixtureCatalog, value) ?? '기타'
  if (field === 'rotation') return `${String(value)}도`
  if (typeof value === 'number') return `${value.toLocaleString('ko-KR')}mm`
  if (value !== null && typeof value === 'object') {
    const { x, y, width, depth, height, hinge, side } = value as Record<string, unknown>
    if (typeof x === 'number' && typeof y === 'number') return `(${x.toLocaleString('ko-KR')}, ${y.toLocaleString('ko-KR')})`
    if (typeof width === 'number') return `${width} × ${String(depth)} × ${String(height)}mm`
    if (hinge) return `경첩 ${hinge === 'start' ? '시작 쪽' : '끝 쪽'}, ${side === 'left' ? '왼쪽' : '오른쪽'}으로 열림`
    return '바뀜'
  }
  return plainText(String(value)) || '빈 이름'
}
