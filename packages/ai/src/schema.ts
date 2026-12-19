// zod 스키마 → 구조화 출력(output_config.format)의 JSON 스키마.
// 변환은 공식 SDK의 zodOutputFormat을 쓴다. SDK가 지원하지 않는 제약(min, max 등)을 빼고 설명에 옮긴다.
// 빠진 제약은 응답을 받은 뒤 원래 zod 스키마로 다시 검사하므로 지켜진다.

import type { z } from 'zod'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'

export type JsonSchema = { readonly [key: string]: unknown }

export interface OutputFormat {
  readonly type: 'json_schema'
  readonly schema: JsonSchema
}

export class SchemaConversionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SchemaConversionError'
  }
}

/** 구조화 출력 형식. 변환할 수 없는 스키마(z.tuple 등)면 SchemaConversionError. */
export function toOutputFormat(schema: z.ZodType): OutputFormat {
  try {
    const format = zodOutputFormat(schema)
    return { type: 'json_schema', schema: format.schema as JsonSchema }
  } catch (e) {
    throw new SchemaConversionError(`응답 스키마를 구조화 출력으로 바꿀 수 없다: ${(e as Error).message}`)
  }
}

// 공식 문서 "Structured outputs schema rules"의 명시 한도(2026-12-19 확인).
const MAX_OPTIONAL = 24
const MAX_UNION = 16

/**
 * API가 거절하거나 쓸모없는 응답을 낳는 스키마 문제를 찾는다. 빈 배열이면 문제 없음.
 * - 키를 나열하지 않은 객체(z.record): Claude는 {}만 낼 수 있다
 * - oneOf, not, 재귀 아닌 외부 $ref
 * - 선택 필드 24개, 합집합 필드 16개 초과
 * 각 기능 모듈의 명세 시험에서 부르도록 내보낸다.
 */
export function structuredOutputProblems(schema: JsonSchema): string[] {
  const problems: string[] = []
  let optional = 0
  let unions = 0
  const visit = (node: unknown, path: string): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach((n, i) => visit(n, `${path}[${i}]`)); return }
    const n = node as Record<string, unknown>
    if ('oneOf' in n) problems.push(`${path}: oneOf는 쓸 수 없다(anyOf를 쓴다)`)
    if ('not' in n) problems.push(`${path}: not은 쓸 수 없다`)
    if (typeof n.$ref === 'string' && !n.$ref.startsWith('#')) problems.push(`${path}: 외부 $ref는 쓸 수 없다`)
    if ('anyOf' in n || Array.isArray(n.type)) unions += 1
    const isObject = n.type === 'object' || (Array.isArray(n.type) && n.type.includes('object'))
    if (isObject) {
      const props = (n.properties ?? {}) as Record<string, unknown>
      if (Object.keys(props).length === 0) problems.push(`${path}: 키를 나열하지 않은 객체라 Claude가 {}만 낼 수 있다`)
      if (n.additionalProperties !== false) problems.push(`${path}: additionalProperties는 false여야 한다`)
      const required = new Set(Array.isArray(n.required) ? n.required as string[] : [])
      for (const key of Object.keys(props)) if (!required.has(key)) optional += 1
    }
    if (typeof n.minItems === 'number' && n.minItems > 1) problems.push(`${path}: minItems는 0이나 1만 된다`)
    for (const [key, value] of Object.entries(n)) {
      if (key === 'enum' || key === 'const' || key === 'required' || key === 'default' || key === 'description') continue
      // 이름→스키마 맵은 맵 자체가 스키마가 아니다(속성 이름이 'not'이어도 문제가 아니다).
      if ((key === 'properties' || key === '$defs' || key === 'definitions') && value && typeof value === 'object') {
        for (const [name, sub] of Object.entries(value as Record<string, unknown>)) visit(sub, `${path}.${key}.${name}`)
        continue
      }
      visit(value, `${path}.${key}`)
    }
  }
  visit(schema, '$')
  if (optional > MAX_OPTIONAL) problems.push(`선택 필드가 ${optional}개다(한도 ${MAX_OPTIONAL})`)
  if (unions > MAX_UNION) problems.push(`합집합 필드가 ${unions}개다(한도 ${MAX_UNION})`)
  return problems
}
