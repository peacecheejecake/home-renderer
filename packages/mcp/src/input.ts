import { entitySchemas, kinds, roomTypes, type Kind } from '@home-renderer/scene-core'
import { z } from 'zod'
import { OVERWRITABLE, clearable, furnitureFields, unitInput } from './library.ts'

/** 도구 하나가 받는 크기의 한도. scene-core는 이름의 길이를 제한하지 않으므로 여기서 막는다. */
export const INPUT_LIMITS = { name: 60, label: 80, id: 200, ref: 40, edits: 50, permissions: 300, ids: 30 } as const

/** 사람이 사는 집에서 나올 수 있는 길이의 넉넉한 상한(mm). m나 cm로 잘못 적은 값과 엉뚱한 값을 일찍 잡는다. */
const MAX_LENGTH = 100_000
/** scene-core 좌표의 상한 */
export const MAX_COORDINATE = 10_000_000

export const SIDES = ['left', 'right', 'up', 'down'] as const
export type Side = (typeof SIDES)[number]

const length = (min: number, max = MAX_LENGTH) => z.int().min(min).max(max)
const signed = z.int().min(-MAX_LENGTH).max(MAX_LENGTH)
const coordinate = z.int().min(-MAX_COORDINATE).max(MAX_COORDINATE)
const point = z.strictObject({ x: coordinate, y: coordinate })
// 줄 바꿈과 제어 문자는 이름에 필요 없고, 결과를 읽는 쪽에서 안내 문구처럼 보이게 하는 데 쓰일 수 있다.
const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, '줄 바꿈이나 제어 문자는 쓸 수 없습니다')
const name = text(INPUT_LIMITS.name)
const id = z.string().min(1).max(INPUT_LIMITS.id)
const side = z.enum(SIDES)
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, '색은 #RRGGBB로 적습니다').describe('#RRGGBB')
const colorOrNone = color.nullable().describe('#RRGGBB. null이면 지운다')

const roomRef = id.describe('방의 id, 이 요청에서 붙인 ref, 또는 집에 하나뿐인 방 이름')
const ref = z.string().regex(/^[\p{L}\p{N}_-]+$/u, '글자, 숫자, _, -만 쓸 수 있습니다').max(INPUT_LIMITS.ref).optional()
  .describe('뒤의 편집에서 이 요소를 가리킬 별명. 이 요청 안에서만 통한다')
const level = id.optional().describe('층 id. 층이 하나면 적지 않는다')
const thickness = length(10, 2000)

const wallFilter = z.strictObject({
  id: id.optional(),
  between: z.tuple([roomRef, roomRef]).optional().describe('두 방 사이의 벽. 집 바깥은 "outside"'),
  room: roomRef.optional(),
  side: side.optional().describe('room에서 본 방향'),
}).refine((w) => w.id !== undefined || w.between !== undefined || (w.room !== undefined && w.side !== undefined), '{id}, {between:[방, 방]}, {room, side} 가운데 하나로 적습니다')
const wallRef = z.union([id, wallFilter])
  .describe('벽 id, 또는 {between:[방, 방]}(집 바깥은 "outside"), 또는 {room, side}. 하나로 정해지지 않으면 {room, side, id}처럼 좁힌다')

const place = z.union([z.literal('center'), z.strictObject({ from: side, distance: length(0) })])
  .describe('"center" 또는 {from, distance}: 벽의 from 쪽 끝(안쪽 면)에서 이 요소의 가까운 모서리까지의 거리. 안 적으면 가운데에 가장 가까운 빈자리')
const sizes = { width: length(50), depth: length(5), height: length(10) }
const size = z.strictObject(sizes).partial().describe('width는 앞에서 본 폭, depth는 앞뒤 깊이, height는 높이. 안 적은 값은 흔한 크기')
const opensTo = roomRef.describe('문이 열려 들어가는 쪽의 방. 여닫이문만. 집 바깥이면 "outside"')
const hinge = side.describe('경첩이 있는 쪽. 여닫이문만')

export const openingKinds = ['door', 'sliding-door', 'window', 'passage'] as const
export const fixtureKinds = [
  'kitchen-counter', 'tall-cabinet', 'toilet', 'washbasin', 'bathtub', 'shower-partition', 'built-in-storage', 'other',
] as const
const openingShape = { width: length(100), height: length(100), sill_height: length(0, 10_000).describe('바닥에서 아랫면까지') }
const against = { against: side.optional().describe('뒷면을 붙일 방의 벽'), wall: wallRef.optional(), at: place.optional(), gap: length(0).optional().describe('벽에서 띄울 거리') }

export const BODY_SIDES = ['left', 'right', 'front', 'back'] as const
const alignment = z.enum(['start', 'center', 'end'])
const turn = z.number().min(0).lt(360)
const elevation = length(0, 20_000)
const placementRef = id.describe('가구·빈 공간(배치)의 id나 이 요청에서 붙인 ref')
const choose = z.record(z.string().min(1).max(100), z.union([z.number(), z.string().min(1).max(100)]))
  .describe('{옵션 이름: 값}. 선택 옵션은 값의 이름, 치수 옵션은 mm, 모듈은 개수. 적지 않은 옵션은 기본값')
