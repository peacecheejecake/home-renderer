import type { CollabEvent, CollabState, Conflict, ConnectionStatus, PresenceEvent, Reject, ReplaceCause } from '@home-renderer/collab'
import { findEntity, type ElementRef, type Kind, type Note, type Scene } from '@home-renderer/scene-core'
import { elementName } from '../names.ts'

/**
 * 실시간 편집(collab)의 상태와 사건을 화면 문구로 바꾼다(M3-14). 화면을 모르는 순수 함수라 Node에서 시험한다.
 * 문구를 정하는 곳은 여기 하나다. 편집 화면은 LiveNotice를 알림으로 띄우고, target이 있으면 '이동' 버튼을 단다.
 */

export interface LiveNotice {
  text: string
  error?: boolean
  /** 알림에서 그 요소로 이동할 수 있다. */
  target?: ElementRef
}

/** 상단의 연결 표시. tone은 색을 고르는 데 쓴다. */
export interface StatusLabel {
  text: string
  /** 길게 설명할 글(title, 화면 읽기 프로그램) */
  detail: string
  tone: 'ok' | 'busy' | 'warn' | 'error'
}

/** 연결 상태, 보내지 못한 변경 수, 권한 없음을 구분해 보여준다(기준 2). */
export function statusLabel(state: Pick<CollabState, 'status' | 'pending' | 'stranded' | 'storage'>, signedOut = false): StatusLabel {
  const { status, pending } = state
  const unsent = pending > 0 ? ` · 보내지 못한 변경 ${pending}개` : ''
  const label = ((): StatusLabel => {
    switch (status) {
      case 'connecting':
        return { text: `연결 중${unsent}`, detail: '서버에 연결하는 중입니다. 그동안 고친 것은 이 브라우저에 두었다가 연결되면 보냅니다.', tone: 'busy' }
      case 'online':
        return pending > 0
          ? { text: `보내는 중 ${pending}개`, detail: '고친 것을 서버에 보내고 확인을 기다리는 중입니다.', tone: 'busy' }
          : { text: '실시간 연결됨', detail: '고친 것이 바로 서버에 저장되고 함께 보는 사람에게 보입니다.', tone: 'ok' }
      case 'offline':
        if (signedOut) return { text: `로그인 필요${unsent}`, detail: '로그인이 풀려 서버에 연결하지 못합니다. 다시 로그인하면 보내지 못한 변경을 보냅니다.', tone: 'error' }
        return { text: `끊김${unsent}`, detail: '서버와 연결이 끊겼습니다. 계속 고칠 수 있고, 고친 것은 이 브라우저에 두었다가 다시 연결되면 보냅니다.', tone: 'warn' }
      case 'outdated':
        return { text: '새 버전 필요', detail: '앱이 서버와 맞지 않습니다. 새로 고치면 보내지 못한 변경을 이어서 보냅니다.', tone: 'error' }
      case 'forbidden':
        return { text: '권한 없음', detail: '이 집을 고칠 권한이 없습니다.', tone: 'error' }
      case 'branch-gone':
        return { text: '브랜치 없음', detail: '이 브랜치가 지워져 더 고칠 수 없습니다.', tone: 'error' }
      case 'closed':
        return { text: '닫힘', detail: '연결을 닫았습니다.', tone: 'warn' }
    }
  })()
  if (state.storage === 'failed') {
    return { ...label, text: `${label.text} · 저장 안 됨`, detail: `${label.detail} 브라우저에 저장하지 못한 변경이 있어 이 탭을 닫으면 잃을 수 있습니다.`, tone: 'error' }
  }
  return label
}

/** 편집할 수 없는 상태의 설명. 편집할 수 있으면 null */
export function blockedText(status: ConnectionStatus): string | null {
  switch (status) {
    case 'outdated': return '앱이 새 버전으로 바뀌어 지금 화면으로는 고칠 수 없습니다. 새로 고쳐 주세요. 보내지 못한 변경은 이 브라우저에 남아 새로 고친 뒤 이어서 보냅니다.'
    case 'forbidden': return '이 집을 고칠 권한이 없어졌습니다.'
    case 'branch-gone': return '이 브랜치가 지워졌습니다. 더 고칠 수 없습니다.'
    default: return null
  }
}

