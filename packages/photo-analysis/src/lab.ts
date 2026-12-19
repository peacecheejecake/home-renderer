/**
 * sRGB(D65) ↔ CIE Lab 변환과 색차(CIEDE2000).
 *
 * 브라우저와 Node가 같은 대표색을 내야 한다(M4-8 완료 기준 5). Math.pow·Math.cbrt 같은 함수는 엔진마다
 * 마지막 자릿수가 다를 수 있어, 픽셀마다 Lab을 0.01 단위 정수로 반올림한 뒤에는 정렬과 사칙연산만 쓴다.
 * 반올림 경계에 정확히 걸린 값만 달라질 수 있는데, 대표색은 많은 픽셀의 중앙값이라 결과가 바뀌지 않는다.
 */

export interface Lab {
  /** 밝기 0~100 */
  readonly l: number
  readonly a: number
  readonly b: number
}

/** Lab 값을 정수로 담는 배율. 0.01 단위다 */
export const LAB_SCALE = 100

// D65 기준 백색점
const XN = 0.95047
const YN = 1
const ZN = 1.08883
const EPSILON = 216 / 24389
const KAPPA = 24389 / 27

/** 8비트 sRGB 채널 → 선형 값. 픽셀마다 pow를 부르지 않도록 미리 만든다 */
const LINEAR = (() => {
  const table = new Float64Array(256)
  for (let i = 0; i < 256; i++) {
    const c = i / 255
    table[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return table
})()

const f = (t: number) => (t > EPSILON ? Math.cbrt(t) : (KAPPA * t + 16) / 116)

/**
 * 8비트 sRGB를 0.01 단위 정수 Lab으로 바꿔 out[offset..offset+2]에 쓴다.
 * 많은 픽셀을 바꾸므로 객체를 만들지 않는다.
 */
export function srgbToLabInt(r: number, g: number, b: number, out: Int32Array, offset: number): void {
  const lr = LINEAR[r]!
  const lg = LINEAR[g]!
  const lb = LINEAR[b]!
  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / XN
  const y = (0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb) / YN
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / ZN
  const fx = f(x)
  const fy = f(y)
  const fz = f(z)
  out[offset] = Math.round((116 * fy - 16) * LAB_SCALE)
  out[offset + 1] = Math.round(500 * (fx - fy) * LAB_SCALE)
  out[offset + 2] = Math.round(200 * (fy - fz) * LAB_SCALE)
}

export function srgbToLab(r: number, g: number, b: number): Lab {
  const out = new Int32Array(3)
  srgbToLabInt(r, g, b, out, 0)
  return { l: out[0]! / LAB_SCALE, a: out[1]! / LAB_SCALE, b: out[2]! / LAB_SCALE }
}

const fInverse = (t: number) => (t * t * t > EPSILON ? t * t * t : (116 * t - 16) / KAPPA)
const encode = (c: number) => {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
  return Math.min(255, Math.max(0, Math.round(v * 255)))
}

/** Lab → 8비트 sRGB. 색역 밖은 채널마다 0~255로 자른다 */
export function labToSrgb(lab: Lab): [number, number, number] {
  const fy = (lab.l + 16) / 116
  const fx = fy + lab.a / 500
  const fz = fy - lab.b / 200
  const x = fInverse(fx) * XN
  const y = (lab.l > KAPPA * EPSILON ? fy * fy * fy : lab.l / KAPPA) * YN
  const z = fInverse(fz) * ZN
  return [
    encode(3.2404542 * x - 1.5371385 * y - 0.4985314 * z),
    encode(-0.969266 * x + 1.8760108 * y + 0.041556 * z),
    encode(0.0556434 * x - 0.2040259 * y + 1.0572252 * z),
  ]
}

/** 장면 색 형식(#rrggbb, 소문자) */
export function labToHex(lab: Lab): string {
  return rgbToHex(...labToSrgb(lab))
}

export function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`
}

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) throw new Error(`색 형식이 아니다: ${hex}`)
  return [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)]
}

const DEG = Math.PI / 180

/** CIEDE2000 색차(Sharma 2005). 사람 눈의 차이에 가장 가까운 표준 색차다 */
export function deltaE2000(x: Lab, y: Lab): number {
  const c1 = Math.hypot(x.a, x.b)
  const c2 = Math.hypot(y.a, y.b)
  const cMean = (c1 + c2) / 2
  const c7 = cMean ** 7
  const g = 0.5 * (1 - Math.sqrt(c7 / (c7 + 25 ** 7)))
  const a1 = (1 + g) * x.a
  const a2 = (1 + g) * y.a
  const cp1 = Math.hypot(a1, x.b)
  const cp2 = Math.hypot(a2, y.b)
  const hue = (b: number, a: number) => {
    if (a === 0 && b === 0) return 0
    const h = Math.atan2(b, a) / DEG
    return h < 0 ? h + 360 : h
  }
  const h1 = hue(x.b, a1)
  const h2 = hue(y.b, a2)
  const dL = y.l - x.l
  const dC = cp2 - cp1
  let dh = 0
  if (cp1 * cp2 !== 0) {
    dh = h2 - h1
    if (dh > 180) dh -= 360
    else if (dh < -180) dh += 360
  }
  const dH = 2 * Math.sqrt(cp1 * cp2) * Math.sin((dh / 2) * DEG)
  const lMean = (x.l + y.l) / 2
  const cpMean = (cp1 + cp2) / 2
  let hMean = h1 + h2
  if (cp1 * cp2 !== 0) {
    if (Math.abs(h1 - h2) > 180) hMean = h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2
    else hMean = (h1 + h2) / 2
  }
  const t = 1 - 0.17 * Math.cos((hMean - 30) * DEG) + 0.24 * Math.cos(2 * hMean * DEG)
    + 0.32 * Math.cos((3 * hMean + 6) * DEG) - 0.2 * Math.cos((4 * hMean - 63) * DEG)
  const dTheta = 30 * Math.exp(-(((hMean - 275) / 25) ** 2))
  const cp7 = cpMean ** 7
  const rc = 2 * Math.sqrt(cp7 / (cp7 + 25 ** 7))
  const lm = (lMean - 50) ** 2
  const sl = 1 + (0.015 * lm) / Math.sqrt(20 + lm)
  const sc = 1 + 0.045 * cpMean
  const sh = 1 + 0.015 * cpMean * t
  const rt = -Math.sin(2 * dTheta * DEG) * rc
  const tl = dL / sl
  const tc = dC / sc
  const th = dH / sh
  return Math.sqrt(tl * tl + tc * tc + th * th + rt * tc * th)
}
