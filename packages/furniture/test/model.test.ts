import {
  addEntity, applyChanges, emptyScene, furnitureVersionId, partSolids, partsSchema, placeFurniture, type Size,
} from '@home-renderer/scene-core'
import { describe, expect, it } from 'vitest'
import {
  FurnitureError, applyUpdate, checkItem, combinationName, confirmDimensions, createItem, defaultShape, findFits,
  itemFromVersion, listVariants, makeVersion, missingDimensions, normalizeText, optionUsage, parseItem, parseLength,
  resolveVariant, searchLibrary, shapeKinds, shapeParts, unusualLengths, usualRanges,
  type FurnitureItem, type ItemUpdate, type Selection,
} from '../src/index.ts'

const user = (item: FurnitureItem, update: ItemUpdate) => applyUpdate(item, update).item
const errorCode = (fn: () => unknown) => {
  try {
    fn()
  } catch (error) {
    if (error instanceof FurnitureError) return error.code
    throw error
  }
  return 'OK'
}

/** 아일랜드 식탁: 너비 5종, 상판 재질에 따라 높이 900 또는 890, 높이 옵션(낮은 형) */
function islandTable(): FurnitureItem {
  return user(createItem({ id: 'island', name: '아일랜드 식탁', category: 'table', sizing: 'fixed' }), {
    size: { depth: { mm: 750 }, height: { mm: 900 } },
    options: [
      { id: 'w', name: '너비', type: 'dimension', axis: 'width', values: [1200, 1400, 1600, 1800, 2000] },
      { id: 'top', name: '상판', type: 'choice', values: [
        { id: 'wood', name: '원목', color: '#8b5a2b' }, { id: 'ceramic', name: '세라믹 화이트', color: '#f5f5f0' }] },
      { id: 'leg', name: '높이', type: 'choice', values: [{ id: 'std', name: '기본' }, { id: 'low', name: '낮은 형' }] },
    ],
    rules: [
      { id: 'ceramic-h', type: 'set', axis: 'height', value: 890, when: [{ option: 'top', values: ['ceramic'] }] },
      { id: 'low-h', type: 'add', axis: 'height', value: -170, when: [{ option: 'leg', values: ['low'] }] },
      { id: 'no-2000-ceramic', type: 'exclude', when: [{ option: 'w', values: [2000] }, { option: 'top', values: ['ceramic'] }] },
    ],
  })
}

describe('초안과 빠진 치수 (기준 2)', () => {
  it('이름만으로 초안을 만들고 저장 형식에 맞는다', () => {
    const draft = createItem({ id: 'd', name: '  클로이 소파 ' })
    expect(draft.name).toBe('클로이 소파')
    expect(parseItem(JSON.parse(JSON.stringify(draft)))).toEqual(draft)
    expect(checkItem(draft).map((i) => [i.code, i.blocking])).toEqual([['DRAFT', false]])
  })

  it('빈 이름은 거절한다', () => {
    expect(errorCode(() => createItem({ id: 'd', name: '   ' }))).toBe('INVALID')
  })

  it('치수가 빠지면 놓을 수 없고 무엇이 없는지 알린다', () => {
    const draft = user(createItem({ id: 'd', name: '소파', category: 'sofa' }), { size: { width: { mm: 1890 } } })
    expect(missingDimensions(draft)).toEqual(['depth', 'height'])
    expect(() => makeVersion(draft)).toThrow(/깊이, 높이/)
    expect(errorCode(() => makeVersion(draft))).toBe('MISSING_DIMENSIONS')
  })

  it('치수마다 확정·추정과 출처가 남는다', () => {
    let item = createItem({ id: 'd', name: '서랍장', category: 'drawers' })
    item = applyUpdate(item, { size: { width: { mm: 800 }, depth: { mm: 480, estimated: true } } }, { source: 'ai' }).item
    item = user(item, { size: { height: { mm: 1400 } } })
    expect(item.size).toEqual({
      width: { mm: 800, source: 'ai', estimated: false },
      depth: { mm: 480, source: 'ai', estimated: true },
      height: { mm: 1400, source: 'user', estimated: false },
    })
    const variant = resolveVariant(item)
    expect(variant.estimated).toEqual({ width: false, depth: true, height: false })
    expect(variant.needsCheck).toEqual(['width', 'depth'])
    const confirmed = confirmDimensions(item, ['width'])
    expect(confirmed.size.width).toEqual({ mm: 800, source: 'user', estimated: false })
    expect(resolveVariant(confirmed).needsCheck).toEqual(['depth'])
    expect(makeVersion(item).estimated).toEqual({ width: false, depth: true, height: false })
  })
})

