import { MAIN_BRANCH, type Branch, type MergeConflict } from '@home-renderer/history/core'
import { findEntity, type Emphasis, type EmphasisGhost, type Issue, type Kind, type Scene } from '@home-renderer/scene-core'
import { compareMarks } from '../compare.ts'
import { UserError } from '../errors.ts'
import { OfflineError, isServerError, type MergePreviewReady, type ServerApi, type ServerRole } from './api.ts'
import { serverMessage } from './server-library.ts'
import { OUTDATED } from './outdated.ts'

/**
 * 병합 화면(M5-8, VC-6, VC-7)의 계산과 문구. 화면을 모르며 Node 시험에서 바로 부른다.
 * 서버 경로와 응답은 M5-6(server history/service.ts)을 따른다.
 */

/** 병합 방향. target이 받는 브랜치, source가 보내는 브랜치다. */
export interface MergeDirection {
  target: Pick<Branch, 'id' | 'name'>
  source: Pick<Branch, 'id' | 'name'>
}

/**
 * 이력 창에서 고를 수 있는 병합(기준 1). main이 아닌 브랜치에서는 "이 브랜치를 main에 병합"과 "main을 이 브랜치로 가져오기",
 * main에서는 고른 다른 브랜치를 main으로 가져온다.
 */
export function mergeChoices(branches: readonly Branch[], current: string): { label: string; direction: MergeDirection }[] {
  const here = branches.find((b) => b.id === current)
  const main = branches.find((b) => b.id === MAIN_BRANCH)
  if (!here || !main || here.id === main.id) return []
  return [
    { label: `이 브랜치를 ${main.name}에 병합`, direction: { target: main, source: here } },
    { label: `${main.name}을(를) 이 브랜치로 가져오기`, direction: { target: here, source: main } },
  ]
}

/**
 * 병합을 막는 이유. 할 수 있으면 null. 끊긴 상태는 커밋처럼 이유와 함께 막는다(계획 2.4).
 * 비교하는 동안에는 되돌리기와 같은 원칙으로 막는다(M5-7: 작업본을 바꾸는 일).
 */
export function mergeBlockedReason(input: { status: string; canEdit: boolean; role: ServerRole | null; comparing: boolean }): string | null {
  if (input.role === 'reader') return '읽기 권한으로는 병합할 수 없습니다.'
  switch (input.status) {
    case 'online': break
    case 'branch-gone': return '이 브랜치가 지워져 병합할 수 없습니다.'
    case 'outdated': return OUTDATED.merge
    case 'forbidden': return '이 집을 고칠 권한이 없어 병합할 수 없습니다.'
    default: return '서버에 연결되어 있지 않아 병합할 수 없습니다. 연결되면 다시 해 주세요.'
  }
  if (!input.canEdit) return '지금은 이 브랜치를 고칠 수 없는 상태라 병합할 수 없습니다.'
  if (input.comparing) return '비교하는 동안에는 병합할 수 없습니다. 비교를 닫은 뒤에 해 주세요.'
  return null
}

/** 병합 창 위에 보일 알림(미리보기에서 정해진 것) */
export function previewNotices(preview: MergePreviewReady): string[] {
  const out: string[] = []
  if (preview.outcome?.replace) {
    out.push(`바뀌는 것이 많아 ${preview.branch.name} 작업본을 통째로 바꿉니다. 그 브랜치를 편집하는 사람의 아직 보내지 못한 편집은 ‘보낼 수 없음’이 되어 파일로 저장하거나 버려야 할 수 있습니다.`)
  }
  return out
}

/** 병합 화면이 그릴 장면: 결과가 있으면 결과, 없으면(고를 것이 남음) 받는 쪽 작업본 */
export const mergeScene = (preview: MergePreviewReady): Scene => preview.scenes.result ?? preview.scenes.ours

/** 받는 쪽 작업본에서 결과로 바뀌는 곳의 강조(비교 화면과 같은 색). 결과가 없으면 칠하지 않는다. */
export function mergeMarks(preview: MergePreviewReady): { emphasis: Emphasis[]; ghosts: EmphasisGhost[] } {
  if (!preview.scenes.result) return { emphasis: [], ghosts: [] }
  return compareMarks(preview.scenes.ours, preview.scenes.result)
}

/** 2D·3D에 모양이 없는 종류. 자리 보기에서 칠하지 않는다(state/compare.ts와 같다). */
const NOT_DRAWN = new Set<Kind>(['levels', 'photos', 'furnitureVersions'])

/**
 * 충돌 묶음이나 문제의 대상을 모두 칠한다(M5-4에서 넘긴 '자리 보기'). 그리는 장면에 있으면 강조,
 * 없으면(결과에서 지워짐, 다른 쪽에만 있음) 다른 장면에서 찾아 유령으로 그린다.
 */
export function focusMarks(shown: Scene, others: readonly Scene[], refs: readonly { kind: Kind; id: string }[]) {
  const emphasis: Emphasis[] = []
  const ghosts: EmphasisGhost[] = []
  const seen = new Set<string>()
  for (const { kind, id } of refs) {
    const key = `${kind}:${id}`
    if (seen.has(key) || NOT_DRAWN.has(kind)) continue
    seen.add(key)
    if (findEntity(shown, kind, id)) {
      emphasis.push({ kind, id, tone: 'changed' })
      continue
    }
    const old = others.map((scene) => findEntity(scene, kind, id)).find((e) => e !== undefined)
    if (old) ghosts.push({ kind, entity: old, tone: 'removed' } as EmphasisGhost)
  }
  return { emphasis, ghosts }
}

