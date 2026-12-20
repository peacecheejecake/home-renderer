import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { checkAccess, type Access, type Route } from '../src/http/router.ts'
import { createServerApp } from '../src/app.ts'
import { createFakeLoginProvider } from '../src/auth/fake.ts'
import { sampleItem } from '@home-renderer/furniture/testing'
import { createSqliteLibraryStore } from '../src/library/store.ts'
import { LIBRARY_IMAGE_LIMITS, SPACE_IMAGE_LIMITS } from '../src/images/format.ts'
import { LIVE_PROTOCOL, LIVE_TOKEN_PREFIX } from '../src/app.ts'
import { Browser, closed, fixture, ORIGIN, startServer, WEBVIEW_ENV, type Harness } from './helpers.ts'
import { png } from './image-fixtures.ts'
import { historyRoutes } from '../src/history/routes.ts'
import { HistoryService, historyFirstScene } from '../src/history/service.ts'
import { createHistoryStores } from '../src/history/store.ts'
import { SpaceTrash } from '../src/history/trash.ts'
import { RoomManager } from '../src/rooms/manager.ts'
import { sharingRoutes } from '../src/sharing/routes.ts'
import { SharingService } from '../src/sharing/service.ts'
import { moveRoutes } from '../src/moves/routes.ts'
import { runTool } from '@home-renderer/mcp'
import { AgentConnection } from '../src/agents/connection.ts'
import { AgentHost } from '../src/agents/host.ts'
import { inProcessRunner } from '../src/agents/pool.ts'
import { createAgentService, type AgentService } from '../src/agents/service.ts'
import { principalOfToken } from '../src/agents/tokens.ts'
import { createMemoService } from '../src/memos/routes.ts'
import { spaceNameRoutes } from '../src/routes/space-name.ts'
import { AiFeatureRegistry } from '../src/ai/features.ts'
import { loadAiConfig } from '../src/ai/config.ts'
import { createMemoryAiInputFiles } from '../src/ai/inputs.ts'
import { aiRoutes } from '../src/ai/routes.ts'
import { AiService } from '../src/ai/service.ts'
import { answeringTransport, testPointsFeature } from '../src/ai/testing.ts'
import { createSafeFetcher } from '../src/fetch/fetcher.ts'
import { productImportRoutes } from '../src/fetch/routes.ts'
import { ProductImportService } from '../src/fetch/service.ts'

type Who = 'anonymous' | 'outsider' | 'reader' | 'writer' | 'owner'
const WHO: Who[] = ['anonymous', 'outsider', 'reader', 'writer', 'owner']

/** 기대: 허용(ok)이면 처리기까지 가고, 아니면 그 상태로 막힌다. */
type Expect = 'ok' | 401 | 403 | 404

interface Req { path: string; json?: unknown; body?: string | Uint8Array; contentType?: string }

interface Case {
  access: Access
  /** 경로와 본문. ids는 fixture의 사용자 id, who는 요청할 사람(서명한 이미지 주소처럼 사람마다 다른 요청) */
  request(spaceId: string, ids: Record<string, string>, who: Who): Req | Promise<Req>
  expect: Record<Who, Expect>
  /** 웹뷰 앱(앱 세션 토큰)으로 보낼 때의 기대가 웹과 다르면(M5-13) */
  appExpect?: Record<Who, Expect>
}

let seed = 0
const ANY_HASH = 'a'.repeat(64)
/** 공간에 이미지를 하나 올려 해시를 돌려준다. 없는 공간이면 아무 해시 */
async function spaceImage(spaceId: string): Promise<string> {
  if (spaceId === MISSING_SPACE) return ANY_HASH
  return (await h.storage.images.upload({ kind: 'space', spaceId }, png({ seed: ++seed }), SPACE_IMAGE_LIMITS)).hash
}
const principalOf = (ids: Record<string, string>, who: Who) =>
  who === 'anonymous' ? { kind: 'anonymous' as const } : { kind: 'user' as const, userId: ids[who]!, sessionId: '' }


const signedIn: Record<Who, Expect> = { anonymous: 401, outsider: 'ok', reader: 'ok', writer: 'ok', owner: 'ok' }
const everyone: Record<Who, Expect> = { anonymous: 'ok', outsider: 'ok', reader: 'ok', writer: 'ok', owner: 'ok' }
const viewers: Record<Who, Expect> = { anonymous: 404, outsider: 404, reader: 'ok', writer: 'ok', owner: 'ok' }
const writers: Record<Who, Expect> = { anonymous: 404, outsider: 404, reader: 403, writer: 'ok', owner: 'ok' }
const owners: Record<Who, Expect> = { anonymous: 404, outsider: 404, reader: 403, writer: 403, owner: 'ok' }
const memoWriters: Record<Who, Expect> = { anonymous: 401, outsider: 404, reader: 404, writer: 'ok', owner: 'ok' }

/** 공간에 메모를 하나 둔다. 쓸 수 있는 사람이면 그 사람이, 아니면 소유자가 쓴다. */
async function spaceMemo(spaceId: string, ids: Record<string, string>, who: Who): Promise<string> {
  const id = `memo-${++seed}`
  const author = who === 'writer' || who === 'owner' ? who : 'owner'
  await h.memos.storeFor({ kind: 'user', userId: ids[author]!, sessionId: '' })
    .create({ id, homeId: spaceId, target: { kind: 'home' }, place: null, text: '메모' })
  return id
}

/**
 * 모든 HTTP 경로의 권한표. 서버에 있는 경로와 이 표가 정확히 같아야 한다.
 * 새 경로를 더하면 여기에도 적어야 시험이 통과한다(계획 2.11: 권한 선언이 없는 경로가 있으면 시험이 실패한다).
 */
