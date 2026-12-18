import type { IssueCode, Kind, Skip } from '@home-renderer/scene-core'
import type { ConnectionProblem } from './connection.ts'

/** 안내 문구. 집에 적힌 글(이름 등)은 여기에 섞지 않고 결과의 다른 필드에 둔다. 남이 적은 이름이 지시처럼 읽히지 않게 하기 위해서다. */

/** 집에 적힌 글을 결과에 넣을 길이로 자른다. scene-core는 이름의 길이를 제한하지 않는다. */
export const cut = (value: string, max = 60) => (value.length > max ? `${value.slice(0, max)}…` : value)

export const issueTexts: Record<IssueCode, string> = {
  MISSING_REFERENCE: '딸려 있던 벽, 방, 층이 없어졌습니다. remove로 지웁니다.',
  ZERO_LENGTH: '길이가 0입니다. remove로 지웁니다.',
  OPEN_END: '벽의 끝이 다른 벽에 닿지 않았습니다. 방을 만들려는 벽이면 draw_line이나 move_corner로 잇습니다. 일부러 둔 가벽이면 그대로 둡니다.',
  OVERLAPPING_LINES: '같은 자리에 선이 겹쳐 있습니다. 하나를 remove로 지웁니다.',
  OPENING_OUTSIDE_WALL: '문·창이 벽 밖으로 나갔습니다. move_opening으로 옮기거나 update_opening으로 폭을 줄입니다.',
  OPENING_TOO_TALL: '문·창이 벽보다 높습니다. update_opening으로 height나 sill_height를 줄입니다.',
  OPENINGS_OVERLAP: '문·창이 서로 겹칩니다. move_opening으로 하나를 옮깁니다.',
  OPENING_BLOCKED: '다른 벽이 문·창을 가로막습니다. move_opening으로 옮깁니다.',
  ROOM_NOT_ENCLOSED: '방을 둘러싼 벽이 끊겨 있습니다. draw_line으로 벽을 잇거나, 없앨 방이면 remove로 지웁니다.',
  ROOMS_SHARE_REGION: '한 공간에 방이 둘 이상 있습니다. split_room이나 draw_line으로 나누거나, 하나를 remove로 지웁니다.',
  FURNITURE_VERSION_MISSING: '가구의 모양 정보가 없어 상자로 보입니다. 이전 버전에서 놓은 가구입니다. 사용자에게 알립니다.',
  FURNITURE_SIZE_MISMATCH: '가구의 크기가 가구 정보와 다릅니다. 사용자에게 알립니다.',
  FURNITURE_COLLISION: '가구가 다른 가구나 설비와 부딪힙니다. 의도한 배치가 아니면 옮깁니다.',
  FURNITURE_IN_WALL: '가구가 벽을 파고듭니다. 벽에서 떼어 놓습니다.',
  VOID_OVERLAP: '빈 공간이 가구, 설비, 벽이나 다른 빈 공간과 겹칩니다. 의도한 배치가 아니면 옮깁니다.',
  DOOR_SWING_BLOCKED: '가구가 문이 열리는 범위에 있습니다. 의도한 배치가 아니면 옮깁니다.',
  OPENING_OBSTRUCTED: '가구가 문·창·출입구 자리를 가립니다. 의도한 배치가 아니면 옮깁니다.',
}

export const skipTexts: Record<Skip['reason'], string> = {
  PROTECTED: '사용자가 정한 것이라 바꾸지 않았습니다.',
  ALREADY_DRAWN: '그 자리에 이미 벽이나 경계선이 있어 새로 그리지 않았습니다.',
  MOVES_TOGETHER: '한 직선으로 이어진 벽이 있어 함께 움직여야 합니다. needs에 함께 움직일 벽이 들어 있습니다. 집의 다른 쪽도 달라지므로 사용자에게 확인합니다.',
}

