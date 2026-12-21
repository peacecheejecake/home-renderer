import { existsSync } from 'node:fs'
import { loadCanvas } from './product.ts'

/**
 * 저장소 시험용으로 직접 그린 평면도 3종(M4-6 기준 7). 손으로 만든 기록 응답(packages/floorplan/test/fixtures/recognition/*.json)과
 * 같은 집이다: 1200×900 픽셀, 실제 축척 10mm/픽셀(종이 원점 100,100), 바깥 벽 200mm, 안 벽 120mm, 방 6개, 문·창 7개, 설비 3개.
 *
 * - clean: 깨끗한 도면
 * - occluded: 치수 글자 3개(위 1400, 왼쪽 전체 6000, 오른쪽 2700)가 가려지고 y=4300mm 벽 한 군데가 인쇄에서 끊겨 보인다
 * - scribbled: 펜 낙서 선 2개, 낙서 글자, 거실의 손으로 그린 변기 모양, 아래 치수 2400 위에 덧쓴 3400
 *
 * 그림 파일은 한 번 만들어 저장소에 넣고, 보내기와 시험은 늘 그 파일을 읽는다(글꼴·캔버스 판에 따라 바이트가 달라져
 * 요청 해시가 바뀌지 않게). 다시 만들면 기록도 다시 만들어야 한다.
 */

export const DRAWING_NAMES = ['clean', 'occluded', 'scribbled'] as const
export type DrawingName = (typeof DRAWING_NAMES)[number]

export const DRAWING_SIZE = { width: 1200, height: 900 } as const

export const DRAWING_DESCRIPTIONS: Record<DrawingName, string> = {
  clean: '깨끗한 도면. 방 6개, 치수 사슬 4줄, 문·창 7개, 설비 3개. 실제 축척 10mm/픽셀',
  occluded: '치수가 가려진 도면. 치수 글자 3개(위 1400, 왼쪽 전체 6000, 오른쪽 2700)가 가려지고 y=4300mm 벽 한 군데가 끊겨 보인다',
  scribbled: '낙서가 있는 도면. 펜 낙서 선 2개, 낙서 글자, 거실의 손으로 그린 변기 모양, 아래 치수 2400 위에 덧쓴 3400',
}

/** 도면 좌표(mm, 집 왼쪽 위가 0)를 그림 픽셀로 */
const ORIGIN = 100
const MM_PER_PX = 10
const px = (mm: number) => ORIGIN + mm / MM_PER_PX

const OUTER = 200
const INNER = 120

/** 벽 중심선(mm)과 두께 */
const WALLS: readonly { x1: number; y1: number; x2: number; y2: number; t: number }[] = [
  { x1: 0, y1: 0, x2: 9000, y2: 0, t: OUTER },
  { x1: 9000, y1: 0, x2: 9000, y2: 6000, t: OUTER },
  { x1: 0, y1: 6000, x2: 9000, y2: 6000, t: OUTER },
  { x1: 0, y1: 0, x2: 0, y2: 6000, t: OUTER },
  { x1: 4200, y1: 0, x2: 4200, y2: 6000, t: INNER },
  { x1: 0, y1: 3000, x2: 4200, y2: 3000, t: INNER },
  { x1: 2800, y1: 0, x2: 2800, y2: 3000, t: INNER },
  { x1: 4200, y1: 3300, x2: 9000, y2: 3300, t: INNER },
  { x1: 6600, y1: 3300, x2: 6600, y2: 6000, t: INNER },
]

type Opening =
  | { kind: 'door'; wall: 'h' | 'v'; at: { x: number; y: number }; width: number; hinge: -1 | 1; side: -1 | 1; t: number }
  | { kind: 'window' | 'sliding-door'; wall: 'h' | 'v'; at: { x: number; y: number }; width: number; t: number }

/**
 * 문·창(mm). door의 hinge는 경첩이 중심의 어느 쪽(-1: 왼쪽·위, 1: 오른쪽·아래)인지, side는 문이 열리는 쪽이다.
 * 손으로 만든 기록 응답의 문·창 7개와 같은 자리다.
 */
const OPENINGS: readonly Opening[] = [
  { kind: 'door', wall: 'h', at: { x: 1400, y: 3000 }, width: 900, hinge: -1, side: -1, t: INNER },
  { kind: 'door', wall: 'v', at: { x: 4200, y: 5000 }, width: 900, hinge: 1, side: -1, t: INNER },
  { kind: 'door', wall: 'h', at: { x: 5400, y: 3300 }, width: 800, hinge: -1, side: 1, t: INNER },
  { kind: 'sliding-door', wall: 'v', at: { x: 2800, y: 1500 }, width: 800, t: INNER },
  { kind: 'window', wall: 'h', at: { x: 6600, y: 0 }, width: 2000, t: OUTER },
  { kind: 'window', wall: 'h', at: { x: 1400, y: 0 }, width: 1500, t: OUTER },
  { kind: 'door', wall: 'h', at: { x: 7800, y: 6000 }, width: 1000, hinge: -1, side: -1, t: OUTER },
]