export const conflictRefs = (conflict: Pick<MergeConflict, 'items'>) => conflict.items.map(({ kind, id }) => ({ kind, id }))
export const issueRefs = (issue: Pick<Issue, 'targets'>) => issue.targets.map(({ kind, id }) => ({ kind, id }))

/** 409를 받은 뒤 다시 확인받는 문구(기준 3) */
export function conflictText(reason: unknown, target: string): string {
  return reason === 'head'
    ? `확인한 뒤 ${target}에 커밋이나 되돌리기, 다른 병합이 있었습니다. 바뀐 내용으로 다시 계산했으니 확인한 뒤 다시 병합해 주세요.`
    : '고른 뒤에 값이 바뀌었거나 새 충돌이 생겼습니다. 바뀐 내용으로 다시 계산했으니 표시된 충돌을 다시 골라 주세요.'
}

/** 병합 경로의 오류 문구. 409는 부르는 쪽이 새 미리보기로 처리한다. */
export function mergeErrorText(error: unknown): string {
  if (error instanceof UserError) return error.message
  if (error instanceof OfflineError) return '서버에 닿지 못했습니다. 병합되었는지 모르므로 연결된 뒤 다시 누르면 같은 요청으로 확인합니다.'
  if (isServerError(error, 'BUSY') && error.status === 503) return '서버가 다른 병합을 계산하느라 바쁩니다. 아무것도 바뀌지 않았습니다. 잠시 뒤 다시 해 주세요.'
  if (isServerError(error, 'TIMEOUT')) return '병합을 정해진 시간 안에 계산하지 못했습니다. 아무것도 바뀌지 않았습니다. 잠시 뒤 다시 해 주세요.'
  if (isServerError(error) && error.status === 429) return '지금 처리 중인 병합 요청이 많습니다. 아무것도 바뀌지 않았습니다. 조금 뒤에 다시 해 주세요.'
  if (isServerError(error, 'NOT_FOUND')) return '그사이 브랜치나 커밋이 지워졌습니다. 이력을 다시 확인해 주세요.'
  if (isServerError(error) && error.status === 403) return '병합할 권한이 없습니다.'
  return serverMessage(error)
}

/**
 * 이 탭이 지금 병합을 보내는 중인 받는 브랜치. 그 브랜치를 이 탭이 편집 중이면 병합 확정이 실시간 연결로도 오는데,
 * 그때는 병합 화면이 따로 알리므로 실시간 알림을 띄우지 않는다. 응답 뒤 잠시 남겨 늦게 오는 확정도 거른다.
 */
const ownMerges = new Map<string, number>()
const OWN_MERGE_MS = 10_000
const ownKey = (spaceId: string, branchId: string) => `${spaceId}\n${branchId}`

export function holdOwnMerge(spaceId: string, branchId: string, now = Date.now): () => void {
  const key = ownKey(spaceId, branchId)
  ownMerges.set(key, Infinity)
  return () => { ownMerges.set(key, now() + OWN_MERGE_MS) }
}

export function isOwnMerge(spaceId: string, branchId: string, now = Date.now): boolean {
  const until = ownMerges.get(ownKey(spaceId, branchId))
  if (until === undefined) return false
  if (until < now()) {
    ownMerges.delete(ownKey(spaceId, branchId))
    return false
  }
  return true
}

/** 브랜치의 마지막 커밋이 병합 커밋이면 병합한 사람과 보낸 브랜치 이름 */
export interface LatestMerge {
  commitId: string
  by: string | null
  from: string | null
}

export async function latestMerge(api: Pick<ServerApi, 'branches' | 'commits'>, spaceId: string, branchId: string): Promise<LatestMerge | null> {
  const branches = await api.branches(spaceId)
  const head = branches.find((b) => b.id === branchId)?.head
  if (!head) return null
  const commit = (await api.commits(spaceId, head, 1)).commits.find((c) => c.id === head)
  if (!commit || commit.kind !== 'merge') return null
  const from = branches.find((b) => b.id === commit.source?.branchId)?.name ?? null
  return { commitId: commit.id, by: commit.author.name ?? null, from }
}

/**
 * 다른 사람의 병합이 이 브랜치에 들어왔다는 알림(기준 2). 이름 뒤에 받침에 따라 갈리는 조사를 붙이지 않는다(M3-14 문구 규칙).
 * 병합 커밋을 읽지 못하면 확정의 이름("병합: <브랜치>")으로 알린다.
 */
export function mergedNoticeText(merge: Pick<LatestMerge, 'by' | 'from'> | null, label: string | null): string {
  const from = merge?.from ?? (label?.startsWith('병합: ') ? label.slice('병합: '.length) : null)
  const what = from ? `‘${from}’ 브랜치가` : '다른 브랜치가'
  const who = merge ? ` 병합한 사람: ${merge.by ?? '탈퇴한 사용자'}.` : ''
  return `${what} 이 브랜치에 병합되었습니다. 화면을 병합한 내용으로 바꿨습니다.${who}`
}