const TABLE: Record<string, Case> = {
  'GET /api/health': { access: { kind: 'public' }, request: () => ({ path: '/api/health' }), expect: everyone },
  'GET /auth/login': { access: { kind: 'public' }, request: () => ({ path: '/auth/login' }), expect: everyone },
  'GET /auth/callback': { access: { kind: 'public' }, request: () => ({ path: '/auth/callback?state=x&code=y' }), expect: everyone },
  'GET /auth/fake/authorize': { access: { kind: 'public' }, request: () => ({ path: '/auth/fake/authorize' }), expect: everyone },
  'POST /auth/fake/authorize': { access: { kind: 'public' }, request: () => ({ path: '/auth/fake/authorize', body: '' }), expect: everyone },
  'POST /auth/logout': { access: { kind: 'public' }, request: () => ({ path: '/auth/logout' }), expect: everyone },
  // 웹뷰 앱 로그인(M5-13). 시작과 확인은 시스템 브라우저가, 토큰 교환은 앱 출처만 부른다(웹 출처는 처리기가 403).
  'GET /auth/app/start': { access: { kind: 'public' }, request: () => ({ path: '/auth/app/start' }), expect: everyone },
  'GET /auth/app/confirm': { access: { kind: 'public' }, request: () => ({ path: '/auth/app/confirm?attempt=x' }), expect: everyone },
  'POST /auth/app/confirm': { access: { kind: 'public' }, request: () => ({ path: '/auth/app/confirm', body: 'attempt=x' }), expect: everyone },
  'POST /auth/app/token': {
    access: { kind: 'public' }, request: () => ({ path: '/auth/app/token', json: {} }),
    expect: { anonymous: 403, outsider: 403, reader: 403, writer: 403, owner: 403 }, appExpect: everyone,
  },
  'POST /auth/logout-all': { access: { kind: 'signedIn' }, request: () => ({ path: '/auth/logout-all' }), expect: signedIn },
  'GET /api/me': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/me' }), expect: signedIn },
  'DELETE /api/me': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/me' }), expect: signedIn },
  'GET /api/me/withdrawal': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/me/withdrawal' }), expect: signedIn },
  'DELETE /api/me/withdrawal/notice': {
    access: { kind: 'signedIn' }, request: () => ({ path: '/api/me/withdrawal/notice' }), expect: signedIn,
  },
  'GET /api/spaces': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/spaces' }), expect: signedIn },
  'POST /api/spaces': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/spaces', json: { name: '새 집' } }), expect: signedIn },
  'GET /api/spaces/:spaceId': {
    access: { kind: 'space', action: 'view' }, request: (s) => ({ path: `/api/spaces/${s}` }), expect: viewers,
  },
  'PATCH /api/spaces/:spaceId': {
    access: { kind: 'space', action: 'edit' }, request: (s) => ({ path: `/api/spaces/${s}`, json: { name: `새 이름 ${++seed}` } }), expect: writers,
  },
  'GET /api/spaces/:spaceId/members': {
    access: { kind: 'space', action: 'viewMembers' }, request: (s) => ({ path: `/api/spaces/${s}/members` }), expect: writers,
  },
  'PATCH /api/spaces/:spaceId/members/:userId': {
    access: { kind: 'space', action: 'manageSharing' },
    request: (s, ids) => ({ path: `/api/spaces/${s}/members/${ids.reader}`, json: { role: 'writer' } }),
    expect: owners,
  },
  'DELETE /api/spaces/:spaceId/members/:userId': {
    access: { kind: 'space', action: 'manageSharing' },
    request: (s, ids) => ({ path: `/api/spaces/${s}/members/${ids.reader}` }),
    expect: owners,
  },
  'POST /api/spaces/:spaceId/leave': {
    access: { kind: 'space', action: 'view' }, request: (s) => ({ path: `/api/spaces/${s}/leave` }), expect: viewers,
  },
  'POST /api/spaces/:spaceId/images': {
    access: { kind: 'space', action: 'edit' },
    request: (s) => ({ path: `/api/spaces/${s}/images`, body: png({ seed: ++seed }), contentType: 'image/png' }),
    expect: writers,
  },
  'POST /api/spaces/:spaceId/images/urls': {
    access: { kind: 'space', action: 'viewImages' },
    request: async (s) => ({ path: `/api/spaces/${s}/images/urls`, json: { ids: [await spaceImage(s)] } }),
    expect: viewers,
  },
  'POST /api/spaces/:spaceId/images/attach': {
    access: { kind: 'space', action: 'edit' },
    request: (s) => ({ path: `/api/spaces/${s}/images/attach`, json: { ids: [ANY_HASH] } }),
    expect: writers,
  },
  'GET /api/spaces/:spaceId/images/:hash': {
    access: { kind: 'space', action: 'view' },
    async request(s, ids, who) {
      const hash = await spaceImage(s)
      const url = s === MISSING_SPACE ? null : h.storage.images.url({ kind: 'space', spaceId: s }, hash, principalOf(ids, who))
      return { path: url ?? `/api/spaces/${s}/images/${hash}` }
    },
    expect: viewers,
  },
  'DELETE /api/spaces/:spaceId/images/:hash': {
    access: { kind: 'space', action: 'purgeImage' },
    request: async (s) => ({ path: `/api/spaces/${s}/images/${await spaceImage(s)}` }),
    expect: owners,
  },
  'DELETE /api/spaces/:spaceId/images/:hash/deleted': {
    access: { kind: 'space', action: 'purgeImage' },
    async request(s, ids) {
      const hash = await spaceImage(s)
      if (s !== MISSING_SPACE) await h.storage.images.purge(s, hash, ids.owner!)
      return { path: `/api/spaces/${s}/images/${hash}/deleted` }
    },
    expect: owners,
  },
  'POST /api/library/images': {
    access: { kind: 'signedIn' },
    request: () => ({ path: '/api/library/images', body: png({ seed: ++seed }), contentType: 'image/png' }),
    expect: signedIn,
  },
  'POST /api/library/images/urls': {
    access: { kind: 'signedIn' }, request: () => ({ path: '/api/library/images/urls', json: { ids: [ANY_HASH] } }), expect: signedIn,
  },
  'GET /api/library/images/:hash': {
    access: { kind: 'signedIn' },
    async request(_s, ids, who) {
      if (who === 'anonymous') return { path: `/api/library/images/${ANY_HASH}` }
      const owner = { kind: 'library' as const, userId: ids[who]! }
      const { hash } = await h.storage.images.upload(owner, png({ seed: ++seed }), LIBRARY_IMAGE_LIMITS)
      return { path: h.storage.images.url(owner, hash, principalOf(ids, who))! }
    },
    expect: signedIn,
  },
  'GET /api/library': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/library' }), expect: signedIn },
  'GET /api/library/item': {
    access: { kind: 'signedIn' },
    async request(_s, ids, who) {
      const id = `item-${++seed}`
      if (who !== 'anonymous') await createSqliteLibraryStore(h.store.db, ids[who]!).save(sampleItem(id), null)
      return { path: `/api/library/item?id=${id}` }
    },
    expect: signedIn,
  },
  'POST /api/library/item': {
    access: { kind: 'signedIn' },
    request: () => ({ path: '/api/library/item', json: { item: { id: 'x' }, base: null } }),
    expect: signedIn,
  },
  'DELETE /api/library/item': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/library/item?id=a' }), expect: signedIn },
  'GET /api/spaces/:spaceId/branches': {
    access: { kind: 'space', action: 'viewHistory' }, request: (s) => ({ path: `/api/spaces/${s}/branches` }), expect: viewers,
  },
  'POST /api/spaces/:spaceId/branches': {
    access: { kind: 'space', action: 'createBranch' },
    request: async (s, ids) => ({ path: `/api/spaces/${s}/branches`, json: { name: `안 ${++seed}`, from: await headCommit(s, ids), requestId: `request-${++seed}` } }),
    expect: writers,
  },
  'DELETE /api/spaces/:spaceId/branches/:branchId': {
    access: { kind: 'space', action: 'deleteBranch' },
    request: async (s, ids) => ({ path: `/api/spaces/${s}/branches/${await someBranch(s, ids)}` }),
    expect: owners,
  },
  'GET /api/spaces/:spaceId/commits': {
    access: { kind: 'space', action: 'viewHistory' },
    request: async (s, ids) => ({ path: `/api/spaces/${s}/commits?from=${await headCommit(s, ids)}` }),
    expect: viewers,
  },
  'GET /api/spaces/:spaceId/commits/:commitId': {
    access: { kind: 'space', action: 'viewHistory' },
    request: async (s, ids) => ({ path: `/api/spaces/${s}/commits/${await headCommit(s, ids)}` }),
    expect: viewers,
  },
  'POST /api/spaces/:spaceId/branches/:branchId/commits': {
    access: { kind: 'space', action: 'commit' },
    request: (s) => ({ path: `/api/spaces/${s}/branches/main/commits`, json: { message: '커밋', requestId: `request-${++seed}` } }),
    expect: writers,
  },
  'POST /api/spaces/:spaceId/branches/:branchId/revert/preview': {
    access: { kind: 'space', action: 'revert' },
    request: async (s, ids) => ({ path: `/api/spaces/${s}/branches/main/revert/preview`, json: { target: { commitId: await headCommit(s, ids), branchId: 'main' } } }),
    expect: writers,
  },
  'POST /api/spaces/:spaceId/branches/:branchId/revert': {
    access: { kind: 'space', action: 'revert' },
    async request(s, ids) {
      const head = await headCommit(s, ids)
      return { path: `/api/spaces/${s}/branches/main/revert`, json: { target: { commitId: head, branchId: 'main' }, expectedHead: head, requestId: `request-${++seed}` } }
    },
    expect: writers,
  },
  // 병합(M5-6). 받는 쪽 작업본을 보므로 미리보기도 쓰기 권한자만 한다. 읽기 링크와 회수된 사람은 sharing/links.test.ts, history/merge.test.ts.
  'POST /api/spaces/:spaceId/branches/:branchId/merge/preview': {
    access: { kind: 'space', action: 'merge' },
    request: async (s, ids) => ({ path: `/api/spaces/${s}/branches/main/merge/preview`, json: { source: { branchId: (await mergeSource(s, ids)).branchId } } }),
    expect: writers,
  },
  'POST /api/spaces/:spaceId/branches/:branchId/merge': {
    access: { kind: 'space', action: 'merge' },
    async request(s, ids) {
      const source = await mergeSource(s, ids)
      return {
        path: `/api/spaces/${s}/branches/main/merge`,
        json: { source: { branchId: source.branchId }, sourceHead: source.head, expectedHead: source.expectedHead, choices: [], requestId: `request-${++seed}` },
      }
    },
    expect: writers,
  },
  'DELETE /api/spaces/:spaceId': {
    access: { kind: 'space', action: 'deleteSpace' }, request: (s) => ({ path: `/api/spaces/${s}` }), expect: owners,
  },
  'GET /api/spaces/:spaceId/links': {
    access: { kind: 'space', action: 'manageSharing' }, request: (s) => ({ path: `/api/spaces/${s}/links` }), expect: owners,
  },
  'POST /api/spaces/:spaceId/links': {
    access: { kind: 'space', action: 'manageSharing' }, request: (s) => ({ path: `/api/spaces/${s}/links`, json: { kind: 'read' } }), expect: owners,
  },
  'PATCH /api/spaces/:spaceId/links/:linkId': {
    access: { kind: 'space', action: 'manageSharing' },
    request: (s, ids) => ({ path: `/api/spaces/${s}/links/${someLink(s, ids)}`, json: { expiresAt: null } }),
    expect: owners,
  },
  'POST /api/spaces/:spaceId/links/:linkId/revoke': {
    access: { kind: 'space', action: 'manageSharing' },
    request: (s, ids) => ({ path: `/api/spaces/${s}/links/${someLink(s, ids)}/revoke`, json: {} }),
    expect: owners,
  },
  'GET /api/spaces/:spaceId/memos': {
    access: { kind: 'space', action: 'viewMemos' }, request: (s) => ({ path: `/api/spaces/${s}/memos` }), expect: writers,
  },
  'GET /api/spaces/:spaceId/blocks': {
    access: { kind: 'space', action: 'manageSharing' }, request: (s) => ({ path: `/api/spaces/${s}/blocks` }), expect: owners,
  },
  'DELETE /api/spaces/:spaceId/blocks/:userId': {
    access: { kind: 'space', action: 'manageSharing' },
    async request(s, ids) {
      if (s !== MISSING_SPACE) await sharing.revokeMember(s, ids.outsider!, ids.owner!, async () => 'OK')
      return { path: `/api/spaces/${s}/blocks/${ids.outsider}` }
    },
    expect: owners,
  },
  'GET /api/share': { access: { kind: 'public' }, request: () => ({ path: '/api/share' }), expect: everyone },
  'POST /api/share/open': {
    access: { kind: 'public' },
    request: (s, ids) => ({ path: '/api/share/open', json: { token: sharing.createLink(s, { kind: 'read' }, ids.owner!).token } }),
    expect: everyone,
  },
  'POST /api/share/join': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/share/join' }), expect: signedIn },
  'POST /api/share/forget': { access: { kind: 'public' }, request: () => ({ path: '/api/share/forget', json: {} }), expect: everyone },
  'GET /api/session': { access: { kind: 'public' }, request: () => ({ path: '/api/session' }), expect: everyone },
  'GET /api/moves': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/moves' }), expect: signedIn },
  'POST /api/moves': {
    access: { kind: 'signedIn' }, request: () => ({ path: '/api/moves', json: { requestId: `move-request-${++seed}`, name: '옮긴 집' } }), expect: signedIn,
  },
  // 옮기는 사람이 아니면 처리기가 409(NOT_MOVING)로 답한다. 권한 판정은 쓰기 권한이다.
  'POST /api/spaces/:spaceId/move/scene': {
    access: { kind: 'space', action: 'edit' },
    request: (s) => {
      const id = `move-request-${++seed}`
      return { path: `/api/spaces/${s}/move/scene?requestId=${id}`, json: { requestId: id, scene: {} } }
    },
    expect: writers,
  },
  'POST /api/spaces/:spaceId/move/finish': {
    access: { kind: 'space', action: 'edit' },
    request: (s) => ({ path: `/api/spaces/${s}/move/finish`, json: { requestId: `move-request-${++seed}`, sceneToken: 'a'.repeat(64) } }),
    expect: writers,
  },
  'GET /api/trash': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/trash' }), expect: signedIn },
  'POST /api/trash/:spaceId/restore': {
    // 휴지통의 공간은 소유자만 되살린다. 아닌 사람에게는 없는 공간과 같다.
    access: { kind: 'signedIn' },
    request(s, ids) {
      if (s !== MISSING_SPACE) trash.trash(s, ids.owner!)
      return { path: `/api/trash/${s}/restore` }
    },
    expect: { anonymous: 401, outsider: 404, reader: 404, writer: 404, owner: 'ok' },
  },
  // 메모(M3-12): 메모 id가 경로 변수보다 넓어 로그인 경로로 두고, 메모가 속한 공간의 권한을 저장소가 판정한다.
  // 읽기 권한자에게는 메모를 보이지 않으므로(계획 2.5) 볼 수 없는 메모는 없는 메모와 같게 404다.
  'GET /api/memos': { access: { kind: 'signedIn' }, request: (s) => ({ path: `/api/memos?space=${s}` }), expect: signedIn },
  'GET /api/memos/spaces': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/memos/spaces' }), expect: signedIn },
  'GET /api/memos/item': {
    access: { kind: 'signedIn' }, request: async (s, ids, who) => ({ path: `/api/memos/item?id=${await spaceMemo(s, ids, who)}` }), expect: memoWriters,
  },
  'POST /api/memos': {
    access: { kind: 'signedIn' },
    request: (s) => ({ path: '/api/memos', json: { memo: { id: `memo-${++seed}`, homeId: s, target: { kind: 'home' }, place: null, text: '메모' } } }),
    expect: { ...memoWriters, reader: 403 },
  },
  'PATCH /api/memos/item': {
    access: { kind: 'signedIn' },
    request: async (s, ids, who) => ({ path: `/api/memos/item?id=${await spaceMemo(s, ids, who)}`, json: { patch: { text: '고침' } } }),
    expect: memoWriters,
  },
  'POST /api/memos/item/done': {
    access: { kind: 'signedIn' },
    request: async (s, ids, who) => ({ path: `/api/memos/item/done?id=${await spaceMemo(s, ids, who)}`, json: { done: true } }),
    expect: memoWriters,
  },
  'POST /api/memos/item/place': {
    access: { kind: 'signedIn' },
    request: async (s, ids, who) => ({ path: `/api/memos/item/place?id=${await spaceMemo(s, ids, who)}`, json: { place: null } }),
    expect: memoWriters,
  },
  // 볼 수 없는 메모 지우기는 없는 메모 지우기처럼 아무것도 하지 않고 성공한다(MemoStore 규약).
  'DELETE /api/memos/item': {
    access: { kind: 'signedIn' }, request: async (s, ids, who) => ({ path: `/api/memos/item?id=${await spaceMemo(s, ids, who)}` }), expect: signedIn,
  },
  'POST /api/memos/restore': {
    access: { kind: 'signedIn' },
    request: (s) => ({
      path: `/api/memos/restore?space=${s}`,
      json: { memos: [{
        id: `memo-${++seed}`, homeId: s, target: { kind: 'home' }, place: null, text: '옛 메모', done: false, author: null, origin: null,
        createdAt: 1, updatedAt: 1,
      }] },
    }),
    expect: { ...memoWriters, reader: 403 },
  },
  // 서버 MCP의 토큰과 에이전트 묶음(M3-16). 토큰은 로그인한 사람이 자기 것만 다룬다.
  'POST /api/agent-tokens': {
    access: { kind: 'signedIn' },
    request: () => ({ path: '/api/agent-tokens', json: { name: '시험', homes: 'all', access: 'read', photos: false, library: 'none', expiresInDays: 1 } }),
    expect: signedIn,
  },
  'GET /api/agent-tokens': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/agent-tokens' }), expect: signedIn },
  'DELETE /api/agent-tokens/:tokenId': {
    access: { kind: 'signedIn' }, request: (_s, ids, who) => ({ path: `/api/agent-tokens/${agentToken(ids, who).id}` }), expect: signedIn,
  },
  'GET /api/spaces/:spaceId/branches/:branchId/agent-batches': {
    access: { kind: 'space', action: 'edit' }, request: (s) => ({ path: `/api/spaces/${s}/branches/main/agent-batches` }), expect: writers,
  },
  'POST /api/spaces/:spaceId/branches/:branchId/agent-batches/:batchId/undo': {
    access: { kind: 'space', action: 'edit' },
    request: async (s, ids, who) => ({ path: `/api/spaces/${s}/branches/main/agent-batches/${await agentBatch(s, ids, who)}/undo` }),
    expect: writers,
  },
  // 서버 AI 작업(M4-3). 공간 이미지를 쓰는 작업은 본문의 공간을 처리기가 authorize('edit')로 판정한다.
  // 작업과 입력은 자기 것만 보인다(다른 사람의 것은 404).
  'POST /api/ai/inputs': {
    access: { kind: 'signedIn' }, request: () => ({ path: '/api/ai/inputs', body: png({ seed: ++seed }), contentType: 'image/png' }), expect: signedIn,
  },
  'DELETE /api/ai/inputs/:inputId': {
    access: { kind: 'signedIn' }, request: async (_s, ids, who) => ({ path: `/api/ai/inputs/${await aiInput(ids, who)}` }), expect: signedIn,
  },
  'POST /api/ai/estimate': {
    access: { kind: 'signedIn' },
    request: async (s) => ({ path: '/api/ai/estimate', json: { feature: 'TEST_POINTS', source: { kind: 'space', spaceId: s, images: [await spaceImage(s)] } } }),
    expect: { anonymous: 401, outsider: 404, reader: 403, writer: 'ok', owner: 'ok' },
  },
  'POST /api/ai/jobs': {
    access: { kind: 'signedIn' },
    request: async (s) => ({ path: '/api/ai/jobs', json: { feature: 'TEST_POINTS', source: { kind: 'space', spaceId: s, images: [await spaceImage(s)] } } }),
    expect: { anonymous: 401, outsider: 404, reader: 403, writer: 'ok', owner: 'ok' },
  },
  'GET /api/ai/jobs': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/ai/jobs' }), expect: signedIn },
  'GET /api/ai/jobs/:jobId': {
    access: { kind: 'signedIn' }, request: async (_s, ids, who) => ({ path: `/api/ai/jobs/${await aiJob(ids, who)}` }), expect: signedIn,
  },
  'DELETE /api/ai/jobs/:jobId': {
    access: { kind: 'signedIn' }, request: async (_s, ids, who) => ({ path: `/api/ai/jobs/${await aiJob(ids, who)}` }), expect: signedIn,
  },
  'GET /api/ai/usage': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/ai/usage' }), expect: signedIn },
  // 상품 주소 가져오기(M4-12). 로그인한 사람의 라이브러리에 넣으므로 공간에 매이지 않는다.
  // 시험에서는 바깥에 나가지 않도록 형식에서 거절되는 주소(내부 주소)를 보낸다. 처리기까지 가면 400 INVALID_URL이다.
  'POST /api/library/import': {
    access: { kind: 'signedIn' }, request: () => ({ path: '/api/library/import', json: { url: 'http://127.0.0.1/' } }), expect: signedIn,
  },
  // 켜져 있는지 묻기(M4-12b)
  'GET /api/library/import': { access: { kind: 'signedIn' }, request: () => ({ path: '/api/library/import' }), expect: signedIn },
}

