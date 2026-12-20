import type { HomeSession } from '../state/session.ts'
import { notify } from './toasts.tsx'

/**
 * 편집 화면이 지금 그 집을 고칠 수 없게 잠갔는지(과거 시점, 비교 중). 알림은 잠그기 전에 떠서 남아 있을 수 있으므로
 * 누르는 때에 다시 묻는다. 편집 화면이 집마다 등록한다.
 */
export const editLocks = new WeakMap<HomeSession, () => boolean>()

/**
 * 알림의 '실행 취소'. 알림이 떠 있는 동안 내가 다른 편집을 했으면 엉뚱한 것을 되돌리지 않는다.
 * - 이 기기의 집: 장면이 그대로면 그 뒤 편집이 없다.
 * - 서버 집: 다른 사람의 편집과 서버의 확정으로 장면은 늘 바뀐다. 실행 취소 기록에는 내 편집만 쌓이므로
 *   맨 위의 이름이 그대로인지로 본다(이름이 같은 편집을 또 했으면 구별하지 못한다).
 * steps는 한 동작을 여러 편집으로 나눠 보냈을 때 그 수다.
 */
export function undoAction(session: HomeSession, steps = 1) {
  const after = session.getSnapshot()
  return {
    label: '실행 취소',
    run: () => {
      const now = session.getSnapshot()
      const untouched = session.live ? after.undo !== null && now.undo === after.undo : now.scene === after.scene
      if (session.closed) notify('이미 나온 집이라 되돌리지 못했습니다.', { error: true })
      else if (editLocks.get(session)?.()) notify('과거 시점이나 비교를 보는 동안에는 되돌릴 수 없습니다. 닫은 뒤 위쪽의 실행 취소 버튼으로 되돌려 주세요.', { error: true })
      else if (untouched) for (let i = 0; i < steps; i++) session.undo()
      else notify('그 뒤에 다른 편집을 했습니다. 위쪽의 실행 취소 버튼으로 차례로 되돌려 주세요.')
    },
  }
}
