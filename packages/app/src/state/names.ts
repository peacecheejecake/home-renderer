import {
  findEntity, type ElementRef, type Issue, type IssueCode, type Kind, type Opening, type Room, type Scene,
} from '@home-renderer/scene-core'

export const roomTypeNames: Record<Room['type'], string> = {
  living: '거실', bedroom: '침실', kitchen: '주방', bathroom: '욕실', balcony: '발코니', entrance: '현관',
  utility: '다용도실', dressing: '드레스룸', study: '서재', shaft: '설비 공간', other: '기타',
}

const openingNames: Record<Opening['kind'], string> = {
  door: '문', 'sliding-door': '미닫이문', window: '창', passage: '개구부',
}

export function elementName(scene: Scene, { kind, id }: { kind: Kind; id: string }): string {
  const entity = findEntity(scene, kind, id)
  const fallback = {
    levels: '층', walls: '벽', openings: '문·창', dividers: '경계선', rooms: '방', fixtures: '설비', placements: '가구', photos: '사진',
  }[kind]
  if (!entity) return fallback
  if ('sillHeight' in entity) return openingNames[entity.kind]
  return 'name' in entity && entity.name ? entity.name : fallback
}

/** scene-core에 검사가 늘면 여기서 형식 검사가 실패해 설명을 빠뜨리지 않는다. */
const explanations: Record<IssueCode, string> = {
  MISSING_REFERENCE: '딸려 있던 벽이나 방이 없어졌습니다. 지워 주세요.',
  ZERO_LENGTH: '길이가 0입니다. 지워 주세요.',
  OPEN_END: '끝이 다른 벽에 닿지 않았습니다. 방을 만들려면 끝을 이어 주세요.',
  OVERLAPPING_LINES: '같은 자리에 선이 겹쳐 있습니다. 하나를 지워 주세요.',
  OPENING_OUTSIDE_WALL: '벽 밖으로 나가 있습니다. 벽 안으로 옮기거나 폭을 줄여 주세요.',
  OPENING_TOO_TALL: '벽보다 높습니다. 높이나 바닥에서의 높이를 줄여 주세요.',
  OPENINGS_OVERLAP: '다른 문이나 창과 겹칩니다. 하나를 옮겨 주세요.',
  OPENING_BLOCKED: '다른 벽이 문이나 창을 가로막고 있습니다. 벽이나 문·창을 옮겨 주세요.',
  ROOM_NOT_ENCLOSED: '방을 둘러싼 벽이 끊겨 있습니다. 벽을 이어 주세요.',
  ROOMS_SHARE_REGION: '한 공간에 방이 둘 이상 있습니다. 벽이나 경계선으로 나누거나 하나를 지워 주세요.',
}

export interface IssueText {
  title: string
  detail: string
  severity: Issue['severity']
  /** 눌렀을 때 선택할 요소. 선택할 수 없는 것이면 null */
  target: ElementRef | null
}

export function issueText(scene: Scene, { code, severity, targets }: Issue): IssueText {
  const named = targets.map((t) => elementName(scene, t))
  const target = targets.find((t): t is ElementRef => t.kind !== 'photos' && findEntity(scene, t.kind, t.id) !== undefined)
  return {
    title: named.join(', ') || '장면',
    detail: explanations[code],
    severity,
    target: target ?? null,
  }
}

/**
 * 에이전트나 다른 사람이 정한 글을 한 줄의 글자로 만든다. 줄바꿈으로 안내처럼 꾸미거나, 글자의 방향을 뒤집어
 * 옆의 글까지 다르게 보이게 하지 못한다.
 */
export function plainText(text: string, max = 80): string {
  const plain = text.replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, '').replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim()
  return plain.length > max ? `${plain.slice(0, max)}…` : plain
}