/** 그 사람의 분석 입력을 하나 올린다(M4-3). 로그인하지 않은 사람이면 소유자의 것 */
async function aiInput(ids: Record<string, string>, who: Who): Promise<string> {
  const userId = ids[who === 'anonymous' ? 'owner' : who]!
  const bytes = png({ seed: ++seed })
  return (await ai.saveInput(userId, bytes, { hash: String(seed).padStart(64, '0'), type: 'image/png', size: bytes.length, width: 4, height: 3 })).id
}
/** 그 사람의 AI 작업을 하나 만든다. 로그인하지 않은 사람이면 소유자의 것 */
async function aiJob(ids: Record<string, string>, who: Who): Promise<string> {
  const userId = ids[who === 'anonymous' ? 'owner' : who]!
  const input = await aiInput(ids, who)
  return (await ai.create({ kind: 'user', userId, sessionId: '' }, { feature: 'TEST_POINTS', source: { kind: 'upload', inputs: [input] } })).job.id
}


/** 에이전트 토큰을 하나 만든다(M3-16). 로그인하지 않은 사람이면 소유자의 것 */
function agentToken(ids: Record<string, string>, who: Who) {
  const userId = ids[who === 'anonymous' ? 'owner' : who]!
  const made = agents.tokens.create(userId, { name: '시험', homes: 'all', access: 'write', photos: false, library: 'none', expiresAt: h.clock.now + 86_400_000 }, h.clock.now)
  if (!made) throw new Error('토큰 한도')
  return made.token
}

