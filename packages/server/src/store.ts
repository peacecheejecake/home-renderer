import type { Role } from '@home-renderer/sharing'

/**
 * 서버의 계정·공간 저장소(계획 2.4). 지금은 SQLite 구현(createSqliteStore) 하나이며, 다른 DB로 바꿀 수 있게 비동기 인터페이스로 둔다.
 * 확인과 쓰기가 함께 필요한 동작(마지막 소유자 확인, 한 번만 쓰는 로그인 시도)은 메서드 하나가 한 트랜잭션으로 한다.
 * 시각은 부르는 쪽이 넘긴다. 시험에서 만료를 시계로 다루기 위해서다.
 */
export interface ServerStore {
  /** 로그인한 사람을 찾거나 만든다. 이름과 이메일은 로그인할 때마다 새 값으로 바꾼다. */
  upsertUser(identity: LoginIdentity, now: number): Promise<User>
  /** 탈퇴한 사용자도 돌려준다(name, email이 null이고 deletedAt이 있다). */
  getUser(id: string): Promise<User | null>
  /** 커밋·메모 작성자 표시용. 탈퇴했거나 모르는 사용자는 null */
  displayNames(ids: readonly string[]): Promise<Map<string, string | null>>
  /**
   * 탈퇴. 이메일, 이름, 로그인 식별자를 지우고 세션과 구성원 자격을 없앤다. 사용자 행과 id는 작성자 기록을 위해 남긴다.
   * 혼자 소유한 공간이 있으면 아무것도 바꾸지 않고 그 공간 id를 돌려준다.
   */
  deleteUser(id: string, now: number): Promise<{ ok: true } | { ok: false; code: 'LAST_OWNER'; spaceIds: string[] } | { ok: false; code: 'NOT_FOUND' }>

  /** 만료된 다른 시도도 함께 지운다. */
  saveLoginAttempt(attempt: LoginAttempt, now: number): Promise<void>
  /** state 해시로 로그인 시도를 꺼내며 지운다. 한 번만 꺼낼 수 있고, 만료된 것은 지우고 null이다. 만료된 다른 시도도 함께 지운다. */
  takeLoginAttempt(stateHash: string, now: number): Promise<LoginAttempt | null>

  createSession(session: NewSession): Promise<Session>
  /** 만료되지 않았고 사용자가 탈퇴하지 않은 세션만 */
  findSession(tokenHash: string, now: number): Promise<Session | null>
  deleteSession(id: string): Promise<void>
  /** 그 사용자의 세션을 모두 지우고 지운 세션 id를 돌려준다. */
  deleteUserSessions(userId: string): Promise<string[]>

  /** 공간을 만들고 만든 사람을 소유자로 넣는다. */
  createSpace(input: { name: string; ownerId: string; now: number }): Promise<Space>
  getSpace(id: string): Promise<Space | null>
  /** 그 사용자가 구성원인 공간. 만든 순서 */
  listSpaces(userId: string): Promise<SpaceWithRole[]>
  memberRole(spaceId: string, userId: string): Promise<Role | null>
  /** 소유자, 쓰기, 읽기 순서. 같은 역할은 들어온 순서 */
  listMembers(spaceId: string): Promise<Member[]>
  /** 이미 구성원이면 바꾸지 않고 지금 역할을 돌려준다. 공간이나 사용자가 없거나 탈퇴했으면 null */
  addMember(input: { spaceId: string; userId: string; role: Role; now: number }): Promise<Role | null>
  /** 소유자가 하나도 남지 않게 되면 LAST_OWNER로 거절한다. */
  setMemberRole(spaceId: string, userId: string, role: Role): Promise<MemberChange>
  /** 소유자가 하나도 남지 않게 되면 LAST_OWNER로 거절한다. 나가기와 내보내기가 같이 쓴다. */
  removeMember(spaceId: string, userId: string): Promise<MemberChange>

  close(): Promise<void>
}

export type MemberChange = 'OK' | 'NOT_FOUND' | 'LAST_OWNER'

/** 로그인 제공자가 확인해 준 사람 */
export interface LoginIdentity {
  /** 'google' 또는 시험용 'fake'. 제공자가 다르면 sub가 같아도 다른 사람이다. */
  provider: string
  /** 제공자 안에서 바뀌지 않는 사용자 식별자(OpenID Connect의 sub) */
  subject: string
  /** 제공자가 확인한 이메일만. 확인되지 않았으면 null */
  email: string | null
  name: string | null
}

export interface User {
  id: string
  name: string | null
  email: string | null
  createdAt: number
  deletedAt: number | null
}

export interface LoginAttempt {
  stateHash: string
  /** 로그인을 시작한 브라우저의 쿠키 값 해시. 남이 시작한 로그인 응답을 내 브라우저에 넣는 것(로그인 CSRF)을 막는다. */
  bindingHash: string
  nonce: string
  codeVerifier: string
  /** 로그인 뒤 돌아갈 앱 안의 경로. 늘 '/'로 시작하는 상대 경로다. */
  returnTo: string
  expiresAt: number
}

export interface NewSession {
  tokenHash: string
  userId: string
  createdAt: number
  expiresAt: number
}

export interface Session {
  id: string
  userId: string
  createdAt: number
  expiresAt: number
}

export interface Space {
  id: string
  name: string
  /** 만든 사람. 탈퇴해도 id는 남는다. */
  createdBy: string | null
  createdAt: number
}

export interface SpaceWithRole extends Space {
  role: Role
}

export interface Member {
  userId: string
  role: Role
  joinedAt: number
  name: string | null
  email: string | null
}