describe('옵션과 규칙 (기준 3)', () => {
  it('상판 재질에 따라 높이 900 또는 890', () => {
    const item = islandTable()
    expect(resolveVariant(item, { top: 'wood' }).size).toEqual({ width: 1200, depth: 750, height: 900 })
    expect(resolveVariant(item, { top: 'ceramic' }).size).toEqual({ width: 1200, depth: 750, height: 890 })
  })

  it('너비 5종과 높이 옵션이 함께 된다', () => {
    const item = islandTable()
    expect(resolveVariant(item, { w: 1800, top: 'ceramic', leg: 'low' }).size).toEqual({ width: 1800, depth: 750, height: 720 })
    const { variants, truncated } = listVariants(item)
    expect(truncated).toBe(false)
    // 5 × 2 × 2 = 20, 그중 너비 2000의 세라믹 두 가지가 없다.
    expect(variants).toHaveLength(18)
    expect(new Set(variants.map((v) => v.size.width))).toEqual(new Set([1200, 1400, 1600, 1800, 2000]))
    expect(checkItem(item)).toEqual([])
  })

  it('없는 조합은 조합 이름과 함께 알린다', () => {
    const item = islandTable()
    expect(errorCode(() => resolveVariant(item, { w: 2000, top: 'ceramic' }))).toBe('EXCLUDED')
    expect(() => resolveVariant(item, { w: 2000, top: 'ceramic' })).toThrow('너비 2000 · 상판 세라믹 화이트 · 높이 기본')
  })

  it('부딪치는 규칙을 조합 이름과 함께 알리고, 없는 조합에서 부딪치는 것은 문제로 보지 않는다', () => {
    const item = user(islandTable(), {
      rules: [
        ...islandTable().rules,
        { id: 'wide-h', type: 'set', axis: 'height', value: 910, when: [{ option: 'w', values: [1800, 2000] }] },
      ],
    })
    const issues = checkItem(item).filter((i) => i.code === 'RULE_CONFLICT')
    expect(issues).toHaveLength(1)
    expect(issues[0]!.blocking).toBe(true)
    expect(issues[0]!.rules!.sort()).toEqual(['ceramic-h', 'wide-h'])
    expect(issues[0]!.combination!.name).toBe('너비 1800 · 상판 세라믹 화이트 · 높이 기본')
    expect(errorCode(() => resolveVariant(item, { w: 1800, top: 'ceramic' }))).toBe('RULE_CONFLICT')
    // 2000 세라믹은 없는 조합이라 부딪쳐도 문제가 아니다.
    expect(errorCode(() => resolveVariant(item, { w: 2000, top: 'ceramic' }))).toBe('EXCLUDED')
    // 같은 값을 정하는 두 규칙은 부딪치지 않는다.
    const agree = user(item, { rules: item.rules.map((r) => (r.id === 'wide-h' ? { ...r, value: 890 } : r)) })
    expect(checkItem(agree).filter((i) => i.code === 'RULE_CONFLICT')).toEqual([])
  })

  it('없는 옵션이나 값을 가리키는 규칙, 모두 막힌 조합, 놓을 수 없는 저장 변형을 알린다', () => {
    const item = user(islandTable(), {
      rules: [
        { id: 'ghost', type: 'exclude', when: [{ option: 'nope', values: ['x'] }] },
        { id: 'stale', type: 'exclude', when: [{ option: 'top', values: ['marble'] }] },
      ],
      variants: [{ id: 'v1', selection: { w: 1500 } }],
    })
    const codes = checkItem(item).map((i) => i.code)
    expect(codes).toContain('UNKNOWN_REFERENCE')
    expect(checkItem(item).filter((i) => i.code === 'UNKNOWN_REFERENCE')).toHaveLength(3)
    const blocked = user(islandTable(), { rules: [{ id: 'all', type: 'exclude', when: [{ option: 'leg', values: ['std', 'low'] }] }] })
    expect(checkItem(blocked).map((i) => i.code)).toEqual(['NO_COMBINATION'])
    const excludedVariant = user(islandTable(), { variants: [{ id: 'v', name: '세라믹 2000', selection: { w: 2000, top: 'ceramic' } }] })
    expect(checkItem(excludedVariant).map((i) => i.code)).toEqual(['INVALID_VARIANT'])
  })

  it('옵션 값을 쓰는 규칙과 저장한 변형을 찾는다', () => {
    const item = user(islandTable(), { variants: [{ id: 'v1', selection: { top: 'ceramic' } }, { id: 'v2', selection: { w: 1400 } }] })
    expect(optionUsage(item, 'top', 'ceramic')).toEqual({ rules: ['ceramic-h', 'no-2000-ceramic'], variants: ['v1'] })
    // v2는 상판을 고르지 않아 기본값(원목)을 쓴다.
    expect(optionUsage(item, 'top', 'wood')).toEqual({ rules: [], variants: ['v2'] })
    expect(optionUsage(item, 'w')).toEqual({ rules: ['no-2000-ceramic'], variants: ['v1', 'v2'] })
  })

  it('규칙으로 더해 0 이하가 되는 조합을 막는다', () => {
    const item = user(islandTable(), {
      rules: [{ id: 'neg', type: 'add', axis: 'depth', value: -750, when: [{ option: 'leg', values: ['low'] }] }],
    })
    expect(checkItem(item).map((i) => i.code)).toEqual(['NON_POSITIVE'])
    expect(errorCode(() => resolveVariant(item, { leg: 'low' }))).toBe('RULE_CONFLICT')
  })

  it('조합이 너무 많으면 모두 확인하지 못했다고 알린다', () => {
    const options = Array.from({ length: 4 }, (_, i) => ({
      id: `c${i}`, name: `선택${i}`, type: 'choice' as const,
      values: Array.from({ length: 30 }, (_, j) => ({ id: `v${j}`, name: `값${j}` })),
    }))
    const item = user(islandTable(), {
      options,
      rules: options.map((o) => ({ id: `r-${o.id}`, type: 'exclude' as const, when: [{ option: o.id, values: ['v0'] }] })),
    })
    expect(checkItem(item).map((i) => i.code)).toContain('TOO_COMPLEX')
  })
})

