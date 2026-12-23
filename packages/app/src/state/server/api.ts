import type { ProductImportResult } from '@home-renderer/furniture'
import type { Branch, Commit, CommitPage, MergeCheck, MergeChoice, MergeConflict, MergeNote } from '@home-renderer/history/core'
import type { Kind, Scene, SceneDiffEntry } from '@home-renderer/scene-core'
import type { ShareOptions } from '@home-renderer/sharing'

/**
 * 서버(packages/server)와 주고받는 HTTP 요청. 앱과 서버는 같은 출처다(개발은 Vite proxy, 운영은 같은 주소).
 * 그래서 로그인 쿠키와 Origin은 브라우저가 붙이며, 이 파일은 쿠키를 다루지 않는다.
 * Node 시험에서는 fetch를 바꿔 끼운다.
 */

export interface ServerUser {
  id: string
  name: string | null
  email: string | null
}

export type ServerRole = 'reader' | 'writer' | 'owner'

export interface ServerSpace {
  id: string
  name: string
  role: ServerRole
  createdAt: number
}

export interface ServerMove {
  requestId: string
  spaceId: string
  state: 'pending' | 'done'
  commitId: string | null
  createdAt: number
  finishedAt: number | null
}

/** 이미지 주소 묶음의 한 항목(M3-6). missing은 이 공간·라이브러리에 없는 것이다. */
export type ImageUrlStatus = { status: 'ok'; url: string } | { status: 'deleted' | 'missing' }

/** 서버가 오류로 답했다. code는 서버의 error 값이다(예: METADATA, MISSING_IMAGES). */
export class ServerError extends Error {
  readonly status: number
  readonly code: string
  readonly data: Record<string, unknown>
  constructor(status: number, code: string, data: Record<string, unknown> = {}) {
    super(`서버 요청이 실패했습니다(${status} ${code})`)
    this.name = 'ServerError'
    this.status = status
    this.code = code
    this.data = data
  }
}

/** 서버에 닿지 못했다(네트워크 끊김, 서버 꺼짐, 프록시 오류). 이어서 다시 시도할 수 있다. */
export class OfflineError extends Error {
  override name = 'OfflineError'
}

export const isServerError = (error: unknown, code?: string): error is ServerError =>
  error instanceof ServerError && (code === undefined || error.code === code)

/**
 * 다시 해 보면 될 수 있는 실패인지. 끊김, 서버 오류(5xx), 한도(429)는 그렇다.
 * 이미지가 맞지 않거나(4xx) 권한이 없는 것은 다시 해도 같다.
 */
export const isRetryable = (error: unknown) =>
  error instanceof OfflineError || (error instanceof ServerError && (error.status >= 500 || error.status === 429))

/**
 * 화면에 넣을 이미지 주소(ServerApi.imageSrc). 서버가 이미지를 주지 않으면(그사이 지워짐, 권한 없음) null로 '없는 사진'이 되고,
 * 닿지 못했거나 서버 오류처럼 다시 하면 될 수 있는 실패는 그대로 던진다(부르는 쪽이 다시 묻는다).
 */
export async function imageSrcOrMissing(api: ServerApi, path: string): Promise<string | null> {
  try {
    return await api.imageSrc(path)
  } catch (error) {
    if (isRetryable(error)) throw error
    return null
  }
}

export interface ServerApiOptions {
  /** 같은 출처면 ''(기본) */
  baseUrl?: string
  fetch?: typeof fetch
  /**
   * 서버 이미지를 받아 blob 주소로 보인다(웹뷰 앱, M5-14). 앱은 다른 출처의 서버를 토큰(Authorization)으로 부르는데,
   * `<img src>`는 머리글을 붙일 수 없고 서버는 서명한 주소에도 요청마다 권한을 다시 보기 때문이다. 웹은 같은 출처라 끈다.
   */
  objectUrls?: boolean
}

export class ServerApi {
  readonly baseUrl: string
  readonly fetch: typeof fetch

