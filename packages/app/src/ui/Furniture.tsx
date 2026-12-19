import { makeVersion, type FurnitureItem, type LibraryPhoto, type Selection as ItemSelection, type StoredItem } from '@home-renderer/furniture'
import {
  FitFinder, FurnitureForm, FurnitureList, SpaceForm, VariantPicker, useLibrary, type ColorInput, type Picked,
} from '@home-renderer/furniture/ui'
import type { FilePicker } from '@home-renderer/platform'
import { createId, type FurnitureVersion, type Size } from '@home-renderer/scene-core'
import { useEffect, useMemo, useRef, useState } from 'react'
import { decodeImage, downloadLibrary } from '../browser.ts'
import { ImageUrls } from '../state/images.ts'
import type { Library } from '../state/library.ts'
import { applyImport, prepareImport, readLibraryFile, type ImportChoice, type ImportPlan } from '../state/library-file.ts'
import { LibraryPhotos } from '../state/library-photos.ts'
import { mountElevation } from '../state/library-sync.ts'
import { useStore } from '../state/store.ts'
import type { HomeLibrary, Workspace } from '../state/desk.ts'
import type { PhotoInput } from '@home-renderer/furniture/ui'
import { NumberField } from './fields.tsx'
import { useOpenLink } from './links.ts'
import { LibraryChanges } from './LibraryChanges.tsx'
import { ImageColorPicker, type SuggestedColor } from './Photos.tsx'
import { Modal } from './Modal.tsx'
import { PartsAssist } from './PartsAi.tsx'
import { ProductLinkAssist } from './ProductLinkAi.tsx'
import { ScreenshotAssist } from './ScreenshotAi.tsx'
import type { ServerSide } from './Server.tsx'
import { notify, notifyError } from './toasts.tsx'
import type { AiHomeRef } from '../state/ai/jobs.ts'
import { COLOR_SIDE, productColor } from '../state/ai/parts.ts'
import { imagePixels } from '../state/ai/pixels.ts'

/** 가구 창을 무엇으로 열었는지 */
export type FurnitureTask =
  /** 고르거나 등록해 놓는다. */
  | { type: 'place' }
  /** 놓인 배치를 다른 가구로 바꾼다. */
  | { type: 'replace'; placementId: string; name: string }
  /** 놓인 가구의 변형을 다시 고른다. */
  | { type: 'variant'; placementId: string; itemId: string; selection: ItemSelection | null }
  /** 빈 공간에 들어가는 가구를 찾아 그 자리에 바꿔 넣는다. */
  | { type: 'fit'; placementId: string; space: Size; name: string }

type Page =
  | { type: 'list' }
  | { type: 'form'; itemId: string | undefined }
  | { type: 'pick'; itemId: string }
  | { type: 'space' }
  | { type: 'import'; plan: ImportPlan; choices: Map<string, ImportChoice> }
  | { type: 'agent' }

/** 고른 것을 놓을 때 넘기는 것. elevation은 바닥에서의 높이다. */
export type PlaceRequest =
  | { type: 'furniture'; version: FurnitureVersion; elevation: number }
  | { type: 'void'; size: Size; name: string }

/**
 * 가구 라이브러리 창. 목록·검색, 등록·수정, 변형 고르기, 빈 공간 만들기, 내보내기·불러오기를 한곳에서 한다.
 * 고르면 onPlace로 놓을 것을, 바꾸기면 onReplace로 새 사본을 알린다. 장면은 편집 화면이 바꾼다.
 */
