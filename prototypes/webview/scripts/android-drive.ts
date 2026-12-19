/**
 * Android 에뮬레이터에서 시제품을 손 대신 누른다.
 * - 웹 화면: Playwright(packages/app의 것)의 Android 지원(_android)으로 앱 WebView에 붙어 누른다.
 *   WebView의 CDP는 브라우저 문맥 관리를 받지 않아 connectOverCDP로는 붙지 않는다.
 * - 네이티브 화면(사진 선택기, Custom Tab의 가짜 로그인): uiautomator로 찾아 adb input으로 누른다.
 * 사용: node scripts/android-drive.ts <adb 기기> <photo|walk|login|relaunch|measure1|measure2|all>
 * 화면은 results/shots/android-*.png, 측정 메모리는 표준 출력.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const here = resolve(import.meta.dirname, '..')
const require = createRequire(join(here, '../../packages/app/package.json'))
const { _android } = require('@playwright/test') as typeof import('@playwright/test')

const device = process.argv[2] ?? 'emulator-5554'
const step = process.argv[3] ?? 'all'
const PKG = 'dev.homerenderer.webviewproto'
const shots = join(here, 'results/shots')
mkdirSync(shots, { recursive: true })

const adb = (...args: string[]) => execFileSync('adb', ['-s', device, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const shot = (name: string) => writeFileSync(join(shots, `android-${name}.png`), execFileSync('adb', ['-s', device, 'exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 }))

/** 지금 화면의 접근성 트리에서 글자나 설명이 맞는 칸의 가운데를 누른다 */
async function tapNative(pattern: RegExp, timeout = 15_000): Promise<boolean> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml')
    const xml = adb('shell', 'cat', '/sdcard/ui.xml')
    for (const node of xml.match(/<node [^>]*>/g) ?? []) {
      const text = node.match(/ text="([^"]*)"/)?.[1] ?? ''
      const desc = node.match(/ content-desc="([^"]*)"/)?.[1] ?? ''
      if (!pattern.test(text) && !pattern.test(desc)) continue
      const [x1, y1, x2, y2] = (node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/) ?? []).slice(1).map(Number)
      if (x2 === undefined || x2 - x1 <= 0) continue
      adb('shell', 'input', 'tap', String(Math.round((x1 + x2) / 2)), String(Math.round((y1 + y2) / 2)))
      return true
    }
    await sleep(700)
  }
  return false
}

async function launch(fresh = true) {
  if (fresh) adb('shell', 'am', 'force-stop', PKG)
  adb('shell', 'am', 'start', '-n', `${PKG}/.MainActivity`)
  await sleep(4000)
}

/** 앱 WebView에 붙는다. 앱을 다시 띄우면 WebView가 바뀌므로 매번 붙는다. */
async function attach() {
  const androidDevice = (await _android.devices()).find((d) => d.serial() === device)!
  const webView = await androidDevice.webView({ pkg: PKG })
  const page = await webView.page()
  return { browser: { close: () => androidDevice.close() }, page }
}

async function openPanel(page: import('@playwright/test').Page) {
  await page.locator('#proto-toggle').click()
}

/** 앱 프로세스와 WebView 렌더러(sandboxed_process) 메모리(PSS, MB) */
function memory() {
  const total = (pid: string) => Number(adb('shell', 'dumpsys', 'meminfo', pid).match(/TOTAL PSS:\s+(\d+)/)?.[1] ?? adb('shell', 'dumpsys', 'meminfo', pid).match(/TOTAL\s+(\d+)/)?.[1] ?? 0) / 1024
  const app = adb('shell', 'pidof', PKG).trim()
  const renderers = adb('shell', 'ps', '-A', '-o', 'PID,NAME').split('\n').filter((l) => /sandboxed_process/.test(l) && /webview/.test(l)).map((l) => l.trim().split(/\s+/)[0]!)
  return { app: Math.round(total(app)), renderer: Math.round(renderers.reduce((s, p) => s + total(p), 0)) }
}

