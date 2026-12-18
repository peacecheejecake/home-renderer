import { wallHeight } from './geometry.ts'
import { findConflicts, type ConflictKind } from './clearance.ts'
import { blockingWalls } from './openings.ts'
import { findEntity, type Kind, type Scene } from './schema.ts'
import { TOLERANCE, distance, levelOutlines, openingSpan, roomOutlines } from './topology.ts'
import { sameValue } from './values.ts'

export type IssueCode =
  | 'MISSING_REFERENCE' | 'ZERO_LENGTH' | 'OPEN_END' | 'OVERLAPPING_LINES'
  | 'OPENING_OUTSIDE_WALL' | 'OPENING_TOO_TALL' | 'OPENINGS_OVERLAP'
  /** 다른 벽이 문·창 자리를 가로지르거나 막는다. targets는 문·창, 막는 벽 순서다. 벽마다 하나씩 나온다. */
  | 'OPENING_BLOCKED'
  | 'ROOM_NOT_ENCLOSED' | 'ROOMS_SHARE_REGION'
  /**
   * 가구 배치가 가리키는 사본이 없다. 상자로 그린다. 이전 버전의 장면에서 생긴다.
   * 백업을 막지 않도록 MISSING_REFERENCE와 따로 둔다. targets는 배치 하나다.
   */
  | 'FURNITURE_VERSION_MISSING'
  /** 가구 배치의 크기가 사본과 다르다. targets는 배치, 사본 순서다. */
  | 'FURNITURE_SIZE_MISMATCH'
  /** 가구끼리, 또는 가구와 설비가 부딪힌다. targets는 배치, 상대(배치나 설비) 순서다. findConflicts의 collision */
  | 'FURNITURE_COLLISION'
  /** 가구가 벽을 파고든다. targets는 배치, 벽 순서다. */
  | 'FURNITURE_IN_WALL'
  /** 빈 공간이 가구·설비·벽·다른 빈 공간과 겹친다. targets는 배치, 상대 순서다. */
  | 'VOID_OVERLAP'
  /** 배치가 여닫이문이 열리는 범위를 침범한다. targets는 배치, 문 순서다. */
  | 'DOOR_SWING_BLOCKED'
  /** 배치가 문·창·출입구 자리를 막는다. targets는 배치, 문·창 순서다. */
  | 'OPENING_OBSTRUCTED'

export interface Issue {
  code: IssueCode
  /** error는 화면에 바르게 그릴 수 없는 상태, warning은 확인이 필요한 상태 */
  severity: 'error' | 'warning'
  targets: { kind: Kind; id: string }[]
}

const CONFLICT_CODES: Record<ConflictKind, IssueCode> = {
  collision: 'FURNITURE_COLLISION',
  wall: 'FURNITURE_IN_WALL',
  void: 'VOID_OVERLAP',
  'door-swing': 'DOOR_SWING_BLOCKED',
  opening: 'OPENING_OBSTRUCTED',
}

/**
 * 구조 문제를 찾는다. 동시 편집 중에는 잠시 깨질 수 있으므로 예외를 던지거나 고치지 않는다.
 */
export function validateScene(scene: Scene): Issue[] {
  const issues: Issue[] = []
  const report = (
    code: IssueCode, severity: Issue['severity'], ...targets: [Kind, string][]
  ) => issues.push({ code, severity, targets: targets.map(([kind, id]) => ({ kind, id })) })

  for (const kind of ['walls', 'dividers', 'rooms', 'fixtures', 'placements'] as const) {
    for (const entity of Object.values(scene[kind])) {
      if (!findEntity(scene, 'levels', entity.levelId)) report('MISSING_REFERENCE', 'error', [kind, entity.id])
      if ('start' in entity && distance(entity.start, entity.end) === 0) {
        report('ZERO_LENGTH', 'error', [kind, entity.id])
      }
    }
  }

  for (const placement of Object.values(scene.placements)) {
    if (placement.item.type !== 'furniture') continue
    const version = findEntity(scene, 'furnitureVersions', placement.item.variantVersionId)
    if (!version) report('FURNITURE_VERSION_MISSING', 'warning', ['placements', placement.id])
    else if (!sameValue(version.size, placement.size)) {
      report('FURNITURE_SIZE_MISMATCH', 'warning', ['placements', placement.id], ['furnitureVersions', version.id])
    }
  }

  for (const { kind, placementId, target } of findConflicts(scene)) {
    report(CONFLICT_CODES[kind], 'warning', ['placements', placementId], [target.kind, target.id])
  }

  for (const photo of Object.values(scene.photos)) {
    if (!findEntity(scene, 'rooms', photo.roomId)) report('MISSING_REFERENCE', 'error', ['photos', photo.id])
  }

  const openings = Object.values(scene.openings)
  openings.forEach((opening, i) => {
    const { wallId } = opening.position
    const wall = findEntity(scene, 'walls', wallId)
    if (!wall) return report('MISSING_REFERENCE', 'error', ['openings', opening.id])
    // 좌표 반올림 때문에 생기는 1mm 차이는 허용한다.
    const { offset, width } = openingSpan(wall, opening)
    if (offset < -TOLERANCE || offset + width > distance(wall.start, wall.end) + TOLERANCE) {
      report('OPENING_OUTSIDE_WALL', 'error', ['openings', opening.id])
    }
    const limit = wallHeight(scene, wall) ?? Infinity
    if (opening.sillHeight + opening.height > limit) {
      report('OPENING_TOO_TALL', 'error', ['openings', opening.id])
    }
    for (const blocker of blockingWalls(scene, opening)) {
      report('OPENING_BLOCKED', 'warning', ['openings', opening.id], ['walls', blocker.id])
    }
    for (const other of openings.slice(i + 1)) {
      if (other.position.wallId !== wallId) continue
      const next = openingSpan(wall, other)
      const apart =
        next.offset >= offset + width - TOLERANCE ||
        offset >= next.offset + next.width - TOLERANCE ||
        other.sillHeight >= opening.sillHeight + opening.height ||
        opening.sillHeight >= other.sillHeight + other.height
      if (!apart) report('OPENINGS_OVERLAP', 'error', ['openings', opening.id], ['openings', other.id])
    }
  })

  const lineKind = (id: string): Kind => (findEntity(scene, 'walls', id) ? 'walls' : 'dividers')
  for (const levelId of Object.keys(scene.levels)) {
    const { openEnds, overlaps } = levelOutlines(scene, levelId)
    for (const { id } of openEnds) report('OPEN_END', 'warning', [lineKind(id), id])
    for (const [a, b] of overlaps) {
      report('OVERLAPPING_LINES', 'warning', [lineKind(a), a], [lineKind(b), b])
    }
    const owner = new Map<object, string>()
    for (const [roomId, face] of roomOutlines(scene, levelId).regions) {
      if (!face) {
        report('ROOM_NOT_ENCLOSED', 'error', ['rooms', roomId])
        continue
      }
      const other = owner.get(face)
      if (other) report('ROOMS_SHARE_REGION', 'error', ['rooms', other], ['rooms', roomId])
      else owner.set(face, roomId)
    }
  }
  return issues
}