/**
 * 가구를 놓을 자리. 정렬의 정의는 scene-core의 placeAgainstWall, placeBeside와 같다(계획 README의 M2-14 행).
 * 한 가지 방법만 쓴다: 벽에 붙이기(against 또는 wall), 다른 가구 옆(beside), 다른 가구 위(on), 좌표(center).
 */
/** 설명은 place_furniture에만 싣는다. 같은 설명을 편집마다 실으면 도구 목록이 커진다. */
const spotFields = (described: boolean) => {
  const d = <T extends z.ZodType>(schema: T, text: string): T => (described ? schema.describe(text) as T : schema)
  return {
    room: d(roomRef.optional(), '놓을 방. against와 함께 쓰거나, 혼자 쓰면 방 가운데'),
    against: d(side.optional(), '뒷면을 붙일 방(room)의 벽 쪽'),
    wall: d(wallRef.optional(), '뒷면을 붙일 벽. 벽의 양쪽에 방이 있으면 room도 적는다'),
    align: d(alignment.optional(), '벽면 어디에 맞출지. center(기본)는 가운데, start는 벽면에서 벽의 start(get_home_details의 start 좌표)에 가까운 끝, end는 반대쪽 끝. 값은 이 셋 가운데 하나이고, 한쪽 끝에서 띄우려면 align 대신 from과 inset을 따로 적는다'),
    from: d(side.optional(), 'align 대신: 벽면의 이쪽 끝에 맞춘다'),
    inset: d(length(0).optional(), 'start, end, from으로 맞출 때 그 끝에서 띄울 거리'),
    gap: d(length(0).optional(), '벽면에서 뒷면까지 띄울 거리'),
    beside: d(z.strictObject({
      target: d(placementRef, '기준 가구·빈 공간·설비'),
      side: d(z.enum(BODY_SIDES), '기준의 앞면을 보고 섰을 때의 left, right, 그리고 front, back'),
      gap: d(length(0).optional(), '기준과 띄울 거리'),
      align: d(alignment.optional(), '왼쪽·오른쪽 면 옆이면 start(기본)는 뒷면 맞춤, end는 앞면 맞춤. 앞·뒷면 옆이면 start는 왼쪽 끝, end는 오른쪽 끝'),
    }).optional(), '다른 가구나 설비 옆에 같은 방향으로'),
    on: d(placementRef.optional(), '이 가구나 설비 위에 올린다. center를 안 적으면 그 가운데'),
    center: d(point.optional(), '바닥면 중심의 좌표'),
    rotation: d(turn.optional(), 'center나 on일 때. 0이면 앞면이 아래쪽(down), 시계 방향'),
    elevation: d(elevation.optional(), '바닥에서 띄운 높이. 벽걸이 가구는 안 적으면 가운데가 1400mm'),
  }
}
const spot = spotFields(true)
const bareSpot = spotFields(false)
type Spot = { [K in keyof typeof spot]?: z.infer<(typeof spot)[K]> }
/** 자리를 정하는 방법을 몇 가지 적었는지 */
export const spotModes = (e: Spot) => [e.against !== undefined || e.wall !== undefined, e.beside !== undefined, e.on !== undefined || e.center !== undefined].filter(Boolean).length
const spotRule = (e: Spot) => spotModes(e) <= 1 && (e.against === undefined || e.room !== undefined)
  && (e.align === undefined || e.from === undefined)
  && (e.against !== undefined || e.wall !== undefined || (e.align === undefined && e.from === undefined && e.inset === undefined && e.gap === undefined))
  && (e.rotation === undefined || e.center !== undefined || e.on !== undefined)
const SPOT_RULE = '자리는 한 가지로 정합니다: {room, against} 또는 wall로 벽에 붙이기(align이나 from, inset, gap), beside, on(과 center), center. against는 room과 함께, rotation은 center나 on과 함께 씁니다. align과 from은 함께 쓰지 않습니다'
const voidSize = z.strictObject({ width: length(10), depth: length(10), height: length(10) })