describe('치수 방식 (기준 4)', () => {
  it('고정은 등록된 치수 말고는 거절한다', () => {
    const item = islandTable()
    expect(errorCode(() => resolveVariant(item, { w: 1500 }))).toBe('NOT_REGISTERED')
    expect(errorCode(() => resolveVariant(item, { nope: 1 }))).toBe('NOT_REGISTERED')
    const withRange = user(item, { options: [...item.options, { id: 'd', name: '깊이', type: 'range', axis: 'depth', min: 600, max: 900, step: 50 }] })
    expect(checkItem(withRange).map((i) => i.code)).toContain('RANGE_NOT_ALLOWED')
  })

  it('늘이기는 범위와 간격 안의 값만 받는다', () => {
    const item = user(createItem({ id: 's', name: '맞춤 책상', category: 'desk', sizing: 'stretch' }), {
      size: { depth: { mm: 700 }, height: { mm: 720 } },
      options: [{ id: 'w', name: '너비', type: 'range', axis: 'width', min: 800, max: 2000, step: 100 }],
    })
    expect(checkItem(item)).toEqual([])
    expect(resolveVariant(item).size.width).toBe(800)
    expect(resolveVariant(item, { w: 1300 }).size.width).toBe(1300)
    for (const w of [750, 1350, 2100, 1300.5]) expect(errorCode(() => resolveVariant(item, { w }))).toBe('NOT_REGISTERED')
    const ruled = user(item, { rules: [{ id: 'r', type: 'exclude', when: [{ option: 'w', values: [900] }] }] })
    expect(checkItem(ruled).map((i) => i.code)).toContain('RANGE_CONDITION')
  })

  it('모듈은 개수만큼 너비가 정해지고 부품도 개수만큼 늘어선다', () => {
    const item = user(createItem({ id: 'm', name: '모듈 소파', category: 'sofa', sizing: 'module' }), {
      size: { depth: { mm: 950 }, height: { mm: 800 } },
      options: [{ id: 'n', name: '모듈', type: 'module', width: 700, counts: [2, 3, 4] }],
    })
    expect(checkItem(item)).toEqual([])
    expect(resolveVariant(item, { n: 3 }).size.width).toBe(2100)
    expect(errorCode(() => resolveVariant(item, { n: 5 }))).toBe('NOT_REGISTERED')
    const version = makeVersion(item, { n: 4 })
    expect(version.size.width).toBe(2800)
    const repeat = version.parts!.find((p) => p.type === 'repeat')
    expect(repeat && repeat.type === 'repeat' && repeat.count).toBe(4)
    expect(partSolids(version.parts, version.size).filter((s) => s.name === '방석')).toHaveLength(4)
    // 모듈 방식에 너비 옵션을 더하면 너비를 정하는 옵션이 둘이다.
    const doubled = user(item, { options: [...item.options, { id: 'w', name: '너비', type: 'dimension', axis: 'width', values: [1000] }] })
    expect(checkItem(doubled).map((i) => i.code)).toEqual(['DUPLICATE_AXIS'])
    const noModule = user(item, { options: [] })
    expect(checkItem(noModule).map((i) => i.code)).toEqual(['MODULE_REQUIRED', 'DRAFT'])
    const elsewhere = user(item, { sizing: 'fixed' })
    expect(checkItem(elsewhere).map((i) => i.code)).toEqual(['MODULE_NOT_ALLOWED'])
  })
})

describe('단위 (기준 5)', () => {
  it('mm와 cm를 받아 mm 정수로 바꾼다', () => {
    expect(parseLength('206', 'cm')).toEqual({ ok: true, mm: 2060 })
    expect(parseLength('80.5', 'cm')).toEqual({ ok: true, mm: 805 })
    expect(parseLength('1,890', 'mm')).toEqual({ ok: true, mm: 1890 })
    expect(parseLength('1890mm', 'cm')).toEqual({ ok: true, mm: 1890 })
    expect(parseLength('98 cm')).toEqual({ ok: true, mm: 980 })
    expect(parseLength('1.2m')).toEqual({ ok: true, mm: 1200 })
    expect(parseLength(750, 'mm')).toEqual({ ok: true, mm: 750 })
  })

  it('단위를 모르면 묻고, mm보다 작은 자리와 잘못된 값은 거절한다', () => {
    expect(parseLength('206')).toMatchObject({ ok: false, reason: 'NEEDS_UNIT' })
    for (const [text, unit] of [['120.5', 'mm'], ['20.25', 'cm'], ['abc', 'mm'], ['0', 'mm'], ['-5', 'mm'], ['', 'cm'], ['99999999', 'mm']] as const) {
      expect(parseLength(text, unit)).toMatchObject({ ok: false, reason: 'INVALID' })
    }
  })

  it('206×98×80 소파는 세 치수를 모두 되묻고 값을 바꾸지 않는다', () => {
    const size = { width: 206, depth: 98, height: 80 }
    const questions = unusualLengths('sofa', size)
    expect(questions.map((q) => [q.axis, q.problem, q.suggestion])).toEqual([
      ['width', 'small', 2060], ['depth', 'small', 980], ['height', 'small', 800],
    ])
    expect(size).toEqual({ width: 206, depth: 98, height: 80 })
    expect(unusualLengths('sofa', { width: 2060, depth: 980, height: 800 })).toEqual([])
    expect(unusualLengths('sofa', { width: 18900 })).toMatchObject([{ axis: 'width', problem: 'large', suggestion: 1890 }])
  })

  it('모든 종류의 흔한 범위가 앞뒤가 맞는다', () => {
    for (const ranges of Object.values(usualRanges)) {
      for (const [low, high] of Object.values(ranges)) expect(low).toBeLessThan(high)
    }
  })
})

