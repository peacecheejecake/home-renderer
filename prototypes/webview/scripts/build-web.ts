/**
 * 앱 빌드 결과를 www/에 옮기고 시제품에 필요한 것만 덧붙인다. 앱 소스는 고치지 않는다.
 * - 앱(packages/app) 빌드 → www/
 * - CSP: 에이전트 연결(ws://127.0.0.1:5310) 항목을 빼고 다리 서버 출처를 connect-src에 넣는다
 * - 시제품 판(web/proto.js)을 끼워 넣는다
 * - renderer-3d 데모 빌드 → www/measure/ (3D 하나·둘 측정)
 */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const here = resolve(import.meta.dirname, '..')
const repo = resolve(here, '../..')
const www = join(here, 'www')
const bridge = process.env.BRIDGE_ORIGIN ?? 'http://localhost:5337'
const scheme = process.env.APP_SCHEME ?? 'homerenderer-proto'

const run = (cmd: string, args: string[], cwd: string) => execFileSync(cmd, args, { cwd, stdio: 'inherit' })
const fill = (text: string) => text.replaceAll('__BRIDGE_ORIGIN__', bridge).replaceAll('__APP_SCHEME__', scheme)

run('pnpm', ['--filter', '@home-renderer/app', 'build'], repo)
rmSync(www, { recursive: true, force: true })
cpSync(join(repo, 'packages/app/dist'), www, { recursive: true })

const indexPath = join(www, 'index.html')
let index = readFileSync(indexPath, 'utf8')
const agentLink = ' ws://127.0.0.1:5310/app'
if (!index.includes(agentLink)) throw new Error('앱 CSP에서 에이전트 연결 항목을 찾지 못했다. vite.config.ts가 바뀌었는지 본다')
index = index.replace(agentLink, ` ${bridge}`)
index = index.replace('</head>', '    <script type="module" src="/proto/proto.js"></script>\n  </head>')
writeFileSync(indexPath, index)
mkdirSync(join(www, 'proto'), { recursive: true })
writeFileSync(join(www, 'proto/proto.js'), fill(readFileSync(join(here, 'web/proto.js'), 'utf8')))

// 3D 측정: renderer-3d 데모를 상대 경로로 빌드한다(window.demo로 장면과 시점을 바꾼다).
const renderer = join(repo, 'packages/renderer-3d')
run(join(renderer, 'node_modules/.bin/vite'), ['build', 'demo', '--config', 'vite.config.ts', '--outDir', join(www, 'measure'), '--emptyOutDir', '--base', './'], renderer)
const measurePath = join(www, 'measure/index.html')
writeFileSync(measurePath, readFileSync(measurePath, 'utf8').replace('</head>', '    <script type="module" src="./measure.js"></script>\n  </head>'))
writeFileSync(join(www, 'measure/measure.js'), fill(readFileSync(join(here, 'web/measure.js'), 'utf8')))
console.log(`www 준비됨 (다리 ${bridge}, 딥링크 ${scheme}://)`)
