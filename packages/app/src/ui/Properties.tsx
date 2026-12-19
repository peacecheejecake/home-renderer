import { fixtureCatalog, openingCatalog } from '@home-renderer/editor-2d'
import type { FurnitureItem, Selection as ItemSelection } from '@home-renderer/furniture'
import {
  distance, findEntity, openingSpan, roomRegions, type Fixture, type FurnitureVersion, type Opening, type Placement, type Scene,
  type Selection,
} from '@home-renderer/scene-core'
import { libraryStatus, placementsUsing, selectionOf } from '../state/library-sync.ts'
import { useMemo, type ReactNode } from 'react'
import type { HomeImages } from '../state/images.ts'
import { roomTypeNames } from '../state/names.ts'
import { editEntity, editOpening, photosOf, type OpeningShape, type Result } from '../state/properties.ts'
import { ColorSection, surfaceName, type Surface } from './ColorSection.tsx'
import { NumberField, SelectField, TextField } from './fields.tsx'
import { PhotoGrid } from './Photos.tsx'

/** 최신 장면에 적용한다. 적용하지 않았으면 이유를 돌려준다. */
export type Apply = (make: (scene: Scene) => Result, label: string) => string | null

const LENGTH = { min: 1, max: 100_000 }
const entriesOf = <T extends string>(record: Record<T, string | { label: string }>) =>
  (Object.entries(record) as [T, string | { label: string }][]).map(([key, v]) => [key, typeof v === 'string' ? v : v.label] as const)

/** 놓인 가구를 라이브러리와 견주고 바꾸는 일. 편집 화면이 가구 창과 이어 준다. */
export interface FurnitureActions {
  /** 내 라이브러리의 가구(id별) */
  items: ReadonlyMap<string, FurnitureItem>
  /** 다른 가구로 바꿀 것을 고른다. */
  onReplace(placementId: string): void
  /** 같은 가구의 다른 변형을 고른다. */
  onVariant(placementId: string, itemId: string, selection: ItemSelection | null): void
  /** 빈 공간에 들어가는 가구를 찾는다. */
  onFit(placementId: string): void
  /** 라이브러리의 지금 내용으로 갱신한다. all이면 같은 사본을 쓰는 배치 전부다. */
  onUpdate(placementId: string, next: FurnitureVersion, all: boolean): void
  /** 사본에서 라이브러리 항목을 만든다(공유받은 집의 가구 등). */
  onAddToLibrary(version: FurnitureVersion): void
}

interface Props {
  furniture: FurnitureActions
  scene: Scene
  levelId: string
  selection: NonNullable<Selection>
  apply: Apply
  images: HomeImages
  photoProgress: string | null
  onAddPhotos(roomId: string): void
  onOpenPhoto(roomId: string, photoId: string): void
  onColorFromPhoto(roomId: string, surface: Surface): void
  /** 방 색 부분의 '사진으로 색 제안'(M4-9). 없으면 보이지 않는다 */
  roomColorAi?: ((roomId: string, surface: Surface) => ReactNode) | undefined
  onDelete(): void
  /** 고칠 수 없으면(과거 시점, 권한·연결 문제) 값을 바꾸는 칸을 잠근다. 사진 보기 같은 탐색은 된다. */
  readOnly?: boolean | undefined
}

const deletes: Partial<Record<string, string>> = {
  walls: '벽 지우기', openings: '지우기', dividers: '경계선 지우기', rooms: '방 지우기', fixtures: '설비 지우기', placements: '지우기',
}

export function Properties(props: Props) {
  const { scene, selection: { kind, id }, onDelete, readOnly = false, images, photoProgress, onAddPhotos, onOpenPhoto } = props
  const room = kind === 'rooms' ? findEntity(scene, 'rooms', id) : undefined
  return (
    // 다른 요소를 고르면 적던 값과 안내가 남지 않게 새로 만든다.
    <div className="properties" key={`${kind}:${id}`}>
      {/* 값을 바꾸는 칸만 잠근다. 잠근 fieldset 안의 단추는 모두 눌리지 않으므로 사진 보기는 밖에 둔다. */}
      <fieldset className="properties" disabled={readOnly}>
        <Fields {...props} />
      </fieldset>
      {room && (
        <section aria-labelledby="photos">
          <h3 id="photos">사진</h3>
          <PhotoGrid photos={photosOf(scene, id)} room={room.name || '방'} images={images} progress={photoProgress}
            onAdd={readOnly ? undefined : () => onAddPhotos(id)} onOpen={(photo) => onOpenPhoto(id, photo)} />
          {readOnly && photosOf(scene, id).length === 0 && <p className="hint">붙인 사진이 없습니다.</p>}
        </section>
      )}
      {kind !== 'levels' && !readOnly && <button type="button" className="danger delete" onClick={onDelete}>{deletes[kind]}</button>}
      {kind === 'rooms' && !readOnly && photosOf(scene, id).length > 0 && <p className="hint">방을 지우면 붙인 사진도 함께 지워집니다.</p>}
    </div>
  )
}

