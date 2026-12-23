import { expect, test } from '@playwright/test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * 브라우저 빌드 결과에 Claude 키나 Anthropic SDK가 없다(계획 M4 2.1, 요구사항 5.1). 키는 서버 환경 파일에만 있고
 * 브라우저는 서버의 /api/ai/* 만 부른다. test:browser가 먼저 빌드하므로 그 결과(dist)를 읽는다.
 */
const dist = resolve(import.meta.dirname, '../dist')

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : [path]
  })
}

test('빌드 결과에 키 모양 문자열과 Anthropic SDK 코드가 없다', () => {
  const texts = files(dist).filter((f) => /\.(js|mjs|css|html|json|txt|map)$/.test(f))
  expect(texts.some((f) => f.endsWith('.js'))).toBe(true)
  const banned: [string, RegExp][] = [
    ['키 모양 문자열', /sk-ant-[A-Za-z0-9_-]{8,}/],
    ['키 환경 변수', /ANTHROPIC_API_KEY/],
    ['SDK 패키지 이름', /@anthropic-ai\/sdk/],
    ['API 주소', /api\.anthropic\.com/],
    ['SDK의 버전 머리글', /anthropic-version/],
    ['SDK의 브라우저 허용 옵션', /dangerouslyAllowBrowser/],
  ]
  const found: string[] = []
  for (const file of texts) {
    const name = file.slice(dist.length + 1)
    const text = readFileSync(file, 'utf8')
    // 라이선스 고지도 예외로 두지 않는다. 고지에는 번들에 실제로 든 패키지만 실리므로 서버 전용인 SDK의 이름도 없어야 한다.
    for (const [what, pattern] of banned) {
      if (pattern.test(text)) found.push(`${name}: ${what}`)
    }
  }
  expect(found).toEqual([])
})

test('웹 빌드에는 앱 껍데기(M5-14)의 네이티브 플러그인 코드가 없다', () => {
  const scripts = files(dist).filter((f) => f.endsWith('.js'))
  // 앱 빌드에서만 불러오는 @home-renderer/platform/native와 Capacitor 플러그인 등록
  const found = scripts.filter((f) => /registerPlugin|SecureStore|LoginSession/.test(readFileSync(f, 'utf8')))
  expect(found.map((f) => f.slice(dist.length + 1))).toEqual([])
})