/** 편집 하나의 형식. 사람이 말하는 수준의 편집이 앞에, 좌표로 하는 편집이 뒤에 있다. */
const editSchemas = [
  z.strictObject({
    action: z.literal('add_room'), ref, name: name.optional(), type: z.enum(roomTypes).optional(),
    width: length(300).optional().describe('좌우 크기(mm)'), depth: length(300).optional().describe('상하 크기(mm)'),
    size_basis: z.enum(['inner', 'center']).optional().describe('inner(기본)는 벽 안쪽 면 사이의 안목치수, center는 벽 중심선 사이'),
    attach: z.strictObject({
      room: roomRef, side: side.describe('그 방의 어느 쪽에 붙일지'),
      align: z.enum(['start', 'center', 'end']).optional().describe('start(기본)는 위쪽·왼쪽 끝, end는 아래쪽·오른쪽 끝을 맞춘다'),
      offset: signed.optional().describe('맞춘 자리에서 오른쪽·아래쪽(+)으로 더 옮길 거리'),
      wall: id.optional().describe('그쪽에 벽이 여럿일 때 고른 벽 id'),
    }).optional().describe('이미 있는 방에 벽을 함께 쓰며 붙인다. 붙는 변의 크기를 안 적으면 그 변에 맞춘다'),
    at: point.optional().describe('붙이지 않을 때 방 안쪽의 왼쪽 위 모서리. 빈 집이면 적지 않아도 된다'),
    wall_thickness: thickness.optional(), level,
  }).describe('사각형 방과 벽을 만든다'),
  z.strictObject({
    action: z.literal('resize_room'), room: roomRef, side: side.describe('움직일 벽이 있는 쪽'),
    to: length(300).optional().describe('바뀐 뒤의 안목치수(side가 left/right면 폭, up/down이면 깊이)'),
    by: signed.optional().describe('늘일 거리. 줄이면 음수'),
    wall: id.optional().describe('그쪽에 벽이 여럿일 때 고른 벽 id'),
  }).refine((e) => (e.to === undefined) !== (e.by === undefined), 'to와 by 가운데 하나만 적습니다').describe('방의 한쪽 벽을 밀어 넓히거나 좁힌다'),
  z.strictObject({
    action: z.literal('split_room'), room: roomRef, with: z.enum(['wall', 'divider']).describe('divider는 벽 없이 나누는 선'),
    from: side, size: length(100).describe('from 쪽에 생길 부분의 안목치수'),
    name: name.optional().describe('from 쪽 부분에 붙일 이름. 나머지는 원래 방으로 남는다'), type: z.enum(roomTypes).optional(),
    wall_thickness: thickness.optional(), ref,
  }).describe('방을 둘로 나눈다'),
  z.strictObject({
    action: z.literal('join_rooms'), rooms: z.tuple([roomRef, roomRef]),
    keep: roomRef.optional().describe('적으면 이 방 하나로 합치고 다른 방의 이름은 없앤다. 안 적으면 벽만 트고 두 방의 구분은 남긴다'),
  }).describe('두 방 사이의 벽을 튼다. 그 벽의 문·창도 없어진다'),
  z.strictObject({
    action: z.literal('update_room'), room: roomRef, name: name.optional(), type: z.enum(roomTypes).optional(),
    floor_color: colorOrNone.optional(), wall_color: colorOrNone.optional(), ceiling_color: colorOrNone.optional(),
  }),
  z.strictObject({
    action: z.literal('move_wall'), wall: wallRef, toward: side, distance: length(1),
  }).describe('벽이나 경계선을 민다. 만나는 벽은 늘거나 준다'),
  z.strictObject({
    action: z.literal('update_wall'), wall: wallRef, thickness: thickness.optional(),
    height: length(10, 20_000).nullable().optional().describe('null이면 천장까지'),
  }),
  z.strictObject({
    action: z.literal('add_opening'), ref, kind: z.enum(openingKinds), wall: wallRef, at: place.optional(),
    width: openingShape.width.optional(), height: openingShape.height.optional(), sill_height: openingShape.sill_height.optional(),
    opens_to: opensTo.optional(), hinge: hinge.optional(),
  }).describe('벽에 문·창·개구부(passage)를 낸다'),
  z.strictObject({
    action: z.literal('move_opening'), opening: id, toward: side.optional(), distance: length(1).optional(),
    wall: wallRef.optional(), at: place.optional(),
  }).refine((e) => (e.toward !== undefined && e.distance !== undefined) !== (e.wall !== undefined || e.at !== undefined) && (e.toward === undefined) === (e.distance === undefined),
    'toward와 distance로 옮기거나, at(다른 벽이면 wall도)으로 자리를 정합니다').describe('toward+distance만큼 옮기거나, at으로 자리를 정한다'),
  z.strictObject({
    action: z.literal('update_opening'), opening: id, kind: z.enum(openingKinds).optional(),
    width: openingShape.width.optional(), height: openingShape.height.optional(), sill_height: openingShape.sill_height.optional(),
    opens_to: opensTo.optional(), hinge: hinge.optional(),
  }),
  z.strictObject({
    action: z.literal('add_fixture'), ref, kind: z.enum(fixtureKinds), name: name.optional(), room: roomRef.optional(), ...against,
    size: size.optional(), center: point.optional().describe('벽에 붙이지 않을 때 바닥면 중심의 좌표'),
    rotation: z.number().min(0).lt(360).optional().describe('center일 때만. 0이면 앞면이 아래쪽, 시계 방향'), elevation: length(0, 20_000).optional().describe('바닥에서 띄운 높이'),
  }).refine((e) => (e.center !== undefined) !== (e.against !== undefined || e.wall !== undefined), '{room, against}로 벽에 붙이거나 center로 자리를 정합니다')
    .refine((e) => e.against === undefined || e.room !== undefined, 'against를 쓰려면 room도 적습니다')
    .describe('고정 설비를 {room, against}로 벽에 붙여 놓는다. 앞면은 방 안쪽을 본다'),
  z.strictObject({
    action: z.literal('move_fixture'), fixture: id, toward: side.optional(), distance: length(1).optional(), room: roomRef.optional(), ...against,
    center: point.optional(), rotation: z.number().min(0).lt(360).optional(),
  }).refine((e) => (e.toward === undefined) === (e.distance === undefined)
    && [e.toward !== undefined, e.against !== undefined || e.wall !== undefined, e.center !== undefined || e.rotation !== undefined].filter(Boolean).length === 1,
  'toward와 distance로 옮기거나, against(필요하면 room, at)로 벽에 붙이거나, center나 rotation으로 옮기는 것 가운데 한 가지만 적습니다. 지금 벽을 따라 자리만 바꾸려면 at과 함께 그 벽의 against를 다시 적습니다')
    .describe('toward+distance만큼 옮기거나, {against, at}으로 벽에 붙이거나, 좌표로 옮긴다'),
  z.strictObject({
    action: z.literal('update_fixture'), fixture: id, name: name.optional(), kind: z.enum(fixtureKinds).optional(), size: size.optional(),
    elevation: length(0, 20_000).optional(),
  }).describe('깊이를 바꾸면 뒷면의 자리를 지킨다'),
  z.strictObject({
    action: z.literal('remove'), target: id.describe('방·벽·문·창·경계선·설비·가구·빈 공간의 id, ref, 또는 방 이름'),
    with_walls: z.boolean().optional().describe('방일 때: 이 방만 쓰는 벽과 그 문·창, 설비까지 없앤다. 안 적으면 방 이름만 없어지고 벽은 남는다'),
  }).describe('벽을 지우면 그 벽의 문·창도 지워진다'),
  z.strictObject({ action: z.literal('set_ceiling_height'), height: length(1000, 20_000), level }),
  z.strictObject({
    action: z.literal('draw_line'), kind: z.enum(['wall', 'divider']), start: point, end: point,
    thickness: thickness.optional(), height: length(10, 20_000).optional(), ref, level,
  }).describe('좌표로 벽이나 경계선을 그린다. 좌표는 벽 중심선의 양 끝'),
  z.strictObject({ action: z.literal('move_corner'), from: point, to: point, level }).describe('from에서 만나는 벽의 끝을 모두 to로 옮긴다. 벽이 기울 수 있다'),
  z.strictObject({ action: z.literal('split_wall'), wall: id, from: side, distance: length(1).describe('벽 중심선의 from 쪽 끝에서 나눌 곳까지') }).describe('벽 하나를 둘로 나눈다'),
  z.strictObject({ action: z.literal('find_rooms'), level }).describe('닫혔는데 방이 없는 공간마다 방을 만든다'),
  z.strictObject({
    action: z.literal('place_furniture'), ref, furniture: id.optional().describe('라이브러리 가구의 id(search_furniture)'), choose: choose.optional(),
    variant: z.string().min(1).max(100).optional().describe('저장한 변형의 이름. choose 대신'),
    void: voidSize.optional().describe('furniture 대신: 이 크기(mm)의 빈 공간을 만든다'), name: name.optional().describe('이 배치에만 붙일 이름'), ...spot,
  }).refine((e) => (e.furniture === undefined) !== (e.void === undefined), 'furniture와 void 가운데 하나를 적습니다')
    .refine((e) => spotRule(e) && (e.room !== undefined || spotModes(e) === 1), SPOT_RULE).refine((e) => e.choose === undefined || e.variant === undefined, 'choose와 variant 가운데 하나만 적습니다')
    .refine((e) => e.furniture !== undefined || (e.choose === undefined && e.variant === undefined), 'choose와 variant는 furniture와 함께 씁니다')
    .describe('라이브러리의 가구나 빈 공간을 놓는다. 좌표 없이 {room, against}, wall, beside, on으로 놓을 수 있다'),
  z.strictObject({
    action: z.literal('move_furniture'), placement: placementRef, toward: side.optional(), distance: length(1).optional(),
    turn: z.union([z.literal(90), z.literal(180), z.literal(270)]).optional().describe('제자리에서 시계 방향으로 돌릴 각도'), ...bareSpot,
  }).refine((e) => (e.toward === undefined) === (e.distance === undefined), 'toward와 distance는 함께 적습니다')
    .refine((e) => {
      const ways = [e.toward !== undefined, e.turn !== undefined, spotModes(e) > 0 || e.room !== undefined].filter(Boolean).length
      return spotRule(e) && (ways === 1 || (ways === 0 && e.elevation !== undefined))
    }, `toward+distance, turn, 자리(place_furniture와 같은 방법) 가운데 한 가지만 적습니다. 높이만 바꾸려면 elevation만 적습니다. ${SPOT_RULE}`)
    .describe('가구나 빈 공간을 옮기거나 돌린다. 위에 얹힌 가구도 함께 움직인다'),
  z.strictObject({
    action: z.literal('replace_furniture'), placement: placementRef, furniture: id.optional().describe('바꿔 넣을 라이브러리 가구. 같은 가구의 다른 변형이면 그 가구의 id'),
    choose: choose.optional(), variant: z.string().min(1).max(100).optional(), void: voidSize.optional().describe('가구 대신 이 크기의 빈 공간으로'), name: name.optional(),
  }).refine((e) => (e.furniture === undefined) !== (e.void === undefined), 'furniture와 void 가운데 하나만 적습니다')
    .refine((e) => e.furniture !== undefined || (e.choose === undefined && e.variant === undefined), 'choose와 variant는 furniture와 함께 씁니다')
    .describe('놓인 가구나 빈 공간을 다른 가구, 다른 변형, 빈 공간으로 바꾼다. 자리, 회전, 높이는 그대로이고 벽에 붙은 면은 붙은 채로 둔다'),
  z.strictObject({
    action: z.literal('update_placement'), placement: placementRef, name: name.optional(), size: voidSize.optional().describe('빈 공간일 때만'),
  }).refine((e) => e.name !== undefined || e.size !== undefined, 'name이나 size를 적습니다').describe('배치의 이름이나 빈 공간의 크기를 바꾼다'),
] as const