export function FurnitureDialog({ workspace, library: given, files, task, ceiling, ai, onPlace, onReplace, onClose }: {
  workspace: Workspace
  /** 이 집의 라이브러리. 없으면 이 기기의 라이브러리다. 서버 집은 서버 라이브러리를 넘긴다. */
  library?: HomeLibrary | undefined
  files: FilePicker
  task: FurnitureTask
  /** 벽걸이 가구의 높이를 정할 때 쓰는 지금 층의 천장 높이 */
  ceiling: number
  /** 등록 양식의 AI 단추(스크린샷으로 채우기 M4-10b, 부품 제안 M4-11, 링크로 채우기 M4-12b)가 쓰는 서버와 작업을 시작한 집 */
  ai?: { server: ServerSide | undefined; home: AiHomeRef; onSignIn?: (() => void) | undefined } | undefined
  onPlace(request: PlaceRequest): void
  /** rotate는 더 돌릴 각도(90도 돌려야 들어갈 때) */
  onReplace(version: FurnitureVersion, rotate: number): void
  onClose(): void
}) {
  const { platform, cleanup } = workspace
  const openLink = useOpenLink()
  const library: HomeLibrary = given ?? workspace.library
  /** 서버 라이브러리면 사진도 서버에 두고, 이 기기에만 있는 일(파일 내보내기·불러오기, 에이전트 기록)은 감춘다. */
  const remote = library.photos
  const reloadKey = useStore(library.changes)
  const state = useLibrary(library.store, reloadKey)
  const items = useMemo(() => state.items.map((s) => s.item), [state.items])
  const [page, setPage] = useState<Page>(task.type === 'variant' ? { type: 'pick', itemId: task.itemId } : { type: 'list' })
  const [photos, setPhotos] = useState<PhotoInput | null>(remote ?? null)
  const [colorAsk, setColorAsk] = useState<{ photo: LibraryPhoto | undefined; resolve(color: string | null): void } | null>(null)
  const [busy, setBusy] = useState(false)
  /** 링크로 채우기에서 '스크린샷으로 채우기'를 누르면 그 단추로 간다 */
  const shotBox = useRef<HTMLDivElement>(null)

  // 불러오기에서 고르는 동안 쥔 사진. 고르다가 편집 화면을 떠나 창이 그냥 사라져도 놓는다.
  const importing = useRef<ImportPlan | null>(null)
  importing.current = page.type === 'import' ? page.plan : null

  // 고른 사진은 이 창이 닫힐 때까지 쥔다. 저장하지 않은 가구의 사진은 닫은 뒤 정리된다.
  useEffect(() => {
    if (remote) return
    const urls = new ImageUrls(platform.assets)
    setPhotos(new LibraryPhotos(files, platform.assets, urls, (name, message) => notify(`${name}: ${message}`, { error: true })))
    return () => {
      const plan = importing.current
      void Promise.all([urls.close(), plan?.release()]).then(() => cleanup.run())
    }
  }, [platform, files, cleanup, remote])

  const colors: ColorInput = useMemo(() => ({
    pick: (photo) => new Promise<string | null>((resolve) => setColorAsk({ photo, resolve })),
  }), [])
  const productSuggestion = useProductColor(colorAsk?.photo, photos)
  const answerColor = (color: string | null) => {
    colorAsk?.resolve(color)
    setColorAsk(null)
  }

  const title = task.type === 'replace' ? `${task.name}을(를) 바꿀 가구`
    : task.type === 'fit' ? `${task.name}에 들어가는 가구`
    : task.type === 'variant' ? '변형 바꾸기'
    : '가구'
  const stored = (id: string) => state.items.find((s) => s.id === id)

  const exportAll = async () => {
    setBusy(true)
    try {
      const missing = await downloadLibrary(platform.saver, items, platform.assets.get)
      notify(missing > 0 ? `라이브러리 파일을 만들었습니다. 찾지 못한 사진 ${missing}장은 빠졌습니다.` : '라이브러리 파일을 만들었습니다.', { error: missing > 0 })
    } catch (error) {
      notifyError(error)
    } finally {
      setBusy(false)
    }
  }
  const importFile = async () => {
    let plan: ImportPlan | null = null
    try {
      const [file] = await files.pick({ accept: [] })
      if (!file) return
      setBusy(true)
      plan = await prepareImport(platform.assets, library.store, await readLibraryFile(file, decodeImage))
      if (plan.clashes.length > 0) {
        setPage({ type: 'import', plan, choices: new Map(plan.clashes.map(({ theirs }) => [theirs.id, 'mine' as const])) })
        plan = null
        return
      }
      await finishImport(plan, new Map())
    } catch (error) {
      notifyError(error)
    } finally {
      if (plan) await plan.release()
      setBusy(false)
    }
  }
  const finishImport = async (plan: ImportPlan, choices: ReadonlyMap<string, ImportChoice>) => {
    try {
      const result = await applyImport(library.store, plan, choices)
      library.changed()
      const parts = [
        result.added > 0 && `${result.added}개 추가`, result.replaced > 0 && `${result.replaced}개 바꿈`,
        result.kept > 0 && `${result.kept}개는 그대로 둠`, plan.same > 0 && `같은 가구 ${plan.same}개는 넘어감`,
      ].filter(Boolean)
      notify(`라이브러리를 불러왔습니다. ${parts.join(', ') || '바뀐 것이 없습니다'}.`)
      if (result.conflicts.length > 0) {
        notify(`그사이 다른 곳에서 바뀌어 불러오지 않은 가구: ${result.conflicts.join(', ')}`, { error: true })
      }
    } finally {
      await plan.release()
    }
  }

  return (
    <Modal title={title} className="full furniture-dialog" onClose={() => {
      if (page.type === 'import') void page.plan.release()
      onClose()
    }} actions={(
      <>
        {page.type !== 'list' && task.type !== 'variant' && (
          <button type="button" onClick={() => {
            if (page.type === 'import') void page.plan.release()
            setPage({ type: 'list' })
          }}>목록으로</button>
        )}
        <button type="button" onClick={() => {
          if (page.type === 'import') void page.plan.release()
          onClose()
        }}>닫기</button>
      </>
    )}>
      <div className="furniture-body">
        {state.error && <p className="problem" role="alert">{state.error}</p>}
        {state.loading && <p role="status">라이브러리를 읽는 중입니다…</p>}
        {page.type === 'list' && task.type === 'fit' && (
          <FitFinder items={items} space={task.space} onPick={(item, variant) => {
            try {
              onReplace(makeVersion(item, variant.selection), variant.rotated ? 90 : 0)
            } catch (error) {
              notifyError(error)
            }
          }} />
        )}
        {page.type === 'list' && task.type !== 'fit' && (
          <>
            <div className="row furniture-actions">
              {task.type === 'place' && <button type="button" onClick={() => setPage({ type: 'space' })}>빈 공간 놓기</button>}
              {!remote && (
                <>
                  <button type="button" disabled={busy || items.length === 0} onClick={() => void exportAll()}>라이브러리 내보내기</button>
                  <button type="button" disabled={busy} onClick={() => void importFile()}>파일에서 불러오기</button>
                  <button type="button" onClick={() => setPage({ type: 'agent' })}>에이전트가 바꾼 가구</button>
                </>
              )}
            </div>
            <FurnitureList items={items} broken={state.broken} photos={photos ?? undefined}
              onOpen={(item) => setPage({ type: 'pick', itemId: item.id })} onNew={() => setPage({ type: 'form', itemId: undefined })} />
          </>
        )}
        {page.type === 'form' && photos && (
          <FurnitureForm key={page.itemId ?? 'new'} store={library.store} itemId={page.itemId} newId={createId} photos={photos} colors={colors}
            reloadKey={reloadKey} onOpenLink={openLink}
            assist={ai && ((form) => (
              <>
                <ProductLinkAssist form={form} server={ai.server} home={ai.home} photos={photos} photosOnServer={remote !== undefined}
                  onSignIn={ai.onSignIn} onScreenshot={() => focusScreenshot(shotBox.current)} />
                <div ref={shotBox} className="shot-box-wrap">
                  <ScreenshotAssist form={form} server={ai.server} home={ai.home} files={files} photos={photos} onSignIn={ai.onSignIn} />
                </div>
                <PartsAssist form={form} server={ai.server} home={ai.home} photos={photos} onSignIn={ai.onSignIn} />
              </>
            ))}
            onSaved={(saved: StoredItem) => {
              library.changed()
              setPage({ type: 'pick', itemId: saved.id })
            }}
            onCancel={() => setPage(page.itemId ? { type: 'pick', itemId: page.itemId } : { type: 'list' })} />
        )}
        {page.type === 'pick' && (
          <PickPage key={`${page.itemId}/${stored(page.itemId)?.revision ?? ''}`} item={stored(page.itemId)?.item} loading={state.loading}
            task={task} ceiling={ceiling}
            onEdit={() => setPage({ type: 'form', itemId: page.itemId })}
            onDelete={async () => {
              try {
                await library.store.delete(page.itemId)
                library.changed()
                notify('라이브러리에서 지웠습니다. 이미 놓은 가구는 그대로 남습니다.')
                setPage({ type: 'list' })
              } catch (error) {
                notifyError(error)
              }
            }}
            onPlace={(picked, elevation) => {
              if (task.type === 'place') onPlace({ type: 'furniture', version: picked.version, elevation })
              else onReplace(picked.version, 0)
            }} />
        )}
        {page.type === 'agent' && !remote && <LibraryChanges library={workspace.library} assets={platform.assets} />}
        {page.type === 'space' && (
          <SpaceForm submitLabel="놓을 자리 고르기" onCancel={() => setPage({ type: 'list' })}
            onCreate={(space) => onPlace({ type: 'void', size: space.size, name: space.name })} />
        )}
        {page.type === 'import' && (
          <ImportChoices plan={page.plan} choices={page.choices} onChange={(choices) => setPage({ ...page, choices })}
            onApply={async () => {
              setBusy(true)
              try {
                await finishImport(page.plan, page.choices)
                setPage({ type: 'list' })
              } catch (error) {
                notifyError(error)
              } finally {
                setBusy(false)
              }
            }} busy={busy} />
        )}
      </div>
      {colorAsk && (
        <ImageColorPicker title="사진에서 색 고르기" action="이 색 쓰기" url={(id) => photos?.url(id)} onPick={answerColor} onClose={() => answerColor(null)}
          suggestion={productSuggestion}
          photos={colorAsk.photo ? [{ key: colorAsk.photo.imageId, ...colorAsk.photo, label: '가구 사진' }] : []}
          empty={<p>색을 찍을 사진이 없습니다. 가구에 사진을 먼저 붙여 주세요.</p>} />
      )}
    </Modal>
  )
}

