// M5-1b 측정. renderer-3d 데모 빌드에 끼워 넣는다. ?views=1|2, ?seconds=N
// 방 7개 예시 집에 가구 50개를 놓고, 걷기 시점으로 거실에서 제자리를 돌며 매 프레임 시점을 바꾼다.
// SceneView는 필요할 때만 그리므로 시점을 계속 바꿔야 그리기 부담이 생긴다. 둘이면 두 화면이 시점을 함께 쓴다.

const BRIDGE = '__BRIDGE_ORIGIN__'
const params = new URLSearchParams(location.search)
const views = Number(params.get('views') ?? 1)
const seconds = Number(params.get('seconds') ?? 20)

async function report(event, detail) {
  const platform = window.Capacitor?.getPlatform?.() ?? 'web'
  try {
    await fetch(`${BRIDGE}/proto/report`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event, platform, ...detail }) })
  } catch {
    // 다리가 없으면 화면에만 보인다.
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const frame = () => new Promise((r) => requestAnimationFrame(r))

async function main() {
  while (!window.demo) await wait(50)
  const demo = window.demo
  const scene = demo.furnish(50)
  demo.setScene(scene)
  if (views === 2) demo.setPairScene(scene)
  demo.setMode('first-person')
  await wait(1500)
  const room = Object.values(scene.rooms).find((r) => r.name === '거실') ?? Object.values(scene.rooms)[0]
  const counts = { rooms: Object.keys(scene.rooms).length, placements: Object.keys(scene.placements).length }
  await report('measure.start', { views, seconds, ...counts, canvases: document.querySelectorAll('canvas').length, dpr: devicePixelRatio, width: innerWidth, height: innerHeight })

  const gaps = []
  let heading = 0
  let last = performance.now()
  const end = last + seconds * 1000
  while (performance.now() < end) {
    heading = (heading + 3) % 360
    demo.setViewpoint({ levelId: 'level-1', position: room.anchor, eyeHeight: 1500, heading, pitch: -5 })
    await frame()
    const t = performance.now()
    gaps.push(t - last)
    last = t
  }
  gaps.sort((a, b) => a - b)
  const total = gaps.reduce((s, g) => s + g, 0)
  const result = {
    views, seconds, ...counts,
    fps: Math.round((gaps.length / total) * 1000 * 10) / 10,
    p50ms: Math.round(gaps[Math.floor(gaps.length * 0.5)]),
    p95ms: Math.round(gaps[Math.floor(gaps.length * 0.95)]),
    over34ms: Math.round((gaps.filter((g) => g > 34).length / gaps.length) * 1000) / 10,
    canvases: document.querySelectorAll('canvas').length,
  }
  await report('measure.done', result)
  const out = document.createElement('pre')
  out.id = 'measure-result'
  out.style.cssText = 'position:fixed;left:8px;bottom:8px;background:#fff;padding:8px;z-index:9;font:12px monospace'
  out.textContent = JSON.stringify(result, null, 1)
  const back = document.createElement('a')
  back.href = '/index.html'
  back.textContent = '앱으로 돌아가기'
  back.style.cssText = 'display:block;font:16px system-ui;padding:8px 0'
  out.append(back)
  document.body.append(out)
}
main().catch((error) => report('measure.error', { message: String(error?.message ?? error) }))
