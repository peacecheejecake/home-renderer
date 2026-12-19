import type { PixelImage } from './colors.ts'
import { hexToRgb } from './lab.ts'
import type { PhotoRegions, Point, Surface } from './response.ts'

/**
 * 시험과 데모에 쓰는 합성 방 사진. 실제 사진(samples/)을 쓰지 않으려고 코드로 그린다.
 * 한 점 투시의 방이다: 위는 천장, 가운데는 뒷벽, 양옆은 옆벽, 아래는 바닥.
 * 정수 난수와 사칙연산만 써서 브라우저와 Node에서 같은 픽셀이 나온다.
 */
export interface SyntheticPhotoOptions {
  readonly width?: number
  readonly height?: number
  readonly seed?: number
  /** 면의 참 색(#rrggbb) */
  readonly floor: string
  readonly wall: string
  readonly ceiling: string
  /** 채널마다 더하는 잡음의 최대 크기(0~255). 기본 6 */
  readonly noise?: number
  /** 사진 전체 밝기 배율. 조명이 다른 사진을 흉내 낸다. 기본 1 */
  readonly exposure?: number
  /** 바닥 왼쪽과 왼쪽 벽 아래에 그림자를 드리운다 */
  readonly shadow?: boolean
  /** 바닥 가운데에 강한 반사를 그린다 */
  readonly reflection?: boolean
  /** 뒷벽에 창 밖 하늘을 그린다. excludes에는 넣지 않는다(Claude가 놓친 경우) */
  readonly sky?: boolean
  /** 바닥과 뒷벽 아래를 가리는 소파를 그리고 excludes에 넣는다 */
  readonly furniture?: boolean
  /** 다각형을 바깥으로 이만큼(픽셀) 넓힌다. Claude가 경계를 조금 넘게 짚은 경우다 */
  readonly sloppy?: number
}

export interface SyntheticPhoto {
  readonly pixels: PixelImage
  /** 참 영역. Claude 응답 자리에 넣는다 */
  readonly regions: PhotoRegions
  /** 면별 참 색 */
  readonly truth: Readonly<Record<Surface, string>>
}

const sq = (n: number) => n * n
/** 소파의 정규화 좌표 */
const SOFA = { u0: 0.32, u1: 0.62, v0: 0.6, v1: 0.82 } as const

/** 같은 seed면 같은 수열을 내는 32비트 난수(mulberry32) */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function synthesizeRoomPhoto(options: SyntheticPhotoOptions): SyntheticPhoto {
  const width = options.width ?? 320
  const height = options.height ?? 240
  const noise = options.noise ?? 6
  const exposure = options.exposure ?? 1
  const random = seededRandom(options.seed ?? 1)
  const colors = { floor: hexToRgb(options.floor), wall: hexToRgb(options.wall), ceiling: hexToRgb(options.ceiling) }
  const sofa: [number, number, number] = [120, 30, 40]
  const data = new Uint8ClampedArray(width * height * 4)

  // 정규화 좌표(0~1)로 정한 방의 모양. 뒷벽은 가로 0.25~0.75, 세로 0.25~0.7이다.
  const surfaceAt = (u: number, v: number): Surface => {
    if (v < 0.25 && u > v && u < 1 - v) return 'ceiling'
    const edge = (0.25 * (1 - v)) / 0.3
    if (v > 0.7 && u > edge && u < 1 - edge) return 'floor'
    return 'wall'
  }
  const sofaBox = SOFA
  const windowBox = { u0: 0.38, u1: 0.62, v0: 0.3, v1: 0.52 }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width
      const v = (y + 0.5) / height
      const surface = surfaceAt(u, v)
      let rgb: readonly number[] = colors[surface]
      let gain = exposure
      if (options.furniture && u > sofaBox.u0 && u < sofaBox.u1 && v > sofaBox.v0 && v < sofaBox.v1) {
        rgb = sofa
      } else if (options.sky && surface === 'wall' && u > windowBox.u0 && u < windowBox.u1 && v > windowBox.v0 && v < windowBox.v1) {
        // 위로 갈수록 짙은 하늘
        const t = (v - windowBox.v0) / (windowBox.v1 - windowBox.v0)
        rgb = [Math.round(120 + 100 * t), Math.round(170 + 70 * t), 245]
      } else if (options.reflection && surface === 'floor' && sq((u - 0.5) / 0.12) + sq((v - 0.86) / 0.06) < 1) {
        rgb = rgb.map((c) => c + (255 - c) * 0.8)
      } else if (options.shadow && ((surface === 'floor' && u < 0.32) || (surface === 'wall' && u < 0.25 && v > 0.5))) {
        gain *= 0.5
      }
      const i = (y * width + x) * 4
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(rgb[c]! * gain + (random() * 2 - 1) * noise)
      data[i + 3] = 255
    }
  }

  const regions = syntheticRoomRegions({ width, height }, options)
  return { pixels: { data, width, height }, regions, truth: { floor: options.floor, wall: options.wall, ceiling: options.ceiling } }
}