/** 에이전트 묶음을 하나 만든다. 쓰기 권한자와 소유자는 자기 토큰으로, 나머지는 소유자의 토큰으로. 없는 공간이면 아무 id */
async function agentBatch(spaceId: string, ids: Record<string, string>, who: Who): Promise<string> {
  if (spaceId === MISSING_SPACE) return 'no-such-batch'
  const token = agentToken(ids, who === 'writer' || who === 'owner' ? who : 'owner')
  const connection = new AgentConnection(new AgentHost(agents.deps, principalOfToken(token)), token.userId)
  const reply = await runTool(connection, {
    tool: 'edit_home', agent: '시험',
    input: { request_id: `req${++seed}-7k2m9qxd`, home_id: spaceId, label: '방', edits: [{ action: 'add_room', name: `방${seed}`, type: 'other', width: 2000, depth: 2000, at: { x: seed * 5000, y: 0 } }] },
  })
  if (reply.isError) throw new Error(`묶음을 만들지 못했다: ${JSON.stringify(reply.body)}`)
  return reply.body.batch_id as string
}

/** 공간의 main에 커밋을 하나 만들어 그 id를 돌려준다. 없는 공간이면 아무 id */
async function headCommit(spaceId: string, ids: Record<string, string>): Promise<string> {
  if (spaceId === MISSING_SPACE) return 'no-such-commit'
  const head = (await history.stores.forSpace(spaceId).getBranch('main'))!.head
  if (head) return head
  const result = await history.commit(spaceId, 'main', { message: '처음', requestId: `request-${++seed}`, author: { userId: ids.owner!, name: 'owner' } })
  if (result.status !== 'created') throw new Error('커밋을 만들지 못했다')
  return result.commit.id
}

