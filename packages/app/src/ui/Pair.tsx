import { PlanEditor, type PlanCamera, type PlanEditorHandle } from '@home-renderer/editor-2d'
import type { ViewMode } from '@home-renderer/renderer-3d'
import { findEntity, type Selection } from '@home-renderer/scene-core'
import { useCallback, useEffect, useId, useRef, useState, type Ref } from 'react'
import { missingLevel, pairLevels, type Pair, type PairSideName } from '../state/pair.ts'
import type { Store } from '../state/store.ts'
import { LazyPart, lazyPart } from './LazyPart.tsx'
import { PAIR_PLAN, WIDE, useMatch } from './media.ts'
import type { ThreeState } from './ThreePane.tsx'

const ThreePane = lazyPart(() => import('./ThreePane.tsx'))

const SIDE_NAME: Record<PairSideName, string> = { before: '이전', after: '이후' }
/** 전환 줄을 옆으로 이만큼(px) 밀면 다른 쪽으로 바꾼다. */
const SWIPE = 40

/** 비교·병합 알림 줄에 두는 나란히 보기 단추(M5-9) */
export function PairToggle({ paired, onChange }: { paired: boolean; onChange(paired: boolean): void }) {
  return <button type="button" aria-pressed={paired} onClick={() => onChange(!paired)}>나란히 보기</button>
}

/**
 * 나란히 비교(VC-8, 계획 2.7). 두 장면을 같은 크기로 옆에 두고 시점을 함께 쓴다.
 * - 평면도: 넓은 화면과 눕힌 휴대폰에서 둘을 놓고 확대·이동을 함께 쓴다(editor-2d camera).
 * - 3D: 넓은 화면에서만 둘을 놓는다. 시점은 view 하나를 함께 쓰며, 되울림은 SceneView의 EchoFilter가 막는다(M5-5b).
 * - 그 밖(휴대폰 세로, 좁은 창의 3D)은 한 화면에서 이전·이후를 눌러 바꾼다. 캔버스는 하나이고 시점은 그대로다.
 * 한쪽 장면에 그 층이 없으면 그쪽에 알림을 띄운다. 보기만 하며 고칠 수 없다.
 */
export function PairStage({ pair, view, levelId, onLevel, selected, onSelect, three, onMode, onOwnMove, underlayUrl, underlayOpacity, planRef }: {
  pair: Pair
  view: 'plan' | '3d'
  levelId: string
  onLevel(levelId: string): void
  /** 고른 것. 그 요소가 있는 쪽에서만 고른 것으로 그린다. */
  selected: Selection
  onSelect(selection: Selection, side: PairSideName): void
  three: Store<ThreeState>
  onMode(mode: ViewMode): void
  /** 내가 3D 시점을 움직였다(ThreePane과 같다). 따라가기를 푼다(M5-11). */
  onOwnMove?: (() => void) | undefined
  underlayUrl(imageId: string): string | null | undefined
  underlayOpacity: number
  /** 이후 쪽(한 화면일 때는 보이는 쪽) 평면도. 부르는 쪽의 전체 보기가 양쪽에 맞춰진다. */
  planRef?: Ref<PlanEditorHandle> | undefined
}) {
  const wide = useMatch(WIDE)
  const planPair = useMatch(PAIR_PLAN)
  const both = view === '3d' ? wide : planPair
  const [shown, setShown] = useState<PairSideName>('after')
  const [camera, setCamera] = useState<PlanCamera | null>(null)
  const levels = pairLevels(pair)
  const levelSelect = useId()
  const own = useRef<PlanEditorHandle>(null)
  const attach = useCallback((handle: PlanEditorHandle | null) => {
    own.current = handle
    if (typeof planRef === 'function') planRef(handle)
    else if (planRef) planRef.current = handle
  }, [planRef])

  // 처음 열 때와 층·배치가 바뀔 때 양쪽을 이후 쪽의 전체 보기에 맞춘다. 각자 맞추면 두 장면의 범위가 달라 어긋난다.
  useEffect(() => {
    if (view !== 'plan') return
    const frame = requestAnimationFrame(() => own.current?.fitAll())
    return () => cancelAnimationFrame(frame)
  }, [view, both, levelId])

  const swipe = useRef<number | null>(null)
  const side = (name: PairSideName, primary: boolean) => {
    const { scene, label, emphasis, ghosts } = pair[name]
    const missing = missingLevel(pair, name, levelId)
    const selection = selected && findEntity(scene, selected.kind, selected.id) ? selected : null
    return (
      <section className="pane pair-side" data-side={name} aria-label={`${SIDE_NAME[name]}: ${label}`}>
        {both && <p className="pair-label"><b>{SIDE_NAME[name]}</b> {label}</p>}
        <div className="pair-body">
          {missing ? <p className="pair-missing" role="status">{missing}</p> : view === 'plan' ? (
            <PlanEditor ref={primary ? attach : undefined} scene={scene} levelId={levelId} selection={selection} onSelect={(next) => onSelect(next, name)}
              tool={{ type: 'select' }} onExitTool={() => {}} onChange={() => {}} readOnly snap={{ enabled: false }}
              underlayUrl={underlayUrl} underlayOpacity={underlayOpacity} emphasis={emphasis} ghosts={ghosts}
              camera={camera} onCameraChange={setCamera} />
          ) : (
            <LazyPart what="3D 화면" waiting="3D 화면을 준비하는 중입니다…">
              <ThreePane scene={scene} levelId={levelId} selection={selection} onSelect={(next) => onSelect(next, name)} view={three} onMode={onMode}
                onEmpty={() => {}} tool={{ type: 'select' }} snap={false} onChange={() => {}} onExitTool={() => {}} readOnly
                emphasis={emphasis} ghosts={ghosts} chrome={primary} onOwnMove={onOwnMove} />
            </LazyPart>
          )}
        </div>
      </section>
    )
  }

  return (
    <div className="pair" data-layout={both ? 'both' : 'switch'}>
      {(!both || levels.length > 1) && (
        <div className="pair-bar">
          {!both && (
            <div className="segments pair-switch" role="group" aria-label="보는 쪽" title="눌러서 바꾸거나 옆으로 밀어 바꿉니다"
              onPointerDown={(e) => { swipe.current = e.clientX }}
              onPointerUp={(e) => {
                const from = swipe.current
                swipe.current = null
                if (from === null || Math.abs(e.clientX - from) < SWIPE) return
                // 왼쪽으로 밀면 오른쪽(이후)이 들어온다.
                setShown(e.clientX < from ? 'after' : 'before')
              }}>
              {(['before', 'after'] as const).map((name) => (
                <button key={name} type="button" aria-pressed={shown === name} onClick={() => setShown(name)}>
                  <b>{name === 'before' ? 'A' : 'B'} {SIDE_NAME[name]}</b> <span>{pair[name].label}</span>
                </button>
              ))}
            </div>
          )}
          {levels.length > 1 && (
            <div className="pair-level">
              <label htmlFor={levelSelect}>층</label>
              <select id={levelSelect} value={levelId} onChange={(e) => onLevel(e.target.value)}>
                {levels.map((l) => <option key={l.id} value={l.id}>{l.name || '이름 없는 층'}</option>)}
              </select>
            </div>
          )}
        </div>
      )}
      <div className="pair-panes">
        {both ? <>{side('before', false)}{side('after', true)}</> : side(shown, true)}
      </div>
    </div>
  )
}
