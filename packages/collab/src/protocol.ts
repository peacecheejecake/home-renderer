import type { Actor, Change, Note, Rejection, Scene, WireChange } from '@home-renderer/scene-core'
import { z } from 'zod'
import { presenceUpdateSchema, type PresenceMessage, type PresenceUpdate } from './presence.ts'

/**
 * 실시간 편집의 메시지 형식. 서버가 순서를 정하는 변경 목록 방식이다(M3-1에서 확정).
 *
 * 클라이언트(탭)는 서버가 확정한 장면에 아직 확정되지 않은 자기 묶음을 얹어 그린다.
 * 서버는 클라이언트마다 opNo 순서대로 묶음을 하나씩 checkBatch로 검사·적용하고, 번호(seq)를 붙여 모두에게 보낸다.
 * - 이미 처리한 opNo(그 클라이언트의 lastOpNo 이하)는 버린다. 다시 보낸 묶음이 두 번 적용되지 않게 하기 위해서다.
 * - 앞질러 온 opNo는 앞 번호가 올 때까지 기다린다. 버리면 다시 보낸 앞 번호가 "이미 처리함"이 되어 편집이 알림 없이 사라진다.
 * - 묶음은 checkBatch(scene, changes, { conditional: batch.kind !== 'edit' })로 검사한다. 기본값은 일반 편집(false)이다.
 *   일반 편집(edit)의 조건부 변경을 받으면 지워진 요소를 고치는 묶음이 거절되지 않고 반쪽만 적용될 수 있다.
 * - 확정 전에 장면, seq, 변경 기록, lastOpNo, 최근 거절을 한 트랜잭션으로 저장한다(RoomStore.confirm).
 * - 클라이언트는 seq 빈틈이 채워질 때까지 뒤의 확정을 적용하지 않는다. 오래 비면 hello를 다시 보낸다(GAP_TIMEOUT_MS).
 */

/** 형식이 바뀌면 올린다. 맞지 않으면 서버가 closed(PROTOCOL)로 닫고, 클라이언트는 대기 변경을 보존한 채 새로고침을 안내한다. */
export const PROTOCOL_VERSION = 1

export const COLLAB_LIMITS = {
  /** 클라이언트마다 서버가 기억하는 최근 거절 수. 재연결 응답(welcome.rejects)으로 준다. */
  recentRejects: 50,
  /** 클라이언트 id, 묶음 id의 최대 글자 수 */
  id: 100,
  /** 묶음 이름의 최대 글자 수 */
  label: 200,
  /** 확정 번호의 빈틈을 이만큼 기다려도 채워지지 않으면 다시 hello를 보낸다(ms). 메시지를 잃은 경우에 대비한다. */
  gapTimeoutMs: 5000,
  /** 방에 이만큼 확정이 없으면 서버가 tick을 보낸다(ms). */
  tickMs: 10_000,
} as const

/** 묶음의 종류. 실행 취소 기록을 어디에 쌓을지 정한다. */
export type BatchKind = 'edit' | 'undo' | 'redo'

export interface SubmittedBatch {
  /** 묶음 id. 확정과 거절을 이 id로 돌려준다. */
  id: string
  label: string
  /** 사람의 편집인지 에이전트의 편집인지. 서버는 연결의 사용자로 기록하고, 여기 적힌 사용자 id는 믿지 않는다. */
  actor: Actor
  kind: BatchKind
  changes: WireChange[]
}

export interface Submit {
  type: 'submit'
  clientId: string
  /** 클라이언트(탭)마다 1부터 하나씩 는다. */
  opNo: number
  /** 보낼 때 클라이언트가 알던 마지막 확정 번호. 겹침 알림(findConflicts)에만 쓴다. */
  baseSeq: number
  /** 클라이언트가 아는 세대. 서버와 다르면 적용하지 않고 거절한다(되돌리기 뒤에 늦게 온 변경). */
  epoch: number
  batch: SubmittedBatch
}

export interface Hello {
  type: 'hello'
  protocol: number
  clientId: string
  /** 빈틈없이 받은 마지막 확정 번호. 처음이면 0 */
  lastSeq: number
  epoch: number
  /**
   * 장면이 없어(처음 열었고 브라우저에 저장된 장면도 없다) 확정 목록 대신 장면 전체가 필요하다.
   * lastSeq 0의 장면을 클라이언트가 모르므로 seq 1부터 다시 보내 주는 것으로는 이을 수 없다.
   */
  snapshot?: true
  /**
   * 닫힌 탭의 대기 묶음을 이어받아 보내기만 하는 연결이다(M3-8의 이어받기). 접속 상태(M3-9)에 넣지 않는다.
   * 그 탭은 이미 닫혔으므로 접속자로 보이면 안 된다.
   */
  passive?: true
}

