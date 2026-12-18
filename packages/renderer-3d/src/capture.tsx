import { findEntity, type Scene, type Viewpoint } from '@home-renderer/scene-core'
import { createRoot, extend, type ReconcilerRoot, type RenderProps, type RootStore } from '@react-three/fiber'
import { Component, Suspense, useLayoutEffect, type ReactNode } from 'react'
import * as THREE from 'three'
import type { PerspectiveCamera } from 'three'
import { placeCamera } from './camera.ts'
import { BACKGROUND } from './colors.ts'
import { CameraController } from './controller.ts'
import { Elements } from './Elements.tsx'
import { Lights } from './Lights.tsx'
import { buildLevelModel } from './model.ts'
import type { ViewMode } from './view-math.ts'

// <Canvas>는 스스로 하지만 createRoot는 하지 않는다. 빠뜨리면 첫 요소에서 오류가 나고 그리기가 끝나지 않는다.
extend(THREE as never)

export interface CaptureOptions {
  scene: Scene
  levelId: string
  /** 궤도에서는 천장을 숨긴다. */
  mode: ViewMode
  /** SceneView의 viewpoint와 같다. null이거나 다른 층의 시점이면 SceneView가 처음 보여주는 시점이다. */
  viewpoint: Viewpoint | null
  /** 이미지의 픽셀 크기. 화면과 같은 구도를 원하면 화면 크기에 기기 배율을 곱해 준다. */
  width: number
  height: number
  /** 이 시간(ms) 안에 그리지 못하면 거절한다. 기본 30초 */
  timeout?: number
}

/** 이 기기에서 만들 수 있는 이미지 크기 */
export interface CaptureLimit {
  /** 가로와 세로 각각의 최대 픽셀 수 */
  maxSide: number
  /** 가로 × 세로의 최대값 */
  maxPixels: number
}

export type CaptureErrorCode =
  | 'invalid-size' | 'too-large' | 'no-level' | 'unsupported' | 'context-lost' | 'timeout' | 'failed'

export class CaptureError extends Error {
  readonly code: CaptureErrorCode
  /** too-large일 때 이 기기의 한도와, 같은 비율로 만들 수 있는 가장 큰 크기 */
  readonly limit?: CaptureLimit & { suggested: { width: number; height: number } }
  constructor(code: CaptureErrorCode, message: string, limit?: CaptureError['limit'], options?: ErrorOptions) {
    super(message, options)
    this.name = 'CaptureError'
    this.code = code
    if (limit) this.limit = limit
  }
}

/**
 * iOS Safari는 캔버스 하나의 넓이가 약 1,677만 화소를 넘으면 그리지 못한다(M2-1 보고서).
 * 기기마다 다르게 하면 같은 요청이 기기에 따라 성공하거나 실패하므로 모든 기기에 같은 한도를 둔다.
 */
const MAX_PIXELS = 4096 * 4096
const DEFAULT_TIMEOUT = 30_000

/**
 * 화면 밖 캔버스 하나와 R3F 루트 하나를 계속 쓴다. 그래픽 컨텍스트는 페이지 전체에서 하나만 더 생긴다.
 * 매번 만들고 해제하면 WebKit이 해제한 컨텍스트도 개수에 넣어, 열여섯 번쯤에서 보이는 3D 화면의 연결이 끊긴다(M2-1).
 */
interface Shared {
  canvas: HTMLCanvasElement
  root: ReconcilerRoot<HTMLCanvasElement>
  store: RootStore
  limit: CaptureLimit
  lost: boolean
}
let shared: Shared | null = null
let queue: Promise<unknown> = Promise.resolve()

/**
 * 장면을 화면 밖에서 그려 PNG를 돌려준다. 보이는 3D 화면(SceneView)과 같은 요소, 조명, 색 설정, 카메라 계산을 쓰므로
 * 같은 시점과 크기에서 같은 그림이 나온다. 선택 강조, 메뉴, 조이스틱은 없다.
 * 3D 화면이 없어도 되고, 있으면 그 화면에 영향을 주지 않는다. 동시에 부르면 차례로 처리한다.
 * 실패하면 CaptureError로 거절하며, 덜 그려지거나 빈 이미지를 돌려주지 않는다.
 */
export function captureScene(options: CaptureOptions): Promise<Blob> {
  const run = queue.then(() => captureNow(options))
  queue = run.catch(() => {})
  return run
}

/** 이 기기에서 만들 수 있는 크기. 해상도를 고르는 화면이 쓴다. */
export function captureLimit(): Promise<CaptureLimit> {
  const run = queue.then(async () => (await prepare()).limit)
  queue = run.catch(() => {})
  return run
}

/** 화면 밖 캔버스의 그래픽 컨텍스트를 돌려준다. 다음에 부르면 다시 만든다. */
export function releaseCapture(): Promise<void> {
  const run = queue.then(() => discard())
  queue = run.catch(() => {})
  return run
}

function discard() {
  const old = shared
  shared = null
  // R3F가 기하를 해제하고 컨텍스트를 끊는다(forceContextLoss).
  old?.root.unmount()
}

/**
 * 보이는 화면의 Canvas와 같은 색 설정(flat: 톤 매핑 없음, sRGB 출력)이다. R3F는 빠진 설정을 기본값으로 되돌리므로
 * (frameloop는 'always'가 된다) 크기만 바꿀 때도 전부 넘긴다.
 */
