import type { Selection } from '@home-renderer/scene-core'
import { useState } from 'react'
import { PlanView, type PlanCamera } from '../src/index.ts'
import { scenes } from './scenes.ts'

/**
 * ?pair: 두 평면도가 확대·이동을 함께 쓴다(나란히 비교, M5-9). 오른쪽은 껐다 켤 수 있어
 * 다시 그릴 때 함께 쓰는 카메라에서 시작하는지 볼 수 있다.
 */
export function PairDemo() {
  const [scene] = useState(() => scenes.furnished!())
  const [camera, setCamera] = useState<PlanCamera | null>(null)
  const [right, setRight] = useState(true)
  const [reports, setReports] = useState(0)
  const [selection, setSelection] = useState<Selection>(null)
  const report = (next: PlanCamera) => {
    setCamera(next)
    setReports((n) => n + 1)
  }
  return (
    <main style={{ display: 'grid', gridTemplateRows: 'auto 1fr', height: '100vh' }}>
      <div>
        <button type="button" data-testid="toggle-right" onClick={() => setRight(!right)}>오른쪽 {right ? '끄기' : '켜기'}</button>
        <output data-testid="reports">{reports}</output>
      </div>
      <div style={{ display: 'flex', gap: 2, minHeight: 0 }}>
        <section data-testid="left" style={{ flex: '1 1 0', minWidth: 0, position: 'relative' }}>
          <PlanView scene={scene} levelId="level-1" selection={selection} onSelect={setSelection} camera={camera} onCameraChange={report} />
        </section>
        <section data-testid="right" style={{ flex: '1 1 0', minWidth: 0, position: 'relative' }}>
          {right && <PlanView scene={scene} levelId="level-1" selection={selection} onSelect={setSelection} camera={camera} onCameraChange={report} />}
        </section>
      </div>
    </main>
  )
}
