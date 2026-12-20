import { ISSUE_TEXT, type Branch, type Commit } from '@home-renderer/history'
import { applyChanges, removeEntity, updateEntity, type IssueCode } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { issueText } from '../src/state/names.ts'
import { OfflineError, ServerError, type MergePreviewReady } from '../src/state/server/api.ts'
import {
  conflictRefs, conflictText, focusMarks, holdOwnMerge, isOwnMerge, latestMerge, mergeBlockedReason, mergeChoices, mergeErrorText, mergeMarks,
  mergeScene, mergedNoticeText, previewNotices,
} from '../src/state/server/merge.ts'

const branch = (id: string, name: string, head: string | null = 'c1'): Branch =>
  ({ id, name, head, base: null, createdAt: 1, createdBy: null } as unknown as Branch)

describe('병합 시작과 막기 (M5-8 기준 1, 3)', () => {
  it('main이 아닌 브랜치에서는 main에 병합하기와 main 가져오기, main에서는 고르게 한다', () => {
    const list = [branch('main', 'main'), branch('b1', '거실 안')]
    expect(mergeChoices(list, 'b1')).toEqual([
      { label: '이 브랜치를 main에 병합', direction: { target: list[0], source: list[1] } },
      { label: 'main을(를) 이 브랜치로 가져오기', direction: { target: list[1], source: list[0] } },
    ])
    expect(mergeChoices(list, 'main')).toEqual([])
  })

  it('읽기 권한, 끊김, 고칠 수 없는 상태, 비교 중이면 이유와 함께 막는다', () => {
    const ok = { status: 'online', canEdit: true, role: 'writer' as const, comparing: false }
    expect(mergeBlockedReason(ok)).toBeNull()
    expect(mergeBlockedReason({ ...ok, role: 'reader' })).toContain('읽기 권한')
    expect(mergeBlockedReason({ ...ok, status: 'offline' })).toContain('서버에 연결되어 있지 않아')
    expect(mergeBlockedReason({ ...ok, status: 'connecting' })).toContain('서버에 연결되어 있지 않아')
    expect(mergeBlockedReason({ ...ok, status: 'branch-gone' })).toContain('브랜치가 지워져')
    expect(mergeBlockedReason({ ...ok, canEdit: false })).toContain('고칠 수 없는')
    expect(mergeBlockedReason({ ...ok, comparing: true })).toContain('비교하는 동안')
  })
})

describe('오류 문구 (M5-8 기준 3)', () => {
  it('계산 밀림·시간 초과·자리 없음·끊김을 아무것도 바뀌지 않았다는 말과 함께 알린다', () => {
    expect(mergeErrorText(new ServerError(503, 'BUSY', { error: 'BUSY' }))).toContain('바쁩니다')
    expect(mergeErrorText(new ServerError(503, 'TIMEOUT', { error: 'TIMEOUT' }))).toContain('시간 안에')
    expect(mergeErrorText(new ServerError(429, 'BUSY', { error: 'BUSY' }))).toContain('요청이 많습니다')
    expect(mergeErrorText(new OfflineError('x'))).toContain('같은 요청으로 확인')
    expect(mergeErrorText(new ServerError(422, 'INVALID', { message: '병합하면 집이 저장 한도를 넘습니다' }))).toContain('저장 한도')
    expect(conflictText('head', 'main')).toContain('main에 커밋이나 되돌리기')
    expect(conflictText('choices', 'main')).toContain('다시 골라')
  })
})

