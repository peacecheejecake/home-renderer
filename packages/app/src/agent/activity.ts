import type { Lifecycle } from '@home-renderer/platform'
import type { ElementRef, Selection } from '@home-renderer/scene-core'

/**
 * 사용자가 지금 손으로 하고 있는 일. 에이전트의 변경과 이렇게 만난다.
 *
 * - 평면도를 누르고 있거나 방향키로 옮기는 중이면(busy) 손을 뗄 때까지 변경을 미룬다. 끌던 요소나 맞춤 기준이 손 밑에서
 *   움직이지 않고, 사용자가 놓은 결과가 먼저 적용된다. 그 뒤에 에이전트의 편집을 바뀐 장면에서 처음부터 계산한다.
 * - 입력란에 글을 적는 중이거나 창을 열어 둔 것은 몇 분씩 이어질 수 있어 미루지 않고 바로 적용한다. 적던 글은 입력란이
 *   그대로 지키고(fields.tsx), 확정하면 사용자의 값이 이긴다. 창은 그때의 장면을 다시 읽어 적용한다.
 * - 다만 그 변경이 적고 있는 바로 그 요소를 없애면(using) 적은 값을 둘 곳이 없어지므로 끝날 때까지 미룬다.
 *
 * 미루는 시간에는 한도가 있고, 넘으면 적용하지 않고 에이전트에게 이유를 알린다(connection.ts).
 */
export interface Activity {
  busy(): boolean
  /** selection은 지금 고른 요소다. 속성 입력란은 고른 요소의 것이다. */
  using(selection: Selection): readonly ElementRef[]
}

/**
 * 누르고 있으면 이보다 자주 다시 눌린 것으로 온다. 조용하면 떼었는데 알 수 없었던 것이다.
 * macOS는 Cmd를 누른 동안 다른 키를 떼는 것을 알리지 않는다.
 */
const KEY_LAPSE = 2000
const isArrow = (key: string) => key.startsWith('Arrow')
const inPlan = (target: EventTarget | null) => target instanceof Element && target.closest('.pane.plan') !== null

export function watchActivity(lifecycle: Lifecycle): Activity & { stop(): void } {
  const pointers = new Set<number>()
  /** 누르고 있는 방향키와 마지막으로 눌린 때 */
  const keys = new Map<string, number>()
  const listening = new AbortController()
  const on = <K extends keyof WindowEventMap>(type: K, listener: (event: WindowEventMap[K]) => void) =>
    window.addEventListener(type, listener, { capture: true, signal: listening.signal })
  on('pointerdown', (event) => { if (event.button === 0 && inPlan(event.target)) pointers.add(event.pointerId) })
  on('pointerup', (event) => { pointers.delete(event.pointerId) })
  on('pointercancel', (event) => { pointers.delete(event.pointerId) })
  // 창 밖에서 떼었거나 메뉴가 떠서 떼는 것을 알리지 않은 경우
  on('pointermove', (event) => { if (event.buttons === 0) pointers.delete(event.pointerId) })
  // 조합키와 함께 누른 화살표로는 요소를 옮기지 않는다.
  on('keydown', (event) => {
    const moves = isArrow(event.key) && inPlan(event.target) && !event.ctrlKey && !event.metaKey && !event.altKey
    if (moves) keys.set(event.key, performance.now())
  })
  on('keyup', (event) => { keys.delete(event.key) })
  // 포커스가 옮겨지면 키를 떼는 것을 알 수 없다. 평면도도 이때 옮기던 것을 확정한다.
  on('blur', () => { keys.clear() })
  const stopPause = lifecycle.onPause(() => {
    pointers.clear()
    keys.clear()
  })
  listening.signal.addEventListener('abort', stopPause, { once: true })
  return {
    // 손을 떼는 이벤트에서 바로 지우지만, 묻는 쪽은 나중의 작업에서 묻는다. 그때는 평면도가 놓은 결과를 이미 알렸다.
    busy: () => pointers.size > 0 || [...keys.values()].some((at) => performance.now() - at < KEY_LAPSE),
    using: (selection) => {
      const field = document.activeElement?.closest('.properties [data-draft]')
      return field && selection ? [selection] : []
    },
    stop: () => listening.abort(),
  }
}
