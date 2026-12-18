import {
  fromLibraryDocument, LibraryError, toLibraryDocument, type FurnitureItem, type LibraryEntryInfo, type LibraryStore,
} from '@home-renderer/furniture'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../db/sqlite.ts'
import { hashOfId } from '../images/format.ts'
import type { ImageReferences } from '../images/service.ts'
import { newId } from '../tokens.ts'

/** 사용자 한 명의 라이브러리 한도. 한 사람이 서버 저장 공간을 다 쓰지 못하게 한다. */
export const SERVER_LIBRARY_LIMITS = {
  /** 가구 수 */
  items: 2000,
  /** 가구 하나의 저장 문서 크기(byte). 모양 부품이 많은 가구까지 담는다. */
  documentBytes: 512 * 1024,
} as const

interface ItemRow { item_id: string; revision: string; updated_at: number; body: string }

/**
 * 서버의 라이브러리 저장소(M3-6, furniture LibraryStore의 서버 구현). 사용자마다 따로다.
 * 확인과 쓰기를 한 트랜잭션(BEGIN IMMEDIATE)으로 해서, 다른 연결이 같은 base로 동시에 저장하면 하나만 성공한다.
 * 저장 형식은 브라우저 구현과 같은 문서(toLibraryDocument)다. 옮기기(M3-13)에서 그대로 옮길 수 있다.
 */
export function createSqliteLibraryStore(db: DatabaseSync, userId: string, now: () => number = Date.now): LibraryStore {
  const q = {
    list: db.prepare('SELECT item_id, revision, updated_at FROM library_items WHERE user_id = ?'),
    load: db.prepare('SELECT * FROM library_items WHERE user_id = ? AND item_id = ?'),
    count: db.prepare('SELECT COUNT(*) AS n FROM library_items WHERE user_id = ?'),
    insert: db.prepare('INSERT INTO library_items (user_id, item_id, revision, updated_at, body) VALUES (?, ?, ?, ?, ?)'),
    update: db.prepare('UPDATE library_items SET revision = ?, updated_at = ?, body = ? WHERE user_id = ? AND item_id = ? AND revision = ?'),
    delete: db.prepare('DELETE FROM library_items WHERE user_id = ? AND item_id = ?'),
    touchPhoto: db.prepare('UPDATE library_images SET added_at = max(added_at, ?) WHERE user_id = ? AND hash = ?'),
  }
  const conflict = (id: string) => new LibraryError('CONFLICT', `가구 ${id}가 그사이 다른 곳에서 바뀌었습니다`)

  return {
    async list() {
      return (q.list.all(userId) as unknown as Omit<ItemRow, 'body'>[])
        .map((row): LibraryEntryInfo => ({ id: row.item_id, revision: row.revision, updatedAt: row.updated_at }))
    },
    async load(id) {
      const row = q.load.get(userId, id) as ItemRow | undefined
      if (!row) return undefined
      let data: unknown
      try {
        data = JSON.parse(row.body)
      } catch (cause) {
        throw new LibraryError('DAMAGED', `가구 ${id}의 저장된 내용이 손상됐습니다`, { cause })
      }
      return { id, revision: row.revision, updatedAt: row.updated_at, item: fromLibraryDocument(data, id) }
    },
    async save(item: FurnitureItem, base: string | null) {
      const document = toLibraryDocument(item)
      const body = JSON.stringify(document)
      if (Buffer.byteLength(body) > SERVER_LIBRARY_LIMITS.documentBytes) {
        throw new LibraryError('INVALID', '가구 하나의 저장 크기 한도를 넘었습니다')
      }
      const id = document.item.id
      return transaction(db, () => {
        const current = q.load.get(userId, id) as ItemRow | undefined
        if ((current?.revision ?? null) !== base) throw conflict(id)
        const info = { id, revision: newId(), updatedAt: now() }
        if (current) {
          if (q.update.run(info.revision, info.updatedAt, body, userId, id, base).changes !== 1) throw conflict(id)
        } else {
          if ((q.count.get(userId) as { n: number }).n >= SERVER_LIBRARY_LIMITS.items) {
            throw new LibraryError('INVALID', `라이브러리에는 가구를 ${SERVER_LIBRARY_LIMITS.items}개까지 둘 수 있습니다`)
          }
          q.insert.run(userId, id, info.revision, info.updatedAt, body)
        }
        // 사진 연결을 지금 이은 것으로 친다. 정리 작업이 참조를 모은 뒤에 온 저장(실행 취소, 다른 기기의 늦은 저장)의
        // 사진을 끊지 않게 한다. 이미 끊긴 사진은 되살리지 않는다. 앱이 주소를 받을 때 missing으로 보고 다시 올린다(M3-13).
        for (const photo of document.item.photos) {
          const hash = hashOfId(photo.imageId)
          if (hash) q.touchPhoto.run(info.updatedAt, userId, hash)
        }
        return info
      })
    },
    async delete(id) {
      q.delete.run(userId, id)
    },
  }
}

/** 라이브러리 가구 하나가 쓰는 사진 id */
export const itemImageIds = (item: FurnitureItem): string[] => item.photos.map((p) => p.imageId)

/**
 * 정리 작업에 라이브러리 사진의 참조를 알려준다. 손상된 문서가 있으면 무엇을 쓰는지 모르므로 던진다.
 * 그러면 정리 작업은 아무것도 지우지 않는다. 사진을 잘못 지우는 것보다 정리를 멈추는 편이 낫다.
 */
export function libraryImageSource(db: DatabaseSync): ImageReferences {
  const rows = db.prepare('SELECT item_id, body FROM library_items WHERE user_id = ?')
  return {
    async library(userId) {
      const ids: string[] = []
      for (const row of rows.all(userId) as { item_id: string; body: string }[]) {
        ids.push(...itemImageIds(fromLibraryDocument(JSON.parse(row.body), row.item_id)))
      }
      return ids
    },
  }
}