export const editSchema = z.discriminatedUnion('action', editSchemas)
export type ToolEdit = z.infer<typeof editSchema>
export type EditOf<A extends ToolEdit['action']> = Extract<ToolEdit, { action: A }>
export type WallRef = z.infer<typeof wallRef>
export type Place = z.infer<typeof place>

/** 편집마다 쓸 수 있는 항목. 모르는 항목을 적었을 때 알려준다. */
export const editFields: Record<string, string[]> = Object.fromEntries(
  editSchemas.map((s) => [s.shape.action.value, Object.keys(s.shape).filter((k) => k !== 'action')]))

const permissionKind = z.enum(kinds as [Kind, ...Kind[]])
const homeId = id.describe('list_homes가 알려준 집 id')
/** 메모 본문의 글자 수 한도(memo의 MEMO_LIMITS.text) */
export const MEMO_TEXT_MAX = 4000
const memoText = z.string().trim().min(1).max(MEMO_TEXT_MAX).describe('메모의 글. 줄 바꿈을 쓸 수 있다')
const memoId = id.describe('list_memos가 알려준 메모 id')
const MEMO_KINDS = ['home', 'room', 'wall', 'placement', 'point'] as const
const memoTarget = z.strictObject({
  kind: z.enum(MEMO_KINDS).describe('home 집 전체, room 방, wall 벽, placement 가구나 빈 공간, point 평면의 한 점'),
  room: roomRef.optional().describe('kind가 room일 때'),
  wall: id.optional().describe('kind가 wall일 때 벽 id(get_home_details)'),
  placement: id.optional().describe('kind가 placement일 때 가구나 빈 공간의 id(get_home의 furniture)'),
  x: coordinate.optional(), y: coordinate.optional(), level,
}).superRefine((t, context) => {
  const needed = { home: [], room: ['room'], wall: ['wall'], placement: ['placement'], point: ['x', 'y'] }[t.kind] as string[]
  const allowed = new Set([...needed, ...(t.kind === 'point' ? ['level'] : [])])
  for (const key of needed) if ((t as Record<string, unknown>)[key] === undefined) context.addIssue({ code: 'custom', path: [key], message: `kind가 ${t.kind}이면 꼭 적습니다` })
  for (const key of ['room', 'wall', 'placement', 'x', 'y', 'level']) {
    if (!allowed.has(key) && (t as Record<string, unknown>)[key] !== undefined) context.addIssue({ code: 'custom', path: [key], message: `kind가 ${t.kind}이면 적지 않습니다` })
  }
})
export type MemoTargetInput = z.infer<typeof memoTarget>
const REQUEST_ID_EXAMPLE = '3f9c2a7e-8b41-4d0e-9a6f-1c5e7b2d8a40'
/**
 * 그대로 베껴 쓰기 쉬운 값. 앞의 안내에 있던 예와, 문서와 모델이 UUID 자리에 흔히 적는 예다.
 * 여러 창의 에이전트가 같은 값을 쓰면 서로의 요청으로 여겨진다.
 */
