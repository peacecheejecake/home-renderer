import { PlatformError, type PlatformErrorCode } from '@home-renderer/platform'

const messages: Record<PlatformErrorCode, string> = {
  STORAGE_FULL: '이 기기의 저장 공간이 부족합니다. 기기에서 쓰지 않는 파일이나 앱을 지운 뒤 다시 시도해 주세요. 이 앱에서 집이나 사진을 지워도 공간은 늘지 않습니다.',
  STORAGE_UNAVAILABLE: '브라우저의 저장소를 쓸 수 없습니다. 비공개 창이거나 브라우저 설정에서 저장을 막았을 수 있습니다.',
  STORAGE_OUTDATED: '다른 탭에서 더 새로운 버전의 앱이 열렸습니다. 내용을 백업 파일로 내보낸 뒤 새로 고쳐 주세요.',
  STORAGE_FAILED: '브라우저 저장소를 읽거나 쓰지 못했습니다. 저장 공간이 부족할 수도 있으니 확인한 뒤 다시 시도해 주세요.',
  CONFLICT: '다른 탭에서 이 집이 바뀌었습니다.',
  INVALID_DOCUMENT: '저장할 수 없는 내용입니다.',
  FILE_UNREADABLE: '파일을 읽지 못했습니다. 파일을 다시 골라 주세요.',
  PICKER_BLOCKED: '파일 선택 창을 열지 못했습니다. 버튼을 다시 눌러 주세요.',
}

/** 화면에 그대로 보여줄 수 있다고 정해 둔 오류. 그 밖의 오류는 내부 문구라 보여주지 않는다. */
export class UserError extends Error {
  override name = 'UserError'
}

/** 저장소는 멀쩡하지만 저장된 본문이 JSON이 아니다. 다시 읽어도 소용없다. */
export const isUnreadable = (error: unknown) => error instanceof PlatformError && error.cause instanceof SyntaxError

export function errorMessage(error: unknown): string {
  if (isUnreadable(error)) return '저장된 내용이 손상되어 열 수 없습니다.'
  if (error instanceof PlatformError) return messages[error.code]
  // floorplan의 오류도 화면용 한국어 문구다. 처리기까지 함께 불러오지 않도록 이름으로 가린다.
  if (error instanceof UserError || (error instanceof Error && error.name === 'FloorplanImageError')) return error.message
  return '알 수 없는 문제가 생겼습니다. 다시 시도해 주세요.'
}

export const isConflict = (error: unknown) => error instanceof PlatformError && error.code === 'CONFLICT'
