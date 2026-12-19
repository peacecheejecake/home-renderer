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

/** 앱이 실행할 때 쓰는 설치된 패키지 전부의 고지. 개발 도구는 넣지 않는다. */
export function collectLicenses(appFolder: string): LicenseEntry[] {
  const visited = new Set<string>()
  const entries: LicenseEntry[] = []
  const visit = (folder: string) => {
    if (visited.has(folder)) return
    visited.add(folder)
    const manifest = manifestOf(folder)
    if (!folder.startsWith(dirname(appFolder)) || folder.includes('node_modules')) {
      const files = licenseFiles(folder).sort((a, b) => a.length - b.length)
      const texts = files.map((file) => ({ file: relative(folder, file), text: readFileSync(file, 'utf8') }))
      const unique = texts.filter(({ text }, i) => texts.findIndex((t) => t.text === text) === i)
      if (!manifest.license) throw new Error(`${manifest.name}: 라이선스를 알 수 없습니다`)
      entries.push({
        name: manifest.name, version: manifest.version, license: manifest.license, source: sourceUrl(manifest),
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

/** 손으로 적은 목록은 의존성을 바꿀 때 낡으므로, 실행하거나 빌드할 때마다 설치된 패키지에서 만든다. */
export const licenses = (appFolder: string): Plugin => ({
  name: 'home-renderer-licenses',
  resolveId: (id) => (id === ID ? `\0${ID}` : null),
  load: (id) => (id === `\0${ID}` ? `export default ${JSON.stringify(collectLicenses(appFolder))}` : null),
})
