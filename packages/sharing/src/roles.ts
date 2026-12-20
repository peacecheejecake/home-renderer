/**
 * 공유 공간의 역할과 동작(요구사항 4.9 권한 범위). 순수한 표와 함수만 둔다.
 * 누가 어떤 역할인지 정하는 것(구성원, 링크, 토큰, 회수, 만료)은 서버(M3-5)의 권한 함수가 맡고, 마지막에 allows로 판정한다.
 */

/** 약한 것부터. 읽기는 로그인 없이 링크로도 얻는다(SH-2). 쓰기와 소유자는 로그인한 구성원이다(SH-3). */
export const ROLES = ['reader', 'writer', 'owner'] as const
export type Role = (typeof ROLES)[number]

export const ACTIONS = [
  /** 3D, 평면도 보기. 읽기 링크는 마지막 커밋만 본다 */
  'view',
  /** 커밋 목록과 과거 시점 보기 */
  'viewHistory',
  /**
   * 공간 이미지의 주소 받기. 구성원 읽기 역할은 할 수 있지만 읽기 링크로는 할 수 없다(SH-6).
   * 읽기 링크는 보여 줄 장면을 받을 때 고른 이미지의 주소만 함께 받는다.
   */
  'viewImages',
  /**
   * 메모 읽기. 구성원은 쓰기 이상이다(M3-12: 읽기 권한자에게는 메모를 보이지 않는다).
   * 읽기 링크는 역할과 따로, 만들 때 메모를 넣기로 고른 경우에만 할 수 있다(SH-6, linkAllows).
   */
  'viewMemos',
  /** 구성원 목록(이름, 역할) 보기. 읽기 링크로는 볼 수 없다(계획 2.5: 접속자와 이메일을 보내지 않는다) */
  'viewMembers',
  /** 실시간 편집 연결을 열고 장면을 바꾸기 */
  'edit',
  /** 메모 쓰기와 완료 처리 */
  'writeMemo',
  /** 커밋 */
  'commit',
  /** 브랜치 만들기와 전환 */
  'createBranch',
  /** 과거 커밋으로 되돌리기, 다른 브랜치의 커밋으로 main 바꾸기(main 포함) */
  'revert',
  /**
   * 다른 브랜치(또는 그 커밋)를 이 브랜치에 병합하기와 그 미리보기(M5-6). 미리보기는 받는 쪽 작업본을 보므로
   * 읽기 권한자와 읽기 링크는 할 수 없다(계획 2.4 권한).
   */
  'merge',
  /** 링크 만들기·폐기, 구성원 권한 회수 */
  'manageSharing',
  /** 브랜치 지우기 */
  'deleteBranch',
  /** 공간의 사진을 완전히 지우기. 과거 커밋에서도 "삭제된 사진"이 된다(M3-6 기준 6) */
  'purgeImage',
  /** 공간 지우기 */
  'deleteSpace',
] as const
export type Action = (typeof ACTIONS)[number]

/** 동작마다 필요한 가장 약한 역할 */
export const REQUIRED_ROLE: Readonly<Record<Action, Role>> = {
  view: 'reader',
  viewHistory: 'reader',
  viewImages: 'reader',
  viewMemos: 'writer',
  viewMembers: 'writer',
  edit: 'writer',
  writeMemo: 'writer',
  commit: 'writer',
  createBranch: 'writer',
  revert: 'writer',
  merge: 'writer',
  manageSharing: 'owner',
  deleteBranch: 'owner',
  purgeImage: 'owner',
  deleteSpace: 'owner',
}

const rank = (role: Role) => ROLES.indexOf(role)

export const isRole = (value: unknown): value is Role => (ROLES as readonly unknown[]).includes(value)

/** role이 action을 할 수 있는지. 역할이 없거나(null) 알 수 없는 값이면 어떤 동작도 할 수 없다. */
export function allows(role: Role | null | undefined, action: Action): boolean {
  if (!isRole(role) || !Object.hasOwn(REQUIRED_ROLE, action)) return false
  return rank(role) >= rank(REQUIRED_ROLE[action])
}

/**
 * 둘 중 약한 역할. 하나라도 없으면 null.
 * 에이전트 토큰은 만들 때 고른 범위와 토큰 주인의 지금 역할 중 약한 쪽을 쓴다. 주인의 권한이 줄면 토큰 권한도 준다.
 */
export function weakerRole(a: Role | null | undefined, b: Role | null | undefined): Role | null {
  if (!isRole(a) || !isRole(b)) return null
  return rank(a) <= rank(b) ? a : b
}

/** 공유 링크의 종류. 받은 사람은 권한을 바꿀 수 없다(SH-1). */
export type LinkKind = 'read' | 'write'

/** 링크가 주는 역할. 쓰기 링크는 로그인 뒤 구성원이 될 때만 쓰기 역할을 준다(SH-3). 소유자는 링크로 줄 수 없다. */
export function roleFromLink(kind: LinkKind, signedIn: boolean): Role | null {
  if (kind === 'read') return 'reader'
  return signedIn ? 'writer' : null
}