const REJECTION: Record<Reject['rejection']['code'], string> = {
  GONE: '다른 사람이 그사이 지운 것을 고치려 했습니다',
  MISSING_PARENT: '그사이 딸린 벽이나 방, 층이 지워졌습니다',
  EXISTS: '같은 것이 이미 있습니다',
  LIMIT: '집이 너무 커져 더 늘릴 수 없습니다',
  TOO_MANY: '한 번에 바꾸는 것이 너무 많습니다',
  ENDPOINT_CHANGED: '다른 사람이 그사이 벽 끝을 옮겨 되돌리면 이음매가 끊깁니다',
  EPOCH: '그사이 집이 되돌려졌습니다',
  MALFORMED: '서버가 받을 수 없는 변경입니다',
  BAD_FIELD: '서버가 받을 수 없는 변경입니다',
  INVALID: '서버가 받을 수 없는 변경입니다',
  IMMUTABLE: '서버가 받을 수 없는 변경입니다',
  DIFFERENT_VERSION: '같은 가구 정보가 다른 내용으로 이미 있습니다',
}

const kindWord: Partial<Record<Kind, string>> = { walls: '벽', rooms: '방', placements: '가구', openings: '문·창', dividers: '경계선', fixtures: '설비' }

/** 이 탭이 사건을 문구로 바꿀 때 필요한 것 */
export interface LiveContext {
  /** 지금 화면의 장면 */
  view: Scene | null
  /** 앞서 보인 화면 장면들(최근 것부터). 지워진 요소의 이름과 자리를 찾는다. */
  before: readonly Scene[]
  /** 클라이언트 id의 사람 이름. 모르면 null */
  who(clientId: string): string | null
}

/** 읽기 권한인 집을 열려 할 때의 안내. 편집 화면은 실시간 연결이라 쓰기 권한이 있어야 열린다. */
export const READER_TEXT = '읽기 권한이라 마지막 커밋을 보는 화면으로 엽니다. 고치려면 소유자에게 쓰기 권한을 받아야 합니다.'

/** 알림에 쓸 사람 이름. 이름 뒤에 존칭이나 받침에 따라 갈리는 조사를 붙이지 않게 문장을 짠다(도, 의). */
const named = (name: string | null) => name ?? '다른 사람'

/** 요소가 있는 가장 최근 장면(지금 장면, 그다음 앞서 보인 장면) */
function sceneWith(ctx: Pick<LiveContext, 'view' | 'before'>, ref: ElementRef): Scene | undefined {
  return [ctx.view, ...ctx.before].find((scene): scene is Scene => scene !== null && findEntity(scene, ref.kind, ref.id) !== undefined)
}

/** 이름을 지금 장면에서, 없으면 앞서 보인 장면에서 찾는다. */
function nameOf(ctx: Pick<LiveContext, 'view' | 'before'>, ref: ElementRef): string {
  const scene = sceneWith(ctx, ref)
  return scene ? elementName(scene, ref) : kindWord[ref.kind as Kind] ?? '요소'
}

/**
 * 겹친 요소로 이동할 곳. 지금 장면에 있으면 그것, 지워진 벽이면 그 자리에 남은 벽, 그도 없으면 없음.
 * 벽 나누기는 원래 벽을 줄이고 같은 선 위에 새 벽을 넣는다. 나누기와 삭제가 겹치면 원래 벽은 지워지고 새 벽만 남으므로,
 * 앞서 보인 장면에서 원래 벽의 선을 찾아, 같은 층에서 그 선 위에 놓이고 원래 벽과 맞닿거나 겹치는 벽을 고른다.
 */
export function conflictTarget(ctx: Pick<LiveContext, 'view' | 'before'>, ref: ElementRef): ElementRef | undefined {
  const { view } = ctx
  if (!view) return undefined
  if (findEntity(view, ref.kind, ref.id)) return ref
  if (ref.kind !== 'walls') return undefined
  const old = ctx.before.map((scene) => findEntity(scene, 'walls', ref.id)).find((w) => w !== undefined)
  if (!old) return undefined
  const piece = Object.values(view.walls).find((w) => w.levelId === old.levelId && sameLineTouching(w, old))
  return piece ? { kind: 'walls', id: piece.id } : undefined
}

type Segment = { start: { x: number; y: number }; end: { x: number; y: number } }

function sameLineTouching(piece: Segment, old: Segment) {
  const { start: a, end: b } = old
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  if (length === 0) return false
  const off = (p: { x: number; y: number }) => Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / length
  const along = (p: { x: number; y: number }) => ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / length
  // 좌표는 mm 정수로 반올림되므로 1mm까지 같은 선으로 본다.
  if (off(piece.start) > 1 || off(piece.end) > 1) return false
  const [lo, hi] = [along(piece.start), along(piece.end)].sort((x, y) => x - y) as [number, number]
  return hi >= -1 && lo <= length + 1
}