const COPIED_IDS = new Set([REQUEST_ID_EXAMPLE, 'bedroom-7k2m9qxd', '123e4567-e89b-12d3-a456-426614174000', '550e8400-e29b-41d4-a716-446655440000', 'a1b2c3d4-e5f6-7890-abcd-ef1234567890']
  .map((text) => text.replaceAll('-', '')))
/** 안내한 모양(UUID)과, 하이픈을 뺀 같은 값. 아래의 낱말 검사에 맡기면 무작위 UUID도 아주 드물게 거절된다. */
const UUID_SHAPE = /^[0-9a-f]{8}(-?)[0-9a-f]{4}\1[0-9a-f]{4}\1[0-9a-f]{4}\1[0-9a-f]{12}$/i
/**
 * 무작위라면 서로 다른 글자가 넉넉히 나오고, 0123456789abcdef의 차례대로 8자가 이어질 일은 거의 없다(약 2천만 개에 하나꼴).
 * 00000000-0000-…, 11111111-2222-…, 12345678-1234-5678-… 같은 지어낸 값을 거른다.
 */
const RUNS = Array.from({ length: 9 }, (_, i) => '0123456789abcdef'.slice(i, i + 8))
const isVaried = (text: string) => {
  const hex = text.toLowerCase().replaceAll('-', '')
  return new Set(hex).size >= 8 && !RUNS.some((run) => hex.includes(run))
}
/**
 * 숫자만으로 된 번호. 타임스탬프는 나노초도 19자리라 그보다 길면 번호가 아니다.
 * 16진 무작위 값(예: 24자)도 가끔 숫자만으로 나오므로, 20자리 이상에 숫자가 고루 섞였으면 무작위 값으로 본다.
 */
