import type { Room } from '@home-renderer/scene-core'
import { useEffect, useRef, useState, type ReactNode } from 'react'

export type Surface = 'floorColor' | 'wallColor' | 'ceilingColor'
export const surfaces: readonly (readonly [Surface, string])[] = [['floorColor', '바닥'], ['wallColor', '벽'], ['ceilingColor', '천장']]
export const surfaceName = (surface: Surface) => surfaces.find(([key]) => key === surface)![1]

/** 국내 주택의 마루, 벽지, 타일에서 흔한 색 */
const palette: readonly (readonly [string, string])[] = [
  ['#ffffff', '흰색'], ['#f5f0e6', '아이보리'], ['#e8dfd0', '베이지'], ['#d9d9d6', '밝은 회색'], ['#9a9a98', '회색'], ['#4a4d52', '짙은 회색'],
  ['#e3cba8', '밝은 오크'], ['#c9a26d', '오크'], ['#8a5a3c', '월넛'], ['#c5d3c1', '연한 초록'], ['#b9cfe0', '연한 파랑'], ['#ecd3cf', '연한 분홍'],
]

/** 색상표에서 고른다. 고르는 창을 끄는 동안의 중간 색은 넘기지 않아야 한 번에 되돌릴 수 있다. */
function CustomColor({ value, onPick }: { value: string; onPick(color: string): void }) {
  const input = useRef<HTMLInputElement>(null)
  const pick = useRef(onPick)
  const picking = useRef(false)
  useEffect(() => { pick.current = onPick })
  useEffect(() => {
    const element = input.current!
    // React의 onChange는 끄는 동안에도 불린다. 브라우저의 change는 고르기를 마쳤을 때 한 번 온다.
    const onChange = () => {
      picking.current = false
      pick.current(element.value)
    }
    const onInput = () => { picking.current = true }
    element.addEventListener('input', onInput)
    element.addEventListener('change', onChange)
    return () => {
      element.removeEventListener('input', onInput)
      element.removeEventListener('change', onChange)
    }
  }, [])
  // 고르는 창을 열어 둔 사이에 에이전트가 색을 바꿔도 고르던 색을 지킨다.
  useEffect(() => { if (!picking.current) input.current!.value = value }, [value])
  return <label className="color-custom">직접 고르기<input ref={input} type="color" defaultValue={value} /></label>
}

export function ColorSection({ room, onPick, onPhoto, ai }: {
  room: Room
  onPick(surface: Surface, color: string | undefined): void
  onPhoto(surface: Surface): void
  /** 사진으로 색 제안 단추(M4-9). 사진의 한 점 찍기와 같은 곳에 둔다. 고른 면을 받는다 */
  ai?: ((surface: Surface) => ReactNode) | undefined
}) {
  const [surface, setSurface] = useState<Surface>('floorColor')
  const current = room[surface]
  return (
    <section aria-labelledby="colors" className="colors">
      <h3 id="colors">색</h3>
      <div className="segments" role="group" aria-label="색을 정할 곳">
        {surfaces.map(([key, name]) => (
          <button key={key} type="button" aria-pressed={key === surface} onClick={() => setSurface(key)}>
            <span className="swatch" data-empty={room[key] === undefined || undefined} style={{ background: room[key] }} />{name}
          </button>
        ))}
      </div>
      <div className="palette" role="group" aria-label={`${surfaceName(surface)} 색`}>
        {palette.map(([color, name]) => (
          <button key={color} type="button" aria-label={name} title={name} aria-pressed={current?.toLowerCase() === color} style={{ background: color }}
            onClick={() => onPick(surface, color)} />
        ))}
      </div>
      <div className="color-more">
        <CustomColor value={current ?? '#ffffff'} onPick={(color) => onPick(surface, color)} />
        <button type="button" onClick={() => onPhoto(surface)}>사진에서 고르기</button>
        {current !== undefined && <button type="button" className="quiet" onClick={() => onPick(surface, undefined)}>기본색으로</button>}
      </div>
      {ai?.(surface)}
    </section>
  )
}
