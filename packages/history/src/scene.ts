import { NewerSceneError, parseScene, type Scene } from '@home-renderer/scene-core'
import type { Commit, HistoryStore } from './model.ts'

type Fields = Record<string, unknown>

/**
 * 두 장면의 내용이 같은지. 필드 순서는 보지 않는다. 저장소나 네트워크를 거치면 순서가 바뀔 수 있다.
 * 값이 undefined인 필드는 없는 것으로 본다. JSON으로 저장하면 사라지기 때문이다.
 */
export function sameScene(a: Scene, b: Scene): boolean {
  return same(a, b)
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const [p, q] = [a as Fields, b as Fields]
  const keys = (o: Fields) => Object.keys(o).filter((k) => o[k] !== undefined)
  const pk = keys(p)
  return pk.length === keys(q).length && pk.every((k) => Object.hasOwn(q, k) && same(p[k], q[k]))
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

/** 저장된 장면 하나를 지금 스키마로 읽는다. 원본은 고치지 않는다. */
export type SceneReading =
  | { status: 'ok'; scene: Scene }
  /** 이 앱보다 새로운 버전이 만든 장면 */
  | { status: 'newer'; version: number }
  /** 형식이 맞지 않는 장면 */
  | { status: 'broken'; reason: string }

export function readStoredScene(raw: unknown): SceneReading {
  try {
    // parseScene은 새 객체를 만들지만, 옛 버전을 바꿀 때 안쪽 값을 공유할 수 있어 사본으로 읽는다.
    return { status: 'ok', scene: deepFreeze(parseScene(structuredClone(raw))) }
  } catch (error) {
    if (error instanceof NewerSceneError) return { status: 'newer', version: error.version }
    return { status: 'broken', reason: error instanceof Error ? error.message : String(error) }
  }
}

export type OpenedCommit =
  | ({ commit: Commit } & SceneReading)
  | { status: 'missing' }

/**
 * 과거 시점을 읽기 전용으로 연다. 돌려주는 장면은 얼려 있어 고칠 수 없고, 같은 커밋을 다시 열어도 같은 내용이다.
 * 이전 스키마의 커밋은 읽을 때만 바꾸며 저장된 원본은 그대로다.
 */
export async function openCommit(store: HistoryStore, commitId: string): Promise<OpenedCommit> {
  const commit = await store.getCommit(commitId)
  if (!commit) return { status: 'missing' }
  const raw = await store.readScene(commitId)
  return { commit, ...readStoredScene(raw) }
}