export const connectionTexts: Record<ConnectionProblem, string> = {
  HOME_NOT_FOUND: '그런 집이 없습니다. list_homes로 집 id를 다시 확인합니다.',
  HOME_UNREADABLE: '이 집은 저장된 내용이 손상되어 열 수 없습니다. 사용자에게 알립니다.',
  READ_ONLY: '사용자가 읽기 전용으로 연결했습니다. 바꾸지 않았습니다. 고치려면 사용자가 앱의 에이전트 연결 창에서 "보고 고치기"를 골라야 합니다.',
  UNAVAILABLE: '앱과 연결되어 있지 않습니다. 사용자에게 home-renderer 앱을 열고 에이전트 연결을 켜 달라고 합니다.',
  NOT_SAVED: '바꾸었지만 저장하지 못했습니다. 저장됐다고 알리지 말고, 사용자에게 앱의 저장 상태를 확인해 달라고 합니다. 같은 request_id로 같은 요청을 다시 보내면 저장됐는지 확인합니다.',
  UNKNOWN_OUTCOME: '답을 받지 못해 적용됐는지 알 수 없습니다. 같은 request_id로 똑같은 요청을 다시 보냅니다. 이미 적용됐으면 두 번 적용하지 않고 그때의 결과를 돌려줍니다.',
  NOT_LAST_BATCH: '되돌릴 수 없습니다. 이미 되돌렸거나, 그 뒤에 다른 변경이 있습니다. get_home의 last_batch가 지금 되돌릴 수 있는 변경입니다. 사용자의 편집은 사용자가 앱에서 되돌립니다.',
  REQUEST_REUSED: '이 request_id는 앞서 다른 내용의 요청에 썼습니다. 적용하지 않았습니다. 새 request_id로 다시 보냅니다.',
  FURNITURE_NOT_FOUND: '라이브러리에 그런 가구가 없습니다. search_furniture로 가구 id를 다시 확인합니다. 없으면 register_furniture로 등록합니다.',
  FURNITURE_INVALID: '그 가구를 그대로는 쓸 수 없어 아무것도 바꾸지 않았습니다. reason을 보고 고칩니다. 빠진 치수는 update_furniture로 채우고, 조합은 get_furniture의 options와 variants에서 고릅니다.',
  FURNITURE_UNREADABLE: '라이브러리에 저장된 그 가구가 손상되어 읽을 수 없습니다. 사용자에게 알립니다.',
  IMAGE_UNAVAILABLE: '이미지를 만들지 못했습니다. reason을 보고, 사용자가 할 일이면 사용자에게 알립니다. 잠시 뒤 다시 보내도 됩니다.',
  PHOTO_INVALID: '사진을 쓸 수 없어 아무것도 바꾸지 않았습니다. reason을 보고 다른 파일을 고릅니다.',
  FORBIDDEN: '이 연결의 토큰으로는 할 수 없어 아무것도 바꾸지 않았습니다. reason을 보고, 필요하면 사용자에게 앱에서 알맞은 토큰을 만들어 달라고 합니다.',
  NOT_SUPPORTED: '이 연결에서는 쓸 수 없는 도구입니다. 아무것도 바꾸지 않았습니다. reason에 대신할 방법이 있습니다.',
  TIMEOUT: '계산이 너무 오래 걸려 멈췄습니다. 집을 바꾸는 계산은 적용하지 않았습니다. 같은 request_id로 다시 보내도 두 번 적용되지 않습니다. 계속되면 edits를 나누거나 범위를 줄입니다.',
  BUSY: '요청이 너무 잦거나 서버가 바쁩니다. 적용하지 않았습니다. 몇 초 뒤 다시 보냅니다.',
  MEMOS_UNAVAILABLE: '이 연결에서는 메모를 다룰 수 없습니다. 메모는 서버에 있는 집에서 씁니다.',
  MEMO_NOT_FOUND: '그런 메모가 없습니다. list_memos로 메모 id를 다시 확인합니다.',
  MEMO_CONFLICT: '그사이 메모의 글이 바뀌어 고치지 않았습니다. list_memos로 지금 글을 보고, 사용자에게 확인한 뒤 다시 보냅니다.',
  MEMO_NOT_AUTHOR: '남이 쓴 메모의 글이나 대상은 고칠 수 없습니다. 완료 처리만 할 수 있습니다. 고칠 내용은 새 메모로 남깁니다.',
  MEMO_LIMIT: '이 집에는 메모를 더 쓸 수 없습니다. 사용자에게 알립니다.',
}

export const kindNames: Record<Kind, string> = {
  levels: '층', walls: '벽', openings: '문·창', dividers: '경계선', rooms: '방', fixtures: '설비', placements: '가구', photos: '사진',
  furnitureVersions: '가구 정보',
}

/** 내용이 같은지 비교하는 값. 입력은 최대 수백 KB라 그대로 들고 있지 않는다. */
export function fingerprint(value: unknown): string {
  const ordered = JSON.stringify(value, (_, v: unknown) => (v !== null && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v))
  let [a, b] = [0xdeadbeef, 0x41c6ce57]
  for (let i = 0; i < ordered.length; i++) {
    const c = ordered.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return `${(b >>> 0).toString(36)}-${(a >>> 0).toString(36)}-${ordered.length}`
}
