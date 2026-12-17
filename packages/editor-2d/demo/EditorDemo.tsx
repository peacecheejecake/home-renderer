import { applyChanges, invertChanges, type Change, type Scene, type Selection } from '@home-renderer/scene-core'
import { useEffect, useRef, useState } from 'react'
import {
  PlanEditor, fixtureCatalog, openingCatalog, type EditorTool, type FixtureKind, type OpeningKind, type PlanEditorHandle,
} from '../src/index.ts'
import { scenes, underlayImage } from './scenes.ts'

const query = new URLSearchParams(location.search)

interface Entry { label: string; changes: Change[]; inverse: Change[] }
/** 시험에서 장면을 읽고, 다른 사람이 고친 것처럼 밖에서 바꾼다. */
interface DemoWindow { demo: { scene: Scene; history: Entry[]; apply(changes: Change[]): void } }

const simple: [EditorTool['type'], string][] = [['select', '선택'], ['wall', '벽'], ['divider', '경계선'], ['scale', '축척'], ['underlay', '배경 옮기기']]

/** 편집 도구의 사용 예. 앱처럼 장면과 실행 취소 기록을 가진다. */
export function EditorDemo() {
  const [scene, setScene] = useState(() => scenes[query.get('scene') ?? 'empty']!())
  const [done, setDone] = useState<Entry[]>([])
  const [undone, setUndone] = useState<Entry[]>([])
  const [selection, setSelection] = useState<Selection>(null)
  const [tool, setTool] = useState<EditorTool>({ type: 'select' })
  const [snap, setSnap] = useState(true)
  const editor = useRef<PlanEditorHandle>(null)

  const apply = (changes: Change[]) => setScene((old) => applyChanges(old, changes))
  const undo = () => {
    const last = done.at(-1)
    if (!last) return
    apply(last.inverse)
    setDone(done.slice(0, -1))
    setUndone([...undone, last])
  }
  const redo = () => {
    const last = undone.at(-1)
    if (!last) return
    apply(last.changes)
    setUndone(undone.slice(0, -1))
    setDone([...done, last])
  }
  useEffect(() => {
    (window as unknown as DemoWindow).demo = { scene, history: done, apply }
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== 'KeyZ' || !(event.ctrlKey || event.metaKey) || event.target instanceof HTMLInputElement) return
      event.preventDefault()
      if (event.shiftKey) redo()
      else undo()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <main>
      <div className="bar tools">
        {simple.map(([type, label]) => (
          <button key={type} type="button" aria-pressed={tool.type === type} onClick={() => setTool({ type } as EditorTool)}>{label}</button>
        ))}
        <select aria-label="문·창" value={tool.type === 'opening' ? tool.kind : ''} data-on={tool.type === 'opening' || undefined}
          onChange={(e) => setTool({ type: 'opening', kind: e.target.value as OpeningKind })}>
          <option value="" disabled>문·창</option>
          {Object.entries(openingCatalog).map(([kind, { label }]) => <option key={kind} value={kind}>{label}</option>)}
        </select>
        <select aria-label="설비" value={tool.type === 'fixture' ? tool.kind : ''} data-on={tool.type === 'fixture' || undefined}
          onChange={(e) => setTool({ type: 'fixture', kind: e.target.value as FixtureKind })}>
          <option value="" disabled>설비</option>
          {Object.entries(fixtureCatalog).map(([kind, { label }]) => <option key={kind} value={kind}>{label}</option>)}
        </select>
        <label><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />맞춤</label>
        <button type="button" onClick={undo} disabled={done.length === 0}>실행 취소</button>
        <button type="button" onClick={redo} disabled={undone.length === 0}>다시 실행</button>
        <output data-testid="log">{done.length > 0 ? `${done.length} ${done.at(-1)!.label}` : '0'}</output>
        <output data-testid="selection">{selection ? `${selection.kind}:${selection.id}` : '선택 없음'}</output>
      </div>
      <div className="stage">
        <PlanEditor ref={editor} scene={scene} levelId="level-1" selection={selection} onSelect={setSelection} tool={tool}
          snap={{ enabled: snap }} underlayUrl={() => underlayImage} onExitTool={() => setTool({ type: 'select' })}
          onChange={(changes, { label }) => {
            setDone([...done, { label, changes, inverse: invertChanges(scene, changes) }])
            setUndone([])
            apply(changes)
          }} />
      </div>
    </main>
  )
}
