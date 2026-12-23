import type { PresenceSight, PresenceTracker } from '@home-renderer/collab'
import type { Viewpoint } from '@home-renderer/scene-core'
import { Store } from './store.ts'

/** 따라가는 사람(다른 탭 하나) */
export interface FollowTarget {
  clientId: string
  name: string | null
}

/** 3D 시점 저장소의 모양. ui/ThreePane.tsx의 ThreeState와 같다. */
export interface FollowView {
  mode: 'orbit' | 'first-person'
  viewpoint: Viewpoint | null
}

export interface FollowHost {
  presence: Pick<PresenceTracker, 'viewpoints' | 'synced' | 'on'>
  /** 3D 시점 저장소. 나란히 비교의 두 3D도 이것을 함께 쓰므로 함께 따라간다. */
  three: Pick<Store<FollowView>, 'get' | 'set'>
  /** 지금 보고 있는 층 */
  level(): string
  /** 층을 바꿔 달라고 한다. 바뀌면 levelChanged로 알려 준다. */
  chooseLevel(levelId: string): void
  /** 따라가던 사람이 3D를 닫았거나 나갔다. 따라가기는 이미 멈췄다. */
  onLost(target: FollowTarget): void
}

/**
 * 다른 사람의 시점 따라가기(M5-11, RT-4). 그 사람의 시점과 보기 방법을 3D 시점 저장소에 넣는다. 장면은 바꾸지 않는다.
 *
 * - 그 사람의 층이 다르면 층을 먼저 바꾸고, 바뀐 뒤(levelChanged)에 시점을 넣는다.
 *   층과 시점을 함께 바꾸면 3D가 새 시점을 옛 층의 것으로 보고 버린다(renderer-3d의 SceneView는 다른 층의 시점을 무시한다).
 * - 내가 층을 바꾸면(따라가며 고른 층과 다르면) 멈춘다. 내가 시점을 움직인 것은 화면 쪽에서 stop을 부른다.
 * - 그 사람이 3D를 닫거나 나가면 멈추고 onLost로 알린다. 내 연결이 끊긴 동안(presence.synced가 false)은 기다린다.
 */
export class FollowController {
  readonly #host: FollowHost
  #target: FollowTarget | null = null
  /** 따라가며 고른 층. 지금 층이 이것과 다르면 내가 바꾼 것이다. */
  #expectedLevel: string | null = null
  #unsubscribe: (() => void) | null = null
  /** 지금 따라가는 사람. 화면이 구독한다. */
  readonly target = new Store<FollowTarget | null>(null)

  constructor(host: FollowHost) {
    this.#host = host
  }

  start(target: FollowTarget): void {
    this.#unsubscribe?.()
    this.#target = target
    this.#expectedLevel = this.#host.level()
    this.#unsubscribe = this.#host.presence.on((event) => { if (event.type === 'change') this.#apply() })
    this.target.set(target)
    this.#apply()
  }

  /** 그만 따라간다. 따라가지 않으면 아무것도 하지 않는다. */
  stop(): void {
    if (!this.#target) return
    this.#unsubscribe?.()
    this.#unsubscribe = null
    this.#target = null
    this.#expectedLevel = null
    this.target.set(null)
  }

  /** 보고 있는 층이 바뀌었다(화면이 그린 뒤에 부른다). */
  levelChanged(levelId: string): void {
    if (!this.#target) return
    if (levelId !== this.#expectedLevel) this.stop()
    else this.#apply()
  }

  #apply() {
    const target = this.#target
    if (!target) return
    const { presence, three } = this.#host
    const sight: PresenceSight | undefined = presence.viewpoints().find((s) => s.clientId === target.clientId)
    if (!sight) {
      if (presence.synced()) {
        this.stop()
        this.#host.onLost(target)
      }
      return
    }
    const { mode, ...viewpoint } = sight.viewpoint
    if (viewpoint.levelId !== this.#host.level()) {
      this.#expectedLevel = viewpoint.levelId
      this.#host.chooseLevel(viewpoint.levelId)
      return
    }
    this.#expectedLevel = viewpoint.levelId
    const now = three.get()
    if (now.mode === mode && sameView(now.viewpoint, viewpoint)) return
    three.set({ mode, viewpoint })
  }
}

const sameView = (a: Viewpoint | null, b: Viewpoint) =>
  !!a && a.levelId === b.levelId && a.position.x === b.position.x && a.position.y === b.position.y
  && a.eyeHeight === b.eyeHeight && a.heading === b.heading && a.pitch === b.pitch