/**
 * 병합할 브랜치를 하나 만든다. main의 마지막 커밋에서 갈라 층 하나를 더하고 커밋한다.
 * 없는 공간이면 아무 id
 */
async function mergeSource(spaceId: string, ids: Record<string, string>): Promise<{ branchId: string; head: string; expectedHead: string }> {
  if (spaceId === MISSING_SPACE) return { branchId: 'no-such-branch', head: 'no-such-commit', expectedHead: 'no-such-commit' }
  const owner = { userId: ids.owner!, name: 'owner' }
  const from = await headCommit(spaceId, ids)
  const branch = await history.createBranch(spaceId, { name: `병합할 안 ${++seed}`, from, requestId: `request-${++seed}` }, owner)
  const room = (await history.rooms.open(spaceId, branch.id))!
  const level = `level-merge-${++seed}`
  await room.serverSubmit({
    userId: ids.owner!, clientId: 'test', actor: { type: 'user' }, label: '층',
    build: () => [{ type: 'put', kind: 'levels', entity: { id: level, name: '병합 층', elevation: 0, ceilingHeight: 2300 } }],
  })
  const result = await history.commit(spaceId, branch.id, { message: '층', requestId: `request-${++seed}`, author: owner })
  if (result.status !== 'created') throw new Error('브랜치 커밋을 만들지 못했다')
  return { branchId: branch.id, head: result.commit.id, expectedHead: from }
}

/** 링크를 하나 만든다. 없는 공간이면 아무 id */
function someLink(spaceId: string, ids: Record<string, string>): string {
  if (spaceId === MISSING_SPACE) return 'no-such-link'
  return sharing.createLink(spaceId, { kind: 'write' }, ids.owner!).link.id
}