  private readonly objectUrls: boolean
  /** 받은 서버 이미지의 blob 주소. 이미지 경로(해시)가 같으면 내용이 같으므로 서명(쿼리)은 보지 않고 앱이 끝날 때까지 둔다. */
  private readonly images = new Map<string, Promise<string>>()

  constructor(options: ServerApiOptions = {}) {
    this.baseUrl = options.baseUrl ?? ''
    const given = options.fetch
    this.fetch = given ?? ((input, init) => fetch(input, init))
    this.objectUrls = options.objectUrls ?? false
  }

  /**
   * 서버가 준 이미지 경로(imageUrls의 url)를 화면(`<img>`, 3D 재질)에 넣을 주소로 바꾼다. 웹은 서버 주소 그대로다.
   * 앱(objectUrls)은 받아서 blob 주소를 준다. 받지 못하면 OfflineError나 ServerError이고, 다음에 다시 받는다.
   */
  async imageSrc(path: string): Promise<string> {
    if (!this.objectUrls) return this.baseUrl + path
    const key = path.split('?')[0]!
    let found = this.images.get(key)
    if (!found) {
      found = this.fetchImage(path)
      this.images.set(key, found)
      found.catch(() => { if (this.images.get(key) === found) this.images.delete(key) })
    }
    return found
  }

  private async fetchImage(path: string): Promise<string> {
    let res: Response
    try {
      res = await this.fetch(this.baseUrl + path, { credentials: 'same-origin' })
    } catch (cause) {
      throw new OfflineError('서버에 닿지 못했습니다', { cause })
    }
    if (!res.ok) throw new ServerError(res.status, 'IMAGE')
    return URL.createObjectURL(await res.blob())
  }

  /** 응답 본문(JSON)을 돌려준다. 2xx가 아니면 ServerError, 닿지 못하면 OfflineError */
  async call(method: string, path: string, init: { json?: unknown; body?: Blob; headers?: Record<string, string> } = {}): Promise<Record<string, unknown>> {
    let res: Response
    try {
      res = await this.fetch(this.baseUrl + path, {
        method,
        credentials: 'same-origin',
        ...(init.json !== undefined
          ? { body: JSON.stringify(init.json), headers: { 'content-type': 'application/json', ...init.headers } }
          : init.body ? { body: init.body, headers: { ...init.headers } } : {}),
      })
    } catch (cause) {
      throw new OfflineError('서버에 닿지 못했습니다', { cause })
    }
    const isJson = res.headers.get('content-type')?.startsWith('application/json')
    const data = isJson ? await res.json().catch(() => null) as Record<string, unknown> | null : null
    if (!res.ok) {
      // 개발 서버의 프록시는 서버가 꺼져 있으면 5xx를 HTML이나 빈 본문으로 준다. 끊김과 같게 본다.
      if (!data && res.status >= 500) throw new OfflineError(`서버가 응답하지 않습니다(${res.status})`)
      throw new ServerError(res.status, typeof data?.error === 'string' ? data.error : 'UNKNOWN', data ?? {})
    }
    return data ?? {}
  }

  /** 로그인한 사람. 로그인하지 않았으면 null */
  async session(): Promise<ServerUser | null> {
    const data = await this.call('GET', '/api/session')
    return (data.user as ServerUser | null) ?? null
  }

  /** 로그인 화면 주소. 이 주소로 페이지를 옮기면 로그인 뒤 returnTo(앱 안 경로)로 돌아온다. */
  loginUrl(returnTo: string): string {
    return `${this.baseUrl}/auth/login?returnTo=${encodeURIComponent(returnTo)}`
  }

  async logout(): Promise<void> {
    await this.call('POST', '/auth/logout')
  }

  async spaces(): Promise<ServerSpace[]> {
    return (await this.call('GET', '/api/spaces')).spaces as ServerSpace[]
  }

  /** 공간 하나. 없거나 볼 수 없으면 ServerError(404·403) */
  async space(spaceId: string): Promise<ServerSpace> {
    return await this.call('GET', `/api/spaces/${encodeURIComponent(spaceId)}`) as unknown as ServerSpace
  }

