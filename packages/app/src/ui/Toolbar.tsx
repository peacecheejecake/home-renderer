import { fixtureCatalog, openingCatalog, type EditorTool, type FixtureKind, type OpeningKind } from '@home-renderer/editor-2d'
import { changeSettings, settings } from '../state/settings.ts'
import { useStore } from '../state/store.ts'
import { Icon } from './icons.tsx'
import { Menu } from './Menu.tsx'

/** 평면도에서 쓰는 도구. 넓은 화면에서는 왼쪽, 휴대폰에서는 아래쪽에 놓인다. */
export function Toolbar({ tool, onTool, hasUnderlay, onUpload, onRemoveUnderlay }: {
  tool: EditorTool
  onTool(tool: EditorTool): void
  hasUnderlay: boolean
  onUpload(): void
  onRemoveUnderlay(): void
}) {
  const { snap, underlayOpacity } = useStore(settings)
  const button = (type: 'select' | 'wall' | 'divider', label: string, title: string) => (
    <button type="button" className="tool" title={title} aria-pressed={tool.type === type} onClick={() => onTool({ type })}>
      <Icon name={type} /><span>{label}</span>
    </button>
  )
  return (
    <div className="toolbar" role="toolbar" aria-label="그리기 도구">
      {button('select', '선택', '눌러서 고르고 끌어서 옮깁니다')}
      {button('wall', '벽', '모서리를 차례로 눌러 벽을 그립니다')}
      <Menu label="문·창" pressed={tool.type === 'opening'} button={<span className="tool"><Icon name="opening" /><span>문·창</span></span>}>
        {(close) => Object.entries(openingCatalog).map(([kind, { label }]) => (
          <button key={kind} type="button" aria-pressed={tool.type === 'opening' && tool.kind === kind}
            onClick={() => { onTool({ type: 'opening', kind: kind as OpeningKind }); close() }}>
            {kind === 'passage' ? `${label} (문 없이 뚫린 곳)` : label}
          </button>
        ))}
      </Menu>
      <Menu label="설비" pressed={tool.type === 'fixture'} button={<span className="tool"><Icon name="fixture" /><span>설비</span></span>}>
        {(close) => Object.entries(fixtureCatalog).map(([kind, { label }]) => (
          <button key={kind} type="button" aria-pressed={tool.type === 'fixture' && tool.kind === kind}
            onClick={() => { onTool({ type: 'fixture', kind: kind as FixtureKind }); close() }}>{label}</button>
        ))}
      </Menu>
      {button('divider', '경계선', '벽 없이 이어진 거실과 주방 같은 곳을 두 방으로 나눕니다')}
      <Menu label="평면도 그림" pressed={tool.type === 'scale' || tool.type === 'underlay'}
        button={<span className="tool"><Icon name="plan" /><span>평면도</span></span>}>
        {(close) => (
          <>
            <button type="button" onClick={() => { close(); onUpload() }}>{hasUnderlay ? '다른 평면도로 바꾸기' : '평면도 올리기'}</button>
            {hasUnderlay && (
              <>
                <button type="button" aria-pressed={tool.type === 'scale'} onClick={() => { onTool({ type: 'scale' }); close() }}>축척 맞추기</button>
                <button type="button" aria-pressed={tool.type === 'underlay'} onClick={() => { onTool({ type: 'underlay' }); close() }}>그림 위치 옮기기</button>
                <label className="menu-row">그림 진하기
                  <input type="range" min="0" max="1" step="0.05" value={underlayOpacity}
                    onChange={(e) => changeSettings({ underlayOpacity: Number(e.target.value) })} />
                </label>
                <button type="button" className="danger" onClick={() => { close(); onRemoveUnderlay() }}>그림 빼기</button>
              </>
            )}
          </>
        )}
      </Menu>
      <label className="tool snap" title="끝점, 벽, 직각, 격자에 자동으로 맞춥니다. Alt 키를 누르는 동안 잠시 꺼집니다">
        <input type="checkbox" role="switch" checked={snap} onChange={(e) => changeSettings({ snap: e.target.checked })} /><span>맞춤</span>
      </label>
    </div>
  )
}
