/**
 * Android 에뮬레이터 시나리오(scripts/check.ts android가 부른다).
 * - 웹 화면: Playwright(packages/app의 것)의 Android 지원(_android)으로 앱 WebView에 붙어 누른다.
 * - 네이티브 화면(파일 선택기, Custom Tab의 가짜 로그인, 공유 창): uiautomator로 찾아 adb input으로 누른다.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import { _android, chromium, type Page } from '@playwright/test'
import { APP_ID } from './plan.ts'

const MOBILE = resolve(import.meta.dirname, '..')
const SDK = process.env.ANDROID_HOME ?? join(homedir(), 'Library/Android/sdk')
const ADB = join(SDK, 'platform-tools/adb')
/** Chrome 원격 디버깅을 이 Mac으로 잇는 포트(시험 포트 5344 옆) */
const CHROME_PORT = 5347
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface AndroidCheck {
  server: string
  port: number
  avd: string
  noBuild: boolean
  shots: string
  restart(): Promise<void>
  check(name: string, ok: boolean, detail?: string): void
}

/** 단색 PNG(평면도 사진 대신 고를 파일). 사진 내용은 시험과 상관없다. */
function png(width: number, height: number): Buffer {
  const crc = (buf: Buffer) => {
    let c = ~0
    for (const b of buf) {
      c ^= b
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
    return ~c >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc(body), 8 + data.length)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const row = Buffer.alloc(1 + width * 3, 0xee)
  row[0] = 0
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

export async function checkAndroid(options: AndroidCheck): Promise<void> {
  const { check, shots } = options
  const install = spawnSync(process.execPath, [join(MOBILE, 'scripts/run.ts'), 'android', '--server', options.server, '--avd', options.avd, '--headless', ...(options.noBuild ? ['--no-build'] : [])], { stdio: 'inherit' })
  if (install.status !== 0) throw new Error('앱을 빌드·설치하지 못했습니다.')
  const serial = (spawnSync(ADB, ['devices'], { encoding: 'utf8' }).stdout.split('\n')
    .map((l) => /^(emulator-\d+)\s+device/.exec(l)?.[1]).filter((s): s is string => !!s)
    .find((s) => spawnSync(ADB, ['-s', s, 'emu', 'avd', 'name'], { encoding: 'utf8' }).stdout.split('\n')[0]?.trim() === options.avd))
  if (!serial) throw new Error(`에뮬레이터 ${options.avd}를 찾지 못했습니다.`)
  const adb = (...args: string[]) => execFileSync(ADB, ['-s', serial, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const shot = (name: string) => writeFileSync(join(shots, `android-${name}.png`), execFileSync(ADB, ['-s', serial, 'exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 }))
  const top = () => adb('shell', 'dumpsys', 'activity', 'activities').match(/topResumedActivity[^\n]*/)?.[0] ?? ''

  /** 지금 화면의 접근성 트리에서 글자나 설명이 맞는 칸의 가운데를 누른다 */
  async function tapNative(pattern: RegExp, timeout = 15_000): Promise<boolean> {
    const end = Date.now() + timeout
    while (Date.now() < end) {
      try {
        adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml')
        const xml = adb('shell', 'cat', '/sdcard/ui.xml')
        // 웹 화면 전체(WebView 칸)는 글자가 쪽 제목이라 단추와 이름이 같을 수 있다. 누를 수 있는 칸을 먼저 본다.
        const nodes = (xml.match(/<node [^>]*>/g) ?? []).filter((n) => !/class="android\.webkit\.WebView"/.test(n))
        nodes.sort((a, b) => Number(/clickable="true"/.test(b)) - Number(/clickable="true"/.test(a)))
        for (const node of nodes) {
          const text = node.match(/ text="([^"]*)"/)?.[1] ?? ''
          const desc = node.match(/ content-desc="([^"]*)"/)?.[1] ?? ''
          if (!pattern.test(text) && !pattern.test(desc)) continue
          const [x1, y1, x2, y2] = (node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/) ?? []).slice(1).map(Number)
          if (x2 === undefined || x2 - x1! <= 0) continue
          adb('shell', 'input', 'tap', String(Math.round((x1! + x2) / 2)), String(Math.round((y1! + y2!) / 2)))
          return true
        }
      } catch { /* 화면이 바뀌는 중이면 덤프가 실패한다 */ }
      await sleep(700)
    }
    return false
  }

  // 앞 실행의 로그인·집이 남지 않게 앱 데이터를 지운다(Keystore 열쇠로 암호화한 토큰도 함께 지워진다).
  adb('shell', 'pm', 'clear', APP_ID)
  adb('reverse', `tcp:${options.port}`, `tcp:${options.port}`)
  // 고를 사진. 파일 선택기의 내려받기 폴더에 보이게 미디어 목록에 알린다.
  const photo = join(shots, 'plan-photo.png')
  writeFileSync(photo, png(800, 600))
  adb('push', photo, '/sdcard/Download/plan-photo.png')
  spawnSync(ADB, ['-s', serial, 'shell', 'content', 'call', '--uri', 'content://media', '--method', 'scan_volume', '--arg', 'external_primary'], { stdio: 'ignore' })

  const device = (await _android.devices()).find((d) => d.serial() === serial)!
  async function launch(fresh = true): Promise<Page> {
    if (fresh) adb('shell', 'am', 'force-stop', APP_ID)
    adb('shell', 'am', 'start', '-n', `${APP_ID}/.MainActivity`)
    await sleep(3000)
    const webView = await device.webView({ pkg: APP_ID })
    return webView.page()
  }
  const button = (page: Page, name: string | RegExp) => page.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name })
  const live = (page: Page, timeout = 30_000) => page.locator('.save.live').filter({ hasText: '실시간 연결됨' }).waitFor({ timeout })
  async function setCeiling(page: Page, value: number) {
    await page.locator('.sheet-toggle').click()
    await page.getByLabel(/^천장 높이/).fill(String(value))
    await page.getByLabel(/^천장 높이/).press('Enter')
    await page.locator('.sheet-toggle').click()
  }
  let signedIn = true
  async function step(name: string, run: () => Promise<void>, needsLogin = false) {
    try {
      await run()
      check(`Android ${name}`, true)
    } catch (error) {
      shot(`failed-${name}`)
      const why = (error as Error).message.split('\n')[0]
      check(`Android ${name}`, false, needsLogin && !signedIn ? `앞의 로그인이 실패해서일 수 있다. ${why}` : why)
      if (name === '로그인') signedIn = false
    }
  }

  const title = `앱 집 ${Date.now()}`
  await step('사진 고르기', async () => {
    const page = await launch()
    await button(page, /평면도로 시작/).click()
    await sleep(2500)
    shot('picker')
    if (!await tapNative(/^plan-photo\.png$/, 15_000)) {
      // 최근 항목이 비어 있으면 내려받기 폴더로 간다.
      await tapNative(/^(Show roots|Downloads|다운로드|Download)$/, 5000)
      await tapNative(/^(Downloads|다운로드|Download)$/, 5000)
      if (!await tapNative(/^plan-photo\.png$/, 10_000)) throw new Error('파일 선택기에서 사진을 찾지 못했다')
    }
    await tapNative(/^(Select|Add|Done|선택|추가|완료)$/, 3000)
    await page.getByText('평면도 다듬기').first().waitFor({ timeout: 20_000 })
    shot('photo-chosen')
  })

  await step('로그인', async () => {
    const page = await launch()
    await button(page, 'Google로 로그인').click()
    await sleep(3000)
    // 처음 여는 Chrome은 안내 화면을 띄울 수 있다.
    for (let i = 0; i < 3; i++) await tapNative(/^(Use without an account|Accept & continue|No thanks|No, thanks|계정 없이 사용)$/, 2000)
    shot('login-browser')
    // Custom Tab의 웹 내용은 접근성 트리(uiautomator)에 한참 안 잡힐 때가 있어, Chrome의 원격 디버깅 소켓으로 붙어 누른다
    // (에뮬레이터의 userdebug 이미지에서 열려 있다).
    adb('forward', `tcp:${CHROME_PORT}`, 'localabstract:chrome_devtools_remote')
    const chrome = await chromium.connectOverCDP(`http://127.0.0.1:${CHROME_PORT}`)
    try {
      const deadline = Date.now() + 20_000
      let tab: Page | undefined
      while (!tab && Date.now() < deadline) {
        tab = chrome.contexts().flatMap((c) => c.pages()).find((p) => p.url().startsWith(`${options.server}/auth/`))
        if (!tab) await sleep(500)
      }
      if (!tab) throw new Error('Custom Tab에서 서버 로그인 화면을 찾지 못했다')
      await tab.getByRole('button', { name: '로그인', exact: true }).click({ timeout: 20_000 })
      await tab.getByRole('button', { name: '앱에 로그인', exact: true }).waitFor({ timeout: 20_000 })
      shot('login-confirm')
      await tab.getByRole('button', { name: '앱에 로그인', exact: true }).click()
    } finally {
      await chrome.close().catch(() => {})
      spawnSync(ADB, ['-s', serial, 'forward', '--remove', `tcp:${CHROME_PORT}`], { stdio: 'ignore' })
    }
    for (let i = 0; i < 20 && !top().includes(APP_ID); i++) await sleep(500)
    if (!top().includes(APP_ID)) throw new Error('로그인 창에서 앱으로 돌아오지 않았다')
    await page.getByText(/로 로그인했습니다/).waitFor({ timeout: 20_000 })
    shot('login-done')
  })

  await step('다시 켜도 로그인 유지(Keystore)', async () => {
    const page = await launch()
    await page.getByText(/로 로그인했습니다/).waitFor({ timeout: 20_000 })
  }, true)

  await step('서버 집 편집', async () => {
    const page = await launch()
    await button(page, /예시 집 둘러보기/).click()
    await page.locator('.save').filter({ hasText: '저장됨' }).waitFor({ timeout: 30_000 })
    await page.getByLabel('집 이름').fill(title)
    await page.getByLabel('집 이름').press('Enter')
    await sleep(500)
    await button(page, '내 집 목록으로').click()
    await page.getByRole('button', { name: `${title} 서버로 옮기기` }).click()
    await page.getByRole('dialog').getByRole('button', { name: '옮기기', exact: true }).click()
    await page.getByText('서버로 옮겼습니다.').waitFor({ timeout: 40_000 })
    await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
    await live(page)
    await setCeiling(page, 2777)
    await sleep(500)
    await live(page)
    shot('server-edited')
  }, true)

  await step('백그라운드에서 돌아와 다시 연결', async () => {
    const page = await launch()
    await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
    await live(page)
    adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
    await sleep(2000)
    await options.restart()
    await sleep(2000)
    const again = await launch(false)
    shot('resumed')
    await live(again, 40_000)
    await setCeiling(again, 2666)
    await sleep(500)
    await live(again)
    shot('resumed-edited')
  }, true)

  await step('공유', async () => {
    const page = await launch()
    await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
    await live(page)
    await button(page, '메뉴').click()
    await button(page, '공유: 링크와 구성원').click()
    await button(page, '읽기 링크 만들기').click()
    const url = await page.locator('.share-created input').inputValue()
    if (!url.startsWith(`${options.server}/#share=`)) throw new Error(`공유 주소가 서버 출처가 아니다: ${url.slice(0, 40)}`)
    await button(page, '공유').click()
    await sleep(2500)
    shot('share-sheet')
    if (!/chooser|intentresolver|Resolver/i.test(top())) throw new Error(`공유 창이 뜨지 않았다: ${top()}`)
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
  }, true)

  await step('백업 저장', async () => {
    const page = await launch()
    await button(page, /예시 집 둘러보기/).click()
    await page.locator('.save').filter({ hasText: '저장됨' }).waitFor({ timeout: 30_000 })
    await button(page, '메뉴').click()
    await button(page, '백업 파일로 내보내기').click()
    await sleep(3000)
    shot('backup-sheet')
    if (!/chooser|intentresolver|Resolver/i.test(top())) throw new Error(`백업 공유 창이 뜨지 않았다: ${top()}`)
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
  })
  await device.close()
}