/**
 * 링크로 가져올 수 없을 때 스크린샷 단추로 간다. 파일 고르기 창은 사용자가 직접 누른 때에만 열리므로(브라우저 규칙) 누르지 않고 옮겨만 둔다.
 * 단추를 쓸 수 없으면 그 옆의 까닭과 다른 길(로그인 등)로 간다.
 */
function focusScreenshot(box: HTMLElement | null) {
  if (!box) return
  const target = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => !b.disabled)
  box.scrollIntoView({ block: 'nearest' })
  if (target) target.focus()
}

/**
 * 가구 사진의 대표색(배경을 뺀 상품 색, M4-11 기준 3). AI를 부르지 않고 이 브라우저에서 픽셀로 잰다.
 * 색 찍기 창에 '사진으로 제안한 색'으로 보이고, 누르면 근거로 사진 전체를 표시한다. 골라 쓰면 사용자가 고른 색이 된다.
 */
function useProductColor(photo: LibraryPhoto | undefined, photos: PhotoInput | null): SuggestedColor | null {
  const [found, setFound] = useState<{ imageId: string; hex: string } | null>(null)
  const url = photo && photos?.url(photo.imageId)
  useEffect(() => {
    if (!photo || !url) return
    let stopped = false
    void imagePixels(url, COLOR_SIDE).then((pixels) => productColor(pixels), () => null).then((hex) => {
      if (!stopped && hex) setFound({ imageId: photo.imageId, hex })
    })
    return () => { stopped = true }
  }, [photo, url])
  if (!photo || found?.imageId !== photo.imageId) return null
  const { width, height } = photo
  return { hex: found.hex, evidence: { imageId: photo.imageId, region: [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }] } }
}

