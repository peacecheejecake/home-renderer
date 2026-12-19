import { FURNITURE_LIMITS } from '@home-renderer/scene-core'
import { z } from 'zod'
import { MAX_LENGTH } from '../model.ts'

/**
 * 부품 3D 제안의 응답 형식(계획 M4 2.8, FN-2·FN-4). Claude는 대표 사진을 보고 scene-core 부품 형식과 같은 뜻의 부품을 적는다.
 * 각 면은 '비율 × 전체 치수 + mm'다. 크기가 바뀌어도 두께가 같아야 하는 것(다리 굵기, 판 두께)은 mm로, 함께 늘어야 하는 것은 비율로 적는다.
 *
 * scene-core의 partsSchema와 다른 점(구조화 출력 제한 때문):
 * - 구간 [시작 면, 끝 면]을 튜플이 아니라 { from, to } 객체로 받는다(튜플은 구조화 출력으로 바꿀 수 없다).
 * - 반복 묶음 대신 module 목록을 따로 받는다. 모듈 방식 가구면 코드가 x축 반복 묶음 하나로 감싼다.
 * - 선택 필드 대신 null로 비운다.
 * min·max 같은 제약은 보낼 때 빠지지만 받은 뒤 이 스키마로 다시 검사한다. 판 번호는 형식이 바뀔 때 올린다.
 * M4-1 실측 전에 정한 형식이라 실측 결과에 따라 바뀔 수 있다.
 */
export const PARTS_RESPONSE_VERSION = 1

export const PARTS_LIMITS = {
  /** 반복 밖 부품 수. 반복 묶음과 그 안의 부품을 더해도 scene-core 한도(64) 안이다 */
  parts: 40,
  /** 모듈 한 칸의 부품 수 */
  module: FURNITURE_LIMITS.parts - 40 - 1,
  /** 부품 이름 글자 수(사본 한도와 같다). 넘는 이름은 응답 전체를 버리지 않고 자른다 */
  text: 300,
} as const

const edgeSchema = z.strictObject({
  ratio: z.number().min(0).max(1).describe('전체 치수에 곱할 비율. 0은 시작 면(왼쪽·뒷면·바닥), 1은 끝 면(오른쪽·앞면·위)'),
  mm: z.int().min(-MAX_LENGTH).max(MAX_LENGTH).describe('비율 위치에 더할 mm. 끝 면에서 안쪽은 음수'),
})

const spanSchema = z.strictObject({
  from: edgeSchema.describe('작은 쪽 면'),
  to: edgeSchema.describe('큰 쪽 면'),
})

export const partsSolidSchema = z.strictObject({
  type: z.enum(['box', 'cylinder']).describe('직육면체 또는 세운 원기둥(x, y 구간에 내접)'),
  name: z.string().min(1).max(PARTS_LIMITS.text).describe('상판, 다리, 서랍, 방석처럼 사람이 알아볼 이름'),
  x: spanSchema.describe('너비 방향: 앞에서 보아 왼쪽 → 오른쪽'),
  y: spanSchema.describe('깊이 방향: 뒷면 → 앞면'),
  z: spanSchema.describe('높이 방향: 바닥 → 위'),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().describe('이 부품만 색이 눈에 띄게 다르면 #rrggbb. 가구 대표 색과 같으면 null'),
})

const estimate = z.int().min(1).max(MAX_LENGTH).nullable()

export const partsResponseSchema = z.strictObject({
  parts: z.array(partsSolidSchema).max(PARTS_LIMITS.parts).describe('가구 전체의 부품. 모듈 방식이면 모듈마다 반복되지 않는 부품(바닥틀 등)'),
  module: z.array(partsSolidSchema).max(PARTS_LIMITS.module)
    .describe('모듈 방식 가구에서 모듈 한 칸에 반복되는 부품. x는 한 칸의 너비 기준이다. 모듈 방식이 아니면 빈 목록'),
  estimates: z.strictObject({
    width: estimate.describe('주어진 너비가 없을 때만 사진으로 짐작한 너비(mm). 주어졌으면 null'),
    depth: estimate.describe('주어진 깊이가 없을 때만 짐작한 깊이(mm). 주어졌으면 null'),
    height: estimate.describe('주어진 높이가 없을 때만 짐작한 높이(mm). 주어졌으면 null'),
  }),
  confidence: z.number().min(0).max(1).describe('사진에서 부품 구성이 잘 보이고 확실하면 1에 가깝다'),
})

export type PartsResponse = z.infer<typeof partsResponseSchema>
export type PartsSolid = z.infer<typeof partsSolidSchema>
