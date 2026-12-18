import { updateEntity } from '@home-renderer/scene-core'
import { createBrowserTabCoordinator, createIndexedDbPendingStore } from '../src/browser.ts'
import { CollabStorageError, createWebSocketTransport, openCollabClient, type CollabEvent, type PendingStore } from '../src/index.ts'

// 저장 공간이 가득 찬 경우를 흉내 낼 수 있게 감싼다(브라우저의 할당량은 시험에서 바꾸기 어렵다).
let full = false
const base = createIndexedDbPendingStore()
const quota = () => new CollabStorageError('저장 공간이 가득 찼습니다', { cause: new DOMException('가득 참', 'QuotaExceededError') })
const store: PendingStore = {
  ...base,
  write: (...args) => (full ? Promise.reject(quota()) : base.write(...args)),
  writeScene: (...args) => (full ? Promise.reject(quota()) : base.writeScene(...args)),
}

const events: CollabEvent[] = []
const client = await openCollabClient({
  room: 'demo',
  transport: createWebSocketTransport(`ws://${location.host}/collab`),
  store,
  tabs: createBrowserTabCoordinator(),
  timing: { retryMinMs: 100, retryMaxMs: 500, sceneSaveMs: 50, storageRetryMs: 300 },
})
const status = document.getElementById('status')!
client.on((event) => {
  if (event.type !== 'change') events.push(event)
  status.textContent = JSON.stringify({ clientId: client.clientId, ...client.state, name: client.view()?.rooms['room-living']?.name }, null, 2)
})

Object.assign(globalThis, {
  collab: {
    client,
    events,
    state: () => client.state,
    name: () => client.view()?.rooms['room-living']?.name ?? null,
    rename(name: string) {
      const view = client.view()
      if (!view) return { ok: false, reason: 'loading' }
      return client.submit({ label: '이름', changes: updateEntity(view, 'rooms', 'room-living', { name }) })
    },
    setFull(value: boolean) { full = value },
    stranded: () => client.exportStranded(),
  },
})
document.body.dataset.ready = 'true'
