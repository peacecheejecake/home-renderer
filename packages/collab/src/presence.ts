import { z } from 'zod'

/**
 * 접속 상태(M3-9, RT-2)의 메시지 형식. 장면 변경과 다른 메시지이며 서버는 저장하지 않고 방 안에서만 중계한다.
 *
 * - 탭은 자기 상태(보는 층, 커서, 선택, 끄는 중인 물체)를 통째로 보낸다. 서버는 연결마다 마지막 것만 두고,
 *   PRESENCE_LIMITS.flushMs마다 바뀐 것만 모아 한 번에 보낸다(합치기). 그래서 탭이 아무리 자주 보내도 방의 전달 빈도는 같다.
 * - 이름과 색은 서버가 연결의 사용자 id로 정한다. 탭이 보낸 사용자 id, 이름, 색은 받지 않는다(형식에 자리가 없다).
 * - 서버는 이 메시지를 장면 변경의 차례(방의 줄)에 넣지 않고, 받지 못하고 쌓인 것이 많은 연결에는 보내지 않고 건너뛴다.
 *   건너뛴 연결에는 나중에 전체를 다시 보낸다. 장면 변경의 전달이 밀리지 않게 하기 위해서다.
 * - 연결이 끊기면 그 탭의 상태는 사라진다(gone). 응답 없이 사라진 연결은 서버의 ping(heartbeatMs)이 정리한다.
 *
 * 이 파일은 protocol.ts를 가져오지 않는다. protocol.ts가 이 파일의 형식 검사를 쓰기 때문이다(순환 참조를 피한다).
 */

export const PRESENCE_LIMITS = {
  /** 탭이 상태를 보내는 최소 간격(ms). 그사이 바뀐 것은 합쳐 마지막 것만 보낸다. */
  sendIntervalMs: 50,
  /** 서버가 바뀐 상태를 모아 보내는 간격(ms) */
  flushMs: 50,
  /**
   * 끄는 중인 물체의 최대 수(위에 얹혀 함께 움직이는 것 포함). id가 UUID인 물체로 가득 채워도 메시지가
   * messageBytes 안에 들어야 한다. 넘으면 서버가 통째로 버려 상대에게 아무것도 보이지 않는다(protocol.test.ts에서 잰다).
   */
  moving: 50,
  /** 좌표의 절댓값 상한(mm). 장면 범위와 같은 자릿수다. */
  coordinate: 10_000_000,
  /** 접속 상태 메시지 하나의 최대 크기(byte). 넘으면 서버가 버린다. */
  messageBytes: 16 * 1024,
  /** 놓은 뒤 확정을 기다리며 끄던 자리를 더 보여주는 최대 시간(ms). 거절됐거나 확정을 잃었을 때 끝난다. */
  lingerMs: 3000,
} as const

/** 선택한 요소. scene-core의 ElementRef와 같은 모양이다. */
export interface PresenceSelection {
  kind: 'levels' | 'walls' | 'openings' | 'dividers' | 'rooms' | 'fixtures' | 'placements'
  id: string
}

/** 끄는 중인 설비나 가구의 지금 자리. editor-2d·renderer-3d의 MovingBody와 같은 모양이다. */
export interface PresenceBody {
  kind: 'fixtures' | 'placements'
  id: string
  position: { x: number; y: number; elevation: number }
  rotation: number
  size: { width: number; depth: number; height: number }
}

/**
 * 3D 화면의 시점(M5-11, RT-3). scene-core의 Viewpoint에 보기 방법(mode)을 더한 모양이다.
 * 위치와 눈높이는 mm 정수, 방향과 기울기는 0.1도로 줄여 보낸다(PresenceTracker.setLocal).
 */
export interface PresenceViewpoint {
  levelId: string
  /** 눈의 평면 좌표(mm) */
  position: { x: number; y: number }
  /** 그 층의 바닥에서 눈까지의 높이(mm) */
  eyeHeight: number
  /** 바라보는 방향(도). 0은 평면도의 위쪽(-y), 시계 방향으로 커진다. 0 이상 360 미만 */
  heading: number
  /** 올려다보는 각도(도). -90에서 90 */
  pitch: number
  /** 둘러보기(orbit)인지 걷기(first-person)인지. 따라가는 쪽이 같은 모드로 본다. */
  mode: 'orbit' | 'first-person'
}

/** 탭 하나의 접속 상태. 장면에 저장하지 않는다. */
export interface PresenceState {
  /** 보고 있는 층. 없으면 null */
  levelId: string | null
  /** 평면도 위의 커서(mm). 평면도 밖이거나 3D만 보고 있으면 null */
  cursor: { x: number; y: number } | null
  selection: PresenceSelection | null
  /** 끄는 중이면 그 물체들의 지금 자리. 아니면 빈 목록 */
  moving: PresenceBody[]
  /**
   * 끄기를 끝내며 보낸 묶음의 opNo. 받는 쪽은 그 확정이 올 때까지(최대 lingerMs) 끄던 자리를 더 보여준다.
   * 놓은 자리가 확정되기 전에 물체가 원래 자리로 돌아갔다가 다시 오는 깜박임을 막는다. 취소했으면 없다.
   */
  dropOpNo?: number
  /**
   * 3D 화면을 보고 있으면 그 시점(M5-11). 3D를 보지 않으면 없다.
   * 나중에 더한 선택 필드다. 이 필드를 모르는 서버는 형식 검사(strictObject)에서 메시지를 통째로 버리므로,
   * 탭은 welcome.presenceViewpoint가 있는 서버에만 보낸다. 이 필드를 모르는 탭은 받아도 쓰지 않는다.
   */
  viewpoint?: PresenceViewpoint
}

