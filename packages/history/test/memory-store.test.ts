import { historyStoreContract } from '../contract/index.ts'
import { createMemoryHistoryStore } from '../src/index.ts'

historyStoreContract('메모리 저장소', (options) => createMemoryHistoryStore(options))
