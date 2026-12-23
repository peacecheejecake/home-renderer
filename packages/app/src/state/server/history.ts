import type { CollabClient } from '@home-renderer/collab'
import { MAIN_BRANCH, shortId, type Branch, type Commit, type CommitPage, type HistoryStore } from '@home-renderer/history/core'
import { UserError } from '../errors.ts'
import type { ServerApi } from './api.ts'
import { OUTDATED } from './outdated.ts'

/** 내 편집이 확정되기를 기다리는 최대 시간. 그보다 늦으면 커밋하지 않고 알린다. */
export const COMMIT_WAIT_MS = 10_000

/** 서버 이력(M3-10)을 history 화면 부품이 쓰는 모양으로 읽는다. 커밋 하나는 그 커밋부터 한 개짜리 쪽으로 읽는다. */
export function commitSource(api: ServerApi, spaceId: string): Pick<HistoryStore, 'listCommits' | 'getCommit'> {
  return {
    listCommits: (from, limit) => api.commits(spaceId, from, limit),
    getCommit: async (id) => {
      const page: CommitPage = await api.commits(spaceId, id, 1)
      return page.commits.find((c: Commit) => c.id === id)
    },
  }
}

/**
 * 되돌리기가 커밋하지 않은 변경을 남긴 자동 브랜치(M3-10: 이름은 '되돌리기 전 <자동 커밋의 짧은 id>', 그 커밋에서 시작).
 * 사람이 같은 이름을 붙인 브랜치와 구별하려고 시작 커밋까지 본다.
 */
export const isAutoBranch = (branch: Pick<Branch, 'id' | 'name' | 'base'>) =>
  branch.id !== MAIN_BRANCH && branch.base !== null && branch.name === `되돌리기 전 ${shortId(branch.base)}`

/** 브랜치 목록을 사람이 만든 것과 자동 브랜치로 나눈다. 숨기지 않고 따로 묶어 보인다. main이 맨 앞이다. */
export function groupBranches(branches: readonly Branch[]): { made: Branch[]; auto: Branch[] } {
  const made = branches.filter((b) => !isAutoBranch(b))
  const auto = branches.filter(isAutoBranch).sort((a, b) => b.createdAt - a.createdAt)
  return { made, auto }
}

export type CommitOutcome =
  | { status: 'created'; commit: Commit; branch: Branch; missed: boolean }
  | { status: 'unchanged'; branch: Branch; missed: boolean }

/**
 * 지금 브랜치를 커밋한다. 먼저 이 탭이 보낸 편집이 모두 확정되기를 기다리고, 그때의 번호(seq)와 세대(epoch)를 적어 둔다.
 * 서버 응답의 seq·epoch가 그보다 앞이거나 세대가 다르면 내 편집이 커밋에 들지 않은 것이다(missed). 그사이 되돌리기가 있었던 경우다.
 * 끊겨 있거나 고칠 수 없는 상태면 이유와 함께 UserError로 막는다(M3-15 기준 1).
 */
export async function commitMine(
  client: Pick<CollabClient, 'state' | 'on'>, api: Pick<ServerApi, 'commitWork'>,
  target: { spaceId: string; branchId: string }, message: string, requestId: string, waitMs = COMMIT_WAIT_MS,
): Promise<CommitOutcome> {
  const blocked = commitBlockedReason(client.state)
  if (blocked) throw new UserError(blocked)
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => finish(new UserError('보낸 편집을 서버가 아직 확인하지 않아 커밋하지 않았습니다. 잠시 뒤 다시 해 주세요.')), waitMs)
    const finish = (error?: Error) => {
      clearTimeout(timer)
      stop()
      if (error) reject(error)
      else resolve()
    }
    const check = () => {
      const state = client.state
      const reason = commitBlockedReason(state)
      if (reason) finish(new UserError(reason))
      else if (state.pending === 0) finish()
    }
    const stop = client.on(check)
    check()
  })
  const mine = { seq: client.state.seq, epoch: client.state.epoch }
  const result = await api.commitWork(target.spaceId, target.branchId, message, requestId)
  // 다시 보낸 요청의 처음 결과는 번호를 알 수 없다. 처음 보낸 것도 같은 확인을 거쳤으므로 그대로 둔다.
  const missed = 'seq' in result && (result.epoch !== mine.epoch || result.seq < mine.seq)
  if (result.status === 'unchanged') return { status: 'unchanged', branch: result.branch, missed }
  return { status: 'created', commit: result.commit, branch: result.branch, missed }
}

/** 커밋·브랜치 만들기·되돌리기를 막는 이유. 할 수 있으면 null */
export function commitBlockedReason(state: Pick<CollabClient['state'], 'status' | 'canEdit'>): string | null {
  switch (state.status) {
    case 'online': break
    case 'branch-gone': return '이 브랜치가 지워져 커밋할 수 없습니다.'
    case 'outdated': return OUTDATED.commit
    case 'forbidden': return '이 집을 고칠 권한이 없습니다.'
    default: return '서버에 연결되어 있지 않아 커밋, 브랜치 만들기, 되돌리기를 할 수 없습니다. 연결되면 다시 해 주세요.'
  }
  if (!state.canEdit) return '지금은 이 브랜치를 고칠 수 없는 상태입니다.'
  return null
}
