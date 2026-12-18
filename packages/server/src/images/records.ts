import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../db/sqlite.ts'
import { ImageError, type ImageType, type InspectedImage } from './format.ts'

/** 이미지를 쓸 수 있는 곳. 권한은 이 단위로 정한다. */
export type ImageOwner =
  | { kind: 'space'; spaceId: string }
  /** 그 사용자의 가구 라이브러리 */
  | { kind: 'library'; userId: string }

export interface ImageRecord {
  hash: string
  type: ImageType
  size: number
  width: number
  height: number
  createdAt: number
}

/**
 * 공간이 보는 이미지의 상태.
 * - ok: 이 공간에서 열 수 있다
 * - deleted: 소유자가 완전히 지웠다. 과거 커밋에서는 "삭제된 사진"으로 보인다
 * - missing: 이 공간에 없다. 없는 이미지와 다른 공간의 이미지를 구분하지 않는다(M3-6 기준 3)
 */
export type SpaceImageStatus = 'ok' | 'deleted' | 'missing'

export interface ImageLink {
  owner: ImageOwner
  hash: string
  addedAt: number
}

interface ImageRow { hash: string; type: string; size: number; width: number; height: number; created_at: number }

const toRecord = (row: ImageRow): ImageRecord => ({
  hash: row.hash, type: row.type as ImageType, size: row.size, width: row.width, height: row.height, createdAt: row.created_at,
})

/**
 * 이미지 표(0010-images)의 읽기와 쓰기. 파일은 다루지 않는다. 같은 해시의 파일 작업과 순서를 맞추는 것은 ImageService가 한다.
 * node:sqlite가 동기라 메서드도 동기다. 바꿀 수 있는 곳은 ImageService 하나다.
 */
export class ImageRecords {
  readonly #db: DatabaseSync
  readonly #q