/** 접속 상태(presence.ts)는 장면 변경과 다른 메시지다. 서버는 저장하지 않고 방 안에서만 중계한다. */
export type ClientMessage = Submit | Hello | PresenceUpdate

/** 같은 요소를 다른 사람이 그사이 고쳤거나 지웠다. 양쪽에 알린다. */
export interface Conflict {
  kind: Change['kind']
  id: string
  /** 겹친 상대의 확정 */
  otherClientId: string
  otherSeq: number
}

/** 서버가 묶음을 확정했다. 모두에게 보낸다. */
export interface Confirm {
  type: 'confirm'
  seq: number
  clientId: string
  /** 서버 안의 에이전트(MCP)가 만든 묶음이면 0 */
  opNo: number
  batchId: string
  /** 서버가 연결에서 정한 사용자 id. 에이전트의 편집이면 토큰 주인이다. */
  userId: string
  actor: Actor
  kind: BatchKind
  label: string
  /** 서버가 실제로 적용한 변경(checkBatch의 changes). 모든 클라이언트가 applyChanges로 그대로 적용한다. */
  changes: Change[]
  /** 보낸 사람에게 알릴 건너뛴 항목 */
  notes: Note[]
  conflicts: Conflict[]
}

/** 서버가 묶음을 거절했다. 보낸 사람에게만 보낸다. */
export interface Reject {
  type: 'reject'
  clientId: string
  opNo: number
  batchId: string
  rejection: Rejection | { code: 'EPOCH'; index: null; reason: string }
}

export interface Welcome {
  type: 'welcome'
  protocol: number
  epoch: number
  seq: number
  /** 이 클라이언트의 묶음 중 처리를 끝낸(적용했거나 거절한) 마지막 번호. 이 이하의 대기 묶음은 다시 보내지 않는다. */
  lastOpNo: number
  /** lastSeq 뒤의 확정. 기록이 지워져 이을 수 없거나, 세대가 다르거나, hello.snapshot이면 비우고 snapshot을 준다. */
  confirms: Confirm[]
  snapshot?: { seq: number; scene: Scene }
  /** 끊긴 사이 거절된 이 클라이언트의 묶음. 최근 COLLAB_LIMITS.recentRejects개까지 */
  rejects: Reject[]
  /**
   * hello의 세대가 지금보다 이전이고(끊긴 사이 되돌리기가 있었다) 마지막 되돌리기가 자동 커밋 브랜치를 만들었으면 그 id.
   * reset.autoCommitBranch와 같은 뜻이다. 대기 묶음을 그 브랜치로 옮기거나 버리게 한다.
   */
  autoCommitBranch?: string
  /**
   * welcome.autoCommitBranch와 같은 조건(끊긴 사이 세대가 바뀌었다)에서 마지막 교체의 원인. reset.cause와 같은 뜻이다.
   * 끊긴 사이 교체가 여러 번 있었으면 마지막 것만 준다.
   */
  cause?: ReplaceCause
  /**
   * 이 서버가 접속 상태의 viewpoint(M5-11)를 받아 중계한다. 없으면 탭은 viewpoint를 빼고 보낸다.
   * 예전 서버는 모르는 필드가 든 접속 상태를 통째로 버리기 때문이다. protocol 번호는 올리지 않는다.
   */
  presenceViewpoint?: true
}

/**
 * 작업본을 통째로 바꾸는(세대를 올리는) 원인(M5-8 후속). 예고와 '보낼 수 없음' 문구를 원인에 맞게 고르려고 보낸다.
 * - revert: 되돌리기, 다른 브랜치의 커밋으로 바꾸기
 * - merge: 묶음 하나로 확정하기에 큰 병합(교체 경로)
 * - move: 이 기기의 집을 옮기는 중 장면을 다시 올림
 * 선택 필드라 PROTOCOL_VERSION은 그대로다. 없거나 모르는 값(새 서버가 더한 원인)이면 메시지를 버리지 않고
 * 원인을 모르는 것으로 다룬다(replaceCause). 백업 복구로 세대가 오른 경우에는 원인을 비운다(옛 문구 '되돌려져'가 맞다).
 */
export const REPLACE_CAUSES = ['revert', 'merge', 'move'] as const
export type ReplaceCause = typeof REPLACE_CAUSES[number]

/** 받은 원인 값을 알려진 것만 남긴다. 모르는 값이나 문자열이 아닌 값은 undefined(원인 모름)다. */
export function replaceCause(value: unknown): ReplaceCause | undefined {
  return typeof value === 'string' && (REPLACE_CAUSES as readonly string[]).includes(value) ? value as ReplaceCause : undefined
}

