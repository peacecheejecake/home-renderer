import type { FloorplanResponse, ImageSize } from './response.ts'
import { floorplanRequestSpec } from './spec.ts'

/**
 * 평면도 인식기. 실제 구현(서버 AI 작업을 부르는 것)은 M4-7이 만든다.
 * 돌려주는 응답의 좌표는 image 크기 기준이고, 형식과 범위 검사를 통과한 값이다.
 */
export interface FloorplanRecognizer {
  recognize(request: RecognizeRequest): Promise<RecognizeResult>
}

export interface RecognizeRequest {
  /** 배경 이미지의 id와 크기 */
  readonly imageId: string
  readonly image: ImageSize
  readonly signal?: AbortSignal
}

export interface RecognizeResult {
  readonly response: FloorplanResponse
  /** 응답 좌표가 가리키는 이미지 크기(서버가 줄여 보냈으면 줄인 크기) */
  readonly image: ImageSize
  /** 응답 형식 판 번호 */
  readonly version: number
}

export class FloorplanRecognitionError extends Error {
  readonly code: 'INVALID_RESPONSE' | 'ABORTED'
  constructor(code: 'INVALID_RESPONSE' | 'ABORTED', message: string) {
    super(message)
    this.code = code
    this.name = 'FloorplanRecognitionError'
  }
}

export interface FakeRecognizerOptions {
  /** 응답 좌표가 가리키는 이미지 크기. 주지 않으면 요청한 크기 */
  readonly image?: ImageSize
  /** 응답을 늦추는 시간(ms). 진행·취소 화면 시험용 */
  readonly delayMs?: number
}

/**
 * 기록한 응답을 돌려주는 가짜 인식기. 실제 API를 부르지 않는다.
 * 응답은 실제 인식기와 같은 검사(floorplanRequestSpec.parse)를 거치므로 형식이 틀린 기록은 오류가 된다.
 */
export function createFakeRecognizer(
  record: unknown | ((request: RecognizeRequest) => unknown), options: FakeRecognizerOptions = {},
): FloorplanRecognizer & { readonly calls: RecognizeRequest[] } {
  const calls: RecognizeRequest[] = []
  return {
    calls,
    async recognize(request) {
      calls.push(request)
      if (options.delayMs) await wait(options.delayMs, request.signal)
      if (request.signal?.aborted) throw new FloorplanRecognitionError('ABORTED', '인식을 취소했습니다')
      const image = options.image ?? request.image
      const raw = typeof record === 'function' ? (record as (r: RecognizeRequest) => unknown)(request) : record
      const parsed = floorplanRequestSpec.parse(raw, image)
      if (!parsed.ok) throw new FloorplanRecognitionError('INVALID_RESPONSE', `응답이 형식에 맞지 않습니다: ${parsed.problems.join('; ')}`)
      return { response: parsed.value, image, version: floorplanRequestSpec.version }
    },
  }
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new FloorplanRecognitionError('ABORTED', '인식을 취소했습니다')); return }
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new FloorplanRecognitionError('ABORTED', '인식을 취소했습니다'))
    }, { once: true })
  })
}
