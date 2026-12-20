import type { DocumentInfo, Platform } from '../index.ts'
import { identify, splitId } from './assets.ts'
import { conflict, createDocumentStore, parseBody } from './documents.ts'
import { createFilePicker } from './files.ts'
import { createWebLifecycle } from './lifecycle.ts'
import { createWebLinkOpener, createWebLoginOpener } from './navigation.ts'
import { createFileSaver } from './saver.ts'
import { createMemorySecretStore } from './secrets.ts'

/**
 * 저장소가 막힌 브라우저에서 쓴다. 이 탭의 메모리에만 두므로 새로 고치거나 닫으면 모두 사라지고, 다른 탭에는 보이지 않는다.
 * 저장소 말고는(파일, 로그인, 링크, 생명주기) 웹 구현과 같다.
 */
export function createMemoryPlatform(): Platform {
  const bodies = new Map<string, { info: DocumentInfo; body: string }>()
  const images = new Map<string, Blob>()
  const holds = new Set<Set<string>>()

  return {
    files: createFilePicker(),
    saver: createFileSaver(),
    auth: createWebLoginOpener(),
    links: createWebLinkOpener(),
    lifecycle: createWebLifecycle(),
    secrets: createMemorySecretStore(),
    documents: createDocumentStore({
      read: async (name) => bodies.get(name),
      write: async (info, body, expected) => {
        if ((bodies.get(info.name)?.info.revision ?? null) !== expected) throw conflict(info.name)
        bodies.set(info.name, { info, body })
      },
      list: async () => Array.from(bodies.values(), ({ info }) => info),
      remove: async (name) => { bodies.delete(name) },
    }),
    assets: {
      async put(data, hold) {
        const { bytes, hash, id } = await identify(data)
        await hold?.add([hash])
        // 고른 파일이 나중에 지워져도 읽을 수 있게 복사해 둔다.
        images.set(hash, new Blob([bytes]))
        return id
      },
      async get(id) {
        const { hash, type } = splitId(id)
        return images.get(hash)?.slice(undefined, undefined, type)
      },
      hold() {
        const held = new Set<string>()
        holds.add(held)
        return {
          add: async (ids) => { for (const id of ids) held.add(splitId(id).hash) },
          release: async () => { holds.delete(held) },
        }
      },
      list: async () => Array.from(images, ([id, { size }]) => ({ id, size })),
      async removeUnused(idsIn) {
        const used = new Set<string>()
        for (const [name, { body }] of bodies) for (const id of idsIn({ name, data: parseBody(body) })) used.add(splitId(id).hash)
        const unused = [...images.keys()].filter((hash) => !used.has(hash))
        const free = unused.filter((hash) => ![...holds].some((held) => held.has(hash)))
        for (const hash of free) images.delete(hash)
        return free.length < unused.length ? 'held' : 'done'
      },
    },
  }
}
