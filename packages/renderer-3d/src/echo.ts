import type { Viewpoint } from '@home-renderer/scene-core'

export const sameViewpoint = (a: Viewpoint | null, b: Viewpoint | null) =>
  a === b || (!!a && !!b && signature(a) === signature(b))

const signature = (v: Viewpoint) =>
  [v.levelId, v.position.x, v.position.y, v.eyeHeight, v.heading, v.pitch].join('|')

/** 알린 시점이 이 시간(ms) 안에 되돌아오면 되울림으로 본다. */
const ECHO_WINDOW = 1000

/**
 * 밖에 알린 시점이 속성으로 되돌아온 것인지 가린다.
 * 걷는 동안 되돌아온 값은 이미 몇 프레임 전의 위치라, 그대로 적용하면 카메라가 뒤로 끌려간다.
 * 되돌아온 값보다 먼저 알린 것은 지우므로, 저장해 둔 예전 시점으로 돌아가는 것은 막지 않는다.
 */
export class EchoFilter {
  private sent: { key: string; at: number }[] = []

  send(view: Viewpoint, now: number) {
    this.sent = this.sent.filter((s) => now - s.at < ECHO_WINDOW)
    this.sent.push({ key: signature(view), at: now })
  }

  isEcho(view: Viewpoint, now: number): boolean {
    this.sent = this.sent.filter((s) => now - s.at < ECHO_WINDOW)
    const index = this.sent.findLastIndex((s) => s.key === signature(view))
    if (index < 0) return false
    this.sent.splice(0, index + 1)
    return true
  }
}
