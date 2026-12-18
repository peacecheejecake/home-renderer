import type { Memo, MemoPlace, MemoTarget, NewMemo } from './model.ts'

/**
 * 메모 저장소. 브라우저(이 기기)와 서버(M3-12)가 같은 인터페이스를 구현하고 `@home-renderer/memo/testing`의
 * 같은 시험을 통과해야 한다. 화면과 MCP 도구는 이 인터페이스만 쓴다.
 *
 * 메모 하나하나를 따로 저장한다. 두 탭이나 두 사람이 서로 다른 메모를 동시에 써도 둘 다 남는다.
 * 같은 메모를 동시에 고치는 경우는 `update`의 `expect`로 가려낸다.
 */
export interface MemoStore {
  /** homeId를 주면 그 집의 메모만, 없으면 모든 집의 메모. 만든 순서(오래된 것부터)다. */
  list(query?: { homeId?: string }): Promise<Memo[]>
  /** 없으면 undefined */
  get(id: string): Promise<Memo | undefined>
  /**
   * 같은 id가 이미 있으면, 같은 집과 같은 작성자(id)의 것일 때 다시 보낸 요청으로 보고 저장된 메모를 그대로 돌려준다.
   * 아니면 `DUPLICATE`로 실패한다.
   * 응답을 받지 못해 다시 보내도 한 번만 저장된다.
   */
  create(memo: NewMemo): Promise<Memo>
  /**
   * 내용이나 대상을 바꾼다. expect.text를 주면 저장된 본문이 그 값과 다를 때 `CONFLICT`로 실패하고 아무것도 바꾸지 않는다.
   * 그사이 다른 탭이나 사람이 고친 글을 덮어쓰지 않기 위해서다. 오류의 `current`에 저장된 메모가 있다.
   */
  update(id: string, patch: MemoPatch, expect?: { text?: string }): Promise<Memo>
  /** 완료 여부만 바꾼다. 마지막 요청이 남는다. */
  setDone(id: string, done: boolean): Promise<Memo>
  /**
   * 마지막으로 알던 위치를 다시 적는다. updatedAt은 바꾸지 않는다. 같은 값이면 아무것도 하지 않는다.
   * 장면이 바뀐 뒤 `placeUpdates`가 찾은 것을 적는 데 쓴다.
   */
  setPlace(id: string, place: MemoPlace | null): Promise<Memo>
  /** 없는 메모를 지워도 성공한다. */
  remove(id: string): Promise<void>
  /**
   * 백업이나 다른 저장소에서 가져온 메모를 시각과 작성자까지 그대로 넣는다. 한꺼번에 넣거나 하나도 넣지 않는다.
   * 같은 id가 같은 내용으로 이미 있으면 건너뛰고, 다른 내용이면 `DUPLICATE`로 실패한다.
   */
  restore(memos: readonly Memo[]): Promise<MemoRestoreResult>
  /**
   * 이 저장소의 메모가 바뀌면 부른다. 다른 탭이나 사람이 바꾼 것도 포함한다. 바뀐 메모의 id를 준다.
   * 알 수 없으면 ids가 비어 있으며 전부 다시 읽어야 한다. 돌려준 함수로 그만 받는다.
   */
  subscribe(listener: (ids: string[]) => void): () => void
}

export interface MemoRestoreResult {
  /**
   * 넣지 않고 건너뛴 메모 id. 서버 저장소는 가져오는 사람이 아닌 다른 사람이 쓴 메모를 건너뛴다
   * (남의 이름으로 메모를 넣지 않기 위해서다). 이 기기의 저장소는 늘 비어 있다.
   * 같은 내용으로 이미 있어 건너뛴 것은 넣지 않는다.
   */
  skipped: string[]
}

export interface MemoPatch {
  text?: string
  target?: MemoTarget
  /** 대상을 바꾸면 위치도 함께 준다. */
  place?: MemoPlace | null
}

export type MemoErrorCode =
  /** 없는 메모 */
  | 'NOT_FOUND'
  /** 같은 id에 다른 내용의 메모가 있다. */
  | 'DUPLICATE'
  /** 그사이 다른 곳에서 본문을 고쳤다. */
  | 'CONFLICT'
  /** 형식이 맞지 않거나(빈 본문, 너무 긴 글 등) 백업을 읽을 수 없다. */
  | 'INVALID'
  /** 더 새로운 버전의 앱에서 만든 백업이다. */
  | 'NEWER'
  /** 권한이 없다. 서버 저장소에서 남의 메모를 고치거나 지우려 한 경우 등 */
  | 'FORBIDDEN'
  /** 저장소를 읽거나 쓰지 못했다. 원인은 `cause`에 있다. */
  | 'STORAGE'

export class MemoError extends Error {
  readonly code: MemoErrorCode
  /** CONFLICT일 때 저장된 메모 */
  readonly current: Memo | undefined
  constructor(code: MemoErrorCode, message: string, options?: ErrorOptions & { current?: Memo }) {
    super(message, options)
    this.name = 'MemoError'
    this.code = code
    this.current = options?.current
  }
}