/**
 * 겹침 하나의 알림. mine이면 내 편집이 나중에 반영되었고, 아니면 상대의 편집이 나중이다.
 * other는 상대 탭이다. 내 편집이 나중이면 겹침의 otherClientId가, 상대의 편집이 나중이면 그 확정을 보낸 탭이 상대다.
 */
function conflictNotice(ctx: LiveContext, conflict: Conflict, mine: boolean, other: string): LiveNotice {
  const ref = { kind: conflict.kind, id: conflict.id } as ElementRef
  const name = nameOf(ctx, ref)
  const who = named(ctx.who(other))
  const target = conflictTarget(ctx, ref)
  const gone = !ctx.view || !findEntity(ctx.view, ref.kind, ref.id)
  const tail = gone
    ? target ? '원래 자리는 나뉘었거나 지워졌습니다. 남은 자리를 확인해 주세요.' : '지금은 지워져 없습니다.'
    : mine ? '같은 값을 고쳤다면 내가 고친 값이 남았습니다. 확인해 주세요.' : `같은 값을 고쳤다면 ${who}의 값이 남았습니다. 확인해 주세요.`
  return { text: `${name}: 같은 때에 ${who}도 고쳤습니다. ${tail}`, error: true, ...(target && { target }) }
}

const NOTE: Partial<Record<Note['code'], string>> = {
  CHANGED: '그사이 다른 사람이 고친 곳은 그대로 두었습니다',
  GONE: '이미 지워진 것은 건너뛰었습니다',
  HAS_NEW_CHILDREN: '그사이 다른 사람이 문·창이나 사진을 더해 지우지 않았습니다',
}

/** collab 클라이언트의 사건 하나를 알림으로 바꾼다. 알릴 것이 없으면 빈 목록이다. */
export function describeEvent(event: CollabEvent, ctx: LiveContext): LiveNotice[] {
  switch (event.type) {
    case 'rejected': {
      const code = event.rejection.code
      return [{ text: `‘${event.batch.label}’을(를) 반영하지 못했습니다. ${REJECTION[code] ?? '서버가 받지 않았습니다'}.`, error: true }]
    }
    case 'confirmed': {
      const out: LiveNotice[] = event.conflicts.map((c) => conflictNotice(ctx, c, true, c.otherClientId))
      const codes = [...new Set(event.notes.map((n) => n.code))].filter((c) => NOTE[c])
      if (codes.length > 0) {
        const what = event.batch.kind === 'undo' ? '실행 취소' : event.batch.kind === 'redo' ? '다시 실행' : `‘${event.batch.label}’`
        out.push({ text: `${what}: ${codes.map((c) => NOTE[c]).join('. ')}.` })
      }
      return out
    }
    case 'conflict':
      return event.conflicts.map((c) => conflictNotice(ctx, c, false, event.by))
    case 'settled':
      return event.batches.length > 0
        ? [{ text: `끊긴 사이 서버가 처리한 편집 ${event.batches.length}개는 결과를 받지 못해 서버의 내용에 맞췄습니다. 빠진 것이 없는지 확인해 주세요.` }]
        : []
    case 'snapshot':
      // 세션은 처음 장면을 받은 뒤에 만들어지므로 여기 오는 것은 다시 받은 경우다.
      return [{ text: '오래 끊겨 있어 집 전체를 새로 받았습니다. 그 전의 편집은 실행 취소할 수 없습니다.' }]
    case 'reset': {
      // 병합(cause merge)은 보통 세션이 병합 커밋을 읽어 알린다(live-session.ts mergeOrReset). 읽지 못했을 때 이 문구다.
      const what = event.cause === 'merge' ? '병합한 내용으로 이 집이 바뀌었습니다.'
        : event.cause === 'move' ? '옮기는 중인 집을 다시 올려 서버의 집이 바뀌었습니다.'
          : '이 집이 되돌려졌습니다.'
      return [{ text: `${what} 화면을 새 내용으로 바꾸고 실행 취소 기록을 비웠습니다.`, error: true }]
    }
    case 'stranded':
      // 보낼 수 없게 된 묶음은 처리할 때까지 편집 화면에 계속 보여준다(strandedText).
      return []
    case 'storage':
      if (event.ok) return [{ text: '보내지 못한 변경을 다시 브라우저에 저장했습니다.' }]
      return [{
        text: event.quota
          ? '브라우저 저장 공간이 가득 차 보내지 못한 변경을 저장하지 못했습니다. 이 탭을 닫으면 잃을 수 있습니다.'
          : '보내지 못한 변경을 브라우저에 저장하지 못했습니다. 이 탭을 닫으면 잃을 수 있습니다.',
        error: true,
      }]
    case 'adopted':
      return [{ text: `닫힌 탭에서 보내지 못한 변경 ${event.count}개를 이어서 보냅니다.` }]
    case 'unreadable':
      return [{ text: `다른 버전의 앱이 남긴 변경 ${event.count}개를 읽지 못했습니다. 지우지 않고 둡니다.`, error: true }]
    case 'imagePurged':
      return [{ text: '소유자가 이 집의 사진을 완전히 지웠습니다. 그 사진은 ‘삭제된 사진’으로 보입니다.' }]
    case 'upcoming':
      // 처리될 때까지 편집 화면에 계속 보여준다(upcomingText).
      return []
    case 'serverBatch':
      // 병합(server:merge)은 병합 커밋을 읽은 뒤 세션이 알린다(live-session.ts mergedHere).
      return []
    case 'status':
    case 'change':
      return []
  }
}

