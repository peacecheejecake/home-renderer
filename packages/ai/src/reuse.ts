// 결과 재사용 열쇠(계획 1장 "요구사항에서 고칠 점" 3).
// 같은 입력 = 기능, 모델, 지시문 판, 응답 스키마 판, 입력 이미지 해시(순서대로), 옵션이 모두 같음.

import { createHash } from 'node:crypto'

export type ReuseOptionValue = string | number | boolean | null | readonly ReuseOptionValue[] | { readonly [key: string]: ReuseOptionValue }

export interface ReuseKeyInput {
  readonly feature: string
  readonly model: string
  readonly promptVersion: number
  readonly schemaVersion: number
  /** 보낸 순서대로. 순서가 다르면 다른 입력이다(지시문이 '이미지 1'처럼 순서를 가리킬 수 있다). */
  readonly imageHashes: readonly string[]
  readonly options?: { readonly [key: string]: ReuseOptionValue }
}

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

// 키 순서와 무관하게 같은 문자열이 나오도록 정렬해 직렬화한다.
function canonical(value: ReuseOptionValue | undefined): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('옵션 값에 유한하지 않은 수가 있다')
    // -0과 0을 같게 본다.
    return JSON.stringify(value === 0 ? 0 : value)
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v)).join(',')}]`
  const entries = Object.entries(value as { readonly [key: string]: ReuseOptionValue })
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
}

const HASH = /^[0-9a-f]{64}$/

/** 재사용 열쇠(sha256 hex). 이미지 해시는 sha256Hex로 만든 소문자 64자여야 한다. */
export function reuseKey(input: ReuseKeyInput): string {
  if (!Number.isInteger(input.promptVersion) || !Number.isInteger(input.schemaVersion)) {
    throw new Error('판 번호는 정수다')
  }
  for (const h of input.imageHashes) if (!HASH.test(h)) throw new Error('이미지 해시 형식이 아니다')
  const body = canonical({
    v: 1,
    feature: input.feature,
    model: input.model,
    promptVersion: input.promptVersion,
    schemaVersion: input.schemaVersion,
    images: [...input.imageHashes],
    options: input.options ?? {},
  })
  return sha256Hex(body)
}
