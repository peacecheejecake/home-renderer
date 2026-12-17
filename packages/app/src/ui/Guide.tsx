import type { EditorTool } from '@home-renderer/editor-2d'
import type { GuideStep } from '../state/guide.ts'
import { Icon } from './icons.tsx'

export interface GuideActions {
  upload(): void
  tool(tool: EditorTool): void
  pickRoom(): void
  walk(): void
  skip(step: GuideStep): void
  hide(): void
}

type Action = [label: string, run: (actions: GuideActions) => void]

const steps: Record<GuideStep, { title: string; text: string; actions: [Action, ...Action[]] }> = {
  upload: {
    title: '평면도 올리기', text: '평면도 사진이나 PDF가 있으면 깔고 따라 그리세요. 없으면 바로 벽을 그려도 됩니다.',
    actions: [['평면도 올리기', (a) => a.upload()], ['그림 없이 그리기', (a) => { a.skip('upload'); a.tool({ type: 'wall' }) }]],
  },
  scale: {
    title: '실제 크기 맞추기', text: '그림에서 길이를 아는 벽의 양 끝을 차례로 누르고 실제 길이를 적으세요. 단위는 mm라서 3.6m는 3600입니다.',
    actions: [['축척 맞추기', (a) => a.tool({ type: 'scale' })]],
  },
  walls: {
    title: '벽 그리기', text: '방의 모서리를 차례로 누르세요. 처음 누른 곳으로 돌아오면 방이 만들어집니다.',
    actions: [['벽 그리기', (a) => a.tool({ type: 'wall' })]],
  },
  openings: {
    title: '문과 창 놓기', text: '종류를 고르고 벽을 누르면 그 자리에 놓입니다.',
    actions: [['문 놓기', (a) => a.tool({ type: 'opening', kind: 'door' })], ['창 놓기', (a) => a.tool({ type: 'opening', kind: 'window' })]],
  },
  rooms: {
    title: '방 이름과 색 정하기', text: '평면도에서 방을 누르면 이름과 종류, 바닥·벽·천장 색을 정하고 사진을 붙일 수 있습니다.',
    actions: [['첫 번째 방 고르기', (a) => a.pickRoom()]],
  },
  walk: {
    title: '3D로 걸어 보기', text: '만든 집에 들어가 눈높이에서 둘러보세요.',
    actions: [['걸어 보기', (a) => a.walk()]],
  },
}

/** 다음에 할 일 하나와 전체 순서. 좁은 화면에서는 한 줄로 줄인다. */
export function Guide({ list, current, actions }: {
  list: readonly { step: GuideStep; done: boolean }[]
  current: GuideStep
  actions: GuideActions
}) {
  const { title, text, actions: buttons } = steps[current]
  return (
    <section className="guide" aria-label="다음 할 일">
      <div className="guide-head">
        <p>다음 할 일 <span>{list.findIndex((s) => s.step === current) + 1}/{list.length}</span></p>
        <button type="button" className="icon" aria-label="안내 닫기" title="안내 닫기" onClick={actions.hide}><Icon name="close" size={18} /></button>
      </div>
      <h2>{title}</h2>
      <p className="guide-text">{text}</p>
      <div className="guide-actions">
        {buttons.map(([label, run], i) => <button key={label} type="button" className={i === 0 ? 'main' : undefined} onClick={() => run(actions)}>{label}</button>)}
        {current !== 'upload' && current !== 'walls' && <button type="button" className="quiet" onClick={() => actions.skip(current)}>건너뛰기</button>}
      </div>
      <ol>
        {list.map(({ step, done }) => (
          <li key={step} data-done={done || undefined} aria-current={step === current ? 'step' : undefined}>
            {done ? <Icon name="check" size={15} /> : <i />}{steps[step].title}{done && <span className="sr">완료</span>}
          </li>
        ))}
      </ol>
    </section>
  )
}
