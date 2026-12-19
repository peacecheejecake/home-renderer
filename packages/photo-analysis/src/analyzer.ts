import type { ImageSize, PhotoRegions } from './response.ts'
import { photoRequestSpec } from './spec.ts'

/**
 * 공간 사진 분석기(요구사항 5장의 교체 가능한 인터페이스). 실제 구현(서버 AI 작업을 부르는 것)은 M4-9가 만든다.
 * 영역(다각형)만 돌려준다. 대표색은 앱이 가진 픽셀로 computeSurfaceColors가 계산한다(계획 2.7).
 * 돌려주는 영역의 좌표는 image 크기 기준이고, 형식과 범위 검사를 통과한 값이다.
 */
export interface PhotoAnalyzer {
  analyze(request: AnalyzeRequest): Promise<AnalyzeResult>
}

export interface AnalyzeRequest {
  /** 사진 이미지의 id와 원래 픽셀 크기 */
  readonly imageId: string
  readonly image: ImageSize
  readonly signal?: AbortSignal
}

export interface AnalyzeResult {
  readonly regions: PhotoRegions
  /**
   * 영역 좌표가 가리키는 이미지 크기(서버가 줄여 보냈으면 줄인 크기).
   * computeSurfaceColors의 regionsImage로 주면 결과 좌표를 원래 사진 크기로 옮긴다.
   */
  readonly image: ImageSize
  /** 응답 형식 판 번호 */
  readonly version: number
}

export type PhotoAnalysisErrorCode = 'INVALID_RESPONSE' | 'ABORTED'

export class PhotoAnalysisError extends Error {
  readonly code: PhotoAnalysisErrorCode
  constructor(code: PhotoAnalysisErrorCode, message: string) {
    super(message)
    this.code = code
    this.name = 'PhotoAnalysisError'
  }
}

export interface FakeAnalyzerOptions {
  /** 영역 좌표가 가리키는 이미지 크기. 주지 않으면 요청한 크기 */
  readonly image?: ImageSize
  /** 응답을 늦추는 시간(ms). 진행·취소 화면 시험용 */
  readonly delayMs?: number
}

/**
 * 기록한 응답을 돌려주는 가짜 분석기. 실제 API를 부르지 않는다.
 * 응답은 실제 분석기와 같은 검사(photoRequestSpec.parse)를 거치므로 형식이 틀린 기록은 오류가 된다.
 * 사진마다 다른 응답을 주려면 record에 함수를 준다.
 */
export function createFakeAnalyzer(
  record: unknown | ((request: AnalyzeRequest) => unknown), options: FakeAnalyzerOptions = {},
): PhotoAnalyzer & { readonly calls: AnalyzeRequest[] } {
  const calls: AnalyzeRequest[] = []
  return {
    calls,
    async analyze(request) {
      calls.push(request)
      if (options.delayMs) await wait(options.delayMs, request.signal)
      if (request.signal?.aborted) throw aborted()
      const image = options.image ?? request.image
      const raw = typeof record === 'function' ? (record as (r: AnalyzeRequest) => unknown)(request) : record
      const parsed = photoRequestSpec.parse(raw, image)
      if (!parsed.ok) throw new PhotoAnalysisError('INVALID_RESPONSE', `응답이 형식에 맞지 않습니다: ${parsed.problems.join('; ')}`)
      return { regions: parsed.value, image, version: photoRequestSpec.version }
    },
  }
}

const aborted = () => new PhotoAnalysisError('ABORTED', '사진 분석을 취소했습니다')

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(aborted()); return }
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(aborted())
    }, { once: true })
  })
}