const isNumber = (text: string) => /^\d*$/.test(text) && (text.length < 20 || new Set(text).size < 5)
/** "1", "req-1", "edit_home-12"처럼 낱말과 번호로만 된 id. 이름이 같은 다른 에이전트(창 두 개)도 같은 것을 고르기 쉽다. */
const isCounter = (text: string) => isNumber(text) || text.split(/[^\p{L}\p{N}]+/u).every((word) => /^\p{L}*\d{0,4}$/u.test(word))
const isRequestId = (text: string) => !COPIED_IDS.has(text.toLowerCase().replaceAll('-', ''))
  && (UUID_SHAPE.test(text) ? isVaried(text) : text.length >= 8 && !isCounter(text))
const requestId = z.string().max(100)
  .refine(isRequestId,
    `요청마다 무작위 값을 새로 만들어 8자 이상으로 씁니다. UUID(예: ${REQUEST_ID_EXAMPLE})를 새로 만들어 쓰면 됩니다. 이 예나 다른 문서의 예를 그대로 쓰거나 "req-1"처럼 번호만 붙이지 않습니다`)
  .describe(`요청마다 새로 만드는 무작위 UUID. "${REQUEST_ID_EXAMPLE}" 같은 모양이며 이 예를 그대로 쓰지 않는다. "req-1" 같은 번호는 받지 않는다. 연결 오류 등으로 답을 받지 못했으면 같은 값으로 똑같은 요청을 다시 보내도 안전하다. 이미 적용됐으면 다시 적용하지 않고 그때의 결과를 돌려준다`)
/** 허용 목록의 field에 쓸 수 있는 이름. 편집의 입력(sill_height)과 달리 저장된 이름(sillHeight)이다. */
const fieldsOf = (kind: Kind) => Object.keys(entitySchemas[kind].shape).filter((f) => f !== 'id' && f !== 'provenance')
const overwriteItem = z.strictObject({ kind: permissionKind, id, field: z.string().min(1).max(60).describe('결과의 needs에 나온 이름 그대로. 예: sillHeight, floorColor') })
  .superRefine(({ kind, field }, context) => {
    const fields = fieldsOf(kind)
    if (fields.includes(field)) return
    const meant = field.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
    context.addIssue({
      code: 'custom', path: ['field'],
      message: fields.includes(meant) ? `${meant}로 적습니다` : `${kind}에 없는 필드입니다. 다음 가운데 하나로 적습니다: ${fields.join(', ')}`,
    })
  })
const permissions = {
  allow_overwrite: z.array(overwriteItem).max(INPUT_LIMITS.permissions).optional()
    .describe('사용자가 정한 값 가운데, 사용자가 이번에 직접 바꾸라고 시킨 항목만 적는다'),
  allow_remove: z.array(z.strictObject({ kind: permissionKind, id })).max(INPUT_LIMITS.permissions).optional()
    .describe('사용자가 만든 요소 가운데, 사용자가 이번에 직접 지우라고 시킨 것만 적는다'),
}
const edits = z.array(editSchema).min(1).max(INPUT_LIMITS.edits)
const range = z.strictObject({ min: length(0).optional(), max: length(1).optional() }).describe('mm 범위')

export const detailKinds = ['rooms', 'walls', 'openings', 'dividers', 'fixtures', 'placements', 'issues'] as const