function Fields({ furniture, scene, levelId, selection, apply, onColorFromPhoto, roomColorAi }: Props): ReactNode {
  const { id } = selection
  switch (selection.kind) {
    case 'walls': {
      const wall = findEntity(scene, 'walls', id)
      if (!wall) return null
      const ceiling = findEntity(scene, 'levels', wall.levelId)?.ceilingHeight
      const set = (patch: { thickness?: number; height?: number | undefined }, label: string) => apply((s) => editEntity(s, 'walls', id, patch), label)
      return (
        <>
          <Fact label="길이(벽 중심선)" value={`${Math.round(distance(wall.start, wall.end)).toLocaleString('ko-KR')}mm`} />
          <NumberField label="두께" value={wall.thickness} min={10} max={2000} commit={(thickness) => set({ thickness }, '벽 두께 바꾸기')} />
          <NumberField label="높이" value={wall.height} {...LENGTH} placeholder={ceiling ? `천장까지(${ceiling})` : undefined}
            commit={(height) => set({ height }, '벽 높이 바꾸기')} onClear={() => set({ height: undefined }, '벽 높이 바꾸기')} />
          <p className="hint">높이를 비우면 천장까지 올라갑니다. 길이와 위치는 평면도에서 벽 끝을 끌어 바꿉니다.</p>
        </>
      )
    }
    case 'openings': {
      const opening = findEntity(scene, 'openings', id)
      const wall = opening && findEntity(scene, 'walls', opening.position.wallId)
      if (!opening) return null
      const set = (shape: OpeningShape, label: string) => apply((s) => editOpening(s, id, shape), label)
      return (
        <>
          <SelectField<Opening['kind']> label="종류" value={opening.kind} options={entriesOf(openingCatalog)} commit={(kind) => {
            const { height, sillHeight } = openingCatalog[kind]
            // 창과 문은 바닥에서의 높이가 달라 종류만 바꾸면 바닥에 붙은 창이 된다.
            return set((kind === 'window') === (opening.kind === 'window') ? { kind } : { kind, height, sillHeight }, '종류 바꾸기')
          }} />
          <NumberField label="폭" value={opening.width} {...LENGTH} commit={(width) => set({ width }, '폭 바꾸기')} />
          <NumberField label="높이" value={opening.height} {...LENGTH} commit={(height) => set({ height }, '높이 바꾸기')} />
          <NumberField label="바닥에서의 높이" value={opening.sillHeight} min={0} max={LENGTH.max} commit={(sillHeight) => set({ sillHeight }, '바닥에서의 높이 바꾸기')} />
          {wall && (
            <NumberField label="벽의 시작점에서 거리" value={Math.round(openingSpan(wall, opening).offset)} min={0} max={LENGTH.max}
              commit={(offset) => set({ offset }, '위치 바꾸기')} />
          )}
          {opening.kind === 'door' && opening.swing && (
            <div className="row">
              <button type="button" onClick={() => apply((s) => editEntity(s, 'openings', id, { swing: { ...opening.swing!, hinge: opening.swing!.hinge === 'start' ? 'end' : 'start' } }), '경첩 바꾸기')}>경첩 반대로</button>
              <button type="button" onClick={() => apply((s) => editEntity(s, 'openings', id, { swing: { ...opening.swing!, side: opening.swing!.side === 'left' ? 'right' : 'left' } }), '여는 쪽 바꾸기')}>여는 쪽 반대로</button>
            </div>
          )}
        </>
      )
    }
    case 'rooms': {
      const room = findEntity(scene, 'rooms', id)
      if (!room) return null
      return (
        <>
          <RoomArea scene={scene} levelId={levelId} id={id} />
          <TextField label="이름" value={room.name} commit={(text) => {
            if (!text.trim()) return '이름을 적어 주세요.'
            return apply((s) => editEntity(s, 'rooms', id, { name: text.trim() }), '방 이름 바꾸기')
          }} />
          <SelectField label="종류" value={room.type} options={entriesOf(roomTypeNames)} commit={(type) => apply((s) => {
            // 자동으로 붙은 이름은 종류를 따라 바꾸고, 사용자가 지은 이름은 그대로 둔다.
            const named = /^방 \d+$/.test(room.name) && type !== 'other'
            return editEntity(s, 'rooms', id, { type, ...(named && { name: roomTypeNames[type] }) })
          }, '방 종류 바꾸기')} />
          <ColorSection room={room} onPhoto={(surface) => onColorFromPhoto(id, surface)} ai={roomColorAi && ((surface) => roomColorAi(id, surface))}
            onPick={(surface, color) => apply((s) => editEntity(s, 'rooms', id, { [surface]: color }), `${surfaceName(surface)} 색 바꾸기`)} />
        </>
      )
    }
    case 'fixtures': {
      const fixture = findEntity(scene, 'fixtures', id)
      return fixture && (
        <>
          <BodyName entity={fixture} kind="fixtures" apply={apply} />
          <SelectField<Fixture['kind']> label="종류" value={fixture.kind} options={entriesOf(fixtureCatalog)}
            commit={(kind) => apply((s) => editEntity(s, 'fixtures', id, { kind }), '설비 종류 바꾸기')} />
          <BodyFields entity={fixture} kind="fixtures" apply={apply} />
        </>
      )
    }
    case 'placements': {
      const placement = findEntity(scene, 'placements', id)
      return placement && <PlacementFields scene={scene} placement={placement} apply={apply} furniture={furniture} />
    }
    case 'dividers': {
      const divider = findEntity(scene, 'dividers', id)
      return divider && (
        <>
          <Fact label="길이" value={`${Math.round(distance(divider.start, divider.end)).toLocaleString('ko-KR')}mm`} />
          <p className="hint">벽 없이 이어진 공간을 두 방으로 나누는 선입니다. 3D에는 보이지 않습니다.</p>
        </>
      )
    }
    case 'levels':
      return <LevelFields scene={scene} levelId={id} apply={apply} />
  }
}

