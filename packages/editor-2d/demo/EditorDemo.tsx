import {
  applyChanges, boxVersion, invertChanges, type Change, type Emphasis, type EmphasisGhost, type Scene, type Selection,
} from '@home-renderer/scene-core'
import { useEffect, useRef, useState } from 'react'
import {
  PlanEditor, PresenceLayer, fixtureCatalog, openingCatalog, type BodyGhost, type EditorTool, type FixtureKind, type MovingBody, type OpeningKind,
  type PlaceItem, type PlanEditorHandle, type PresenceMark,
} from '../src/index.ts'
import { scenes, underlayImage } from './scenes.ts'

const query = new URLSearchParams(location.search)

interface Entry { label: string; changes: Change[]; inverse: Change[] }
/** 시험에서 장면을 읽고, 다른 사람이 고친 것처럼 밖에서 바꾼다. */
interface DemoWindow {
  demo: { scene: Scene; history: Entry[]; apply(changes: Change[]): void; setMarks(marks: PresenceMark[]): void
    setGhosts(ghosts: (BodyGhost | EmphasisGhost)[]): void; setEmphasis(emphasis: Emphasis[]): void
  }
}

/** 접속 상태(M3-9)를 흉내 낸 다른 사람들. 실제로는 앱이 collab의 presence에서 만든다. */
const others: PresenceMark[] = [
  { key: 'tab-a', name: '지원', color: '#e11d48', cursor: { x: 2600, y: 2600 }, selection: { kind: 'rooms', id: 'room-living' } },
  { key: 'tab-b', name: 'Kim', color: '#0d9488', cursor: { x: 5200, y: 1200 }, selection: { kind: 'placements', id: 'table' } },
]

/** 가구 목록 화면 대신 고를 것. 가구는 확정 사본으로 넘긴다. */
const items: Record<string, PlaceItem> = {
  소파: { type: 'furniture', version: boxVersion({ width: 1800, depth: 900, height: 800 }, '소파') },
  협탁: { type: 'furniture', version: boxVersion({ width: 450, depth: 400, height: 550 }, '협탁') },
  화분: { type: 'furniture', version: boxVersion({ width: 300, depth: 300, height: 600 }, '화분') },
  '빈 공간': { type: 'void', size: { width: 1200, depth: 600, height: 750 }, name: '책상 자리' },
}

const simple: [EditorTool['type'], string][] = [['select', '선택'], ['wall', '벽'], ['divider', '경계선'], ['scale', '축척'], ['underlay', '배경 옮기기']]

/** 편집 도구의 사용 예. 앱처럼 장면과 실행 취소 기록을 가진다. */
export function EditorDemo() {
  const [scene, setScene] = useState(() => scenes[query.get('scene') ?? 'empty']!())
  const [done, setDone] = useState<Entry[]>([])
  const [undone, setUndone] = useState<Entry[]>([])
  const [selection, setSelection] = useState<Selection>(null)
  const [tool, setTool] = useState<EditorTool>({ type: 'select' })
  const [snap, setSnap] = useState(true)
  const [readOnly, setReadOnly] = useState(query.has('readonly'))
  const [moving, setMoving] = useState<MovingBody[]>([])
  const [ghosts, setGhosts] = useState<(BodyGhost | EmphasisGhost)[]>([])
  const [emphasis, setEmphasis] = useState<Emphasis[]>([])
  const [marks, setMarks] = useState<PresenceMark[]>([])
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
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
    (window as unknown as DemoWindow).demo = { scene, history: done, apply, setMarks, setGhosts, setEmphasis }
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
        <select aria-label="가구" value={tool.type === 'place' ? Object.keys(items).find((k) => items[k] === tool.item) : ''}
          data-on={tool.type === 'place' || undefined} onChange={(e) => setTool({ type: 'place', item: items[e.target.value]! })}>
          <option value="" disabled>가구</option>
          {Object.keys(items).map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <label><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />맞춤</label>
        <label><input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />보기 전용</label>
        <button type="button" onClick={() => setGhosts(ghosts.length > 0 ? [] : [
          { kind: 'placements', id: 'sofa', position: { x: 3000, y: 3000 }, rotation: 0, label: '다른 사람' },
        ])}>임시 위치</button>
        <button type="button" aria-pressed={marks.length > 0} onClick={() => setMarks(marks.length > 0 ? [] : others)}>다른 사람</button>
        <button type="button" onClick={undo} disabled={done.length === 0}>실행 취소</button>
        <button type="button" onClick={redo} disabled={undone.length === 0}>다시 실행</button>
        <output data-testid="log">{done.length > 0 ? `${done.length} ${done.at(-1)!.label}` : '0'}</output>
        <output data-testid="selection">{selection ? `${selection.kind}:${selection.id}` : '선택 없음'}</output>
        <output data-testid="moving">{moving.map((b) => `${b.id}@${b.position.x},${b.position.y}`).join(' ')}</output>
        {/* 글이 바뀔 때마다 도구 줄의 폭이 바뀌어 평면도가 움직이지 않게 자리를 차지하지 않는다. */}
        <output data-testid="cursor" hidden>{cursor ? `${cursor.x},${cursor.y}` : '커서 없음'}</output>
      </div>
      <div className="stage">
        <PlanEditor ref={editor} scene={scene} levelId="level-1" selection={selection} onSelect={setSelection} tool={tool}
          snap={{ enabled: snap }} underlayUrl={() => underlayImage} onExitTool={() => setTool({ type: 'select' })}
          readOnly={readOnly} onMoving={setMoving} ghosts={ghosts} emphasis={emphasis}
          onChange={(changes, { label }) => {
            setDone([...done, { label, changes, inverse: invertChanges(scene, changes) }])
            setUndone([])
            apply(changes)
          }}>
          <PresenceLayer marks={marks} onCursor={setCursor} />
        </PlanEditor>
      </div>
    </main>
  )
}