const settings = (width: number, height: number): RenderProps<HTMLCanvasElement> => ({
  flat: true,
  frameloop: 'never',
  dpr: 1,
  size: { width, height, top: 0, left: 0 },
  gl: { antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' },
})

async function prepare(): Promise<Shared> {
  if (shared?.lost) discard()
  if (shared) return shared
  if (typeof document === 'undefined') throw new CaptureError('unsupported', '브라우저에서만 3D 이미지를 만들 수 있습니다.')
  const canvas = document.createElement('canvas')
  const root = createRoot(canvas)
  try {
    await root.configure(settings(1, 1))
  } catch (error) {
    root.unmount()
    throw new CaptureError('unsupported', '이 브라우저에서는 3D 이미지를 만들 수 없습니다. 하드웨어 가속(WebGL 2)을 켜 주세요.', undefined, { cause: error })
  }
  const store = root.render(null)
  const gl = store.getState().gl.getContext()
  const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array
  const maxSide = Math.min(
    gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
    viewport[0]!, viewport[1]!,
  )
  const created: Shared = { canvas, root, store, limit: { maxSide, maxPixels: MAX_PIXELS }, lost: false }
  // 끊긴 컨텍스트는 되살리지 않고 다음에 새로 만든다.
  canvas.addEventListener('webglcontextlost', () => { created.lost = true })
  shared = created
  return created
}

/** 같은 비율로 한도 안에 드는 가장 큰 크기 */
function fit(width: number, height: number, { maxSide, maxPixels }: CaptureLimit) {
  const scale = Math.min(1, maxSide / width, maxSide / height, Math.sqrt(maxPixels / (width * height)))
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) }
}

async function captureNow(options: CaptureOptions): Promise<Blob> {
  const { scene, levelId, mode, viewpoint, width, height, timeout = DEFAULT_TIMEOUT } = options
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new CaptureError('invalid-size', '이미지 크기는 1 이상의 정수(px)여야 합니다.')
  }
  if (!findEntity(scene, 'levels', levelId)) throw new CaptureError('no-level', '장면에 그 층이 없습니다.')
  const target = await prepare()
  const { limit } = target
  if (width > limit.maxSide || height > limit.maxSide || width * height > limit.maxPixels) {
    const suggested = fit(width, height, limit)
    throw new CaptureError(
      'too-large',
      `이 기기에서는 가로·세로 ${limit.maxSide}px, 모두 ${limit.maxPixels.toLocaleString('ko-KR')}화소까지 만들 수 있습니다. ` +
        `같은 비율로는 ${suggested.width}×${suggested.height}px까지 됩니다.`,
      { ...limit, suggested },
    )
  }

  const { canvas, root, store } = target
  await root.configure(settings(width, height))
  const model = buildLevelModel(scene, levelId)
  // 보이는 화면이 처음 시점이나 받은 시점을 정하는 계산을 그대로 쓴다.
  const controller = new CameraController(levelId, mode, model)
  controller.resize(width, height)
  controller.sync(levelId, mode, viewpoint, 0)

  let ready!: () => void
  let fail!: (error: unknown) => void
  const mounted = new Promise<void>((resolve, reject) => { ready = resolve; fail = reject })
  const timer = setTimeout(() => fail(new CaptureError('timeout', '3D 이미지를 제때 그리지 못했습니다.')), timeout)
  root.render(
    <Boundary onError={fail}>
      {/* 나중에 사진 텍스처처럼 불러오는 자원이 생겨도 다 불러온 뒤에 Ready가 붙는다. */}
      <Suspense fallback={null}>
        <color attach="background" args={[BACKGROUND]} />
        <Lights />
        <Elements model={model} selection={null} showCeilings={mode === 'first-person'} />
        <Ready onReady={ready} />
      </Suspense>
    </Boundary>,
  )
  try {
    try {
      await mounted
    } catch (error) {
      throw error instanceof CaptureError ? error : new CaptureError('failed', '3D 이미지를 만들지 못했습니다.', undefined, { cause: error })
    }
    const state = store.getState()
    placeCamera(state.camera as PerspectiveCamera, controller.view, {
      mode, distance: controller.distance, fov: controller.fov, aspect: width / height, elevation: model.elevation,
    })
    state.gl.render(state.scene, state.camera)
    if (target.lost || state.gl.getContext().isContextLost()) {
      target.lost = true
      throw new CaptureError('context-lost', '그래픽 연결이 끊겨 3D 이미지를 만들지 못했습니다. 다시 시도해 주세요.')
    }
    if (state.gl.info.render.calls === 0 && model.items.length > 0) {
      throw new CaptureError('failed', '3D 이미지에 아무것도 그려지지 않았습니다.')
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob || blob.size === 0) throw new CaptureError('failed', '3D 이미지를 파일로 만들지 못했습니다.')
    return blob
  } finally {
    clearTimeout(timer)
    // 기하를 비워 그래픽 메모리를 돌려준다. 컨텍스트는 다음에 다시 쓴다.
    root.render(null)
  }
}

function Ready({ onReady }: { onReady: () => void }) {
  useLayoutEffect(() => onReady(), [onReady])
  return null
}

/** createRoot 안의 오류는 약속을 끝내지 않으므로 직접 거절한다. */
class Boundary extends Component<{ onError: (error: unknown) => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  override componentDidCatch(error: unknown) { this.props.onError(error) }
  override render() { return this.state.failed ? null : this.props.children }
}