  constructor(db: DatabaseSync) {
    this.#db = db
    this.#q = {
      image: db.prepare('SELECT * FROM images WHERE hash = ?'),
      insertImage: db.prepare(`INSERT INTO images (hash, type, size, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (hash) DO NOTHING`),
      deleteImage: db.prepare('DELETE FROM images WHERE hash = ?'),
      allHashes: db.prepare('SELECT hash FROM images'),
      linkCount: db.prepare(`SELECT (SELECT COUNT(*) FROM space_images WHERE hash = ?1)
        + (SELECT COUNT(*) FROM library_images WHERE hash = ?1) AS n`),

      spaceLink: db.prepare('SELECT added_at FROM space_images WHERE space_id = ? AND hash = ?'),
      touchSpace: db.prepare(`INSERT INTO space_images (space_id, hash, added_at) VALUES (?, ?, ?)
        ON CONFLICT (space_id, hash) DO UPDATE SET added_at = max(added_at, excluded.added_at)`),
      unlinkSpace: db.prepare('DELETE FROM space_images WHERE space_id = ? AND hash = ? AND added_at <= ?'),
      spaceLinks: db.prepare('SELECT space_id, hash, added_at FROM space_images ORDER BY space_id, hash'),
      deleted: db.prepare('SELECT 1 FROM deleted_space_images WHERE space_id = ? AND hash = ?'),
      markDeleted: db.prepare(`INSERT INTO deleted_space_images (space_id, hash, deleted_by, deleted_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (space_id, hash) DO UPDATE SET deleted_by = excluded.deleted_by, deleted_at = excluded.deleted_at`),
      undelete: db.prepare('DELETE FROM deleted_space_images WHERE space_id = ? AND hash = ?'),

      libraryLink: db.prepare('SELECT added_at FROM library_images WHERE user_id = ? AND hash = ?'),
      touchLibrary: db.prepare(`INSERT INTO library_images (user_id, hash, added_at) VALUES (?, ?, ?)
        ON CONFLICT (user_id, hash) DO UPDATE SET added_at = max(added_at, excluded.added_at)`),
      unlinkLibrary: db.prepare('DELETE FROM library_images WHERE user_id = ? AND hash = ? AND added_at <= ?'),
      libraryLinks: db.prepare('SELECT user_id, hash, added_at FROM library_images ORDER BY user_id, hash'),
    }
  }

  find(hash: string): ImageRecord | null {
    const row = this.#q.image.get(hash) as ImageRow | undefined
    return row ? toRecord(row) : null
  }

  linked(owner: ImageOwner, hash: string): boolean {
    const row = owner.kind === 'space' ? this.#q.spaceLink.get(owner.spaceId, hash) : this.#q.libraryLink.get(owner.userId, hash)
    return row !== undefined
  }

  #touch(owner: ImageOwner, hash: string, now: number) {
    if (owner.kind === 'space') {
      this.#q.touchSpace.run(owner.spaceId, hash, now)
    } else {
      this.#q.touchLibrary.run(owner.userId, hash, now)
    }
  }

  /**
   * 검사한 이미지를 적고 owner에 잇는다. 이미 있으면 이은 시각만 늘린다.
   * 이 owner에 새로 이었으면 true. 서버 전체에서 처음인지는 돌려주지 않는다. 남이 올린 파일이 있는지 알려 주면 안 된다(계획 2.11).
   */
  record(image: InspectedImage, owner: ImageOwner, now: number): boolean {
    return transaction(this.#db, () => {
      // 소유자가 지운 사진은 같은 바이트를 다시 올려도 되살리지 않는다. 대기 변경이나 옮기기가 자동으로 올려도 삭제가 풀리지 않게 한다.
      if (owner.kind === 'space' && this.#q.deleted.get(owner.spaceId, image.hash)) throw new ImageError('PHOTO_DELETED')
      this.#q.insertImage.run(image.hash, image.type, image.size, image.width, image.height, now)
      const linked = this.linked(owner, image.hash)
      this.#touch(owner, image.hash, now)
      return !linked
    })
  }

  /**
   * 사용자의 라이브러리에 있는 이미지를 공간에 잇는다(가구를 놓을 때 사본의 대표 사진).
   * 라이브러리에도 공간에도 없는 해시는 잇지 않고 돌려주지 않는다. 다른 공간의 이미지는 이 길로 가져올 수 없다.
   * 이 공간의 소유자가 지운 사진도 잇지 않는다(삭제 표시는 공간 안의 정보라 status로 따로 알 수 있다).
   */
  attach(spaceId: string, userId: string, hashes: readonly string[], now: number): string[] {
    return transaction(this.#db, () => {
      const attached: string[] = []
      for (const hash of new Set(hashes)) {
        if (this.#q.deleted.get(spaceId, hash)) continue
        if (!this.#q.libraryLink.get(userId, hash) && !this.#q.spaceLink.get(spaceId, hash)) continue
        this.#touch({ kind: 'space', spaceId }, hash, now)
        attached.push(hash)
      }
      return attached
    })
  }

  status(spaceId: string, hash: string): SpaceImageStatus {
    if (this.#q.spaceLink.get(spaceId, hash)) return 'ok'
    return this.#q.deleted.get(spaceId, hash) ? 'deleted' : 'missing'
  }

  /**
   * 소유자가 공간에서 사진을 완전히 지운다. 공간과의 연결을 끊고 지운 기록을 남긴다.
   * 이 공간에 없던 사진이면 false(지운 기록도 남기지 않는다). 남은 연결 수를 함께 돌려준다.
   */
  purge(spaceId: string, hash: string, userId: string, now: number): { removed: boolean; remainingLinks: number } {
    return transaction(this.#db, () => {
      if (!this.#q.spaceLink.get(spaceId, hash)) return { removed: false, remainingLinks: this.#links(hash) }
      this.#db.prepare('DELETE FROM space_images WHERE space_id = ? AND hash = ?').run(spaceId, hash)
      this.#q.markDeleted.run(spaceId, hash, userId, now)
      return { removed: true, remainingLinks: this.#links(hash) }
    })
  }

  #links(hash: string): number {
    return (this.#q.linkCount.get(hash) as { n: number }).n
  }

  /** 소유자가 삭제 표시를 푼다. 사진은 되살아나지 않고, 다시 올리거나 붙일 수 있게 될 뿐이다. 표시가 없었으면 false */
  undelete(spaceId: string, hash: string): boolean {
    return this.#q.undelete.run(spaceId, hash).changes > 0
  }

  /** 모든 연결. 정리 작업이 쓴다. */
  links(): ImageLink[] {
    type SpaceRow = { space_id: string; hash: string; added_at: number }
    type LibraryRow = { user_id: string; hash: string; added_at: number }
    return [
      ...(this.#q.spaceLinks.all() as SpaceRow[]).map((r): ImageLink => ({ owner: { kind: 'space', spaceId: r.space_id }, hash: r.hash, addedAt: r.added_at })),
      ...(this.#q.libraryLinks.all() as LibraryRow[]).map((r): ImageLink => ({ owner: { kind: 'library', userId: r.user_id }, hash: r.hash, addedAt: r.added_at })),
    ]
  }

  /** 연결이 cutoff 이전에 마지막으로 이어졌을 때만 끊는다. 그사이 다시 올리거나 붙였으면 남긴다. 끊었으면 true */
  unlink(owner: ImageOwner, hash: string, cutoff: number): boolean {
    const result = owner.kind === 'space'
      ? this.#q.unlinkSpace.run(owner.spaceId, hash, cutoff)
      : this.#q.unlinkLibrary.run(owner.userId, hash, cutoff)
    return result.changes > 0
  }

  /** 어디에도 이어지지 않은 이미지 행을 지운다. 지웠으면 true */
  deleteIfUnlinked(hash: string): boolean {
    return transaction(this.#db, () => {
      if (this.#links(hash) > 0) return false
      return this.#q.deleteImage.run(hash).changes > 0
    })
  }

  allHashes(): Set<string> {
    return new Set((this.#q.allHashes.all() as { hash: string }[]).map((r) => r.hash))
  }
}