export const inputSchemas = {
  list_homes: z.strictObject({}),
  get_home: z.strictObject({ home_id: homeId }),
  get_home_details: z.strictObject({
    home_id: homeId,
    kind: z.enum(detailKinds).optional().describe('이 종류를 모두 본다'),
    room: roomRef.optional().describe('이 방과 그 벽·문·창·설비만 본다'),
    ids: z.array(id).min(1).max(INPUT_LIMITS.ids).optional().describe('이 요소들만 본다'),
    offset: z.int().min(0).max(100_000).optional().describe('앞의 결과가 알려준 next_offset'),
  }).refine((i) => i.kind !== undefined || i.room !== undefined || i.ids !== undefined, 'kind, room, ids 가운데 하나는 적습니다'),
  create_home: z.strictObject({
    request_id: requestId, name: name.describe('집 이름'), ceiling_height: length(1000, 20_000).optional().describe('천장고(mm). 안 적으면 2300'),
  }),
  rename_home: z.strictObject({ request_id: requestId, home_id: homeId, name }),
  edit_home: z.strictObject({
    request_id: requestId, home_id: homeId,
    label: text(INPUT_LIMITS.label).describe('앱의 실행 취소 목록에 보일 짧은 설명. 예: 거실 옆에 침실 추가'),
    edits, ...permissions,
  }),
  preview_edits: z.strictObject({ home_id: homeId, edits, ...permissions }),
  undo_edit: z.strictObject({ request_id: requestId, home_id: homeId, batch_id: id.describe('edit_home이 돌려준 batch_id, 또는 get_home의 last_batch') }),
  search_furniture: z.strictObject({
    text: z.string().trim().min(1).max(100).optional().describe('이름에 든 글자'),
    category: furnitureFields.category.optional(),
    width: range.optional(), depth: range.optional(), height: range.optional(),
    color: z.string().trim().min(1).max(40).optional().describe('#RRGGBB면 비슷한 색, 아니면 색 옵션의 값 이름(예: 화이트)'),
    fits: z.strictObject({ home_id: homeId, placement: id.describe('빈 공간의 id') }).optional().describe('이 빈 공간에 들어가는 가구와 조합(90도 돌린 것 포함)을 찾는다'),
    offset: z.int().min(0).max(100_000).optional().describe('앞의 결과가 알려준 next_offset'),
  }),
  get_furniture: z.strictObject({ furniture_id: id.describe('search_furniture가 알려준 가구 id') }),
  register_furniture: z.strictObject({
    request_id: requestId, name: text(100).describe('상품 이름'), unit: unitInput,
    ...Object.fromEntries(Object.entries(furnitureFields).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof furnitureFields]: z.ZodOptional<(typeof furnitureFields)[K]> },
    place: z.strictObject({
      home_id: homeId, label: text(INPUT_LIMITS.label).optional().describe('앱의 실행 취소 목록에 보일 짧은 설명'),
      choose: choose.optional(), variant: z.string().min(1).max(100).optional(), name: name.optional(), ...bareSpot,
    }).refine((e) => spotRule(e) && (e.room !== undefined || spotModes(e) === 1), SPOT_RULE).optional()
      .describe('등록하면서 바로 놓는다. 길이는 mm이고 놓는 방법은 edit_home의 place_furniture와 같다. 배치가 실패해도 등록은 남는다'),
  }),
  update_furniture: z.strictObject({
    request_id: requestId, furniture_id: id, unit: unitInput.optional().describe('길이가 든 항목을 적으면 꼭 적는다'), name: text(100).optional(),
    ...Object.fromEntries(Object.entries(furnitureFields).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof furnitureFields]: z.ZodOptional<(typeof furnitureFields)[K]> },
    clear: z.array(z.enum(clearable)).max(clearable.length).optional().describe('비울 필드'),
    allow_overwrite: z.array(z.enum(OVERWRITABLE)).max(OVERWRITABLE.length).optional()
      .describe('사용자가 정한 값 가운데, 사용자가 이번에 직접 바꾸라고 시킨 필드만 적는다(결과의 needs 그대로)'),
  }),
  add_furniture_photo: z.strictObject({
    request_id: requestId, furniture_id: id,
    path: z.string().min(1).max(4096).describe('이 컴퓨터에 있는 이미지 파일(PNG, JPEG, WebP, GIF, HEIC)의 절대 경로'),
    primary: z.boolean().optional().describe('대표 사진으로 정한다. 놓을 때 이 사진이 가구와 함께 집에 들어간다'),
  }),
  get_image: z.strictObject({
    home_id: homeId, view: z.enum(['plan', 'elevation', '3d']).describe('plan 평면도, elevation 입면도(방 안에서 벽 하나를 본 그림), 3d 위에서 비스듬히 본 3D'),
    room: roomRef.optional().describe('plan이면 이 방만 그린다. elevation이면 꼭 적는다. 3d면 이 방을 보게 한다'),
    wall: wallRef.optional().describe('elevation에서 바라볼 벽. 예: {room:"거실", side:"up"}'),
    level, names: z.boolean().optional().describe('이름을 넣는지. 기본 true'), dimensions: z.boolean().optional().describe('치수를 넣는지. 기본 true'),
  }).refine((i) => i.view !== 'elevation' || (i.room !== undefined && i.wall !== undefined), 'elevation에는 room과 wall을 적습니다')
    .refine((i) => i.view === 'elevation' || i.wall === undefined, 'wall은 elevation에만 씁니다'),
  list_memos: z.strictObject({
    home_id: homeId,
    done: z.boolean().optional().describe('true면 완료한 메모만, false면 완료하지 않은 메모만'),
    room: roomRef.optional().describe('이 방에 속한 메모만'),
    offset: z.int().min(0).max(100_000).optional().describe('앞의 결과가 알려준 next_offset'),
  }),
  create_memo: z.strictObject({
    request_id: requestId, home_id: homeId, text: memoText,
    target: memoTarget.optional().describe('메모를 붙일 곳. 적지 않으면 집 전체에 대한 메모'),
  }),
  update_memo: z.strictObject({
    request_id: requestId, home_id: homeId, memo_id: memoId, text: memoText.optional(), target: memoTarget.optional(),
    expect_text: z.string().max(MEMO_TEXT_MAX).optional().describe('list_memos에서 본 지금의 text. 그사이 사람이 글을 고쳤으면 덮어쓰지 않는다'),
  }).refine((i) => i.text !== undefined || i.target !== undefined, 'text나 target 중 하나는 적습니다'),
  set_memo_done: z.strictObject({ request_id: requestId, home_id: homeId, memo_id: memoId, done: z.boolean().describe('true면 완료, false면 다시 할 일') }),
} as const
export type ToolName = keyof typeof inputSchemas
export type InputOf<T extends ToolName> = z.infer<(typeof inputSchemas)[T]>