const ROOM_LABELS: readonly { text: string; x: number; y: number }[] = [
  { text: '안방', x: 1400, y: 1500 },
  { text: '드레스 룸', x: 3500, y: 1500 },
  { text: '침실1', x: 2100, y: 4500 },
  { text: '거실', x: 6600, y: 1650 },
  { text: '욕실 2', x: 5400, y: 4650 },
  { text: '주방', x: 7800, y: 4650 },
]

/** 치수 사슬. 바깥에서부터 전체, 부분 순서다. offset은 벽 바깥 면에서 치수선까지(픽셀) */
type Chain = { side: 'top' | 'bottom' | 'left' | 'right'; total: string; parts: readonly { from: number; to: number; text: string }[] }
const CHAINS: readonly Chain[] = [
  { side: 'top', total: '9,000', parts: [{ from: 0, to: 2800, text: '2,800' }, { from: 2800, to: 4200, text: '1,400' }, { from: 4200, to: 9000, text: '4,800' }] },
  { side: 'left', total: '6000', parts: [{ from: 0, to: 3000, text: '3000' }, { from: 3000, to: 6000, text: '3000' }] },
  { side: 'bottom', total: '9000', parts: [{ from: 0, to: 4200, text: '4200' }, { from: 4200, to: 6600, text: '2400' }, { from: 6600, to: 9000, text: '2400' }] },
  { side: 'right', total: '6000', parts: [{ from: 0, to: 3300, text: '3300' }, { from: 3300, to: 6000, text: '2700' }] },
]
/** 집 바깥 선(mm)에서 부분 치수선, 전체 치수선까지의 거리(픽셀) */
const PART_GAP = 30
const TOTAL_GAP = 60

/** 가려 볼 치수 글자(occluded) */
const OCCLUDED = new Set(['top:1', 'left:total', 'right:1'])

type Ctx = ReturnType<ReturnType<ReturnType<typeof loadCanvas>['createCanvas']>['getContext']>

const FONT = 'HRPlanSans'
let fontReady = false

/** 한글 글꼴. 이 컴퓨터(macOS)의 시스템 글꼴을 쓴다. 없으면 그리지 않는다(그림은 저장소에 이미 있다) */
function ensureFont() {
  if (fontReady) return
  const candidates = ['/System/Library/Fonts/AppleSDGothicNeo.ttc', '/Library/Fonts/NanumGothic.ttf']
  const path = candidates.find((p) => existsSync(p))
  if (!path) throw new Error('한글 글꼴을 찾지 못했다. 그림은 macOS에서 만든다')
  const { GlobalFonts } = loadCanvas()
  if (!GlobalFonts.registerFromPath(path, FONT)) throw new Error('글꼴을 등록하지 못했다')
  fontReady = true
}

