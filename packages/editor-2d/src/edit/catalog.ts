import type { Fixture, Opening, Size } from '@home-renderer/scene-core'

export type OpeningKind = Opening['kind']
export type FixtureKind = Fixture['kind']

/** 놓을 때의 기본 크기(mm). 국내 주택에서 흔한 값이며, 놓은 뒤에 바꿀 수 있다. */
export const openingCatalog: Record<OpeningKind, { label: string; width: number; height: number; sillHeight: number }> = {
  door: { label: '문', width: 900, height: 2100, sillHeight: 0 },
  'sliding-door': { label: '미닫이문', width: 1600, height: 2100, sillHeight: 0 },
  window: { label: '창', width: 1500, height: 1200, sillHeight: 900 },
  passage: { label: '개구부', width: 900, height: 2100, sillHeight: 0 },
}

export const fixtureCatalog: Record<FixtureKind, { label: string; size: Size }> = {
  'kitchen-counter': { label: '싱크대', size: { width: 1800, depth: 600, height: 850 } },
  'tall-cabinet': { label: '키큰장', size: { width: 600, depth: 600, height: 2100 } },
  toilet: { label: '변기', size: { width: 400, depth: 700, height: 750 } },
  washbasin: { label: '세면대', size: { width: 600, depth: 480, height: 850 } },
  bathtub: { label: '욕조', size: { width: 1500, depth: 700, height: 550 } },
  'shower-partition': { label: '샤워 칸막이', size: { width: 900, depth: 10, height: 2000 } },
  'built-in-storage': { label: '붙박이장', size: { width: 1800, depth: 600, height: 2100 } },
  other: { label: '기타 설비', size: { width: 600, depth: 600, height: 800 } },
}

/** 받침이 있으면 앞의 조사, 없으면 뒤의 조사를 붙인다. 한글로 끝나지 않으면 둘 다 적는다. */
export function withParticle(word: string, closed: string, open: string): string {
  const code = word.charCodeAt(word.length - 1) - 0xac00
  if (!(code >= 0 && code <= 11171)) return `${word}${closed}(${open})`
  return word + (code % 28 > 0 ? closed : open)
}