/** 지울 브랜치를 하나 만든다. 없는 공간이면 아무 id */
async function someBranch(spaceId: string, ids: Record<string, string>): Promise<string> {
  if (spaceId === MISSING_SPACE) return 'no-such-branch'
  const from = await headCommit(spaceId, ids)
  return (await history.createBranch(spaceId, { name: `지울 안 ${++seed}`, from, requestId: `request-${++seed}` }, { userId: ids.owner!, name: 'owner' })).id
}

/**
 * 실시간 경로의 기대: 처리기까지 가거나(ok), 받은 뒤 closed(FORBIDDEN)로 닫히거나(closed), 업그레이드를 그 상태로 거절한다.
 * 로그인한 사람의 권한 없음은 브라우저가 이유를 알 수 있게 closed로 닫는다(M3-7). 없는 공간도 같다.
 */
type LiveExpect = 'ok' | 'closed' | 401 | 403 | 404
const liveWriters: Record<Who, LiveExpect> = { anonymous: 404, outsider: 'closed', reader: 'closed', writer: 'ok', owner: 'ok' }

/** 실시간 경로의 권한표. 읽기 권한자는 실시간 연결을 열 수 없다. */
const LIVE_TABLE: Record<string, { access: Access; path(spaceId: string): string; expect: Record<Who, LiveExpect> }> = {
  '/api/spaces/:spaceId/branches/:branchId/live': {
    access: { kind: 'space', action: 'edit' }, path: (s) => `/api/spaces/${s}/branches/main/live`, expect: liveWriters,
  },
  '/api/spaces/:spaceId/memos/live': {
    access: { kind: 'space', action: 'writeMemo' }, path: (s) => `/api/spaces/${s}/memos/live`, expect: liveWriters,
  },
}

/**
 * 실시간 경로에 붙어 본 결과. 열렸으면 첫 메시지로 처리기(시험 처리기는 'welcome')와 closed를 가른다.
 * 열리자마자 오는 메시지를 놓치지 않게 소켓을 만들 때 바로 받기 시작한다.
 */
function liveOutcome(browser: Browser, path: string): Promise<LiveExpect> {
  const headers: Record<string, string> = browser.app ? {} : { cookie: browser.cookieHeader }
  if (browser.origin !== null) headers.origin = browser.origin
  const protocols = browser.app?.token ? [LIVE_PROTOCOL, LIVE_TOKEN_PREFIX + browser.app.token] : []
  const socket = new WebSocket(`${browser.h.base.replace('http', 'ws')}${path}`, protocols, { headers })
  const messages: string[] = []
  return new Promise((resolve, reject) => {
    socket.on('message', (data) => {
      messages.push(String(data))
      // 시험 처리기는 'welcome', 메모 알림(M3-12)은 ready를 먼저 보낸다.
      if (messages[0] === 'welcome' || messages[0] === JSON.stringify({ type: 'ready' })) { socket.close(); resolve('ok') }
    })
    socket.once('close', (code) => {
      const forbidden = code === 4403 && messages[0] === JSON.stringify({ type: 'closed', reason: 'FORBIDDEN' })
      resolve(forbidden ? 'closed' : 403)
    })
    socket.once('unexpected-response', (_req, res) => {
      resolve(res.statusCode as LiveExpect)
      res.resume()
      socket.terminate()
    })
    socket.once('error', (error) => {
      if (socket.readyState !== WebSocket.CLOSED) reject(error)
    })
  })
}

const MISSING_SPACE = 'no-such-space-0000000'

let h: Harness
let rooms: RoomManager
let history: HistoryService
let trash: SpaceTrash
let sharing: SharingService
let agents: AgentService
let ai: AiService
beforeEach(async () => {
  h = await startServer({
    // 웹뷰 앱 로그인(M5-13)을 켠다. 아래 '앱 세션 토큰' 표가 같은 경로를 앱으로 다시 돈다.
    env: WEBVIEW_ENV,
    live: (socket) => socket.send('welcome'),
    // 공유 링크(M3-11). 저장소가 만들어진 뒤에 생기므로 늦게 잇는다.
    extra: {
      sharing: {
        passes: (cookie, address) => sharing.passes(cookie, address),
        revokeMember: (...args) => sharing.revokeMember(...args),
      },
    },
    // 이력 경로(M3-10). 실시간 경로는 위의 시험 처리기가 받고, 이력이 여는 방은 이 관리자가 맡는다.
    withRoutes: (store, now) => {
      const stores = createHistoryStores(store.db, { now })
      rooms = new RoomManager({ db: store.db, now, firstScene: historyFirstScene(stores) })
      history = new HistoryService({ db: store.db, rooms, stores, now, noticeMs: 0 })
      trash = new SpaceTrash({ db: store.db, now })
      sharing = new SharingService({ db: store.db, now })
      const share = sharingRoutes({ sharing, openPerMinute: 100_000 })
      const historyPart = historyRoutes({ history, trash, rooms })
      const movePart = moveRoutes({ db: store.db, rooms, history, images: { status: (spaceId, id) => h.storage.images.status(spaceId, id) } })
      agents = createAgentService({
        db: store.db, accounts: store, rooms, memos: createMemoService({ db: store.db, accounts: store, now }), publicOrigin: ORIGIN,
        trustProxy: false, now, runner: inProcessRunner(),
      })
      ai = new AiService({
        db: store.db, accounts: store, images: { read: (...a) => h.storage.images.read(...a), get records() { return h.storage.images.records } },
        inputs: createMemoryAiInputFiles(), config: loadAiConfig({ HOME_RENDERER_AI_USERS: 'owner,writer,reader,outsider' }),
        loginProvider: 'fake', features: new AiFeatureRegistry([testPointsFeature]), transport: answeringTransport(), now,
      })
      const aiPart = aiRoutes({ ai })
      const imports = new ProductImportService({
        db: store.db, images: { upload: (...a) => h.storage.images.upload(...a) }, enabled: true, now,
        // 이름 풀기를 부르면 실패하게 한다. 이 표의 요청은 형식 검사에서 끝난다.
        fetcher: createSafeFetcher({ resolve: () => Promise.reject(new Error('시험에서는 이름을 풀지 않는다')) }),
      })
      return (deps) => [
        ...historyPart(deps), ...share(deps), ...movePart(deps), ...agents.routes(deps), ...spaceNameRoutes({ db: store.db }), ...aiPart,
        ...productImportRoutes({ imports }),
      ]
    },
  })
})
afterEach(async () => {
  await ai.close()
  await agents.close()
  await rooms.close()
  await h.close()
})