const steps: Record<string, () => Promise<void>> = {
  async photo() {
    await launch()
    const { browser, page } = await attach()
    await page.getByRole('button', { name: /평면도로 시작/ }).click()
    await sleep(2500)
    shot('picker')
    // Capacitor는 <input type=file>에 파일 선택기(DocumentsUI)를 띄운다. 미리 넣어 둔 사진을 누른다.
    const picked = await tapNative(/^plan-photo\.jpg$/, 15_000)
    await sleep(1000)
    await tapNative(/^(Add|Done|추가|완료)$/, 3000)
    await page.getByText('평면도 다듬기').waitFor({ timeout: 15_000 })
    shot('photo-chosen')
    console.log('photo', { picked, heading: await page.locator('h1, h2').first().textContent().catch(() => null) })
    await browser.close()
  },
  async walk() {
    await launch()
    const { browser, page } = await attach()
    await page.getByRole('button', { name: /예시 집 둘러보기/ }).click()
    await page.locator('.save').filter({ hasText: '저장됨' }).waitFor({ timeout: 20_000 })
    shot('example-plan')
    await page.getByRole('button', { name: '3D', exact: true }).click()
    await sleep(1500)
    await page.getByRole('button', { name: '걷기', exact: true }).click()
    await sleep(1500)
    // 조이스틱을 앞으로 민다(adb의 진짜 터치)
    const box = (await page.getByTestId('joystick').boundingBox())!
    const ratio = Number(adb('shell', 'wm', 'density').match(/(\d+)\s*$/)?.[1] ?? 420) / 160
    const x = Math.round((box.x + box.width / 2) * ratio)
    const y = Math.round((box.y + box.height / 2) * ratio)
    adb('shell', 'input', 'swipe', String(x), String(y), String(x), String(y - 120), '1500')
    await sleep(800)
    shot('walked')
    console.log('walk', memory())
    await browser.close()
  },
  async login() {
    await launch()
    const { browser, page } = await attach()
    await openPanel(page)
    await page.getByRole('button', { name: '가짜 로그인' }).click()
    await sleep(3000)
    // 처음 여는 Chrome은 안내 화면을 띄울 수 있다.
    await tapNative(/^(Use without an account|Accept & continue|No thanks|No, thanks)$/, 2000)
    await tapNative(/^(Use without an account|No thanks|No, thanks)$/, 2000)
    shot('login-browser')
    if (!await tapNative(/^로그인$/, 20_000)) throw new Error('가짜 로그인 단추를 찾지 못했다')
    await sleep(3000)
    shot('login-after')
    // 자동으로 앱으로 넘어가지 않으면 '앱으로 돌아가기'를 누른다.
    if (!adb('shell', 'dumpsys', 'activity', 'activities').match(/topResumedActivity.*webviewproto/)) await tapNative(/앱으로 돌아가기/, 5000)
    await page.getByText('"signedIn":true').waitFor({ timeout: 20_000 })
    shot('login-done')
    console.log('login', 'ok')
    await browser.close()
  },
  async relaunch() {
    await launch()
    shot('relaunch-before')
    await launch()
    const { browser, page } = await attach()
    shot('relaunch-after')
    await openPanel(page)
    await page.getByRole('button', { name: '저장 공간 상태' }).click()
    await page.getByRole('button', { name: '지우지 않게 요청' }).click()
    await page.getByRole('button', { name: '앱 세션 확인' }).click()
    await page.getByText(/session \{"signedIn":true/).waitFor({ timeout: 10_000 })
    const log = (await page.locator('#proto-log').textContent()) ?? ''
    if (!/storage \{[^\n]*"homes":[1-9]/.test(log)) throw new Error('다시 연 뒤 집이 없다')
    console.log('relaunch', log)
    await browser.close()
  },
  async backup() {
    await launch()
    const before = adb('shell', 'ls', '/sdcard/Download').trim()
    const { browser, page } = await attach()
    await page.getByRole('button', { name: /예시 집 둘러보기/ }).click()
    await page.locator('.save').filter({ hasText: '저장됨' }).waitFor({ timeout: 20_000 })
    await page.getByRole('button', { name: '메뉴', exact: true }).click()
    await page.getByRole('button', { name: '백업 파일로 내보내기' }).click()
    await sleep(4000)
    shot('backup')
    const after = adb('shell', 'ls', '/sdcard/Download').trim()
    console.log('backup', JSON.stringify({ before, after, url: page.url() }))
    await browser.close()
  },
  async measure1() { await measure(1) },
  async measure2() { await measure(2) },
}

async function measure(views: number) {
  await launch()
  const before = memory()
  const { browser, page } = await attach()
  await openPanel(page)
  await page.getByRole('button', { name: views === 1 ? '측정: 3D 하나' : '측정: 3D 둘' }).click()
  await sleep(1000)
  const measurePage = page
  let peak = { app: 0, renderer: 0 }
  const end = Date.now() + 120_000
  while (Date.now() < end) {
    const m = memory()
    peak = { app: Math.max(peak.app, m.app), renderer: Math.max(peak.renderer, m.renderer) }
    if (await measurePage.locator('#measure-result').count()) break
    await sleep(2000)
  }
  shot(`measure-${views}`)
  console.log(`measure${views}`, JSON.stringify({ before, peak }))
  await browser.close()
}

const order = step === 'all' ? ['photo', 'walk', 'login', 'relaunch', 'measure1', 'measure2'] : [step]
for (const name of order) {
  try {
    await steps[name]!()
  } catch (error) {
    shot(`${name}-failed`)
    console.log(name, 'FAILED', (error as Error).message.split('\n')[0])
  }
}
