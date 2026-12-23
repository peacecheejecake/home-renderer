import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { Plugin } from 'vite'
import type { LicenseEntry } from '../src/licenses.ts'

interface Manifest {
  name: string
  version: string
  license?: string
  repository?: string | { url?: string }
  homepage?: string
  author?: string | { name?: string }
  dependencies?: Record<string, string>
  /** 우리 모듈이 npm 패키지가 아닌 파일(글꼴 등)을 함께 배포할 때 그 고지. file은 모듈 폴더 기준 경로다. */
  bundledLicenses?: { name: string; version: string; license: string; source: string; file: string }[]
}

const manifestOf = (folder: string) => JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as Manifest

/** Node와 같은 순서로 위쪽 폴더의 node_modules를 찾는다. */
function findPackage(from: string, name: string): string | null {
  for (let folder = from; ; folder = dirname(folder)) {
    const found = join(folder, 'node_modules', name)
    if (existsSync(join(found, 'package.json'))) return realpathSync(found)
    if (folder === dirname(folder)) return null
  }
}

/** 안에 함께 든 글꼴이나 처리기의 고지는 하위 폴더에 따로 있다. */
function licenseFiles(folder: string, depth = 3): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return depth > 0 && entry.name !== 'node_modules' ? licenseFiles(path, depth - 1) : []
    return /^(licen[cs]e|copying|notice)/i.test(entry.name) ? [path] : []
  })
}

function sourceUrl({ repository, homepage }: Manifest): string {
  const url = typeof repository === 'string' ? repository : repository?.url
  if (!url) return homepage ?? ''
  if (/^[\w.-]+\/[\w.-]+$/.test(url)) return `https://github.com/${url}`
  // npm의 줄임 표기(github:소유자/저장소). @anthropic-ai/sdk가 이렇게 적는다.
  if (/^github:[\w.-]+\/[\w.-]+$/.test(url)) return `https://github.com/${url.slice('github:'.length)}`
  return url.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/^(ssh:\/\/)?git@github\.com[:/]/, 'https://github.com/').replace(/\.git$/, '')
}

/** 저장소·홈페이지를 적지 않은 패키지(@capacitor/synapse)는 배포된 소스가 있는 npm 쪽을 가리킨다. */
function npmPage({ name, version }: Manifest): string {
  return `https://www.npmjs.com/package/${name}/v/${version}`
}