  async moves(): Promise<ServerMove[]> {
    return (await this.call('GET', '/api/moves')).moves as ServerMove[]
  }

  /** 옮기기를 시작한다. 같은 requestId면 같은 공간이다. 옮기던 공간을 지웠으면 ServerError(GONE) */
  async startMove(requestId: string, name: string): Promise<ServerMove> {
    return await this.call('POST', '/api/moves', { json: { requestId, name } }) as unknown as ServerMove
  }

  async putMoveScene(spaceId: string, requestId: string, scene: unknown): Promise<string> {
    // requestId를 쿼리로도 보내 서버가 큰 본문을 읽기 전에 옮기는 중인지 확인한다.
    const data = await this.call('POST', `/api/spaces/${spaceId}/move/scene?requestId=${encodeURIComponent(requestId)}`, { json: { requestId, scene } })
    return data.sceneToken as string
  }

  async finishMove(spaceId: string, requestId: string, sceneToken: string): Promise<ServerMove> {
    return await this.call('POST', `/api/spaces/${spaceId}/move/finish`, { json: { requestId, sceneToken } }) as unknown as ServerMove
  }

  /**
   * 커밋과 저장된 장면 원본. 읽기 링크로 보면 장면은 고르지 않은 것을 뺀 것이고, 남은 이미지의 주소와 링크의 선택이 함께 온다(M3-11).
   */
  async commit(spaceId: string, commitId: string): Promise<CommitView> {
    return await this.call('GET', `${space(spaceId)}/commits/${encodeURIComponent(commitId)}`) as unknown as CommitView
  }

  /** 서버 집의 이름을 바꾼다(쓰기 권한). 바뀐 이름을 돌려준다. */
  async renameSpace(spaceId: string, name: string): Promise<string> {
    return (await this.call('PATCH', space(spaceId), { json: { name } })).name as string
  }

  /** 공간을 휴지통에 넣는다(소유자). 이 시각이 지나면 복구할 수 없다. */
  async deleteSpace(spaceId: string): Promise<number> {
    return (await this.call('DELETE', space(spaceId))).purgeAfter as number
  }

  async trash(): Promise<TrashedSpace[]> {
    return (await this.call('GET', '/api/trash')).spaces as TrashedSpace[]
  }

  async restoreSpace(spaceId: string): Promise<void> {
    await this.call('POST', `/api/trash/${encodeURIComponent(spaceId)}/restore`)
  }

  // ---- 이력(M3-10)

  async branches(spaceId: string): Promise<Branch[]> {
    return (await this.call('GET', `${space(spaceId)}/branches`)).branches as Branch[]
  }

  async commits(spaceId: string, from: string, limit: number): Promise<CommitPage> {
    const query = `from=${encodeURIComponent(from)}&limit=${limit}`
    return await this.call('GET', `${space(spaceId)}/commits?${query}`) as unknown as CommitPage
  }

  /** 작업본을 커밋한다. seq·epoch는 커밋한 장면의 번호와 세대다(다시 보낸 요청이면 없다). */
  async commitWork(spaceId: string, branchId: string, message: string, requestId: string): Promise<CommitWorkResult> {
    return await this.call('POST', `${branch(spaceId, branchId)}/commits`, { json: { message, requestId } }) as unknown as CommitWorkResult
  }

  async createBranch(spaceId: string, name: string, from: string, requestId: string): Promise<Branch> {
    return (await this.call('POST', `${space(spaceId)}/branches`, { json: { name, from, requestId } })).branch as Branch
  }

  async deleteBranch(spaceId: string, branchId: string): Promise<void> {
    await this.call('DELETE', branch(spaceId, branchId))
  }

  async previewRevert(spaceId: string, branchId: string, target: RevertTarget): Promise<RevertPreview> {
    return await this.call('POST', `${branch(spaceId, branchId)}/revert/preview`, { json: { target } }) as unknown as RevertPreview
  }