export const EMPTY_PRESENCE: PresenceState = { levelId: null, cursor: null, selection: null, moving: [] }

/** 탭 → 서버. 연결의 hello와 같은 clientId여야 한다. state가 null이면 상태를 지운다(접속자 목록에는 남는다). */
export interface PresenceUpdate {
  type: 'presence'
  clientId: string
  state: PresenceState | null
}

/** 서버가 정한 접속자 정보. 같은 사용자의 탭은 userId와 색이 같다. */
export interface PresenceIdentity {
  clientId: string
  userId: string
  /** 표시 이름. 서버가 모르면(탈퇴 등) null */
  name: string | null
  /** CSS 색('#rrggbb') */
  color: string
}

export interface PresencePeer extends PresenceIdentity {
  /** 아직 상태를 보내지 않았으면 null */
  state: PresenceState | null
}

/**
 * 서버 → 탭. full이면 지금 방의 모든 연결(받는 탭 자신 포함)이며, 받는 쪽은 가진 것을 이것으로 바꾼다.
 * 아니면 바뀐 연결(peers)과 끊긴 연결(gone)만 담는다. self는 받는 탭 자신의 정보이며 full에만 있다.
 */
export interface PresenceMessage {
  type: 'presence'
  full?: true
  self?: PresenceIdentity
  peers: PresencePeer[]
  gone: string[]
}

/**
 * 접속자 색. 흰 바탕과 회색 벽 위에서 구별되고, 편집기의 선택색(파랑)과 임시 위치색(보라)과 헷갈리지 않는 것으로 골랐다.
 * 방 안에서 겹치지 않게 서버가 고른다(pickPresenceColor).
 */
export const PRESENCE_COLORS = [
  '#e11d48', '#ea580c', '#ca8a04', '#16a34a', '#0d9488', '#0891b2', '#c026d3', '#db2777', '#65a30d', '#9333ea',
] as const

/** 사용자 id로 정한 기본 색에서 시작해, 방에서 이미 쓰는 색을 피해 고른다. 모두 쓰고 있으면 기본 색이다. */
export function pickPresenceColor(userId: string, used: ReadonlySet<string>): string {
  let hash = 2166136261
  for (let i = 0; i < userId.length; i++) hash = Math.imul(hash ^ userId.charCodeAt(i), 16777619)
  const start = (hash >>> 0) % PRESENCE_COLORS.length
  for (let i = 0; i < PRESENCE_COLORS.length; i++) {
    const color = PRESENCE_COLORS[(start + i) % PRESENCE_COLORS.length]!
    if (!used.has(color)) return color
  }
  return PRESENCE_COLORS[start]!
}

const coordinate = z.number().finite().min(-PRESENCE_LIMITS.coordinate).max(PRESENCE_LIMITS.coordinate)
const length = z.number().finite().nonnegative().max(PRESENCE_LIMITS.coordinate)
const entityId = z.string().min(1).max(100)
const presenceStateSchema = z.strictObject({
  levelId: entityId.nullable(),
  cursor: z.strictObject({ x: coordinate, y: coordinate }).nullable(),
  selection: z.strictObject({
    kind: z.enum(['levels', 'walls', 'openings', 'dividers', 'rooms', 'fixtures', 'placements']),
    id: entityId,
  }).nullable(),
  moving: z.array(z.strictObject({
    kind: z.enum(['fixtures', 'placements']),
    id: entityId,
    position: z.strictObject({ x: coordinate, y: coordinate, elevation: coordinate }),
    rotation: z.number().finite().min(-3600).max(3600),
    size: z.strictObject({ width: length, depth: length, height: length }),
  })).max(PRESENCE_LIMITS.moving),
  dropOpNo: z.int().positive().optional(),
  viewpoint: z.strictObject({
    levelId: entityId,
    position: z.strictObject({ x: coordinate, y: coordinate }),
    eyeHeight: coordinate,
    heading: z.number().finite().min(0).max(360),
    pitch: z.number().finite().min(-90).max(90),
    mode: z.enum(['orbit', 'first-person']),
  }).optional(),
})

/** protocol.ts의 parseClientMessage가 쓴다. clientId 글자 수는 COLLAB_LIMITS.id(100)와 같다. */
export const presenceUpdateSchema = z.strictObject({
  type: z.literal('presence'),
  clientId: z.string().min(1).max(100),
  state: presenceStateSchema.nullable(),
})