/** 패키지 정보만으로는 알 수 없는 것: wasm에 함께 컴파일된 라이브러리와, LGPL이 요구하는 교체 방법 */
const notes: Record<string, string> = {
  'libheif-js': [
    'HEIC 이미지를 읽는 데 쓰는 libheif와 libde265를 WebAssembly로 만든 것입니다. 둘 다 LGPL-3.0입니다.',
    '이 앱은 배포된 libheif.js와 libheif.wasm 파일을 고치지 않고, 앱의 코드와 합치지 않은 별도 파일로 제공합니다. 두 파일을 직접 만든 호환되는 파일로 바꿔 쓸 수 있습니다.',
    '원본 소스: https://github.com/strukturag/libheif , https://github.com/strukturag/libde265',
    'WebAssembly로 만드는 방법: https://github.com/catdad-experiments/libheif-js',
  ].join('\n'),
}

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`

/** 라이선스 파일을 빼고 배포한 패키지가 있다. MIT는 전문을 함께 보여야 하므로 표준 문구로 채운다. */
function standardText({ name, license, author }: Manifest): string {
  if (license !== 'MIT') throw new Error(`${name}: 라이선스 전문이 없습니다`)
  const owner = typeof author === 'string' ? author : author?.name
  return `MIT License\n\nCopyright (c) ${owner ?? `${name} contributors`}\n\n${MIT}`
}

/**
 * 앱이 실행할 때 쓰는 설치된 패키지의 고지. 개발 도구는 넣지 않는다.
 * only를 주면 그 패키지 폴더(실제 경로)에 든 것만 싣는다. 의존성은 끝까지 따라가므로 싣지 않는 패키지 아래의 패키지도 들어갈 수 있다.
 */
export function collectLicenses(appFolder: string, only?: ReadonlySet<string>): LicenseEntry[] {
  const visited = new Set<string>()
  const entries: LicenseEntry[] = []
  const visit = (folder: string) => {
    if (visited.has(folder)) return
    visited.add(folder)
    const manifest = manifestOf(folder)
    if (only && !only.has(folder)) {
      // 번들에 없는 패키지는 싣지 않고, 그 아래의 의존성만 따라간다.
    } else if (!folder.startsWith(dirname(appFolder)) || folder.includes('node_modules')) {
      const files = licenseFiles(folder).sort((a, b) => a.length - b.length)
      const texts = files.map((file) => ({ file: relative(folder, file), text: readFileSync(file, 'utf8') }))
      const unique = texts.filter(({ text }, i) => texts.findIndex((t) => t.text === text) === i)
      if (!manifest.license) throw new Error(`${manifest.name}: 라이선스를 알 수 없습니다`)
      entries.push({
        name: manifest.name, version: manifest.version, license: manifest.license, source: sourceUrl(manifest) || npmPage(manifest),
        ...(notes[manifest.name] && { note: notes[manifest.name]! }),
        texts: unique.length > 0 ? unique : [{ file: 'LICENSE', text: standardText(manifest) }],
      })
    } else {
      for (const { file, ...bundled } of manifest.bundledLicenses ?? []) {
        entries.push({ ...bundled, texts: [{ file: file.split('/').at(-1)!, text: readFileSync(join(folder, file), 'utf8') }] })
      }
    }
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (name.startsWith('@types/')) continue
      const found = findPackage(folder, name)
      if (!found) throw new Error(`${manifest.name}이(가) 쓰는 ${name}을(를) 찾지 못했습니다`)
      visit(found)
    }
  }
  visit(realpathSync(appFolder))
  return entries.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
}

const ID = 'virtual:licenses'
const PLACEHOLDER = '__HOME_RENDERER_LICENSES__'

/** 모듈 파일이 든 패키지의 폴더. 이름이 없는 package.json(type만 적은 하위 폴더 등)은 건너뛴다. */
function packageFolderOf(file: string): string | null {
  for (let folder = dirname(file); ; folder = dirname(folder)) {
    const manifest = join(folder, 'package.json')
    if (existsSync(manifest) && (JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }).name) return realpathSync(folder)
    if (folder === dirname(folder)) return null
  }
}

/**
 * 손으로 적은 목록은 의존성을 바꿀 때 낡으므로, 실행하거나 빌드할 때마다 설치된 패키지에서 만든다.
 * 빌드에서는 브라우저 번들에 실제로 들어간 패키지만 싣는다. 앱이 서버 모듈의 일부(memo-client 등)를 쓰므로
 * package.json만 따라가면 Anthropic SDK 같은 서버 전용 패키지까지 들어간다. 불러오는 동안에는 번들의 모듈이
 * 다 정해지지 않으므로 자리표시 문자열을 두었다가, 모듈이 다 모인 뒤(buildEnd) 청크를 낼 때 바꾼다.
 * 개발 서버에서는 번들이 없으므로 전부 싣는다.
 */
export const licenses = (appFolder: string): Plugin => {
  let build = false
  let bundled: LicenseEntry[] | null = null
  return {
    name: 'home-renderer-licenses',
    configResolved: (config) => { build = config.command === 'build' },
    resolveId: (id) => (id === ID ? `\0${ID}` : null),
    load: (id) => {
      if (id !== `\0${ID}`) return null
      return `export default ${build ? JSON.stringify(PLACEHOLDER) : JSON.stringify(collectLicenses(appFolder))}`
    },
    buildEnd() {
      if (!build) return
      const folders = new Set<string>()
      for (const id of this.getModuleIds()) {
        if (id.startsWith('\0')) continue
        const file = id.split('?')[0]!
        if (!existsSync(file)) continue
        const folder = packageFolderOf(file)
        if (folder) folders.add(folder)
      }
      bundled = collectLicenses(appFolder, folders)
    },
    renderChunk(code) {
      if (!code.includes(PLACEHOLDER)) return null
      if (!bundled) throw new Error('라이선스 고지를 만들기 전에 청크를 냈습니다')
      return { code: code.replace(new RegExp(`(["'\`])${PLACEHOLDER}\\1`, 'g'), () => JSON.stringify(bundled)), map: null }
    },
  }
}