/**
 * 세대가 바뀌었다(접속 중 되돌리기, 다른 브랜치의 커밋으로 바꾸기). 확정 장면을 통째로 바꾸고 실행 취소 기록을 비운다.
 * 대기 묶음은 이전 세대의 것이므로 적용하지 않는다. autoCommitBranch가 있으면 거기로 옮기거나 버리게 한다.
 */
export interface Reset {
  type: 'reset'
  epoch: number
  seq: number
  scene: Scene
  autoCommitBranch?: string
  /** 교체의 원인. 옛 서버는 보내지 않는다. */
  cause?: ReplaceCause
}

/** 서버가 연결을 닫는다. 이유를 보고 다시 연결할지 정한다. */
export interface Closed {
  type: 'closed'
  reason:
    /** 앱 버전이 맞지 않는다. 대기 변경을 보존하고 새로고침을 안내한다. */
    | 'PROTOCOL'
    /** 권한이 없거나 회수되었다. 다시 연결하지 않는다. */
    | 'FORBIDDEN'
    /** 브랜치가 지워졌다. */
    | 'BRANCH_GONE'
    /** 서버가 재시작한다. 다시 연결한다. */
    | 'RESTART'
    /** 너무 크거나 잦은 메시지 */
    | 'RATE'
}

/**
 * 방이 조용할 때 서버가 주기적으로(COLLAB_LIMITS.tickMs) 보내는 지금 번호. 마지막 확정 하나를 잃은 탭이
 * 빈틈을 알 수 없는 경우에 대비한다. 클라이언트는 seq가 자기 것보다 크면(같은 세대) hello를 다시 보낸다.
 */
export interface Tick {
  type: 'tick'
  epoch: number
  seq: number
}

/**
 * 소유자가 이 공간의 사진을 완전히 지웠다(M3-6 기준 6). 장면은 그대로이며, 그 사진을 가리키는 요소는
 * '삭제된 사진'으로 그리고 캐시한 사진을 버린다. hash는 이미지 id(`<해시>:<타입>` 또는 `<해시>`)의 해시 부분이다.
 * 끊겨 있던 탭은 받지 못한다. 그 탭은 이미지를 불러올 때 410으로 알게 된다.
 */
export interface ImagePurged {
  type: 'imagePurged'
  hash: string
}

/**
 * 곧 이 브랜치의 작업본을 바꾸거나(reset: 되돌리기, 다른 브랜치의 커밋으로 바꾸기) 브랜치를 지운다(branchGone)는 예고(M3-10).
 * 서버는 inMs쯤 기다린 뒤 처리한다. 그사이 확정된 편집은 되돌리기 전 자동 커밋에 들어간다.
 * 클라이언트는 대기 변경을 서둘러 보내고 사용자에게 알린다. 처리한 결과는 reset이나 closed(BRANCH_GONE)로 온다.
 */
export interface Upcoming {
  type: 'upcoming'
  action: 'reset' | 'branchGone'
  inMs: number
  /** action이 reset일 때 교체의 원인. 옛 서버는 보내지 않는다. */
  cause?: ReplaceCause
}

export type ServerMessage = Confirm | Reject | Welcome | Reset | Closed | Tick | ImagePurged | Upcoming | PresenceMessage

const id = z.string().min(1).max(COLLAB_LIMITS.id)
const count = z.int().nonnegative()
const actorSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('user') }),
  z.strictObject({ type: z.literal('agent'), name: z.string().trim().min(1).max(COLLAB_LIMITS.label) }),
])
const helloSchema = z.strictObject({
  type: z.literal('hello'), protocol: count, clientId: id, lastSeq: count, epoch: count, snapshot: z.literal(true).optional(),
  passive: z.literal(true).optional(),
})
const submitSchema = z.strictObject({
  type: z.literal('submit'),
  clientId: id,
  opNo: z.int().positive(),
  baseSeq: count,
  epoch: count,
  batch: z.strictObject({
    id,
    label: z.string().max(COLLAB_LIMITS.label),
    actor: actorSchema,
    kind: z.enum(['edit', 'undo', 'redo']),
    // 변경 하나하나의 형식은 checkBatch가 보고 이유와 함께 거절한다. 여기서 막으면 묶음 id 없이 버려진다.
    changes: z.array(z.unknown()),
  }),
})
const clientMessageSchema = z.discriminatedUnion('type', [helloSchema, submitSchema, presenceUpdateSchema])

/**
 * 클라이언트가 보낸 메시지의 겉 형식을 본다. 맞지 않으면 null이며, 서버는 그 메시지를 버린다.
 * changes의 내용은 보지 않는다. checkBatch가 MALFORMED로 거절해 보낸 사람에게 묶음 id와 함께 알린다.
 */
export function parseClientMessage(input: unknown): ClientMessage | null {
  const parsed = clientMessageSchema.safeParse(input)
  return parsed.success ? parsed.data as ClientMessage : null
}