  /** 되돌린다. 확인한 뒤 다른 커밋이나 되돌리기가 있었으면 ServerError(409 CONFLICT, data.branch에 지금 브랜치) */
  async revert(spaceId: string, branchId: string, target: RevertTarget, expectedHead: string | null, requestId: string): Promise<RevertResult> {
    return await this.call('POST', `${branch(spaceId, branchId)}/revert`, { json: { target, expectedHead, requestId } }) as unknown as RevertResult
  }

  // ---- 병합(M5-6, M5-8). target이 받는 브랜치다.

  /** 병합 미리보기. 이미 병합되었으면 merged, 공통 조상이 없으면 unrelated */
  async previewMerge(spaceId: string, target: string, input: { source: { branchId: string; commitId?: string }; choices?: readonly MergeChoice[] }): Promise<MergePreview> {
    return await this.call('POST', `${branch(spaceId, target)}/merge/preview`, { json: input }) as unknown as MergePreview
  }

  /**
   * 병합한다. 확인한 뒤 받는 브랜치가 바뀌었거나 지정이 지금 계산과 맞지 않으면 ServerError(409 CONFLICT,
   * data.reason은 'head' | 'choices', data.preview에 새 미리보기). 계산이 밀리면 503(BUSY, TIMEOUT), 본문 자리가 없으면 429다.
   */
  async merge(spaceId: string, target: string, input: MergeInput): Promise<MergeResult> {
    return await this.call('POST', `${branch(spaceId, target)}/merge`, { json: input }) as unknown as MergeResult
  }

  // ---- 공유(M3-11)

  async links(spaceId: string): Promise<ShareLinkInfo[]> {
    return (await this.call('GET', `${space(spaceId)}/links`)).links as ShareLinkInfo[]
  }

  /** 링크를 만든다. 토큰은 이 응답에만 있다. */
  async createLink(spaceId: string, input: NewShareLink): Promise<{ link: ShareLinkInfo; token: string }> {
    return await this.call('POST', `${space(spaceId)}/links`, { json: input }) as unknown as { link: ShareLinkInfo; token: string }
  }

  async setLinkExpiry(spaceId: string, linkId: string, expiresAt: number | null): Promise<ShareLinkInfo> {
    return (await this.call('PATCH', `${space(spaceId)}/links/${encodeURIComponent(linkId)}`, { json: { expiresAt } })).link as ShareLinkInfo
  }

  /** 링크를 폐기한다. 쓰기 링크는 removeJoined면 그 링크로 들어온 사람도 내보낸다. */
  async revokeLink(spaceId: string, linkId: string, removeJoined: boolean): Promise<{ removed: string[]; kept: string[] }> {
    return await this.call('POST', `${space(spaceId)}/links/${encodeURIComponent(linkId)}/revoke`, { json: { removeJoined } }) as unknown as { removed: string[]; kept: string[] }
  }

  // ---- 탈퇴(A안: 유예 뒤 삭제, 유예 안에 다시 로그인하면 취소)

  /** 탈퇴하면 생길 일과, 다시 로그인해 탈퇴가 취소되었다는 안내 */
  async withdrawal(): Promise<{ preview: WithdrawalPreview; notice: WithdrawalNotice | null }> {
    return await this.call('GET', '/api/me/withdrawal') as unknown as { preview: WithdrawalPreview; notice: WithdrawalNotice | null }
  }

  /** 탈퇴한다. 세션 쿠키가 지워진다. 유예가 끝나는 시각과 삭제를 예약한 공간 */
  async withdraw(): Promise<{ purgeAfter: number; spaceIds: string[] }> {
    return await this.call('DELETE', '/api/me') as unknown as { purgeAfter: number; spaceIds: string[] }
  }

  async dismissWithdrawalNotice(): Promise<void> {
    await this.call('DELETE', '/api/me/withdrawal/notice')
  }

  async members(spaceId: string): Promise<SpaceMember[]> {
    return (await this.call('GET', `${space(spaceId)}/members`)).members as SpaceMember[]
  }

  async setMemberRole(spaceId: string, userId: string, role: ServerRole): Promise<void> {
    await this.call('PATCH', `${space(spaceId)}/members/${encodeURIComponent(userId)}`, { json: { role } })
  }