describe('검색 (기준 6)', () => {
  const library = () => [
    islandTable(),
    user(createItem({ id: 'kai', name: '카이 3인 소파', category: 'sofa' }), {
      size: { width: { mm: 1890 }, depth: { mm: 800 }, height: { mm: 690 } },
      options: [{ id: 'c', name: '색상', type: 'choice', values: [
        { id: 'g', name: '그레이', color: '#808080' }, { id: 'b', name: '베이지', color: '#d8c8a8' }] }],
    }),
    createItem({ id: 'chloe', name: 'Chloe 소파', category: 'sofa' }),
    user(createItem({ id: 'bali', name: '발리 5단 서랍장', category: 'drawers' }), {
      size: { width: { mm: 800 }, depth: { mm: 480 }, height: { mm: 1400 } }, color: '#ffffff',
    }),
  ]

  it('이름은 자모가 풀린 글자, 띄어쓰기, 대소문자와 관계없이 찾는다', () => {
    const nfd = '카이 소파'.normalize('NFD')
    expect(nfd).not.toBe('카이 소파')
    expect(normalizeText(nfd)).toBe('카이소파')
    const ids = (text: string) => searchLibrary(library(), { text }).hits.map((h) => h.item.id)
    expect(ids('카이3인'.normalize('NFD'))).toEqual(['kai'])
    expect(ids('chloe')).toEqual(['chloe'])
    expect(ids('CHLOE 소 파')).toEqual(['chloe'])
    expect(ids('소파')).toEqual(['kai', 'chloe'])
  })

  it('종류로 찾는다', () => {
    expect(searchLibrary(library(), { category: 'drawers' }).hits.map((h) => h.item.id)).toEqual(['bali'])
    expect(searchLibrary(library(), { category: ['sofa', 'table'] }).hits.map((h) => h.item.id)).toEqual(['island', 'kai', 'chloe'])
  })

  it('치수와 색은 한 조합이 모두 만족해야 한다', () => {
    const search = (query: Parameters<typeof searchLibrary>[1]) => searchLibrary(library(), query).hits
    // 너비 2000은 원목만 있다. 세라믹(흰색)인 2000은 없다.
    expect(search({ size: { width: { min: 2000 } }, color: '#f5f5f0' })).toEqual([])
    const wood = search({ size: { width: { min: 2000 } }, color: '원목' })
    expect(wood.map((h) => [h.item.id, h.variant!.selection.w, h.variant!.selection.top])).toEqual([['island', 2000, 'wood']])
    const white = search({ color: '#fffffe' }).map((h) => h.item.id)
    expect(white).toEqual(['island', 'bali'])
    expect(search({ color: '베이지' }).map((h) => h.item.id)).toEqual(['kai'])
    // 치수가 없는 가구는 치수 조건에 걸리지 않는다.
    expect(search({ size: { height: { max: 5000 } } }).map((h) => h.item.id)).toEqual(['island', 'kai', 'bali'])
    // 높이 720은 세라믹 낮은 형뿐이다(890 - 170). 원목 낮은 형은 730이다.
    const low = search({ size: { height: { min: 715, max: 725 } } })
    expect(low.map((h) => [h.variant!.size.height, h.variant!.selection.top, h.variant!.selection.leg])).toEqual([[720, 'ceramic', 'low']])
  })

  it('범위 옵션은 조건에 맞는 값을 고른다', () => {
    const desk = user(createItem({ id: 's', name: '맞춤 책상', category: 'desk', sizing: 'stretch' }), {
      size: { depth: { mm: 700 }, height: { mm: 720 } },
      options: [{ id: 'w', name: '너비', type: 'range', axis: 'width', min: 800, max: 2000, step: 100 }],
    })
    expect(searchLibrary([desk], { size: { width: { min: 1250, max: 1380 } } }).hits[0]!.variant!.size.width).toBe(1300)
    expect(searchLibrary([desk], { size: { width: { min: 1210, max: 1290 } } }).hits).toEqual([])
    expect(searchLibrary([desk], { size: { width: { min: 2100 } } }).hits).toEqual([])
  })
})

