import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 웹뷰로 바뀌는 동작은 platform을 거친다(요구사항 5장, M5-12 기준 1). 앱 코드가 브라우저 이동과 생명주기 이벤트를
 * 직접 쓰지 않는지 소스에서 확인한다. 주석은 지우고 본다.
 */
const src = resolve(import.meta.dirname, '../src')
const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).map((f) => join(src, f))

/** 주석을 지운다. 문자열 안의 '//'(주소)는 남긴다. */
const code = (text: string) => text.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/(^|[^:'"`\\])\/\/.*$/gm, '$1')

const FORBIDDEN: [RegExp, string][] = [
  [/\b(window|globalThis|self|top|parent|opener)\s*\.\s*open\s*\(/, 'window.open → platform.links.openExternal'],
  [/(?<![\w.])open\s*\(\s*['"`]?https?:/, '주소를 직접 여는 open'],
  [/\blocation\s*\.\s*(assign|replace)\s*\((?!\s*viewRouteOf\()/, 'location.assign·replace로 페이지 이동 → platform.auth.openLogin (같은 문서 안의 #경로 이동만 허용)'],
  [/\blocation\s*\.\s*href\s*=(?!=)/, 'location.href 대입'],
  [/\blocation\s*=(?!=)/, 'location 대입'],
  [/visibilitychange/, 'visibilitychange → platform.lifecycle'],
  [/['"`]pageshow['"`]/, 'pageshow → platform.lifecycle'],
  [/target\s*=\s*\{?\s*['"]_blank['"]/, '새 창 링크 → platform.links.openExternal'],
  [/\bdocument\s*\.\s*createElement\s*\(\s*['"]a['"]/, '링크를 만들어 누르는 내려받기 → platform.saver'],
  [/\bnavigator\s*\.\s*share\b|['"]share['"]\s+in\s+navigator/, 'Web Share → platform.links.shareLink'],
]

describe('앱은 웹뷰로 바뀌는 동작을 platform으로만 한다', () => {
  it('소스 파일을 찾았다', () => {
    expect(files.length).toBeGreaterThan(50)
    expect(files.some((f) => f.endsWith('main.tsx'))).toBe(true)
  })

  it('직접 창을 열거나 페이지를 옮기거나 생명주기 이벤트를 듣지 않는다', () => {
    const found: string[] = []
    for (const file of files) {
      const lines = code(readFileSync(file, 'utf8')).split('\n')
      lines.forEach((line, i) => {
        for (const [pattern, why] of FORBIDDEN) if (pattern.test(line)) found.push(`${relative(src, file)}:${i + 1} ${why}: ${line.trim()}`)
      })
    }
    expect(found).toEqual([])
  })

  it('검사식이 실제로 잡는다', () => {
    const caught = (line: string) => FORBIDDEN.some(([pattern]) => pattern.test(code(line)))
    for (const bad of ["window.open(url, '_blank')", "location.assign(api.loginUrl('/'))", "window.location.href = '/auth/login'", "location = 'https://x'",
      "document.location = '/x'", "top.location = '/x'", "self.location.assign('/x')", "globalThis.open('https://x')", "location.replace('/auth/login')", "document.addEventListener('visibilitychange', f)", "window.addEventListener('pageshow', f)",
      '<a href={u} target="_blank">', "const a = document.createElement('a')",
      'navigator.share({ url })', "'share' in navigator && f()"]) expect(caught(bad), bad).toBe(true)
    for (const ok of ['location.replace(viewRouteOf(spaceId))', 'location.hash = MEMOS_ROUTE', 'location.reload()', 'if (location.href === x) f()',
      "// location.assign('/x')", "const u = 'https://a.example/b' // window.open"]) expect(caught(ok), ok).toBe(false)
  })
})
