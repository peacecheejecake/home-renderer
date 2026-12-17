import { useSyncExternalStore } from 'react'

/** 컴포넌트 밖에 두는 값 하나. 자주 바뀌는 값을 앱 전체를 다시 그리지 않고 나눠 쓴다. */
export class Store<T> {
  private value: T
  private readonly listeners = new Set<() => void>()
  constructor(value: T) { this.value = value }
  get = () => this.value
  set = (value: T) => {
    this.value = value
    for (const listener of [...this.listeners]) listener()
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}

export const useStore = <T>(store: Pick<Store<T>, 'get' | 'subscribe'>): T => useSyncExternalStore(store.subscribe, store.get)