  /** 구성원을 내보낸다(회수). 같은 쓰기 링크로 다시 들어오지 못한다. */
  async removeMember(spaceId: string, userId: string): Promise<void> {
    await this.call('DELETE', `${space(spaceId)}/members/${encodeURIComponent(userId)}`)
  }

  async blocks(spaceId: string): Promise<ShareBlock[]> {
    return (await this.call('GET', `${space(spaceId)}/blocks`)).blocks as ShareBlock[]
  }

  /** 회수한 사람을 다시 허용한다. 다시 들어오려면 살아 있는 쓰기 링크를 다시 열어야 한다. */
  async unblock(spaceId: string, userId: string): Promise<void> {
    await this.call('DELETE', `${space(spaceId)}/blocks/${encodeURIComponent(userId)}`)
  }

  /** 공유 주소의 토큰을 서버에 넘긴다. 토큰은 본문으로만 보낸다(주소에 넣지 않는다). */
  async openShare(token: string): Promise<ShareOpened> {
    return await this.call('POST', '/api/share/open', { json: { token } }) as unknown as ShareOpened
  }

  /** 로그인 전에 연 쓰기 링크로 들어온다. */
  async joinShared(): Promise<{ joined: { spaceId: string; name: string; role: ServerRole }[]; refused: { error: string }[] }> {
    return await this.call('POST', '/api/share/join') as unknown as { joined: { spaceId: string; name: string; role: ServerRole }[]; refused: { error: string }[] }
  }

  /** 메모를 넣기로 고른 읽기 링크나 쓰기 권한자의 메모 읽기 */
  async spaceMemos(spaceId: string): Promise<unknown[]> {
    return (await this.call('GET', `${space(spaceId)}/memos`)).memos as unknown[]
  }

  // ---- 에이전트(M3-16)

  async agentTokens(): Promise<{ tokens: AgentTokenInfo[]; mcpUrl: string }> {
    return await this.call('GET', '/api/agent-tokens') as unknown as { tokens: AgentTokenInfo[]; mcpUrl: string }
  }

  /** 토큰을 만든다. 비밀값(secret)은 이 응답에만 있다. */
  async createAgentToken(input: NewAgentToken): Promise<{ token: AgentTokenInfo; secret: string; mcpUrl: string }> {
    return await this.call('POST', '/api/agent-tokens', { json: input }) as unknown as { token: AgentTokenInfo; secret: string; mcpUrl: string }
  }

  async revokeAgentToken(tokenId: string): Promise<void> {
    await this.call('DELETE', `/api/agent-tokens/${encodeURIComponent(tokenId)}`)
  }

  async agentBatches(spaceId: string, branchId: string): Promise<AgentBatchInfo[]> {
    return (await this.call('GET', `${branch(spaceId, branchId)}/agent-batches`)).batches as AgentBatchInfo[]
  }

  /** 에이전트 묶음을 통째로 되돌린다. 그 뒤 사람이 고친 값은 남는다(notes). */
  async undoAgentBatch(spaceId: string, branchId: string, batchId: string): Promise<{ applied: boolean; notes: unknown[] }> {
    return await this.call('POST', `${branch(spaceId, branchId)}/agent-batches/${encodeURIComponent(batchId)}/undo`) as unknown as { applied: boolean; notes: unknown[] }
  }

  /** 상품 주소 가져오기(M4-12)가 이 서버에서 켜져 있는지. 로그인해야 물을 수 있다 */
  async productImportEnabled(): Promise<boolean> {
    return (await this.call('GET', '/api/library/import')).enabled === true
  }

  /**
   * 상품 주소 하나를 서버가 가져온다(한 페이지). 받은 사진은 내 서버 라이브러리 이미지로 저장되어 있다.
   * 가져올 수 없음은 ok:false 결과이고, 꺼짐·주소 형식·제한은 ServerError(IMPORT_DISABLED, INVALID_URL, RATE, BUSY)다.
   */
  async importProduct(url: string): Promise<ProductImportResult> {
    return (await this.call('POST', '/api/library/import', { json: { url } })).result as ProductImportResult
  }