/** 값을 그대로 되돌려 줄 때 자른다. 잘못된 입력이 결과를 길게 만들지 않게 한다. */
const brief = (value: string, max = 40) => (value.length > max ? `${value.slice(0, max)}…` : value)

type Issue = z.core.$ZodIssue

function explain(issue: Issue): string {
  switch (issue.code) {
    case 'invalid_type': {
      const found = issue.input === undefined || /received undefined/.test(issue.message)
      if (found) return '꼭 적어야 합니다'
      const expected = issue.expected as string
      if (expected === 'int') return '소수점 없는 mm 정수로 적습니다'
      return `${{ string: '글자', number: '숫자(따옴표 없이)', array: '목록', object: '{ } 형식', boolean: 'true 또는 false', tuple: '두 개짜리 목록' }[expected] ?? expected}로 적습니다`
    }
    case 'invalid_value': return `다음 가운데 하나로 적습니다: ${issue.values.slice(0, 30).map(String).join(', ')}`
    case 'too_small':
      if (issue.origin === 'string') return '비워 둘 수 없습니다'
      return issue.origin === 'array' ? `${issue.minimum}개 이상 적습니다` : `${issue.minimum} 이상이어야 합니다(길이는 mm)`
    case 'too_big':
      if (issue.origin === 'string') return `${issue.maximum}자까지 쓸 수 있습니다`
      return issue.origin === 'array' ? `${issue.maximum}개까지 쓸 수 있습니다. 나눠서 보냅니다`
        : `${issue.maximum}${issue.inclusive === false ? ' 미만' : ' 이하'}여야 합니다(길이는 mm)`
    case 'unrecognized_keys': return `모르는 항목입니다: ${issue.keys.slice(0, 5).map((k) => brief(k)).join(', ')}`
    case 'invalid_format': return /[가-힣]/.test(issue.message) ? issue.message : '형식이 맞지 않습니다'
    case 'custom': return issue.message
    default: return '쓸 수 없는 값입니다'
  }
}

export interface InputProblem {
  /** 예: edits[0].width */
  path: string
  problem: string
}

/** 무엇이 왜 잘못됐는지 사람이 쓰는 말로 바꾼다. */
export function describeProblems(issues: readonly Issue[], input: unknown, base: readonly PropertyKey[] = []): InputProblem[] {
  return issues.flatMap((issue): InputProblem[] => {
    const full = [...base, ...issue.path]
    const path = full.reduce<string>((s, key) => (typeof key === 'number' ? `${s}[${key}]` : `${s}${s && '.'}${brief(String(key))}`), '') || '(입력 전체)'
    const value = full.reduce<unknown>((v, key) => (v !== null && typeof v === 'object' && Object.hasOwn(v, key) ? (v as Record<PropertyKey, unknown>)[key] : undefined), input)
    if (issue.code === 'invalid_union') {
      if (issue.errors.length === 0) return [{ path, problem: `다음 가운데 하나로 적습니다: ${Object.keys(editFields).join(', ')}` }]
      // 글자와 { } 둘 다 되는 자리다. 적은 것과 같은 형태의 설명만 돌려준다.
      const branch = issue.errors.find((list) => !list.some((i) => i.path.length === 0 && (i.code === 'invalid_type' || i.code === 'invalid_value')))
      if (branch) return describeProblems(branch, input, full)
      const isPlace = issue.errors.flat().some((i) => i.code === 'invalid_value')
      return [{ path, problem: isPlace ? '"center" 또는 {from, distance}로 적습니다' : value === undefined ? '꼭 적어야 합니다' : 'id 또는 {between:[방, 방]} 또는 {room, side}로 적습니다' }]
    }
    let problem = explain(issue)
    if (issue.code === 'invalid_type' && value !== undefined && problem === '꼭 적어야 합니다') problem = '쓸 수 없는 값입니다'
    if (issue.code === 'unrecognized_keys') {
      const action = value !== null && typeof value === 'object' && Object.hasOwn(value, 'action') ? (value as { action: unknown }).action : undefined
      const fields = typeof action === 'string' && Object.hasOwn(editFields, action) ? editFields[action] : undefined
      if (fields) problem += `. ${action as string}에는 ${fields.join(', ') || '다른 항목이 없'}${fields.length > 0 ? '을(를) 쓸 수 있습니다' : '습니다'}`
    }
    return [{ path, problem }]
  })
}
