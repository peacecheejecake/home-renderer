// M5-1b 시제품 판. 앱 빌드 결과(index.html)에 끼워 넣는다. 앱 코드는 고치지 않는다.
// 하는 일: 가짜 로그인 왕복(시스템 브라우저 → 딥링크 → 앱 세션), 저장 공간 상태, 측정 화면 열기.
// 번들러 없이 쓰려고 네이티브 다리 전역(window.Capacitor)의 nativePromise·addListener로 플러그인을 부른다.
// registerPlugin은 @capacitor/core(JS)에 있고 네이티브 다리에는 없다. 제품(M5-14)은 @capacitor/core를 번들에 넣는다.

const BRIDGE = '__BRIDGE_ORIGIN__'
const SCHEME = '__APP_SCHEME__'

const cap = window.Capacitor
const native = !!cap?.isNativePlatform?.()
const plugin = (name) => (native
  ? new Proxy({}, {
    get: (_, method) => (method === 'addListener'
      ? (event, callback) => cap.addListener(name, event, callback)
      : (options = {}) => cap.nativePromise(name, method, options)),
  })
  : null)
const App = plugin('App')
const Browser = plugin('Browser')
const Preferences = plugin('Preferences')

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)))
const sha256 = async (text) => b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))

/** 이 Mac에서 읽을 수 있게 다리 서버로 보낸다. 닿지 않아도 화면은 계속 쓴다. */
async function report(event, detail = {}) {
  const body = { event, platform: cap?.getPlatform?.() ?? 'web', ...detail }
  show(`${event} ${JSON.stringify(detail)}`)
  try {
    await fetch(`${BRIDGE}/proto/report`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  } catch {
    // 다리가 꺼져 있으면 화면에만 남긴다.
  }
}

// --- 판 ---
const panel = document.createElement('div')
panel.id = 'proto-panel'
panel.hidden = true
panel.innerHTML = `
  <p><b>시제품(M5-1b)</b> <button type="button" data-act="close">닫기</button></p>
  <p><button type="button" data-act="login">가짜 로그인</button>
     <button type="button" data-act="session">앱 세션 확인</button>
     <button type="button" data-act="logout">로그아웃</button></p>
  <p><button type="button" data-act="storage">저장 공간 상태</button>
     <button type="button" data-act="persist">지우지 않게 요청</button></p>
  <p><button type="button" data-act="measure1">측정: 3D 하나</button>
     <button type="button" data-act="measure2">측정: 3D 둘</button></p>
  <pre id="proto-log" aria-live="polite"></pre>`
const toggle = document.createElement('button')
toggle.id = 'proto-toggle'
toggle.type = 'button'
toggle.textContent = '시제품'
const style = document.createElement('style')
style.textContent = `
  #proto-toggle { position: fixed; right: 0; top: 45%; z-index: 99999; font: 11px system-ui; opacity: .6; padding: 4px 6px }
  #proto-panel { position: fixed; inset: auto 8px calc(40px + env(safe-area-inset-bottom)) 8px; z-index: 99999; background: #fff; border: 1px solid #94a3b8;
    border-radius: 10px; padding: 8px 12px; font: 14px system-ui; max-height: 60vh; overflow: auto; box-shadow: 0 4px 18px #0003 }
  #proto-panel button { min-height: 36px; margin: 2px }
  #proto-log { white-space: pre-wrap; font-size: 11px; max-height: 30vh; overflow: auto }`
function mount() {
  document.head.append(style)
  document.body.append(panel, toggle)
}
if (document.body) mount()
else document.addEventListener('DOMContentLoaded', mount)

function show(text) {
  const log = panel.querySelector('#proto-log')
  if (log) log.textContent = `${new Date().toLocaleTimeString()} ${text}\n${log.textContent}`.slice(0, 4000)
}

toggle.addEventListener('click', () => { panel.hidden = !panel.hidden })
panel.addEventListener('click', (e) => {
  const act = e.target.closest?.('button')?.dataset.act
  if (act) run(act).catch((error) => report('error', { act, message: String(error?.message ?? error) }))
})

// --- 로그인 ---
async function startLogin() {
  const verifier = random()
  const state = random()
  // 검증값은 이 기기에만 둔다. 시스템 브라우저에는 그 해시만 간다.
  sessionStorage.setItem('proto.login', JSON.stringify({ verifier, state }))
  const url = `${BRIDGE}/app-login/start?challenge=${await sha256(verifier)}&state=${state}`
  await report('login.open')
  if (Browser) await Browser.open({ url })
  else location.href = url
}

async function finishLogin(link) {
  const url = new URL(link)
  const pending = JSON.parse(sessionStorage.getItem('proto.login') ?? 'null')
  sessionStorage.removeItem('proto.login')
  if (!pending || url.searchParams.get('state') !== pending.state) {
    await report('login.callback.rejected', { reason: pending ? 'state' : 'no-attempt' })
    return
  }
  // SFSafariViewController·Custom Tab은 딥링크가 와도 열려 있을 수 있다.
  await Browser?.close().catch(() => {})
  const res = await fetch(`${BRIDGE}/app-login/token`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: url.searchParams.get('code'), verifier: pending.verifier }),
  })
  if (!res.ok) {
    await report('login.token.failed', { status: res.status })
    return
  }
  const { token } = await res.json()
  // 시제품은 Preferences(iOS UserDefaults, Android SharedPreferences)에 둔다. 제품은 Keychain·Keystore를 쓴다(M5-13).
  await Preferences?.set({ key: 'appSession', value: token })
  await report('login.token.ok')
  await checkSession()
}