  /** 공간(spaceId)이나 내 라이브러리(null)의 이미지 주소. 없는 것은 missing이다. */
  async imageUrls(spaceId: string | null, ids: readonly string[]): Promise<Record<string, ImageUrlStatus>> {
    const result: Record<string, ImageUrlStatus> = {}
    // 서버는 한 번에 500개까지 받는다(IMAGE_BATCH_LIMIT).
    for (let at = 0; at < ids.length; at += 500) {
      const data = await this.call('POST', `${imageBase(spaceId)}/urls`, { json: { ids: ids.slice(at, at + 500) } })
      Object.assign(result, data.images)
    }
    return result
  }

  /** 이미지를 올리고 서버의 id를 돌려준다. 메타데이터가 있으면 ServerError(METADATA) */
  async uploadImage(spaceId: string | null, blob: Blob, hash?: string): Promise<string> {
    const headers: Record<string, string> = { 'content-type': blob.type || 'application/octet-stream' }
    if (hash) headers['x-image-sha256'] = hash
    const data = await this.call('POST', imageBase(spaceId), { body: blob, headers })
    return data.id as string
  }

  /** 내 라이브러리의 사진을 공간에 잇는다(가구를 놓을 때). 이어진 id를 돌려준다. */
  async attachImages(spaceId: string, ids: readonly string[]): Promise<string[]> {
    const attached: string[] = []
    for (let at = 0; at < ids.length; at += 500) {
      const data = await this.call('POST', `/api/spaces/${spaceId}/images/attach`, { json: { ids: ids.slice(at, at + 500) } })
      attached.push(...data.attached as string[])
    }
    return attached
  }
}

const space = (spaceId: string) => `/api/spaces/${encodeURIComponent(spaceId)}`
const branch = (spaceId: string, branchId: string) => `${space(spaceId)}/branches/${encodeURIComponent(branchId)}`

const imageBase = (spaceId: string | null) => (spaceId === null ? '/api/library/images' : `/api/spaces/${spaceId}/images`)

/** 커밋 하나. 읽기 링크로 받으면 images(남은 이미지의 주소)와 options(링크가 고른 것)가 함께 온다. */
export interface CommitView {
  commit: Commit
  scene: unknown
  images?: Record<string, ImageUrlStatus>
  options?: ShareOptions
}

export interface TrashedSpace { id: string; name: string; deletedAt: number; purgeAfter: number }

export type CommitWorkResult =
  | { status: 'created'; commit: Commit; branch: Branch; seq: number; epoch: number }
  | { status: 'unchanged'; branch: Branch; seq: number; epoch: number }
  | { status: 'created'; commit: Commit; branch: Branch; recalled: true }

export interface RevertTarget { commitId: string; branchId: string }

/** 서버 병합 미리보기(server history/service.ts의 MergePreview와 같은 모양) */
export type MergePreview =
  | { status: 'merged'; branch: Branch; sourceHead: string }
  | { status: 'unrelated'; branch: Branch; sourceHead: string }
  | MergePreviewReady

export interface MergePreviewReady {
  status: 'ready'
  /** 받는 브랜치. 적용할 때 head를 expectedHead로 보낸다 */
  branch: Branch
  source: Pick<Branch, 'id' | 'name'>
  /** 병합할 커밋. 적용할 때 그대로 보낸다 */
  sourceHead: string
  bases: string[]
  virtualBase: boolean
  conflicts: MergeConflict[]
  notes: MergeNote[]
  stale: string[]
  missing: string[]
  outcome: null | {
    diff: SceneDiffEntry[]
    removedWithParent: { kind: Kind; id: string }[]
    dropped: { kind: Kind; id: string }[]
    /** 시간 안에 검사하지 못했으면 null */
    check: MergeCheck | null
    /** 작업본을 통째로 바꾼다. 다른 사람의 아직 확정되지 않은 편집이 '보낼 수 없음'이 될 수 있다 */
    replace: boolean
  }
  /** 보내는 브랜치의 커밋하지 않은 편집이 닿은 요소 수. 마지막 커밋을 병합하는 게 아니면 null */
  sourceUncommitted: number | null
  seq: number
  epoch: number
  scenes: { ours: Scene; theirs: Scene; result: Scene | null }
}

