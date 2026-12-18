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
    furnitureVersions: '가구 정보',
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
  FURNITURE_VERSION_MISSING: '가구의 모양 정보가 없어 상자로 보입니다. 이전 버전에서 놓은 가구입니다. 다른 가구로 바꿔 주세요.',
  FURNITURE_SIZE_MISMATCH: '가구의 크기가 가구 정보와 다릅니다. 다시 골라 주세요.',
  FURNITURE_COLLISION: '다른 가구나 설비와 부딪힙니다. 옮겨 주세요.',
  FURNITURE_IN_WALL: '벽을 파고듭니다. 벽에서 떼어 주세요.',
  VOID_OVERLAP: '빈 공간이 다른 것과 겹칩니다. 옮기거나 크기를 줄여 주세요.',
  DOOR_SWING_BLOCKED: '문이 열리는 자리에 있습니다. 문을 끝까지 열 수 없습니다.',
  OPENING_OBSTRUCTED: '문이나 창, 출입구를 가립니다.',
}

const furnitureCodes: ReadonlySet<IssueCode> = new Set<IssueCode>([
  'FURNITURE_VERSION_MISSING', 'FURNITURE_SIZE_MISMATCH', 'FURNITURE_COLLISION', 'FURNITURE_IN_WALL', 'VOID_OVERLAP',
  'DOOR_SWING_BLOCKED', 'OPENING_OBSTRUCTED',
])
/** 가구 배치의 경고인지. 공간(벽, 방, 문·창)의 문제와 따로 보인다. */
export const isFurnitureIssue = (code: IssueCode) => furnitureCodes.has(code)

export interface IssueText {
  title: string
  detail: string
  severity: Issue['severity']
  /** 눌렀을 때 선택할 요소. 선택할 수 없는 것이면 null */
  target: ElementRef | null
}

/** 평면도와 3D에서 고를 수 있는 종류인지. 사진과 가구 사본은 그 자체로 그리지 않는다. */
export const isSelectable = (kind: Kind): kind is ElementRef['kind'] => kind !== 'photos' && kind !== 'furnitureVersions'

export function issueText(scene: Scene, { code, severity, targets }: Issue): IssueText {
  const named = targets.map((t) => elementName(scene, t))
  const target = targets.find((t): t is ElementRef => isSelectable(t.kind) && findEntity(scene, t.kind, t.id) !== undefined)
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
