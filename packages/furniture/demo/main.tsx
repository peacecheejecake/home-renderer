import type { Size } from '@home-renderer/scene-core'
import { StrictMode, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  applyUpdate, createItem, createMemoryLibraryStore,
  type FurnitureItem, type ItemUpdate, type LibraryPhoto, type LibraryStore, type UpdateOrigin,
} from '../src/index.ts'
import {
  FitFinder, FurnitureForm, FurnitureList, SpaceForm, VariantPicker, useLibrary,
  type ColorInput, type CropRect, type Picked, type PhotoInput,
} from '../src/ui/index.ts'

/** 데모용 사진 저장소. 색 칸에 글자를 쓴 그림을 만든다. 실제 앱에서는 platform의 파일 선택과 이미지 저장소가 맡는다. */
function createPhotos(): PhotoInput & { make(label: string, color: string): LibraryPhoto } {
  const urls = new Map<string, string>()
  const listeners = new Set<() => void>()
  let counter = 0
  const draw = (width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    paint(canvas.getContext('2d')!)
    const imageId = `img${++counter}`
    urls.set(imageId, canvas.toDataURL('image/png'))
    listeners.forEach((l) => l())
    return { imageId, width, height }
  }
  const make = (label: string, color: string) => draw(400, 300, (ctx) => {
    ctx.fillStyle = '#e5e7eb'
    ctx.fillRect(0, 0, 400, 300)
    ctx.fillStyle = '#111827'
    ctx.fillRect(0, 0, 400, 24)
    ctx.fillStyle = color
    ctx.fillRect(60, 70, 280, 170)
    ctx.fillStyle = '#111827'
    ctx.font = '28px sans-serif'
    ctx.fillText(label, 80, 120)
  })
  return {
    make,
    url: (id) => urls.get(id) ?? null,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async pick() {
      const n = counter
      return [make(`상품 ${n + 1}`, '#93c5fd'), make(`치수표 ${n + 2}`, '#fcd34d')]
    },
    async crop(photo: LibraryPhoto, rect: CropRect) {
      const source = new Image()
      source.src = urls.get(photo.imageId)!
      await source.decode()
      return draw(rect.width, rect.height, (ctx) => ctx.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height))
    },
  }
}

const colors: ColorInput = { pick: async () => '#a0522d' }

const edit = (item: FurnitureItem, update: ItemUpdate, origin?: UpdateOrigin) => applyUpdate(item, update, origin).item

/** 계획 M2-13의 세 가지(너비 변형, 높이 규칙, 모듈)와 에이전트가 등록한 것, 초안 */
async function seed(store: LibraryStore, photos: ReturnType<typeof createPhotos>) {
  const sofaPhoto = photos.make('소파', '#d6d3d1')
  const items = [
    edit(createItem({ id: 'kai', name: '카이 3인 소파', category: 'sofa' }), {
      size: { depth: { mm: 980 }, height: { mm: 800, estimated: true } },
      options: [
        { id: 'w', name: '너비', type: 'dimension', axis: 'width', values: [1890, 2190] },
        { id: 'c', name: '색상', type: 'choice', values: [{ id: 'white', name: '화이트', color: '#f5f5f0' }, { id: 'gray', name: '그레이', color: '#808080' }] },
      ],
      variants: [{ id: 's1', name: '넓은 그레이', selection: { w: 2190, c: 'gray' } }],
      addPhotos: [sofaPhoto], primaryPhoto: sofaPhoto.imageId, link: 'https://example.com/kai',
    }),
    edit(createItem({ id: 'table', name: '원목 식탁', category: 'table' }), {
      size: { width: { mm: 1600 }, depth: { mm: 800 }, height: { mm: 900 } },
      options: [{ id: 'top', name: '상판 재질', type: 'choice', values: [{ id: 'wood', name: '원목' }, { id: 'ceramic', name: '세라믹' }] }],
      rules: [{ id: '1', when: [{ option: 'top', values: ['ceramic'] }], type: 'set', axis: 'height', value: 890 }],
    }),
    edit(createItem({ id: 'modular', name: '모듈 소파', category: 'sofa', sizing: 'module' }), {
      size: { depth: { mm: 1000 }, height: { mm: 750 } },
      options: [{ id: 'm', name: '모듈', type: 'module', width: 900, counts: [2, 3, 4] }],
    }),
    edit(createItem({ id: 'shelf', name: '에이전트 책장', category: 'bookshelf' }, { source: 'ai' }), {
      size: { width: { mm: 800 }, depth: { mm: 300 }, height: { mm: 1800 } }, note: '스크린샷에서 읽음',
    }, { source: 'ai' }),
    createItem({ id: 'chair', name: '이름만 적은 의자', category: 'chair' }),
  ]
  for (const item of items) await store.save(item, null)
}

/** 검색 성능을 보려고 가구를 많이 넣는다. 일부는 옵션 조합이 있다. */
async function bulk(store: LibraryStore, count: number) {
  const categories = ['sofa', 'table', 'desk', 'bookshelf', 'cabinet', 'chair'] as const
  for (let i = 0; i < count; i++) {
    const category = categories[i % categories.length]!
    const item = edit(createItem({ id: `bulk${i}`, name: `가구 ${i} ${category}`, category, sizing: i % 3 === 0 ? 'stretch' : 'fixed' }), {
      size: { width: { mm: 600 + (i % 20) * 50 }, depth: { mm: 400 + (i % 7) * 50 }, height: { mm: 700 + (i % 5) * 100 } },
      options: [
        { id: 'c', name: '색상', type: 'choice', values: [{ id: 'a', name: '화이트', color: '#ffffff' }, { id: 'b', name: '오크', color: '#c49a6c' }, { id: 'n', name: '블랙', color: '#111111' }] },
        { id: 'w', name: '너비', type: 'dimension', axis: 'width', values: [800, 1000, 1200, 1400, 1600] },
        ...(i % 3 === 0 ? [{ id: 'h', name: '높이', type: 'range' as const, axis: 'height' as const, min: 600, max: 1200, step: 10 }] : []),
      ],
    })
    await store.save(item, null)
  }
}