/** 그림 하나를 PNG 바이트로 그린다 */
export async function renderDrawing(name: DrawingName): Promise<Uint8Array> {
  ensureFont()
  const { createCanvas } = loadCanvas()
  const canvas = createCanvas(DRAWING_SIZE.width, DRAWING_SIZE.height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, DRAWING_SIZE.width, DRAWING_SIZE.height)

  drawWalls(ctx)
  if (name === 'occluded') {
    // 인쇄가 흐려 벽 한 칸이 빈 것처럼 보인다(주방·욕실 위 벽).
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(px(6900), px(3300) - 8, 7, 16)
  }
  for (const o of OPENINGS) drawOpening(ctx, o)
  drawFixtures(ctx)
  ctx.fillStyle = '#111111'
  ctx.font = `bold 18px ${FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (const r of ROOM_LABELS) ctx.fillText(r.text, px(r.x), px(r.y))
  for (const c of CHAINS) drawChain(ctx, c, name === 'occluded')
  if (name === 'scribbled') drawScribbles(ctx)

  return new Uint8Array(await canvas.encode('png'))
}

function drawWalls(ctx: Ctx) {
  ctx.fillStyle = '#1a1a1a'
  for (const w of WALLS) {
    const half = w.t / 2
    // 끝을 두께 절반만큼 늘려 모서리가 채워지게 한다.
    const x1 = Math.min(w.x1, w.x2) - half
    const x2 = Math.max(w.x1, w.x2) + half
    const y1 = Math.min(w.y1, w.y2) - half
    const y2 = Math.max(w.y1, w.y2) + half
    ctx.fillRect(px(x1), px(y1), (x2 - x1) / MM_PER_PX, (y2 - y1) / MM_PER_PX)
  }
}

function drawOpening(ctx: Ctx, o: Opening) {
  const half = o.width / 2
  const t = o.t / 2 + 10
  // 벽을 비운다.
  ctx.fillStyle = '#ffffff'
  if (o.wall === 'h') ctx.fillRect(px(o.at.x - half), px(o.at.y - t), o.width / MM_PER_PX, (2 * t) / MM_PER_PX)
  else ctx.fillRect(px(o.at.x - t), px(o.at.y - half), (2 * t) / MM_PER_PX, o.width / MM_PER_PX)
  ctx.strokeStyle = '#1a1a1a'
  ctx.lineWidth = 1.5
  // 문틀 양 끝
  const jambs = o.wall === 'h'
    ? [[o.at.x - half, o.at.y - o.t / 2, o.at.x - half, o.at.y + o.t / 2], [o.at.x + half, o.at.y - o.t / 2, o.at.x + half, o.at.y + o.t / 2]]
    : [[o.at.x - o.t / 2, o.at.y - half, o.at.x + o.t / 2, o.at.y - half], [o.at.x - o.t / 2, o.at.y + half, o.at.x + o.t / 2, o.at.y + half]]
  for (const [a, b, c, d] of jambs) line(ctx, px(a!), px(b!), px(c!), px(d!))

  if (o.kind === 'window') {
    // 벽 두께 안에 가는 선 세 줄
    for (const f of [-0.5, 0, 0.5]) {
      if (o.wall === 'h') line(ctx, px(o.at.x - half), px(o.at.y + f * o.t), px(o.at.x + half), px(o.at.y + f * o.t))
      else line(ctx, px(o.at.x + f * o.t), px(o.at.y - half), px(o.at.x + f * o.t), px(o.at.y + half))
    }
    return
  }
  if (o.kind !== 'door') {
    // 어긋나게 겹친 문짝 두 개
    const leaf = o.width * 0.55
    const off = o.t / 4
    if (o.wall === 'v') {
      ctx.strokeRect(px(o.at.x - off) - 2, px(o.at.y - half), 4, leaf / MM_PER_PX)
      ctx.strokeRect(px(o.at.x + off) - 2, px(o.at.y + half - leaf), 4, leaf / MM_PER_PX)
    } else {
      ctx.strokeRect(px(o.at.x - half), px(o.at.y - off) - 2, leaf / MM_PER_PX, 4)
      ctx.strokeRect(px(o.at.x + half - leaf), px(o.at.y + off) - 2, leaf / MM_PER_PX, 4)
    }
    return
  }
  // 여닫이: 경첩에서 열린 쪽으로 문짝, 닫힌 자리(맞은편 문틀)까지 사분원
  const r = o.width / MM_PER_PX
  const face = (o.t / 2) * o.side
  const hinge = o.wall === 'h'
    ? { x: px(o.at.x + o.hinge * half), y: px(o.at.y + face) }
    : { x: px(o.at.x + face), y: px(o.at.y + o.hinge * half) }
  // 닫힌 문짝은 벽을 따라 맞은편으로, 열린 문짝은 벽에 수직으로 side 쪽을 향한다.
  const closed = o.wall === 'h' ? { x: -o.hinge, y: 0 } : { x: 0, y: -o.hinge }
  const open = o.wall === 'h' ? { x: 0, y: o.side } : { x: o.side, y: 0 }
  line(ctx, hinge.x, hinge.y, hinge.x + open.x * r, hinge.y + open.y * r)
  const a1 = Math.atan2(closed.y, closed.x)
  const a2 = Math.atan2(open.y, open.x)
  // 두 방향 사이의 짧은 쪽(90도)으로 그린다.
  const ccw = ((a2 - a1 + Math.PI * 2) % (Math.PI * 2)) > Math.PI
  ctx.beginPath()
  ctx.arc(hinge.x, hinge.y, r, a1, a2, ccw)
  ctx.stroke()
}

function drawFixtures(ctx: Ctx) {
  ctx.strokeStyle = '#333333'
  ctx.lineWidth = 1.2
  // 변기(욕실 왼쪽 아래): 물탱크와 타원 변좌
  ctx.strokeRect(px(4400), px(5850) - 8, 40, 8)
  ellipse(ctx, px(4400) + 20, px(5850) - 30, 15, 20)
  // 세면대(욕실 오른쪽 위, 문이 열리는 자리를 피한다)
  ctx.strokeRect(px(6000), px(3450), 50, 35)
  ellipse(ctx, px(6000) + 25, px(3450) + 18, 17, 11)
  // 주방 조리대(오른쪽 벽을 따라)와 개수대
  ctx.strokeRect(px(8500), px(3500), 40, 220)
  ctx.strokeRect(px(8500) + 6, px(3500) + 40, 28, 40)
  ellipse(ctx, px(8500) + 20, px(3500) + 160, 9, 9)
}

function drawChain(ctx: Ctx, c: Chain, occluded: boolean) {
  ctx.strokeStyle = '#444444'
  ctx.fillStyle = '#222222'
  ctx.lineWidth = 1
  ctx.font = `13px ${FONT}`
  const length = c.side === 'top' || c.side === 'bottom' ? 9000 : 6000
  const rows: { gap: number; spans: { from: number; to: number; text: string; key: string }[] }[] = [
    { gap: PART_GAP, spans: c.parts.map((p, i) => ({ ...p, key: `${c.side}:${i}` })) },
    { gap: TOTAL_GAP, spans: [{ from: 0, to: length, text: c.total, key: `${c.side}:total` }] },
  ]
  for (const row of rows) {
    for (const s of row.spans) {
      const outer = OUTER / 2
      // 치수선 위치(픽셀)
      const pos = c.side === 'top' ? px(-outer) - row.gap
        : c.side === 'bottom' ? px(6000 + outer) + row.gap
          : c.side === 'left' ? px(-outer) - row.gap
            : px(9000 + outer) + row.gap
      const horizontal = c.side === 'top' || c.side === 'bottom'
      const a = px(s.from)
      const b = px(s.to)
      if (horizontal) {
        line(ctx, a, pos, b, pos)
        for (const e of [a, b]) {
          line(ctx, e - 4, pos + 4, e + 4, pos - 4)
          line(ctx, e, pos - 7, e, pos + 7)
        }
      } else {
        line(ctx, pos, a, pos, b)
        for (const e of [a, b]) {
          line(ctx, pos - 4, e + 4, pos + 4, e - 4)
          line(ctx, pos - 7, e, pos + 7, e)
        }
      }
      const mid = (a + b) / 2
      const textOut = c.side === 'top' || c.side === 'left' ? -9 : 9
      ctx.save()
      if (horizontal) ctx.translate(mid, pos + textOut)
      else {
        ctx.translate(pos + textOut, mid)
        ctx.rotate(-Math.PI / 2)
      }
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(s.text, 0, 0)
      if (occluded && OCCLUDED.has(s.key)) {
        // 접착 메모 조각이 글자를 덮은 모양
        ctx.fillStyle = '#d9d4c3'
        ctx.fillRect(-26, -10, 52, 20)
        ctx.fillStyle = '#222222'
      }
      ctx.restore()
    }
  }
}

function drawScribbles(ctx: Ctx) {
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  // 안방 안의 짧은 펜 자국
  ctx.strokeStyle = '#1f3fbf'
  ctx.lineWidth = 3
  pen(ctx, [[300, 300], [303, 302], [306, 303], [310, 300]])
  // 거실을 비스듬히 가르는 펜 선
  ctx.lineWidth = 4
  pen(ctx, [[700, 200], [735, 222], [762, 241], [790, 260]])
  // 낙서 글자
  ctx.fillStyle = '#1f3fbf'
  ctx.font = `italic 22px ${FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('ㅋㅋ', 820, 330)
  // 거실에 손으로 그린 변기 모양
  ctx.lineWidth = 2
  pen(ctx, [[600, 300], [640, 300], [640, 308], [600, 308], [600, 300]])
  ellipse(ctx, 620, 325, 15, 17)
  // 아래 치수 2400(가운데)에 줄을 긋고 3400을 덧씀
  ctx.strokeStyle = '#c0392b'
  ctx.lineWidth = 2
  const bottom = px(6000 + OUTER / 2) + PART_GAP + 9
  pen(ctx, [[px(5400) - 18, bottom + 6], [px(5400) + 18, bottom - 6]])
  ctx.fillStyle = '#c0392b'
  ctx.font = `italic 15px ${FONT}`
  // 치수선 위쪽(집 쪽)에 덧써서 원래 글자와 겹치지 않게 한다.
  ctx.fillText('3400', px(5400) + 34, bottom - 20)
}

function line(ctx: Ctx, x1: number, y1: number, x2: number, y2: number) {
  ctx.beginPath()
  ctx.moveTo(x1, y1)
  ctx.lineTo(x2, y2)
  ctx.stroke()
}

function pen(ctx: Ctx, points: readonly (readonly [number, number])[]) {
  ctx.beginPath()
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
  ctx.stroke()
}

function ellipse(ctx: Ctx, x: number, y: number, rx: number, ry: number) {
  ctx.beginPath()
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
  ctx.stroke()
}