const keyOf = (r: Route) => `${r.method} ${r.path}`
const init = (r: Req) => ({
  ...(r.json !== undefined ? { json: r.json } : {}),
  ...(r.body !== undefined ? { body: r.body } : {}),
  ...(r.contentType !== undefined ? { contentType: r.contentType } : {}),
})

describe('경로 권한표(M3-5 기준 4)', () => {
  it('서버의 모든 경로가 권한표에 있고 선언이 표와 같다', () => {
    expect(h.app.routes.map(keyOf).sort()).toEqual(Object.keys(TABLE).sort())
    for (const route of h.app.routes) expect(route.access, keyOf(route)).toEqual(TABLE[keyOf(route)]!.access)
    expect(h.app.liveRoutes.map((r) => r.path).sort()).toEqual(Object.keys(LIVE_TABLE).sort())
    for (const route of h.app.liveRoutes) expect(route.access, route.path).toEqual(LIVE_TABLE[route.path]!.access)
  })

  it('권한 선언이 없거나 잘못된 경로는 등록할 수 없다', () => {
    const provider = createFakeLoginProvider({ publicOrigin: ORIGIN })
    const make = (route: Partial<Route>) => () => createServerApp({
      config: h.config, store: h.store, provider,
      routes: () => [{ method: 'GET', handler: () => ({ status: 200 }), ...route } as Route],
    })
    expect(make({ path: '/api/x' })).toThrow(/권한 선언이 없다/)
    expect(make({ path: '/api/x', access: { kind: 'space', action: 'view' } })).toThrow(/:spaceId/)
    expect(make({ path: '/api/spaces/:spaceId/x', access: { kind: 'space', action: 'fly' as never } })).toThrow(/알 수 없는 동작/)
    expect(make({ path: '/api/x', access: { kind: 'admin' } as never })).toThrow(/알 수 없는 권한 선언/)
    expect(() => checkAccess('/api/x', { kind: 'public' })).not.toThrow()
  })

  for (const [key, c] of Object.entries(TABLE)) {
    const method = key.split(' ')[0]!
    it(`${key}: 역할별로 허용하거나 막는다`, async () => {
      for (const who of WHO) {
        // 경로마다 새 공간을 만들어 앞의 요청(내보내기, 나가기)이 뒤에 영향을 주지 않게 한다.
        const f = await fixture(h)
        const browser = f[who]
        const req = await c.request(f.spaceId, f.ids, who)
        const res = await browser.request(method, req.path, init(req))
        const expected = c.expect[who]
        if (expected === 'ok') {
          expect([401, 403, 404], `${key} ${who} -> ${res.status} ${res.text}`).not.toContain(res.status)
        } else {
          expect(res.status, `${key} ${who}`).toBe(expected)
        }
      }
    })
  }

  it('권한 없는 공간과 없는 공간의 응답이 같다', async () => {
    const f = await fixture(h)
    for (const [key, c] of Object.entries(TABLE)) {
      if (c.access.kind !== 'space') continue
      const method = key.split(' ')[0]!
      for (const who of ['anonymous', 'outsider', 'reader', 'writer', 'owner'] as const) {
        const missing = await c.request(MISSING_SPACE, f.ids, who)
        const real = await c.request(f.spaceId, f.ids, who)
        const a = await f[who].request(method, missing.path, init(missing))
        expect(a.status, `${key} ${who} 없는 공간`).toBe(404)
        if (who === 'anonymous' || who === 'outsider') {
          const b = await f[who].request(method, real.path, init(real))
          expect({ status: b.status, body: b.text, type: b.headers.get('content-type') }, `${key} ${who}`)
            .toEqual({ status: a.status, body: a.text, type: a.headers.get('content-type') })
        }
      }
    }
  })

  it('경로 변수가 id 형식이 아니면 없는 경로와 같다', async () => {
    const f = await fixture(h)
    for (const path of ['/api/spaces/..%2F..', '/api/spaces/a%20b', `/api/spaces/${'x'.repeat(65)}`]) {
      const res = await f.owner.get(path)
      expect(res.status).toBe(404)
      expect(res.data).toEqual({ error: 'NOT_FOUND' })
    }
  })

  for (const [path, c] of Object.entries(LIVE_TABLE)) {
    it(`WebSocket ${path}: 역할별로 허용하거나 막는다`, async () => {
      const f = await fixture(h)
      for (const who of WHO) {
        expect(await liveOutcome(f[who], c.path(f.spaceId)), who).toBe(c.expect[who])
        expect(await liveOutcome(f[who], c.path(MISSING_SPACE)), `${who} 없는 공간`).toBe(who === 'anonymous' ? 404 : 'closed')
      }
    })
  }
})

/**
 * 웹뷰 앱의 앱 세션 토큰(M5-13 기준 2). 같은 권한표를 그 사람의 앱(토큰, 앱 출처, 쿠키 없음)으로 다시 돈다.
 * 로그인하지 않은 사람은 토큰 없는 앱이다. 쿠키 세션과 같은 권한 함수를 거치므로 기대도 같다.
 */
describe('경로 권한표를 앱 세션 토큰으로(M5-13 기준 2)', () => {
  const appOf = async (f: Awaited<ReturnType<typeof fixture>>, who: Who) => (who === 'anonymous' ? Browser.app(h) : await f[who].appLogin())

  for (const [key, c] of Object.entries(TABLE)) {
    const method = key.split(' ')[0]!
    it(`${key}: 앱으로도 역할별로 같다`, async () => {
      for (const who of WHO) {
        const f = await fixture(h)
        const app = await appOf(f, who)
        const req = await c.request(f.spaceId, f.ids, who)
        const res = await app.request(method, req.path, init(req))
        const expected = (c.appExpect ?? c.expect)[who]
        if (expected === 'ok') {
          expect([401, 403, 404], `${key} ${who} -> ${res.status} ${res.text}`).not.toContain(res.status)
        } else {
          expect(res.status, `${key} ${who}`).toBe(expected)
        }
      }
    })
  }

  for (const [path, c] of Object.entries(LIVE_TABLE)) {
    it(`WebSocket ${path}: 앱으로도 역할별로 같다`, async () => {
      const f = await fixture(h)
      for (const who of WHO) {
        const app = await appOf(f, who)
        expect(await liveOutcome(app, c.path(f.spaceId)), who).toBe(c.expect[who])
        expect(await liveOutcome(app, c.path(MISSING_SPACE)), `${who} 없는 공간`).toBe(who === 'anonymous' ? 404 : 'closed')
      }
    })
  }
})