describe('빈 공간에 들어가는 가구 (기준 7)', () => {
  const sofa = (id: string, size: Size) => user(createItem({ id, name: id, category: 'sofa' }), {
    size: { width: { mm: size.width }, depth: { mm: size.depth }, height: { mm: size.height } },
  })

  it('들어가는 조합과 90도 회전을 알린다', () => {
    const result = findFits([islandTable()], { space: { width: 1700, depth: 900, height: 2400 } })
    const widths = result.fits[0]!.variants.map((v) => [v.size.width, v.rotated])
    expect(widths.every(([, rotated]) => rotated === false)).toBe(true)
    expect(new Set(widths.map(([w]) => w))).toEqual(new Set([1200, 1400, 1600]))
    // 세로로 긴 자리에서는 돌려야 들어간다.
    const turned = findFits([islandTable()], { space: { width: 800, depth: 1500, height: 2400 } })
    expect(turned.fits[0]!.variants.map((v) => [v.size.width, v.rotated])).toEqual(
      expect.arrayContaining([[1200, true], [1400, true]]))
    expect(turned.fits[0]!.variants.every((v) => v.rotated && v.size.width <= 1500 && v.size.depth <= 800)).toBe(true)
  })

  it('여유 치수를 빼고, 높이도 본다', () => {
    const items = [sofa('a', { width: 1890, depth: 800, height: 690 })]
    expect(findFits(items, { space: { width: 1900, depth: 900, height: 700 } }).fits).toHaveLength(1)
    expect(findFits(items, { space: { width: 1900, depth: 900, height: 700 }, margin: { width: 20 } }).fits).toEqual([])
    expect(findFits(items, { space: { width: 1900, depth: 900, height: 680 } }).fits).toEqual([])
  })

  it('치수가 없는 가구는 빼고 그 수를 알린다', () => {
    const items = [sofa('a', { width: 1000, depth: 800, height: 700 }), createItem({ id: 'x', name: '치수 없음' }), createItem({ id: 'y', name: '치수 없음' })]
    const result = findFits(items, { space: { width: 3000, depth: 3000, height: 3000 } })
    expect(result.fits.map((f) => f.item.id)).toEqual(['a'])
    expect(result.withoutSize).toBe(2)
  })

  it('범위 옵션은 들어가는 가장 큰 값이고, 큰 가구가 앞에 온다', () => {
    const desk = user(createItem({ id: 's', name: '맞춤 책상', category: 'desk', sizing: 'stretch' }), {
      size: { depth: { mm: 700 }, height: { mm: 720 } },
      options: [{ id: 'w', name: '너비', type: 'range', axis: 'width', min: 800, max: 2000, step: 100 }],
    })
    const small = sofa('small', { width: 900, depth: 600, height: 700 })
    const result = findFits([small, desk], { space: { width: 1450, depth: 750, height: 800 } })
    expect(result.fits.map((f) => f.item.id)).toEqual(['s', 'small'])
    expect(result.fits[0]!.variants[0]!.size.width).toBe(1400)
  })
})

describe('기본 모양 (기준 8)', () => {
  const extremes: Size[] = [
    { width: 1, depth: 1, height: 1 },
    { width: 10, depth: 10, height: 10 },
    { width: 10_000_000, depth: 10_000_000, height: 10_000_000 },
    { width: 1, depth: 10_000_000, height: 3 },
  ]

  it.each(shapeKinds.filter((s) => s !== 'box'))('%s: 형식에 맞고, 어떤 치수에서도 크기 안의 부품만 나온다', (shape) => {
    const parts = shapeParts(shape)!
    expect(partsSchema.safeParse(parts).success).toBe(true)
    for (const size of extremes) {
      const solids = partSolids(parts, size)
      expect(solids.length).toBeGreaterThan(0)
      for (const s of solids) {
        for (const axis of ['x', 'y', 'z'] as const) expect(s.max[axis]).toBeGreaterThan(s.min[axis])
        expect(s.min.x).toBeGreaterThanOrEqual(-size.width / 2)
        expect(s.max.x).toBeLessThanOrEqual(size.width / 2)
        expect(s.min.y).toBeGreaterThanOrEqual(-size.depth / 2)
        expect(s.max.y).toBeLessThanOrEqual(size.depth / 2)
        expect(s.min.z).toBeGreaterThanOrEqual(0)
        expect(s.max.z).toBeLessThanOrEqual(size.height)
      }
    }
  })

  it.each(shapeKinds.filter((s) => s !== 'box'))('%s: 흔한 범위의 최소·최대에서 부품이 빠지지 않는다', (shape) => {
    const category = ({ 'modular-sofa': 'sofa', box: 'other' } as const)[shape as 'box'] ?? shape
    const ranges = usualRanges[category as keyof typeof usualRanges]
    const parts = shapeParts(shape)!
    const count = partSolids(parts, { width: 1000, depth: 1000, height: 1000 }).length
    for (const pick of [0, 1] as const) {
      const size = { width: ranges.width[pick], depth: ranges.depth[pick], height: ranges.height[pick] }
      // 소파의 최소 너비 500mm는 팔걸이 둘(300mm)과 방석이 겨우 들어가는 크기라 방석도 남아야 한다.
      expect(partSolids(parts, size).length).toBe(count)
    }
  })

  it('종류마다 기본 모양이 있고, 기타는 상자다', () => {
    expect(defaultShape('sofa', 'module')).toBe('modular-sofa')
    expect(defaultShape('sofa', 'fixed')).toBe('sofa')
    expect(defaultShape('desk', 'stretch')).toBe('table')
    expect(defaultShape('other', 'fixed')).toBe('box')
    expect(shapeParts('box')).toBeUndefined()
  })

  it('식탁의 다리 두께는 너비 1,200과 1,800에서 같다', () => {
    const legWidth = (width: number) => {
      const leg = partSolids(shapeParts('table'), { width, depth: 800, height: 750 }).find((s) => s.name === '다리')!
      return leg.max.x - leg.min.x
    }
    expect(legWidth(1200)).toBe(legWidth(1800))
  })
})

