import type { Platform } from '../index.ts'
import { createAssetStore } from './assets.ts'
import { Database, migrations } from './database.ts'
import { createDocumentStore, databaseBackend } from './documents.ts'
import { createFilePicker } from './files.ts'
import { createFileSaver } from './saver.ts'
import { createWebLifecycle } from './lifecycle.ts'
import { createWebLinkOpener, createWebLoginOpener } from './navigation.ts'

export { createMemoryPlatform } from './memory.ts'
export { createFileSaver } from './saver.ts'
export { createWebLifecycle } from './lifecycle.ts'
export { createWebLinkOpener, createWebLoginOpener, isWebUrl } from './navigation.ts'

/** 탭마다 한 번만 만든다. 둘을 만들면 서로 다른 탭처럼 동작해 저장 순서를 보장하지 못한다. */
export function createWebPlatform(databaseName = 'home-renderer'): Platform {
  const database = new Database(databaseName, migrations)
  return {
    files: createFilePicker(),
    saver: createFileSaver(),
    assets: createAssetStore(database, databaseName),
    documents: createDocumentStore(databaseBackend(database)),
    auth: createWebLoginOpener(),
    links: createWebLinkOpener(),
    lifecycle: createWebLifecycle(),
  }
}