describe('Origin 확인(계획 2.11)', () => {
  it('쓰기 요청은 허용된 Origin이 있어야 한다', async () => {
    const f = await fixture(h)
    for (const origin of [null, 'https://evil.example', 'http://localhost:5304/', 'null']) {
      const res = await f.owner.request('POST', '/api/spaces', { json: { name: 'x' }, origin })
      expect(res.status, String(origin)).toBe(403)
      expect(res.data).toEqual({ error: 'BAD_ORIGIN' })
    }
    expect((await f.owner.request('POST', '/api/spaces', { json: { name: 'x' }, origin: ORIGIN })).status).toBe(201)
    // 로그아웃도 다른 사이트가 시킬 수 없다.
    expect((await f.owner.request('POST', '/auth/logout', { origin: 'https://evil.example' })).status).toBe(403)
    expect(await f.owner.me()).not.toBeNull()
  })

  it('WebSocket은 허용된 Origin에서만 열린다', async () => {
    const f = await fixture(h)
    const path = `/api/spaces/${f.spaceId}/branches/main/live`
    expect(await f.owner.connect(path, null)).toEqual({ status: 403 })
    expect(await f.owner.connect(path, 'https://evil.example')).toEqual({ status: 403 })
    const ok = await f.owner.connect(path, ORIGIN)
    expect('socket' in ok).toBe(true)
    if ('socket' in ok) ok.socket.close()
  })

  it('JSON이 아닌 본문이나 너무 큰 본문은 받지 않는다', async () => {
    const f = await fixture(h)
    expect((await f.owner.request('POST', '/api/spaces', { body: 'name=x' })).status).toBe(415)
    expect((await f.owner.request('POST', '/api/spaces', { body: '{', contentType: 'application/json' })).status).toBe(400)
    expect((await f.owner.request('POST', '/api/spaces', { json: { name: 'x'.repeat(20_000) } })).status).toBe(413)
    expect((await f.owner.request('POST', '/api/spaces', { json: { name: 'x', extra: 1 } })).status).toBe(400)
  })
})

describe('실시간 연결의 권한(RT-6의 바탕)', () => {
  const live = (spaceId: string) => `/api/spaces/${spaceId}/branches/main/live`

  async function open(b: Browser, spaceId: string) {
    const result = await b.connect(live(spaceId))
    if (!('socket' in result)) throw new Error(`열리지 않았다 ${result.status}`)
    return result.socket
  }

  it('로그아웃하면 그 세션의 연결만 닫힌다', async () => {
    const f = await fixture(h)
    const other = new Browser(h)
    await other.login('writer')
    const mine = await open(f.writer, f.spaceId)
    const theirs = await open(other, f.spaceId)
    const done = closed(mine)
    await f.writer.request('POST', '/auth/logout')
    const result = await done
    expect(result.code).toBe(4403)
    expect(result.messages).toContain(JSON.stringify({ type: 'closed', reason: 'FORBIDDEN' }))
    expect(theirs.readyState).toBe(theirs.OPEN)
    theirs.close()
  })

  it('모든 기기에서 로그아웃하면 그 사람의 연결이 모두 닫힌다', async () => {
    const f = await fixture(h)
    const other = new Browser(h)
    await other.login('writer')
    const a = closed(await open(f.writer, f.spaceId))
    const b = closed(await open(other, f.spaceId))
    await other.request('POST', '/auth/logout-all')
    expect((await a).code).toBe(4403)
    expect((await b).code).toBe(4403)
  })

  it('읽기로 낮추거나 내보내면 그 공간의 연결이 닫힌다', async () => {
    const f = await fixture(h)
    const writerSocket = closed(await open(f.writer, f.spaceId))
    expect((await f.owner.request('PATCH', `/api/spaces/${f.spaceId}/members/${f.ids.writer}`, { json: { role: 'reader' } })).status).toBe(204)
    expect((await writerSocket).code).toBe(4403)
    expect(await liveOutcome(f.writer, live(f.spaceId))).toBe('closed')

    await f.owner.request('PATCH', `/api/spaces/${f.spaceId}/members/${f.ids.reader}`, { json: { role: 'writer' } })
    const readerSocket = closed(await open(f.reader, f.spaceId))
    expect((await f.owner.request('DELETE', `/api/spaces/${f.spaceId}/members/${f.ids.reader}`)).status).toBe(204)
    expect((await readerSocket).code).toBe(4403)
    expect(await liveOutcome(f.reader, live(f.spaceId))).toBe('closed')
  })

  it('편집 권한이 남는 역할 변경은 연결을 닫지 않는다', async () => {
    const f = await fixture(h)
    const socket = await open(f.writer, f.spaceId)
    const messages: string[] = []
    socket.on('message', (d) => messages.push(String(d)))
    expect((await f.owner.request('PATCH', `/api/spaces/${f.spaceId}/members/${f.ids.writer}`, { json: { role: 'owner' } })).status).toBe(204)
    expect((await f.owner.request('PATCH', `/api/spaces/${f.spaceId}/members/${f.ids.writer}`, { json: { role: 'writer' } })).status).toBe(204)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(socket.readyState).toBe(socket.OPEN)
    expect(messages.filter((m) => m.includes('closed'))).toEqual([])
    socket.close()
  })

  it('실시간 방이 없으면 권한을 확인한 뒤 503이다', async () => {
    const s = await startServer()
    try {
      const f = await fixture(s)
      expect(await liveOutcome(f.outsider, live(f.spaceId))).toBe('closed')
      expect(await f.anonymous.connect(live(f.spaceId))).toEqual({ status: 404 })
      expect(await f.writer.connect(live(f.spaceId))).toEqual({ status: 503 })
    } finally {
      await s.close()
    }
  })

  it('recheck는 세션이 끝나거나 권한이 없어지면 null이다', async () => {
    const contexts: import('../src/live.ts').LiveContext[] = []
    const s = await startServer({ live: (_socket, ctx) => contexts.push(ctx) })
    try {
      const f = await fixture(s)
      const a = await open(f.writer, f.spaceId)
      const ctx = contexts[0]!
      expect(ctx).toMatchObject({ spaceId: f.spaceId, params: { branchId: 'main' }, userId: f.ids.writer, role: 'writer' })
      expect(await ctx.recheck()).toBe('writer')
      await s.store.setMemberRole(f.spaceId, f.ids.writer, 'reader')
      expect(await ctx.recheck()).toBeNull()
      await s.store.setMemberRole(f.spaceId, f.ids.writer, 'owner')
      expect(await ctx.recheck()).toBe('owner')
      s.clock.now += s.config.sessionTtlMs
      expect(await ctx.recheck()).toBeNull()
      a.terminate()
    } finally {
      await s.close()
    }
  })
})
