/**
 * - EMPTY: 내용이 없는 파일
 * - UNREADABLE: 브라우저가 파일 내용을 넘겨주지 못함 (옮겨졌거나 권한이 없음)
 * - UNSUPPORTED: 지원하지 않는 형식
 * - CORRUPT: 지원하는 형식이지만 잘렸거나 손상됨
 * - PASSWORD: 암호가 걸린 PDF
 * - TOO_LARGE: 파일 크기나 픽셀 수가 한도를 넘음
 * - PAGE: 없는 쪽 번호
 * - DECODER: HEIC·PDF 처리기를 불러오지 못함 (연결 문제일 수 있어 다시 시도할 만하다)
 * - MEMORY: 캔버스를 만들거나 결과를 저장 형식으로 바꿀 메모리가 부족함
 */
export type FloorplanImageErrorCode =
  | 'EMPTY' | 'UNREADABLE' | 'UNSUPPORTED' | 'CORRUPT' | 'PASSWORD' | 'TOO_LARGE' | 'PAGE' | 'DECODER' | 'MEMORY'

const MESSAGES: Record<FloorplanImageErrorCode, string> = {
  EMPTY: '빈 파일입니다.',
  UNREADABLE: '파일을 읽을 수 없습니다. 파일을 다시 선택해 주세요.',
  UNSUPPORTED: '지원하지 않는 형식입니다. JPG, PNG, WebP, HEIC, PDF 파일을 선택해 주세요.',
  CORRUPT: '파일이 손상되어 열 수 없습니다.',
  PASSWORD: '암호가 걸린 PDF는 열 수 없습니다. 암호를 해제한 뒤 다시 선택해 주세요.',
  TOO_LARGE: '파일이 너무 큽니다. 100MB, 1억 2천만 화소 이하의 파일을 선택해 주세요.',
  PAGE: '없는 쪽입니다.',
  DECODER: '파일을 여는 데 필요한 처리기를 불러오지 못했습니다. 연결을 확인하고 다시 시도해 주세요.',
  MEMORY: '메모리가 부족해 이미지를 처리하지 못했습니다.',
}

/** message는 화면에 그대로 보여줄 수 있는 한국어 문구다. 원래 오류는 cause에 있다. */
export class FloorplanImageError extends Error {
  override name = 'FloorplanImageError'
  readonly code: FloorplanImageErrorCode

  constructor(code: FloorplanImageErrorCode, cause?: unknown) {
    super(MESSAGES[code], cause === undefined ? undefined : { cause })
    this.code = code
  }
}