export interface MergeInput {
  source: { branchId: string }
  sourceHead: string
  expectedHead: string | null
  choices: readonly MergeChoice[]
  message?: string
  requestId: string
}

export type MergeResult =
  | { status: 'merged'; branch: Branch }
  | { status: 'done'; branch: Branch; commit: Commit; replaced?: boolean; seq?: number; epoch?: number; recalled?: true }

export interface RevertPreview {
  branch: Branch
  type: 'unchanged' | 'revert' | 'replace'
  autoCommit: boolean
  lines: string[]
  seq: number
  epoch: number
}

export type RevertResult =
  | { status: 'unchanged'; branch: Branch }
  | { status: 'done'; type: 'revert' | 'replace'; branch: Branch; commits: Commit[]; autoCommitBranch?: string; epoch?: number }

export interface LinkJoinInfo { userId: string; name: string | null; joinedAt: number; role: ServerRole | null; blocked: boolean }

export interface ShareLinkInfo {
  id: string
  spaceId: string
  kind: 'read' | 'write'
  label: string | null
  options: ShareOptions
  createdAt: number
  expiresAt: number | null
  revokedAt: number | null
  status: 'active' | 'expired' | 'revoked'
  joined?: LinkJoinInfo[]
}

export interface NewShareLink {
  kind: 'read' | 'write'
  label?: string | null
  expiresAt?: number | null
  include?: Partial<ShareOptions>
}

export interface SpaceMember {
  userId: string
  name: string | null
  role: ServerRole
  joinedAt: number
  email?: string | null
  /** 탈퇴 유예 중인 사람. 다시 로그인하면 돌아온다. */
  withdrawing?: boolean
}

/** 탈퇴 전에 보여 줄 것(서버 accounts/withdrawals.ts와 같은 모양) */
export interface WithdrawalPreview {
  graceMs: number
  purgeAfter: number
  /** 혼자 소유한 공간. 유예 뒤 지운다. memberCount는 나를 뺀 구성원 수 */
  deleting: { id: string; name: string; memberCount: number }[]
  /** 이미 휴지통에 넣은 혼자 소유한 공간 */
  trashed: { id: string; name: string; purgeAfter: number }[]
  /** 다른 소유자가 있는 공간. 구성원에서만 빠진다 */
  leaving: { id: string; name: string; role: ServerRole }[]
  libraryItems: number
  agentTokens: number
}

export interface WithdrawalNotice {
  requestedAt: number
  cancelledAt: number
  restored: { id: string; name: string }[]
}
export interface ShareBlock { userId: string; name: string | null; blockedAt: number }

export type ShareOpened =
  | { kind: 'read'; spaceId: string; name: string; options: ShareOptions }
  | { kind: 'write'; signedIn: false }
  | { kind: 'write'; signedIn: true; spaceId: string; name: string; role: ServerRole }

export interface AgentTokenInfo {
  id: string
  name: string
  homes: 'all' | string[]
  access: 'read' | 'write'
  photos: boolean
  library: 'none' | 'read' | 'write'
  createdAt: number
  expiresAt: number
  revokedAt: number | null
  lastUsedAt: number | null
}

export interface NewAgentToken {
  name: string
  homes: 'all' | string[]
  access: 'read' | 'write'
  photos: boolean
  library: 'none' | 'read' | 'write'
  expiresInDays: number
}

export interface AgentFieldChange { field: string; before: unknown; after: unknown }
export interface AgentBatchItem {
  kind: string
  id: string
  name: string | null
  change: 'added' | 'removed' | 'changed'
  fields: AgentFieldChange[]
}
export interface AgentBatchInfo {
  batchId: string
  seq: number
  userId: string
  agent: string
  label: string
  at: number
  items: AgentBatchItem[]
  undoneAt: number | null
  undoable: boolean
}
