import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { collectLicenses } from '../build/licenses.ts'

const app = resolve(import.meta.dirname, '..')
const entries = collectLicenses(app)
const find = (name: string) => entries.find((e) => e.name === name)

describe('라이선스 고지', () => {
  it('모든 모듈이 실행할 때 쓰는 외부 패키지가 설치된 버전으로 들어 있다', () => {
    for (const module of ['app', 'drawing', 'editor-2d', 'floorplan', 'platform', 'renderer-3d', 'scene-core']) {
      const manifest = JSON.parse(readFileSync(resolve(app, '..', module, 'package.json'), 'utf8')) as { dependencies?: object; peerDependencies?: object }
      for (const name of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
        if (!name.startsWith('@home-renderer/')) expect(find(name), name).toBeDefined()
      }
    }
    expect(find('scheduler'), '의존성의 의존성').toBeDefined()
    expect(entries.some((e) => e.name.startsWith('@home-renderer/') || e.name === 'vite')).toBe(false)
  })

  it('항목마다 라이선스 이름과 전문, 소스를 구할 곳이 있다', () => {
    for (const entry of entries) {
      expect(entry.license, entry.name).toBeTruthy()
      expect(entry.source, entry.name).toMatch(/^https:\/\//)
      expect(entry.texts.every((t) => t.text.length > 200) && entry.texts.length > 0, entry.name).toBe(true)
    }
  })

  it('libheif는 LGPL과 GPL 전문, 원본 소스의 위치를 함께 보여준다', () => {
    const { license, note, texts } = find('libheif-js')!
    expect(license).toBe('LGPL-3.0')
    const text = texts.map((t) => t.text).join()
    expect(text).toContain('GNU LESSER GENERAL PUBLIC LICENSE')
    expect(text).toMatch(/^ +GNU GENERAL PUBLIC LICENSE\n +Version 3/m)
    expect(note).toContain('https://github.com/strukturag/libheif')
  })

  it('도면 PDF에 쓰는 글꼴 파일의 OFL 고지가 저작권 문구, 예약 이름과 함께 있다', () => {
    const font = find('Pretendard')!
    expect(font.license).toBe('OFL-1.1')
    const text = font.texts.map((t) => t.text).join()
    expect(text).toContain('Copyright (c) 2021, Kil Hyung-jin')
    expect(text).toContain('Reserved Font Name Pretendard')
    expect(text).toContain('SIL OPEN FONT LICENSE Version 1.1')
    expect(find('pdfkit')).toBeDefined()
  })

  it('PDF 처리기에 함께 든 글꼴과 처리기의 고지도 있다', () => {
    const files = find('pdfjs-dist')!.texts.map((t) => t.file)
    expect(files).toContain('standard_fonts/LICENSE_LIBERATION')
    expect(files).toContain('wasm/LICENSE_OPENJPEG')
  })

  it('번들에 든 패키지 폴더를 주면 그 패키지만 싣고, 싣지 않는 패키지 아래의 의존성은 계속 찾는다', () => {
    const folder = (name: string) => realpathSync(resolve(app, 'node_modules', name))
    const only = new Set([folder('react'), realpathSync(resolve(folder('react-dom'), '..', 'scheduler'))])
    expect(collectLicenses(app, only).map((e) => e.name)).toEqual(['react', 'scheduler'])
  })
})