function PickPage({ item, loading, task, ceiling, onEdit, onDelete, onPlace }: {
  item: FurnitureItem | undefined
  loading: boolean
  task: FurnitureTask
  ceiling: number
  onEdit(): void
  onDelete(): Promise<void>
  onPlace(picked: Picked, elevation: number): void
}) {
  const [picked, setPicked] = useState<Picked | null>(null)
  const [elevation, setElevation] = useState<number | null>(null)
  const [deleting, setDeleting] = useState(false)
  if (!item) return <p role="status">{loading ? '가구를 읽는 중입니다…' : '라이브러리에 없는 가구입니다. 다른 곳에서 지웠을 수 있습니다.'}</p>
  const placing = task.type === 'place'
  // 벽걸이 가구는 놓기 전에 높이를 정한다. 바닥 가구는 고르면 바로 놓을 자리를 고른다.
  if (picked && placing && picked.version.mount === 'wall') {
    const value = elevation ?? mountElevation(picked.version, ceiling)
    return (
      <section className="stack" aria-label="벽걸이 높이">
        <p><b>{picked.version.name}</b>은(는) 벽에 거는 가구입니다. 바닥에서 아랫면까지의 높이를 정하세요.</p>
        <NumberField label="바닥에서의 높이" value={value} min={0} max={Math.max(0, ceiling - picked.version.size.height)}
          commit={(next) => { setElevation(next); return null }} />
        <p className="hint">천장 높이 {ceiling.toLocaleString('ko-KR')}mm, 가구 높이 {picked.version.size.height.toLocaleString('ko-KR')}mm. 놓은 뒤에도 속성에서 고칠 수 있습니다.</p>
        <div className="row">
          <button type="button" onClick={() => setPicked(null)}>다시 고르기</button>
          <button type="button" className="main" onClick={() => onPlace(picked, value)}>놓을 자리 고르기</button>
        </div>
      </section>
    )
  }
  return (
    <>
      <VariantPicker item={item} initial={task.type === 'variant' ? task.selection ?? undefined : undefined}
        pickLabel={placing ? '놓을 자리 고르기' : '이것으로 바꾸기'}
        onPick={(next) => {
          if (placing && next.version.mount === 'wall') setPicked(next)
          else onPlace(next, 0)
        }} />
      {task.type !== 'variant' && (
        <div className="row furniture-actions">
          <button type="button" onClick={onEdit}>이 가구 고치기</button>
          {deleting ? (
            <>
              <span>라이브러리에서 지울까요? 놓은 가구는 그대로 남습니다.</span>
              <button type="button" className="danger" onClick={() => void onDelete()}>지우기</button>
              <button type="button" onClick={() => setDeleting(false)}>그만두기</button>
            </>
          ) : <button type="button" className="danger" onClick={() => setDeleting(true)}>라이브러리에서 지우기</button>}
        </div>
      )}
    </>
  )
}