describe('병합 화면의 칠하기 (M5-8, M5-4에서 넘긴 자리 보기)', () => {
  const ours = homeScene
  const wallIds = Object.keys(ours.walls).slice(0, 2)
  const result = applyChanges(ours, [
    ...updateEntity(ours, 'rooms', 'room-living', { name: '큰 거실' }),
    ...removeEntity(ours, 'walls', wallIds[1]!),
  ])
  const preview = { scenes: { ours, theirs: ours, result }, outcome: { replace: false }, branch: { name: 'main' } } as unknown as MergePreviewReady

  it('결과가 있으면 결과를 그리고 받는 쪽에서 바뀌는 곳을 칠한다. 결과가 없으면 받는 쪽을 칠하지 않고 그린다', () => {
    expect(mergeScene(preview)).toBe(result)
    const marks = mergeMarks(preview)
    expect(marks.emphasis).toContainEqual({ kind: 'rooms', id: 'room-living', tone: 'changed' })
    expect(marks.ghosts.some((g) => g.kind === 'walls' && g.entity.id === wallIds[1])).toBe(true)
    const waiting = { ...preview, scenes: { ...preview.scenes, result: null } } as MergePreviewReady
    expect(mergeScene(waiting)).toBe(ours)
    expect(mergeMarks(waiting)).toEqual({ emphasis: [], ghosts: [] })
  })

  it('자리 보기는 묶음의 모든 대상을 칠하고, 그리는 장면에 없는 것은 다른 장면에서 찾아 유령으로 그린다', () => {
    const refs = [
      { kind: 'walls' as const, id: wallIds[0]! }, { kind: 'walls' as const, id: wallIds[1]! },
      { kind: 'walls' as const, id: wallIds[0]! }, { kind: 'levels' as const, id: 'level-1' }, { kind: 'walls' as const, id: 'nowhere' },
    ]
    const marks = focusMarks(result, [ours], refs)
    expect(marks.emphasis).toEqual([{ kind: 'walls', id: wallIds[0], tone: 'changed' }])
    expect(marks.ghosts).toEqual([{ kind: 'walls', entity: ours.walls[wallIds[1]!], tone: 'removed' }])
  })

  it('기하 묶음 충돌의 자리 보기는 묶음의 모든 선을 칠한다', () => {
    const walls = Object.keys(ours.walls).slice(0, 4)
    const conflict = { items: walls.map((id) => ({ kind: 'walls' as const, id, fields: ['end'], ours: null, theirs: null })) }
    const marks = focusMarks(ours, [], conflictRefs(conflict as never))
    expect(marks.emphasis.map((e) => e.id)).toEqual(walls)
  })

  it('작업본을 통째로 바꾸는 병합이면 다른 사람의 대기 편집이 보낼 수 없음이 될 수 있다고 알린다', () => {
    expect(previewNotices(preview)).toEqual([])
    const big = { ...preview, outcome: { replace: true } } as MergePreviewReady
    expect(previewNotices(big)[0]).toContain('보낼 수 없음')
  })
})

describe('다른 사람의 병합 알림 (M5-8 기준 2)', () => {
  it('마지막 커밋이 병합 커밋일 때만 병합한 사람과 보낸 브랜치를 준다', async () => {
    const commit = (kind: Commit['kind']) => ({
      id: 'c2', parents: ['c1', 'x'], author: { userId: 'u', name: '밥' }, coAuthors: [], message: 'm', createdAt: 1, kind,
      source: { commitId: 'x', branchId: 'b1' },
    } as Commit)
    let kind: Commit['kind'] = 'merge'
    const api = {
      branches: async () => [branch('main', 'main', 'c2'), branch('b1', '거실 안')],
      commits: async () => ({ commits: [commit(kind)], next: null }),
    } as unknown as Parameters<typeof latestMerge>[0]
    expect(await latestMerge(api, 's', 'main')).toEqual({ commitId: 'c2', by: '밥', from: '거실 안' })
    kind = 'commit'
    expect(await latestMerge(api, 's', 'main')).toBeNull()
    expect(await latestMerge(api, 's', 'gone')).toBeNull()
  })

  it('문구는 이름 뒤에 조사를 붙이지 않고, 커밋을 읽지 못하면 확정 이름으로 쓴다', () => {
    expect(mergedNoticeText({ by: '밥', from: '거실 안' }, null)).toBe('‘거실 안’ 브랜치가 이 브랜치에 병합되었습니다. 화면을 병합한 내용으로 바꿨습니다. 병합한 사람: 밥.')
    expect(mergedNoticeText({ by: null, from: null }, '병합: 안')).toContain('병합한 사람: 탈퇴한 사용자')
    expect(mergedNoticeText(null, '병합: 안')).toBe('‘안’ 브랜치가 이 브랜치에 병합되었습니다. 화면을 병합한 내용으로 바꿨습니다.')
    expect(mergedNoticeText(null, null)).toContain('다른 브랜치가')
  })

  it('이 탭이 보내는 병합은 응답 뒤 잠시까지 내 것으로 본다', () => {
    let now = 1000
    const clock = () => now
    expect(isOwnMerge('s', 'main', clock)).toBe(false)
    const release = holdOwnMerge('s', 'main', clock)
    now += 60_000
    expect(isOwnMerge('s', 'main', clock)).toBe(true)
    expect(isOwnMerge('s', 'b1', clock)).toBe(false)
    release()
    now += 5_000
    expect(isOwnMerge('s', 'main', clock)).toBe(true)
    now += 6_000
    expect(isOwnMerge('s', 'main', clock)).toBe(false)
  })
})

describe('문제 설명 글 (M5-4에서 넘긴 것)', () => {
  it('병합 창(history)의 설명은 편집 화면(app names.ts) 설명의 앞 문장과 같다', () => {
    for (const [code, text] of Object.entries(ISSUE_TEXT)) {
      const { detail } = issueText(homeScene, { code: code as IssueCode, severity: 'error', targets: [] })
      expect(detail.startsWith(text), code).toBe(true)
    }
  })
})