/**
 * 합성 방 사진(synthesizeRoomPhoto)의 참 영역만. 픽셀을 그리지 않으므로 서버의 가짜 전송이 보낸 크기에 맞춘 응답으로 쓴다(M4-9).
 */
export function syntheticRoomRegions(
  size: { readonly width: number; readonly height: number }, options: Pick<SyntheticPhotoOptions, 'sloppy' | 'furniture'> = {},
): PhotoRegions {
  const { width: w, height: h } = size
  const P = (u: number, v: number): Point => ({ x: u * w, y: v * h })
  const grow = (polygon: Point[]): Point[] => {
    const d = options.sloppy ?? 0
    if (d === 0) return polygon
    const cx = polygon.reduce((s, p) => s + p.x, 0) / polygon.length
    const cy = polygon.reduce((s, p) => s + p.y, 0) / polygon.length
    return polygon.map((p) => {
      // Math.hypot은 엔진마다 끝자리가 다를 수 있어 sqrt(정확히 반올림됨)를 쓴다
      const len = Math.sqrt(sq(p.x - cx) + sq(p.y - cy)) || 1
      return { x: p.x + ((p.x - cx) / len) * d, y: p.y + ((p.y - cy) / len) * d }
    })
  }
  return {
    surfaces: [
      { surface: 'ceiling', polygon: grow([P(0, 0), P(1, 0), P(0.75, 0.25), P(0.25, 0.25)]), confidence: 0.9 },
      { surface: 'wall', polygon: grow([P(0.25, 0.25), P(0.75, 0.25), P(0.75, 0.7), P(0.25, 0.7)]), confidence: 0.9 },
      { surface: 'wall', polygon: grow([P(0, 0), P(0.25, 0.25), P(0.25, 0.7), P(0, 1)]), confidence: 0.8 },
      { surface: 'wall', polygon: grow([P(1, 0), P(1, 1), P(0.75, 0.7), P(0.75, 0.25)]), confidence: 0.8 },
      { surface: 'floor', polygon: grow([P(0.25, 0.7), P(0.75, 0.7), P(1, 1), P(0, 1)]), confidence: 0.95 },
    ],
    excludes: options.furniture
      ? [{ kind: 'furniture', polygon: [P(SOFA.u0, SOFA.v0), P(SOFA.u1, SOFA.v0), P(SOFA.u1, SOFA.v1), P(SOFA.u0, SOFA.v1)] }]
      : [],
  }
}

/** 데모와 브라우저 시험이 함께 쓰는 사진 묶음 */
export const SAMPLE_ROOM = { floor: '#b08a62', wall: '#e6dccb', ceiling: '#f4f2ee' } as const

export function samplePhotos(): { readonly imageId: string; readonly photo: SyntheticPhoto }[] {
  return [
    { imageId: 'clean', photo: synthesizeRoomPhoto({ ...SAMPLE_ROOM, seed: 1 }) },
    { imageId: 'messy', photo: synthesizeRoomPhoto({ ...SAMPLE_ROOM, seed: 2, shadow: true, reflection: true, sky: true, furniture: true, sloppy: 3 }) },
    { imageId: 'dim', photo: synthesizeRoomPhoto({ ...SAMPLE_ROOM, seed: 3, exposure: 0.6, width: 240, height: 320 }) },
  ]
}