type Panel =
  | { kind: 'none' }
  | { kind: 'new' }
  | { kind: 'edit'; id: string }
  | { kind: 'pick'; id: string }
  | { kind: 'space' }
  | { kind: 'fits'; space: Size }

interface DemoApi {
  store: LibraryStore
  /** 다른 탭이나 에이전트가 바꾼 것처럼 저장소에 직접 쓰고 화면에 알린다. */
  external(id: string, update: ItemUpdate, origin?: UpdateOrigin): Promise<void>
  remove(id: string): Promise<void>
  /** 알리지 않고 저장소만 바꾼다(저장할 때 충돌이 나는지 본다). */
  silent(id: string, update: ItemUpdate, origin?: UpdateOrigin): Promise<void>
  bulk(count: number): Promise<void>
  /** 저장이 이만큼(ms) 걸리게 한다. 서버 저장소를 흉내 낸다. */
  slow(ms: number): void
  picked: Picked[]
  spaces: { name: string; size: Size }[]
  saved: string[]
}

declare global { interface Window { demo: DemoApi } }

function Demo({ store, photos }: { store: LibraryStore; photos: ReturnType<typeof createPhotos> }) {
  const [reloadKey, setReloadKey] = useState(0)
  const [panel, setPanel] = useState<Panel>({ kind: 'none' })
  const [log, setLog] = useState('')
  const library = useLibrary(store, reloadKey)
  const items = useMemo(() => library.items.map((s) => s.item), [library.items])
  const selected = panel.kind === 'edit' || panel.kind === 'pick' ? panel.id : undefined
  const pickItem = panel.kind === 'pick' ? items.find((i) => i.id === panel.id) : undefined

  useMemo(() => {
    const write = async (id: string, update: ItemUpdate, origin?: UpdateOrigin) => {
      const stored = await store.load(id)
      await store.save(edit(stored!.item, update, origin), stored!.revision)
    }
    window.demo = {
      store,
      picked: [], spaces: [], saved: [],
      async external(id, update, origin) {
        await write(id, update, origin)
        setReloadKey((k) => k + 1)
      },
      async silent(id, update, origin) { await write(id, update, origin) },
      async remove(id) {
        await store.delete(id)
        setReloadKey((k) => k + 1)
      },
      slow(ms) { saveDelay = ms },
      async bulk(count) {
        await bulk(store, count)
        setReloadKey((k) => k + 1)
      },
    }
  }, [store])

  return (
    <div className="demo">
      <div className="demo-bar">
        <button type="button" onClick={() => setPanel({ kind: 'space' })}>빈 공간 만들기</button>
        <button type="button" onClick={() => setPanel({ kind: 'fits', space: { width: 2000, depth: 1000, height: 2400 } })}>2000×1000 자리에 들어가는 가구</button>
        <button type="button" onClick={() => setReloadKey((k) => k + 1)}>다시 읽기</button>
        <output data-testid="log">{log}</output>
      </div>
      <FurnitureList items={items} broken={library.broken} photos={photos} selectedId={selected}
        onOpen={(item) => setPanel({ kind: 'pick', id: item.id })} onNew={() => setPanel({ kind: 'new' })} />
      <div>
        {panel.kind === 'none' && <p>왼쪽에서 가구를 고르거나 새로 등록하세요.</p>}
        {(panel.kind === 'new' || panel.kind === 'edit') && (
          <FurnitureForm key={panel.kind === 'edit' ? panel.id : 'new'} store={store} itemId={panel.kind === 'edit' ? panel.id : undefined}
            photos={photos} colors={colors} reloadKey={reloadKey}
            onSaved={(stored) => {
              window.demo.saved.push(stored.id)
              setLog(`저장: ${stored.id}`)
              setReloadKey((k) => k + 1)
            }}
            onCancel={() => setPanel({ kind: 'none' })} />
        )}
        {pickItem && (
          <>
            <button type="button" style={{ minHeight: 44, marginBottom: 8 }} onClick={() => setPanel({ kind: 'edit', id: pickItem.id })}>이 가구 고치기</button>
            <VariantPicker key={pickItem.id + library.items.find((s) => s.id === pickItem.id)?.revision} item={pickItem}
              onPick={(picked) => {
                window.demo.picked.push(picked)
                setLog(`고름: ${picked.version.name}`)
              }} />
          </>
        )}
        {panel.kind === 'space' && (
          <SpaceForm onCancel={() => setPanel({ kind: 'none' })} onCreate={(space) => {
            window.demo.spaces.push(space)
            setLog(`빈 공간: ${space.name}`)
            setPanel({ kind: 'fits', space: space.size })
          }} />
        )}
        {panel.kind === 'fits' && (
          <FitFinder items={items} space={panel.space} onPick={(item, variant) => setLog(`들어감: ${item.name} ${variant.name}${variant.rotated ? ' 회전' : ''}`)} />
        )}
      </div>
    </div>
  )
}

let saveDelay = 0
const memory = createMemoryLibraryStore()
const store: LibraryStore = {
  ...memory,
  async save(item, base) {
    if (saveDelay > 0) await new Promise((resolve) => setTimeout(resolve, saveDelay))
    return memory.save(item, base)
  },
}
const photos = createPhotos()
await seed(store, photos)
createRoot(document.getElementById('root')!).render(<StrictMode><Demo store={store} photos={photos} /></StrictMode>)
