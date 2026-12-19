import { afterEach, describe, expect, it } from 'vitest'
import { ProductImportService } from '../../src/fetch/service.ts'
import { FAKE_SHOP_PAGES, fakeShopFetcher } from '../../src/fetch/testing.ts'
import { startServer, Browser, type Harness } from '../helpers.ts'
// 바깥 연결과 이름 풀기를 막는 도구. 가짜 쇼핑몰은 어디에도 연결하지 않아야 한다.
import './harness.ts'

/** 개발 설정의 가짜 쇼핑몰(HOME_RENDERER_PRODUCT_IMPORT_FAKE, 앱 브라우저 시험이 쓴다) */

let h: Harness
afterEach(async () => {
  await h?.close()
})

async function service() {
  let imports!: ProductImportService
  h = await startServer({
    withRoutes: (store, now) => {
      imports = new ProductImportService({ db: store.db, images: { upload: (...a) => h.storage.images.upload(...a) }, fetcher: fakeShopFetcher(), enabled: true, now })
      return () => []
    },
  })
  const b = new Browser(h)
  await b.login('owner')
  return { imports, userId: (await b.me())!.id }
}

describe('가짜 쇼핑몰', () => {
  it('JSON-LD 상품과 사진 두 장, 글만 있는 페이지, 막힘을 바깥 연결 없이 답한다', async () => {
    const { imports, userId } = await service()
    const desk = await imports.importProduct(userId, FAKE_SHOP_PAGES.desk)
    expect(desk).toMatchObject({ ok: true, metadata: 'json-ld', needsText: false, skippedPhotos: 1 })
    expect(desk.ok && desk.photos.map((p) => [p.width, p.height])).toEqual([[600, 400], [400, 400]])
    const plain = await imports.importProduct(userId, FAKE_SHOP_PAGES.plain)
    expect(plain).toMatchObject({ ok: true, metadata: 'none', needsText: true })
    expect(plain.ok && plain.text).toContain('시험 수납장')
    expect(plain.ok && plain.text).not.toContain('스크립트 글')
    expect(await imports.importProduct(userId, FAKE_SHOP_PAGES.empty)).toMatchObject({ ok: true, needsText: true })
    expect(await imports.importProduct(userId, FAKE_SHOP_PAGES.blocked)).toEqual({ ok: false, reason: 'BLOCKED', hint: 'SCREENSHOT' })
    expect(await imports.importProduct(userId, FAKE_SHOP_PAGES.robots)).toEqual({ ok: false, reason: 'ROBOTS', hint: 'SCREENSHOT' })
    expect(await imports.importProduct(userId, 'https://other.example/x')).toEqual({ ok: false, reason: 'UNREACHABLE', hint: 'SCREENSHOT' })
    await expect(imports.importProduct(userId, 'http://127.0.0.1/x')).rejects.toMatchObject({ code: 'INVALID_URL' })
  })
})
