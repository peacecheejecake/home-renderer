import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformError, safeFileName, type OutputFile } from '../src/index.ts'
import { createFileSaver } from '../src/web/saver.ts'

afterEach(() => vi.unstubAllGlobals())

const png: OutputFile = { data: new Blob(['png'], { type: 'image/png' }), name: '우리 집-평면도-2026-12-18.png', title: '우리 집 평면도' }

/** share가 던질 값이나 성공을 정하고, 받은 내용을 남긴다. */
function stubShare(result: 'ok' | string, canShare = true) {
  const shared: ShareData[] = []
  vi.stubGlobal('navigator', {
    canShare: (data: ShareData) => canShare && (data.files?.length ?? 0) > 0,
    share: async (data: ShareData) => {
      shared.push(data)
      if (result !== 'ok') throw new DOMException('실패', result)
    },
  })
  return shared
}

describe('저장과 공유', () => {
  it('공유 창을 쓸 수 있으면 파일 이름과 종류를 그대로 담아 공유한다', async () => {
    const shared = stubShare('ok')
    const download = vi.fn()
    const saver = createFileSaver(download)
    expect(saver.canShare(png)).toBe(true)
    expect(await saver.share(png)).toBe('shared')
    expect(download).not.toHaveBeenCalled()
    const [file] = shared[0]!.files!
    expect([file!.name, file!.type, shared[0]!.title]).toEqual(['우리 집-평면도-2026-12-18.png', 'image/png', '우리 집 평면도'])
    expect(await file!.text()).toBe('png')
  })

  it('공유 창을 닫으면 오류가 아니라 취소이고 내려받지 않는다', async () => {
    stubShare('AbortError')
    const download = vi.fn()
    expect(await createFileSaver(download).share(png)).toBe('cancelled')
    expect(download).not.toHaveBeenCalled()
  })

  it('공유 창이 없는 환경(http로 연 휴대폰)이면 내려받는다', async () => {
    vi.stubGlobal('navigator', {})
    const download = vi.fn()
    const saver = createFileSaver(download)
    expect(saver.canShare(png)).toBe(false)
    expect(await saver.share(png)).toBe('downloaded')
    expect(download).toHaveBeenCalledWith(png)
  })

  it('파일 공유를 받지 않으면 공유 창을 열지 않고 내려받는다', async () => {
    const shared = stubShare('ok', false)
    const download = vi.fn()
    expect(await createFileSaver(download).share(png)).toBe('downloaded')
    expect(shared).toEqual([])
    expect(download).toHaveBeenCalledOnce()
  })

  it('누른 지 오래되어 브라우저가 공유 창을 막으면 내려받기로 바꾼다', async () => {
    stubShare('NotAllowedError')
    const download = vi.fn()
    expect(await createFileSaver(download).share(png)).toBe('downloaded')
    expect(download).toHaveBeenCalledOnce()
  })

  it('그 밖의 실패는 SHARE_FAILED로 알린다', async () => {
    stubShare('OperationError')
    const download = vi.fn()
    const error = await createFileSaver(download).share(png).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PlatformError)
    expect((error as PlatformError).code).toBe('SHARE_FAILED')
    expect(download).not.toHaveBeenCalled()
  })
})

describe('파일 이름 다듬기', () => {
  it('쓸 수 없는 글자를 바꾸고 공백을 줄인다', () => {
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j')).toBe('a_b_c_d_e_f_g_h_i_j')
    expect(safeFileName('우리  집\t\n거실')).toBe('우리 집 거실')
    expect(safeFileName('이름\u0000\u001f끝')).toBe('이름__끝')
  })
  it('글자 방향을 뒤집는 문자로 확장자를 속이지 못한다', () => {
    expect(safeFileName('사진\u202Egnp.exe')).toBe('사진_gnp.exe')
  })
  it('앞뒤의 공백과 마침표를 빼고, 비면 대신할 이름을 쓴다', () => {
    expect(safeFileName('  ..집.. ')).toBe('집')
    expect(safeFileName('...')).toBe('이름 없음')
    expect(safeFileName('', '집')).toBe('집')
  })
  it('Windows 장치 이름을 피한다', () => {
    expect(safeFileName('CON')).toBe('_CON')
    expect(safeFileName('lpt1')).toBe('_lpt1')
    expect(safeFileName('console')).toBe('console')
  })
  it('길면 글자 단위로 자르고 이모지를 반으로 가르지 않는다', () => {
    const long = '🏠'.repeat(100)
    const result = safeFileName(long)
    expect(Array.from(result)).toHaveLength(80)
    expect(result).toBe('🏠'.repeat(80))
    expect(safeFileName('👨‍👩‍👧 가족')).toBe('👨‍👩‍👧 가족')
  })
})
