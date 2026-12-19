// 실행 실패의 종류. 호출한 쪽(서버)이 종류별로 사용자 안내와 '다시 시도' 여부를 정한다.

export type AiErrorKind =
  /** 키가 설정되지 않음. 네트워크를 쓰지 않았다 */
  | 'no-key'
  /** 키가 틀리거나 권한이 없음(401, 403) */
  | 'auth'
  /** 가격표에 없는 모델. 호출하지 않았다 */
  | 'unknown-model'
  /** 명세나 입력이 잘못됨(스키마 변환 실패, 이미지 형식·크기, 400·404·413 등). 다시 해도 같다 */
  | 'invalid-request'
  /** 한도: 요청 한도(429), 지출 상한, 결제 문제 */
  | 'limit'
  /** 과부하(529, overloaded_error) */
  | 'overloaded'
  /** 그 밖의 서버 오류(5xx, 408, 409) */
  | 'server'
  /** 응답을 받기 전 연결이 끊김 */
  | 'network'
  /** 응답이 스키마나 범위 검사에 맞지 않음(1회 다시 요청한 뒤에도) */
  | 'format'
  /** 출력이 최대 출력 한도에서 잘림 */
  | 'output-limit'
  /** Claude가 거절함(stop_reason: refusal) */
  | 'refusal'
  /** 사용자가 취소함 */
  | 'cancelled'
  /** 한 번의 호출이 정한 시간 안에 끝나지 않음 */
  | 'timeout'

export type LimitReason = 'rate' | 'spend' | 'billing'

/** 실패의 자세한 내용. 키, 지시문, 응답 내용은 담지 않는다(기록과 오류 화면으로 나가도 되는 값만). */
export interface AiErrorDetail {
  readonly kind: AiErrorKind
  /** 사람이 읽는 설명(한국어). 응답 원문이나 키를 담지 않는다 */
  readonly message: string
  readonly status?: number
  /** API의 error.type */
  readonly apiType?: string
  /** API의 error.details.error_code */
  readonly errorCode?: string
  readonly limitReason?: LimitReason
  /** 다시 시도하기 전 기다리라는 시간(retry-after) */
  readonly retryAfterMs?: number
  /** stop_details.category */
  readonly refusalCategory?: string | null
  /** 형식 불일치의 내용(경로와 문제) */
  readonly formatProblems?: readonly string[]
}