const choiceNames: Record<ImportChoice, string> = { mine: '지금 것 두기', theirs: '파일의 것으로 바꾸기', both: '둘 다 두기' }

/** 같은 가구가 이미 있을 때 가구마다 고른다. 기본은 지금 것을 두는 것이다(덮어쓰지 않는다). */
function ImportChoices({ plan, choices, onChange, onApply, busy }: {
  plan: ImportPlan
  choices: ReadonlyMap<string, ImportChoice>
  onChange(choices: Map<string, ImportChoice>): void
  onApply(): void
  busy: boolean
}) {
  return (
    <section className="stack" aria-label="이미 있는 가구">
      <p>파일의 가구 {plan.clashes.length}개가 라이브러리에 이미 있고 내용이 다릅니다. 가구마다 어떻게 할지 고르세요.
        {plan.items.length > 0 && ` 새 가구 ${plan.items.length}개는 그대로 추가합니다.`}</p>
      {plan.clashes.map(({ theirs, mine }) => (
        <fieldset key={theirs.id} className="import-choice">
          <legend>{mine.item.name}{theirs.name !== mine.item.name ? ` / 파일: ${theirs.name}` : ''}</legend>
          {(Object.keys(choiceNames) as ImportChoice[]).map((choice) => (
            <label key={choice}>
              <input type="radio" name={`import-${theirs.id}`} checked={choices.get(theirs.id) === choice}
                onChange={() => onChange(new Map(choices).set(theirs.id, choice))} />
              {choiceNames[choice]}
            </label>
          ))}
        </fieldset>
      ))}
      <div className="row">
        <button type="button" className="main" disabled={busy} onClick={onApply}>불러오기</button>
      </div>
    </section>
  )
}
