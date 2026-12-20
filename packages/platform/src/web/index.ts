import type { Platform } from '../index.ts'
import { createAssetStore } from './assets.ts'
import { Database, migrations } from './database.ts'
import { createDocumentStore, databaseBackend } from './documents.ts'
import { createFilePicker } from './files.ts'
import { createFileSaver } from './saver.ts'
import { createWebLifecycle } from './lifecycle.ts'
import { createWebLinkOpener, createWebLoginOpener } from './navigation.ts'
import { createWebSecretStore } from './secrets.ts'

export { createMemoryPlatform } from './memory.ts'
export { createFileSaver } from './saver.ts'
export { createWebLifecycle } from './lifecycle.ts'
export { createWebLinkOpener, createWebLoginOpener, isWebUrl } from './navigation.ts'
export { createMemorySecretStore, createWebSecretStore } from './secrets.ts'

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
    // 웹 빌드는 쿠키로 로그인해 쓰지 않는다. 웹뷰 앱 빌드를 브라우저에서 시험할 때의 대용품이다(M5-14가 안전한 저장소로 바꾼다).
    secrets: createWebSecretStore(),
  }
}