const Fact = ({ label, value }: { label: string; value: string }) => <p className="fact"><span>{label}</span><b>{value}</b></p>

function RoomArea({ scene, levelId, id }: { scene: Scene; levelId: string; id: string }) {
  const face = useMemo(() => roomRegions(scene, levelId).regions.get(id), [scene, levelId, id])
  // 1평은 400/121 m²다.
  const meters = face ? face.area / 1e6 : 0
  return <Fact label="바닥 면적" value={face ? `${meters.toFixed(1)}m² (${((meters * 121) / 400).toFixed(1)}평)` : '벽이 끊겨 계산할 수 없음'} />
}

type BodyProps = { apply: Apply } & ({ kind: 'fixtures'; entity: Fixture } | { kind: 'placements'; entity: Placement })

const BodyName = ({ entity, kind, apply }: BodyProps) => (
  <TextField label="이름" value={entity.name} commit={(name) => apply((s) => editEntity(s, kind, entity.id, { name: name.trim() }), '이름 바꾸기')} />
)

function BodyFields({ entity, kind, apply }: BodyProps) {
  const { id, size, position, rotation } = entity
  const set = (patch: object, label: string) => apply((s) => editEntity(s, kind, id, patch), label)
  const resize = (field: keyof typeof size) => (value: number) => set({ size: { ...size, [field]: value } }, '크기 바꾸기')
  const move = (field: keyof typeof position) => (value: number) => set({ position: { ...position, [field]: value } }, '위치 바꾸기')
  return (
    <>
      <NumberField label="너비" value={size.width} {...LENGTH} commit={resize('width')} />
      <NumberField label="깊이" value={size.depth} {...LENGTH} commit={resize('depth')} />
      <NumberField label="높이" value={size.height} {...LENGTH} commit={resize('height')} />
      <NumberField label="바닥에서의 높이" value={position.elevation} min={0} max={LENGTH.max} commit={move('elevation')} />
      <NumberField label="돌린 각도" unit="도" value={rotation} min={0} max={359} commit={(value) => set({ rotation: value }, '돌리기')} />
    </>
  )
}

/**
 * 놓인 가구와 빈 공간. 위치, 높이, 회전은 숫자로 고친다. 가구는 크기 대신 변형과 교체로 바꾸고(크기는 사본이 정한다),
 * 빈 공간은 크기와 이름을 고친다.
 */