/** 접속 상태의 사건(남이 내가 고른 것을 지웠다)을 알림으로 바꾼다. */
export function describePresence(event: PresenceEvent, ctx: Pick<LiveContext, 'view' | 'before'>): LiveNotice[] {
  if (event.type !== 'removed') return []
  const who = named(event.by?.name ?? null)
  const what = event.moving.length > 0 ? '옮기던 것' : event.selection ? nameOf(ctx, event.selection) : '고른 것'
  return [{ text: `${who}의 편집으로 ${what}이(가) 지워졌습니다. ${event.moving.length > 0 ? '옮기기를 그만두었습니다.' : '선택을 풀었습니다.'}`, error: true }]
}

/** 예고(Upcoming)의 제목. cause는 교체(reset)의 원인이며 없으면(옛 서버) 되돌리기로 본다. */
export function upcomingTitle(action: 'reset' | 'branchGone', cause?: ReplaceCause): string {
  if (action === 'branchGone') return '브랜치 삭제 예고'
  return cause === 'merge' ? '병합 예고' : cause === 'move' ? '집 바꿈 예고' : '되돌리기 예고'
}

/** 되돌리기·병합·브랜치 삭제 예고(Upcoming)의 문구. cause가 없으면(옛 서버) 되돌리기 문구다. */
export function upcomingText(action: 'reset' | 'branchGone', seconds: number, cause?: ReplaceCause): string {
  const when = seconds > 0 ? `${seconds}초 뒤` : '곧'
  if (action === 'branchGone') return `${when} 이 브랜치가 지워집니다. 그때까지 보내지 못한 변경은 파일로 저장하거나 버릴 수 있습니다.`
  // 병합의 교체 경로는 기다린 뒤 그때의 작업본으로 다시 계산하므로 그사이 확정된 편집은 병합 결과에 들어간다(자동 커밋 없음).
  if (cause === 'merge') return `${when} 병합한 내용으로 이 집을 바꿉니다. 그때까지 보낸 변경은 병합 결과에 들어갑니다.`
  if (cause === 'move') return `${when} 옮기는 중인 집을 다시 올려 서버의 집을 바꿉니다.`
  return `${when} 다른 사람이 이 집을 되돌립니다. 그때까지 고친 것은 되돌리기 전 기록에 남습니다.`
}

/** 보낼 수 없게 된 묶음의 설명(기준 4, M3-8 기준 6). cause는 reason이 epoch일 때 세대를 바꾼 원인이며 없으면 되돌리기 문구다. */
export function strandedText(count: number, reason: 'epoch' | 'forbidden' | 'branch-gone', canMove: boolean, cause?: ReplaceCause): string {
  const why = reason === 'forbidden' ? '이 집을 고칠 권한이 없어져'
    : reason === 'branch-gone' ? '브랜치가 지워져'
      : cause === 'merge' ? '그사이 큰 병합으로 집이 바뀌어'
        : cause === 'move' ? '그사이 옮기는 중인 집이 다시 올라와'
          : '그사이 집이 되돌려져'
  const choices = canMove ? '파일로 저장하거나 되돌리기 전 브랜치로 옮기거나 버릴 수 있습니다.' : '파일로 저장하거나 버릴 수 있습니다.'
  return `${why} 보내지 못한 변경이 ${count}개 있습니다. ${choices}`
}
