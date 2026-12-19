import { SURFACES, computeSurfaceColors, mergeSurfaceColors, type PhotoColors, type PixelImage, type RoomColors } from '../src/index.ts'
import { SAMPLE_ROOM, samplePhotos } from '../src/testing.ts'

declare global {
  interface Window {
    /** 브라우저 시험이 Node 결과와 비교하는 값 */
    photoAnalysis?: { direct: PhotoColors[]; canvas: PhotoColors[]; merged: RoomColors }
  }
}

const swatch = (hex: string) => `<span class="swatch" style="background:${hex}"></span>${hex}`

/** 캔버스에 그렸다 다시 읽은 픽셀. 앱이 사진을 읽는 길(ImageData)과 같다 */
function throughCanvas(pixels: PixelImage, canvas: HTMLCanvasElement): PixelImage {
  canvas.width = pixels.width
  canvas.height = pixels.height
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.putImageData(new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height), 0, 0)
  const read = context.getImageData(0, 0, pixels.width, pixels.height)
  return { data: read.data, width: read.width, height: read.height }
}

const direct: PhotoColors[] = []
const viaCanvas: PhotoColors[] = []
const container = document.getElementById('photos')!
for (const { imageId, photo } of samplePhotos()) {
  const figure = document.createElement('figure')
  const canvas = document.createElement('canvas')
  figure.append(canvas)
  container.append(figure)
  direct.push(computeSurfaceColors({ imageId, pixels: photo.pixels, regions: photo.regions }))
  const colors = computeSurfaceColors({ imageId, pixels: throughCanvas(photo.pixels, canvas), regions: photo.regions })
  viaCanvas.push(colors)

  const context = canvas.getContext('2d')!
  context.lineWidth = 2
  const outline = (polygon: readonly { x: number; y: number }[], color: string) => {
    context.strokeStyle = color
    context.beginPath()
    polygon.forEach((p, i) => (i === 0 ? context.moveTo(p.x, p.y) : context.lineTo(p.x, p.y)))
    context.closePath()
    context.stroke()
  }
  photo.regions.surfaces.forEach((s) => outline(s.polygon, '#1f6feb'))
  photo.regions.excludes.forEach((e) => outline(e.polygon, '#d1242f'))
  const caption = document.createElement('figcaption')
  caption.innerHTML = `<b>${imageId}</b><br>` + colors.surfaces.map((s) => `${s.surface} ${swatch(s.hex)} (${s.confidence})`).join('<br>')
    + colors.skipped.map((s) => `<br>${s.surface} 건너뜀: ${s.reason}`).join('')
  figure.append(caption)
}

const merged = mergeSurfaceColors(viaCanvas)
const body = document.querySelector('#merged tbody')!
for (const surface of SURFACES) {
  const m = merged.surfaces[surface]
  if (!m) continue
  const row = document.createElement('tr')
  row.dataset.surface = surface
  row.innerHTML = `<td>${surface}</td><td>${swatch(SAMPLE_ROOM[surface])}</td><td>${swatch(m.hex)}</td><td>${m.confidence}</td>`
    + `<td>${m.spread}${m.inconsistent ? ' (사진마다 다름)' : ''}</td><td>${m.photos.map((p) => `${p.imageId} ${swatch(p.hex)}`).join(' ')}</td>`
  body.append(row)
}
window.photoAnalysis = { direct, canvas: viaCanvas, merged }
