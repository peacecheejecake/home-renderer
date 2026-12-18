import {
  FURNITURE_LIMITS, furnitureVersionId, furnitureVersionSchema, type FurnitureVersion, type Part,
} from '@home-renderer/scene-core'
import { FurnitureError, parseItem, type FurnitureItem, type Selection } from './model.ts'
import { itemParts } from './shapes.ts'
import { combinationColors, resolveVariant, valueName } from './variants.ts'

/**
 * 라이브러리 항목과 고른 조합에서 장면에 넣을 사본을 만든다. 같은 항목과 같은 조합이면 언제나 같은 내용과 id다.
 * 라이브러리의 배열을 그대로 쓰지 않고 복사하므로, 만든 뒤 라이브러리를 고쳐도 사본은 바뀌지 않는다.
 * 놓을 수 없는 조합이면 resolveVariant의 FurnitureError를 던진다.
 */
export function makeVersion(item: FurnitureItem, selection: Selection = {}): FurnitureVersion {
  const variant = resolveVariant(item, selection)
  const moduleOption = item.options.find((o) => o.type === 'module')
  const parts = itemParts(item, moduleOption && (variant.selection[moduleOption.id] as number))
  const photo = item.photos.find((p) => p.imageId === item.primaryPhoto) ?? item.photos[0]
  const [color] = combinationColors(item, variant.selection)
  const content = {
    furnitureId: item.id,
    name: displayName(item.name, variant.name),
    category: item.category,
    options: item.options.map((o) => ({ name: o.name, value: valueName(o, variant.selection[o.id]!) })),
    size: variant.size,
    estimated: variant.estimated,
    ...(color !== undefined && { color }),
    ...(parts !== undefined && { parts: structuredClone(parts) as Part[] }),
    ...(photo !== undefined && { image: { ...photo } }),
    mount: item.mount,
    rug: item.rug,
  }
  const parsed = furnitureVersionSchema.safeParse({ id: furnitureVersionId(content), ...content })
  if (!parsed.success) throw new FurnitureError('INVALID', `사본을 만들 수 없습니다: ${parsed.error.issues[0]?.message ?? ''}`)
  return parsed.data
}

/** '이름 (조합)'. 사본의 이름 한도를 넘으면 이름 쪽을 줄인다. */
function displayName(name: string, combination: string): string {
  const max = FURNITURE_LIMITS.text
  if (!combination) return name.slice(0, max)
  const suffix = ` (${combination})`
  if (name.length + suffix.length <= max) return name + suffix
  const room = max - suffix.length - 1
  return room > 0 ? `${name.slice(0, room)}…${suffix}` : (name + suffix).slice(0, max - 1) + '…'
}

/**
 * 사본에서 라이브러리 항목을 되살린다(계획 2.9의 8). 공유받은 집의 가구를 내 라이브러리에 넣을 때 쓴다.
 * 고른 옵션은 값이 하나뿐인 선택 옵션으로 남기고, 치수는 사본의 치수를 고정 방식으로 둔다.
 * 사본의 치수는 다른 사람이 정한 값이라 출처를 'document'로 남긴다. 사진은 대표 사진 하나뿐이다.
 */
export function itemFromVersion(version: FurnitureVersion, id: string): FurnitureItem {
  // makeVersion은 '이름 (옵션 값 · …)'으로 만든다. 값에 괄호가 있을 수 있어 같은 꼴을 다시 만들어 뗀다.
  const suffix = ` (${version.options.map((o) => `${o.name} ${o.value}`).join(' · ')})`
  const name = version.options.length > 0 && version.name.endsWith(suffix) && version.name.length > suffix.length
    ? version.name.slice(0, -suffix.length)
    : version.name
  const dimension = (mm: number, estimated: boolean) => ({ mm, source: 'document' as const, estimated })
  return parseItem({
    id,
    name: name.trim() || '가구',
    category: version.category,
    sizing: 'fixed',
    size: {
      width: dimension(version.size.width, version.estimated.width),
      depth: dimension(version.size.depth, version.estimated.depth),
      height: dimension(version.size.height, version.estimated.height),
    },
    options: uniqueNames(version.options.map((o) => o.name)).map((optionName, i) => ({
      id: `o${i + 1}`, name: optionName, type: 'choice', values: [{ id: 'v1', name: version.options[i]!.value.trim() || '-' }],
    })),
    rules: [],
    variants: [],
    references: [],
    ...(version.parts !== undefined && { parts: structuredClone(version.parts) }),
    ...(version.color !== undefined && { color: version.color }),
    photos: version.image ? [{ ...version.image }] : [],
    ...(version.image && { primaryPhoto: version.image.imageId }),
    mount: version.mount,
    rug: version.rug,
  })
}

/** 라이브러리는 앞뒤 공백을 뺀 옵션 이름이 겹치지 않아야 한다. 비었거나 겹치면 번호를 붙인다. */
function uniqueNames(names: readonly string[]): string[] {
  const seen = new Set<string>()
  return names.map((raw, i) => {
    let name = raw.trim() || `옵션 ${i + 1}`
    if (seen.has(name)) name = `${name.slice(0, FURNITURE_LIMITS.text - 6)} ${i + 1}`
    seen.add(name)
    return name
  })
}