describe('사본 (기준 9)', () => {
  it('같은 조합이면 같은 내용과 id다', () => {
    const a = makeVersion(islandTable(), { w: 1600, top: 'ceramic' })
    const b = makeVersion(parseItem(JSON.parse(JSON.stringify(islandTable()))), { top: 'ceramic', w: 1600, leg: 'std' })
    expect(a).toEqual(b)
    const { id, ...content } = a
    expect(furnitureVersionId(content)).toBe(id)
    expect(makeVersion(islandTable(), { w: 1400 }).id).not.toBe(a.id)
    expect(a.name).toBe('아일랜드 식탁 (너비 1600 · 상판 세라믹 화이트 · 높이 기본)')
    expect(a.options).toEqual([{ name: '너비', value: '1600' }, { name: '상판', value: '세라믹 화이트' }, { name: '높이', value: '기본' }])
    expect(a.color).toBe('#f5f5f0')
    expect(a.size).toEqual({ width: 1600, depth: 750, height: 890 })
  })

  it('사본은 상품 링크, 비고, 나머지 사진을 담지 않고 대표 사진 하나만 담는다', () => {
    const item = user(islandTable(), {
      link: 'https://shop.example/1', note: '지인 추천',
      addPhotos: [{ imageId: 'p1', width: 10, height: 10 }, { imageId: 'p2', width: 20, height: 20 }], primaryPhoto: 'p2',
    })
    const version = makeVersion(item)
    expect(version.image).toEqual({ imageId: 'p2', width: 20, height: 20 })
    expect(JSON.stringify(version)).not.toMatch(/shop\.example|지인|p1/)
    // 대표 사진만 바꾸면 사본의 id는 같다(scene-core의 versionIdentity).
    expect(makeVersion(user(item, { primaryPhoto: 'p1' })).id).toBe(version.id)
  })

  it('사본을 만든 뒤 라이브러리를 고쳐도 사본이 바뀌지 않는다', () => {
    const item = user(islandTable(), { parts: shapeParts('table')! })
    const version = makeVersion(item)
    const before = JSON.parse(JSON.stringify(version))
    const part = item.parts![0]!
    if (part.type !== 'repeat') part.x[0].mm = 999
    item.options[0]!.name = '바뀜'
    item.size.depth!.mm = 1
    expect(version).toEqual(before)
  })

  it('장면에 놓을 수 있고, 같은 가구를 두 번 놓아도 사본은 하나다', () => {
    let scene = emptyScene()
    scene = applyChanges(scene, addEntity(scene, 'levels', { name: '1층', elevation: 0, ceilingHeight: 2400 }))
    const levelId = Object.keys(scene.levels)[0]!
    const version = makeVersion(islandTable(), { w: 1800 })
    for (const x of [0, 3000]) {
      scene = applyChanges(scene, placeFurniture(scene, structuredClone(version), { levelId, position: { x, y: 0, elevation: 0 }, rotation: 0 }))
    }
    expect(Object.keys(scene.furnitureVersions)).toEqual([version.id])
    expect(Object.values(scene.placements).map((p) => p.size)).toEqual([version.size, version.size])
  })

  it('사본에서 라이브러리 항목을 되살린다', () => {
    const item = user(islandTable(), { addPhotos: [{ imageId: 'p1', width: 10, height: 10 }], primaryPhoto: 'p1', parts: shapeParts('table')! })
    const version = makeVersion(item, { w: 1400, leg: 'low' })
    const restored = itemFromVersion(version, 'copy')
    expect(restored.name).toBe('아일랜드 식탁')
    expect(restored.id).toBe('copy')
    expect(checkItem(restored)).toEqual([])
    const again = makeVersion(restored)
    expect(again.size).toEqual(version.size)
    expect(again.parts).toEqual(version.parts)
    expect(again.options).toEqual(version.options)
    expect(again.image).toEqual(version.image)
    expect(restored.size.width).toEqual({ mm: 1400, source: 'document', estimated: false })
    // 옵션 없는 사본, 비거나 겹치는 옵션 이름
    const plain = makeVersion(user(createItem({ id: 'p', name: '상자 (특대)' }), { size: { width: { mm: 1 }, depth: { mm: 1 }, height: { mm: 1 } } }))
    expect(itemFromVersion(plain, 'q').name).toBe('상자 (특대)')
    const odd = { ...plain, options: [{ name: ' ', value: '' }, { name: 'a', value: 'x' }, { name: 'a ', value: 'y' }] }
    expect(itemFromVersion(odd, 'r').options.map((o) => o.name)).toEqual(['옵션 1', 'a', 'a 3'])
  })

  it('이름이 길어도 사본의 이름 한도 안이다', () => {
    const item = user(islandTable(), { name: '가'.repeat(100) })
    const version = makeVersion(item, { w: 1800 })
    expect(version.name.length).toBeLessThanOrEqual(100)
    expect(version.name).toMatch(/… \(너비 1800/)
  })

  it('놓을 수 없는 조합은 사본을 만들지 않는다', () => {
    expect(errorCode(() => makeVersion(islandTable(), { w: 2000, top: 'ceramic' }))).toBe('EXCLUDED')
  })
})

describe('AI와 에이전트의 수정 (기준 10)', () => {
  it('사용자 값을 덮어쓰지 않고 건너뛴 항목을 알린다', () => {
    const item = user(createItem({ id: 'k', name: '카이 소파', category: 'sofa' }), {
      size: { width: { mm: 1890 } }, color: '#808080',
    })
    const { item: next, skipped } = applyUpdate(item, {
      name: 'AI 이름', category: 'chair', color: '#000000', link: 'https://example.com/k',
      size: { width: { mm: 2000 }, depth: { mm: 800 } },
    }, { source: 'ai', confidence: 0.6 })
    expect(skipped.map((s) => s.field).sort()).toEqual(['category', 'color', 'name', 'size.width'])
    expect(next.name).toBe('카이 소파')
    expect(next.category).toBe('sofa')
    expect(next.color).toBe('#808080')
    expect(next.size.width).toEqual({ mm: 1890, source: 'user', estimated: false })
    expect(next.size.depth).toEqual({ mm: 800, source: 'ai', estimated: false })
    expect(next.link).toBe('https://example.com/k')
    expect(next.provenance?.link).toEqual({ source: 'ai', confidence: 0.6 })
  })

  it('AI가 정한 값과 기본값은 AI가 다시 고칠 수 있고, 사용자가 고치면 사용자 값이 된다', () => {
    let item = createItem({ id: 'k', name: '소파' })
    expect(item.provenance).toMatchObject({ category: { source: 'document', confidence: 0 }, mount: { source: 'document' } })
    item = applyUpdate(item, { category: 'sofa', mount: 'wall', size: { width: { mm: 1000 } } }, { source: 'ai' }).item
    const again = applyUpdate(item, { category: 'chair', size: { width: { mm: 1100 } } }, { source: 'ai' })
    expect(again.skipped).toEqual([])
    expect(again.item.category).toBe('chair')
    const touched = user(again.item, { category: 'bed' })
    expect(touched.provenance?.category).toBeUndefined()
    expect(applyUpdate(touched, { category: 'sofa' }, { source: 'document' }).skipped).toEqual([{ field: 'category', reason: 'USER_VALUE' }])
  })

  it('사용자가 일부러 비운 값은 AI가 다시 채우지 않는다', () => {
    const item = user(user(createItem({ id: 'k', name: '소파' }), { link: 'https://a.example' }), { link: null })
    expect(item.link).toBeUndefined()
    expect(item.provenance?.link).toEqual({ source: 'user' })
    const { item: next, skipped } = applyUpdate(item, { link: 'https://b.example' }, { source: 'ai' })
    expect(next.link).toBeUndefined()
    expect(skipped).toEqual([{ field: 'link', reason: 'USER_VALUE' }])
  })

  it('AI 출처로 만든 항목은 AI가 이어서 고칠 수 있다', () => {
    const item = createItem({ id: 'k', name: '읽은 이름', category: 'sofa' }, { source: 'ai', confidence: 0.5 })
    expect(item.provenance?.name).toEqual({ source: 'ai', confidence: 0.5 })
    expect(applyUpdate(item, { name: '고친 이름', category: 'chair' }, { source: 'ai' }).item).toMatchObject({ name: '고친 이름', category: 'chair' })
  })

  it('AI는 사진을 더할 수 있지만 뺄 수 없고, 한도를 넘는 사진은 건너뛴다', () => {
    const photos = Array.from({ length: 21 }, (_, i) => ({ imageId: `p${i}`, width: 1, height: 1 }))
    const item = user(createItem({ id: 'k', name: '소파' }), { addPhotos: photos.slice(0, 2) })
    const { item: next, skipped } = applyUpdate(item, { addPhotos: photos, removePhotos: ['p0'] }, { source: 'ai' })
    expect(next.photos).toHaveLength(20)
    expect(next.photos[0]!.imageId).toBe('p0')
    expect(skipped).toEqual([{ field: 'photos', reason: 'USER_ONLY' }, { field: 'photos', reason: 'LIMIT' }])
    const removed = user(user(next, { primaryPhoto: 'p1' }), { removePhotos: ['p1'] })
    expect(removed.primaryPhoto).toBeUndefined()
    expect(removed.photos.some((p) => p.imageId === 'p1')).toBe(false)
  })

  it('원래 항목은 바뀌지 않고, 모르는 필드와 형식에 맞지 않는 값은 거절한다', () => {
    const item = islandTable()
    const before = structuredClone(item)
    applyUpdate(item, { name: '새 이름', size: { width: { mm: 10 } } })
    expect(item).toEqual(before)
    expect(errorCode(() => applyUpdate(item, { id: 'other' } as ItemUpdate))).toBe('INVALID')
    expect(errorCode(() => applyUpdate(item, { link: 'ftp://x' }))).toBe('INVALID')
    expect(errorCode(() => applyUpdate(item, { size: { width: { mm: 0 } } }))).toBe('INVALID')
    expect(errorCode(() => applyUpdate(item, { primaryPhoto: 'none' }))).toBe('INVALID')
  })
})

describe('조합 이름', () => {
  it('옵션이 없으면 빈 글자다', () => {
    const selection: Selection = {}
    expect(combinationName(createItem({ id: 'a', name: 'a' }), selection)).toBe('')
  })
})

describe('규모', () => {
  it('가구 300개에서 검색과 들어가는 가구 찾기가 빠르다', () => {
    const items = Array.from({ length: 300 }, (_, i) => ({ ...islandTable(), id: `t${i}`, name: `식탁 ${i}` }))
    const start = performance.now()
    searchLibrary(items, { text: '식탁', size: { width: { min: 1500 } }, color: '#f5f5f0' })
    findFits(items, { space: { width: 1700, depth: 900, height: 2400 } })
    // 측정값: 이 컴퓨터에서 수십 ms. 화면이 끊기지 않을 정도인지 넉넉하게 본다.
    expect(performance.now() - start).toBeLessThan(1000)
  })
})

describe('1차 리뷰 회귀', () => {
  it('사용자가 비운 치수는 AI가 다시 채우지 않고, 사용자가 다시 넣으면 기록이 없어진다', () => {
    let item = user(createItem({ id: 'k', name: '소파', category: 'sofa' }), {
      size: { width: { mm: 1890 }, depth: { mm: 800 }, height: { mm: 690 } },
    })
    item = user(item, { size: { width: null } })
    expect(item.size.width).toBeUndefined()
    expect(item.provenance?.['size.width']).toEqual({ source: 'user' })
    const { item: next, skipped } = applyUpdate(item, { size: { width: { mm: 1500 }, depth: { mm: 900 } } }, { source: 'ai' })
    expect(next.size.width).toBeUndefined()
    expect(skipped).toEqual([{ field: 'size.width', reason: 'USER_VALUE' }, { field: 'size.depth', reason: 'USER_VALUE' }])
    const refilled = user(item, { size: { width: { mm: 1700 } } })
    expect(refilled.provenance?.['size.width']).toBeUndefined()
    // AI가 비운 치수는 기록이 없어 AI가 다시 채울 수 있다.
    const aiItem = applyUpdate(createItem({ id: 'a', name: 'a' }), { size: { width: { mm: 10 } } }, { source: 'ai' }).item
    const aiCleared = applyUpdate(aiItem, { size: { width: null } }, { source: 'ai' }).item
    expect(applyUpdate(aiCleared, { size: { width: { mm: 20 } } }, { source: 'ai' }).item.size.width?.mm).toBe(20)
  })

  it('치수 방식에 맞지 않는 항목은 사본, 조합 목록, 검색, 빈 공간 찾기에서 막힌다', () => {
    const chair = user(createItem({ id: 'c', name: '의자', category: 'chair', sizing: 'fixed' }), {
      size: { depth: { mm: 500 }, height: { mm: 800 } },
      options: [{ id: 'w', name: '너비', type: 'range', axis: 'width', min: 400, max: 900, step: 10 }],
    })
    expect(errorCode(() => makeVersion(chair, { w: 870 }))).toBe('INVALID')
    expect(errorCode(() => resolveVariant(chair))).toBe('INVALID')
    expect(listVariants(chair).variants).toEqual([])
    expect(searchLibrary([chair], { size: { width: { min: 400 } } }).hits).toEqual([])
    expect(findFits([chair], { space: { width: 2000, depth: 2000, height: 2000 } }).fits).toEqual([])
    // 같은 옵션이라도 늘이기 방식이면 된다.
    expect(makeVersion(user(chair, { sizing: 'stretch' }), { w: 870 }).size.width).toBe(870)
    const modular = user(createItem({ id: 'm', name: '모듈', category: 'sofa', sizing: 'module' }), {
      size: { width: { mm: 1000 }, depth: { mm: 900 }, height: { mm: 800 } },
    })
    expect(errorCode(() => makeVersion(modular))).toBe('INVALID')
  })

  it('조건에 쓰이지 않은 치수 옵션 때문에 0 이하가 되는 조합도 알린다', () => {
    const item = user(createItem({ id: 'x', name: 'x', category: 'other' }), {
      size: { width: { mm: 500 }, depth: { mm: 500 } },
      options: [
        { id: 'h', name: '높이', type: 'dimension', axis: 'height', values: [900, 400] },
        { id: 'm', name: '재질', type: 'choice', values: [{ id: 'x', name: 'x' }, { id: 'y', name: 'y' }] },
      ],
      rules: [{ id: 'r', type: 'add', axis: 'height', value: -500, when: [{ option: 'm', values: ['y'] }] }],
    })
    const issues = checkItem(item)
    expect(issues.map((i) => i.code)).toEqual(['NON_POSITIVE'])
    expect(issues[0]!.combination!.selection).toEqual({ h: 400, m: 'y' })
  })

  it('모듈 개수만큼 펼친 부품이 한도를 넘는 조합은 알리고 목록과 빈 공간 찾기에서 뺀다', () => {
    const cell = Array.from({ length: 30 }, (_, i) => ({
      type: 'box' as const, x: [{ ratio: 0, mm: 0 }, { ratio: 1, mm: 0 }] as [{ ratio: number; mm: number }, { ratio: number; mm: number }],
      y: [{ ratio: 0, mm: 0 }, { ratio: 1, mm: 0 }] as [{ ratio: number; mm: number }, { ratio: number; mm: number }],
      z: [{ ratio: i / 30, mm: 0 }, { ratio: (i + 1) / 30, mm: 0 }] as [{ ratio: number; mm: number }, { ratio: number; mm: number }],
    }))
    const item = user(createItem({ id: 'm', name: '모듈 장', category: 'cabinet', sizing: 'module' }), {
      size: { depth: { mm: 400 }, height: { mm: 1800 } },
      options: [{ id: 'n', name: '모듈', type: 'module', width: 400, counts: [1, 20] }],
      parts: [{ type: 'repeat', axis: 'x', count: 1, parts: cell }],
    })
    expect(checkItem(item).map((i) => [i.code, i.combination?.name])).toEqual([['TOO_MANY_PARTS', '모듈 20개']])
    expect(errorCode(() => makeVersion(item, { n: 20 }))).toBe('TOO_MANY_PARTS')
    expect(makeVersion(item, { n: 1 }).size.width).toBe(400)
    expect(listVariants(item).variants.map((v) => v.selection.n)).toEqual([1])
    expect(findFits([item], { space: { width: 9000, depth: 9000, height: 9000 } }).fits[0]!.variants.map((v) => v.selection.n)).toEqual([1])
  })

  it('값에 괄호가 있어도 사본에서 되살린 이름에서 조합을 뗀다', () => {
    const item = user(createItem({ id: 't', name: '식탁', category: 'table' }), {
      size: { width: { mm: 1200 }, depth: { mm: 800 }, height: { mm: 750 } },
      options: [{ id: 'c', name: '색', type: 'choice', values: [{ id: 'w', name: '화이트(유광)' }] }],
    })
    const version = makeVersion(item)
    expect(version.name).toBe('식탁 (색 화이트(유광))')
    expect(itemFromVersion(version, 'r').name).toBe('식탁')
  })
})