async function token() {
  return (await Preferences?.get({ key: 'appSession' }))?.value ?? null
}

async function checkSession() {
  const t = await token()
  if (!t) {
    await report('session', { signedIn: false, reason: 'no-token' })
    return
  }
  const res = await fetch(`${BRIDGE}/app-login/session`, { headers: { authorization: `Bearer ${t}` } })
  const { user } = await res.json()
  await report('session', { signedIn: !!user, name: user?.name ?? null })
}

async function logout() {
  const t = await token()
  if (t) await fetch(`${BRIDGE}/app-login/logout`, { method: 'POST', headers: { authorization: `Bearer ${t}` } }).catch(() => {})
  await Preferences?.remove({ key: 'appSession' })
  await report('logout')
}

// --- 저장 공간 ---
function idbCount() {
  return new Promise((resolve) => {
    const req = indexedDB.open('home-renderer')
    req.onerror = () => resolve({ error: String(req.error) })
    req.onsuccess = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('documentBody')) {
        db.close()
        resolve({ homes: 0 })
        return
      }
      const keys = db.transaction('documentBody').objectStore('documentBody').getAllKeys()
      keys.onsuccess = () => {
        db.close()
        resolve({ homes: keys.result.filter((k) => String(k).startsWith('home:')).length })
      }
      keys.onerror = () => resolve({ error: String(keys.error) })
    }
  })
}

async function storage() {
  const s = navigator.storage
  const estimate = s?.estimate ? await s.estimate().catch((e) => ({ error: String(e) })) : null
  const persisted = s?.persisted ? await s.persisted().catch(() => null) : null
  await report('storage', {
    origin: location.origin, ...(await idbCount()), persisted,
    usage: estimate?.usage ?? null, quota: estimate?.quota ?? null, userAgent: navigator.userAgent,
  })
}

async function persist() {
  const result = navigator.storage?.persist ? await navigator.storage.persist().catch((e) => String(e)) : 'unsupported'
  await report('storage.persist', { result })
}

async function run(act, params = new URLSearchParams()) {
  if (act === 'close') panel.hidden = true
  else if (act === 'login') await startLogin()
  else if (act === 'session') await checkSession()
  else if (act === 'logout') await logout()
  else if (act === 'storage') await storage()
  else if (act === 'persist') await persist()
  else if (act === 'measure1' || act === 'measure2') {
    const views = act === 'measure1' ? 1 : 2
    const seconds = params.get('seconds') ?? '20'
    location.href = `/measure/index.html?views=${views}&seconds=${seconds}${views === 2 ? '&pair' : ''}`
  } else await report('unknown', { act })
}

// 딥링크: 로그인 콜백과, 이 Mac에서 시험을 움직이는 명령(homerenderer-proto://proto/<act>)
async function onLink(link) {
  if (!link || !link.startsWith(`${SCHEME}://`)) return
  const url = new URL(link)
  if (url.host === 'auth') await finishLogin(link)
  else if (url.host === 'proto') await run(url.pathname.replace(/^\//, ''), url.searchParams)
}
if (App) {
  App.addListener('appUrlOpen', ({ url }) => { onLink(url).catch((error) => report('error', { message: String(error?.message ?? error) })) })
  App.addListener('pause', () => report('lifecycle', { state: 'pause' }))
  App.addListener('resume', () => report('lifecycle', { state: 'resume' }))
  App.getLaunchUrl().then((r) => onLink(r?.url)).catch(() => {})
}
report('ready', { native, origin: location.origin })