function PlacementFields({ scene, placement, apply, furniture }: { scene: Scene; placement: Placement; apply: Apply; furniture: FurnitureActions }) {
  const { id, position, rotation, size, item } = placement
  const set = (patch: object, label: string) => apply((s) => editEntity(s, 'placements', id, patch), label)
  const move = (field: keyof typeof position) => (value: number) => set({ position: { ...position, [field]: value } }, '위치 바꾸기')
  const version = item.type === 'furniture' ? findEntity(scene, 'furnitureVersions', item.variantVersionId) : undefined
  const status = version ? libraryStatus(furniture.items, version) : null
  const sharing = version ? placementsUsing(scene, version.id).length : 0
  return (
    <>
      <BodyName entity={placement} kind="placements" apply={apply} />
      {item.type === 'furniture' ? (
        <>
          <Fact label="크기(너비×깊이×높이)" value={`${size.width}×${size.depth}×${size.height}mm`} />
          {version && version.options.length > 0 && <Fact label="고른 옵션" value={version.options.map((o) => `${o.name} ${o.value}`).join(', ')} />}
          {status?.type === 'changed' && (
            <div className="library-notice" role="status">
              <p><b>라이브러리에서 바뀜.</b> 이 가구의 라이브러리 정보가 놓은 뒤에 바뀌었습니다. 놓인 가구는 그대로입니다.</p>
              <div className="row">
                <button type="button" onClick={() => furniture.onUpdate(id, status.next, false)}>이 가구만 갱신</button>
                {sharing > 1 && <button type="button" onClick={() => furniture.onUpdate(id, status.next, true)}>같은 가구 {sharing}개 모두 갱신</button>}
              </div>
            </div>
          )}
          {status?.type === 'unmatched' && (
            <div className="library-notice" role="status">
              <p><b>라이브러리에서 바뀜.</b> 옵션이 달라져 같은 조합을 찾지 못했습니다. 변형을 다시 골라 주세요.</p>
            </div>
          )}
          <div className="row">
            {version && status && status.type !== 'not-mine' && (
              <button type="button" onClick={() => furniture.onVariant(id, version.furnitureId,
                selectionOf(furniture.items.get(version.furnitureId)!, version))}>변형 바꾸기</button>
            )}
            <button type="button" onClick={() => furniture.onReplace(id)}>다른 가구로 바꾸기</button>
            {version && status?.type === 'not-mine' && version.furnitureId !== 'box' && (
              <button type="button" onClick={() => furniture.onAddToLibrary(version)}>내 라이브러리에 추가</button>
            )}
          </div>
        </>
      ) : (
        <>
          <NumberField label="너비" value={size.width} {...LENGTH} commit={(width) => set({ size: { ...size, width } }, '크기 바꾸기')} />
          <NumberField label="깊이" value={size.depth} {...LENGTH} commit={(depth) => set({ size: { ...size, depth } }, '크기 바꾸기')} />
          <NumberField label="높이" value={size.height} {...LENGTH} commit={(height) => set({ size: { ...size, height } }, '크기 바꾸기')} />
          <div className="row">
            <button type="button" onClick={() => furniture.onFit(id)}>들어가는 가구 찾기</button>
            <button type="button" onClick={() => furniture.onReplace(id)}>가구로 바꾸기</button>
          </div>
        </>
      )}
      <NumberField label="가로 위치(x)" value={position.x} min={-POSITION} max={POSITION} commit={move('x')} />
      <NumberField label="세로 위치(y)" value={position.y} min={-POSITION} max={POSITION} commit={move('y')} />
      <NumberField label="바닥에서의 높이" value={position.elevation} min={0} max={LENGTH.max} commit={move('elevation')} />
      <NumberField label="돌린 각도" unit="도" value={rotation} min={0} max={359} commit={(value) => set({ rotation: value }, '돌리기')} />
      <p className="hint">위치는 가운데의 좌표(mm)입니다. 평면도에서 끌어 옮길 수도 있습니다.</p>
    </>
  )
}

/** 좌표의 한도. scene-core의 길이 한도(10km)보다 작게, 집보다는 넉넉하게 둔다. */
const POSITION = 1_000_000

export function LevelFields({ scene, levelId, apply }: { scene: Scene; levelId: string; apply: Apply }) {
  const level = findEntity(scene, 'levels', levelId)
  if (!level) return null
  const set = (patch: { name?: string; ceilingHeight?: number }, label: string) => apply((s) => editEntity(s, 'levels', levelId, patch), label)
  return (
    <>
      <TextField label="층 이름" value={level.name} commit={(name) => (name.trim() ? set({ name: name.trim() }, '층 이름 바꾸기') : '이름을 적어 주세요.')} />
      <NumberField label="천장 높이" value={level.ceilingHeight} min={500} max={20_000} commit={(ceilingHeight) => set({ ceilingHeight }, '천장 높이 바꾸기')} />
    </>
  )
}
