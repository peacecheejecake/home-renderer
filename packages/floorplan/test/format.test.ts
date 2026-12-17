import { describe, expect, it } from 'vitest'
import { FloorplanImageError } from '../src/errors.ts'
import { crc32, detectFormat, findWebpOrientation, isDisplayP3Heic, stripMetadata, verifyFile, type ImageFormat } from '../src/format.ts'

const text = (value: string) => Uint8Array.from(value, (c) => c.charCodeAt(0))
const join = (...parts: (Uint8Array | number[])[]) => Uint8Array.from(parts.flatMap((part) => [...part]))
const u32 = (value: number) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]
const box = (type: string, body: Uint8Array | number[]) => join(u32(body.length + 8), text(type), body)

const codeOf = (bytes: Uint8Array, format: ImageFormat) => {
  try {
    verifyFile(bytes, format)
    return null
  } catch (error) {
    return (error as FloorplanImageError).code
  }
}

const chunk = (type: string, body: number[]) => {
  const content = join(text(type), body)
  return join(u32(body.length), content, u32(crc32(content)))
}
const png = (width: number, height: number) => join(
  text('\x89PNG\r\n\x1a\n'), chunk('IHDR', [...u32(width), ...u32(height), 8, 2, 0, 0, 0]),
  chunk('tEXt', [1, 2, 3]), chunk('IDAT', [1, 2, 3, 4]), chunk('IEND', []),
)
const jpeg = (width: number, height: number) => join(
  [0xff, 0xd8],
  // 미리보기처럼 보이는 내용이 든 APP1. 안의 종료 표식에 속으면 안 된다.
  [0xff, 0xe1, 0, 8, 0xff, 0xd8, 0xff, 0xd9, 0, 0],
  [0xff, 0xc2, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0],
  [0xff, 0xda, 0, 4, 1, 1, 9, 9, 0xff, 0x00, 9, 0xff, 0xd0, 9],
  [0xff, 0xda, 0, 4, 1, 1, 7, 7],
  [0xff, 0xd9],
)
const ispe = (width: number, height: number) => box('ispe', [0, 0, 0, 0, ...u32(width), ...u32(height)])
const heic = (width: number, height: number) => join(
  box('ftyp', text('mif1\0\0\0\0mif1heic')),
  box('meta', join([0, 0, 0, 0], ispe(512, 512), ispe(width, height), ispe(320, 240))),
  box('mdat', [1, 2, 3, 4]),
)

describe('detectFormat', () => {
  it('내용으로 형식을 구분한다', () => {
    expect(detectFormat(jpeg(10, 10))).toBe('jpeg')
    expect(detectFormat(png(10, 10))).toBe('png')
    expect(detectFormat(text('RIFF\x10\0\0\0WEBPVP8L'))).toBe('webp')
    expect(detectFormat(heic(10, 10))).toBe('heic')
    expect(detectFormat(text('%PDF-1.7'))).toBe('pdf')
    expect(detectFormat(join(text('\n'.repeat(1000)), text('%PDF-1.7')))).toBe('pdf')
  })

  it('지원하지 않는 형식과 짧은 파일은 null이다', () => {
    expect(detectFormat(box('ftyp', text('avif\0\0\0\0mif1avif')))).toBeNull()
    expect(detectFormat(box('ftyp', text('isom\0\0\0\0isommp42')))).toBeNull()
    for (const value of ['', 'G', 'GIF89a', '<svg xmlns=""/>', 'hello world']) expect(detectFormat(text(value))).toBeNull()
  })
})

describe('verifyFile', () => {
  const makers = { jpeg, png, heic } as const

  it.each(Object.keys(makers) as (keyof typeof makers)[])('%s: 온전하면 통과하고 어디서 잘려도 손상으로 본다', (format) => {
    const bytes = makers[format](300, 200)
    expect(codeOf(bytes, format)).toBeNull()
    for (let length = 12; length < bytes.length; length++) {
      // HEIC는 상자 경계에서 잘리면 크기 정보가 남은 경우에만 통과할 수 있다
      if (format === 'heic' && length === bytes.length - 12) continue
      expect(codeOf(bytes.slice(0, length), format), `${length}바이트`).toBe('CORRUPT')
    }
  })

  it('뒤에 다른 내용이 붙은 JPEG와 PNG는 온전한 것으로 본다', () => {
    expect(codeOf(join(jpeg(300, 200), [0, 0, 1, 2]), 'jpeg')).toBeNull()
    expect(codeOf(join(png(300, 200), [0, 0, 1, 2]), 'png')).toBeNull()
  })

  it('PNG의 그림 구간이 바뀌면 손상이고 설명 구간이 바뀐 것은 괜찮다', () => {
    const bytes = png(300, 200)
    const change = (type: string) => {
      const copy = bytes.slice()
      const at = String.fromCharCode(...bytes).indexOf(type)
      copy[at + 5]! ^= 1
      return copy
    }
    expect(codeOf(change('IDAT'), 'png')).toBe('CORRUPT')
    expect(codeOf(change('tEXt'), 'png')).toBeNull()
  })

  it('너무 큰 이미지는 풀기 전에 거절한다', () => {
    expect(codeOf(png(12000, 9000), 'png')).toBeNull()
    expect(codeOf(png(20000, 20000), 'png')).toBe('TOO_LARGE')
    expect(codeOf(jpeg(20000, 20000), 'jpeg')).toBe('TOO_LARGE')
    expect(codeOf(heic(20000, 20000), 'heic')).toBe('TOO_LARGE')
  })

  it('크기가 0이면 손상이다', () => {
    expect(codeOf(png(0, 10), 'png')).toBe('CORRUPT')
  })

  it('WebP의 세 가지 머리말에서 크기를 읽고 잘린 파일을 찾는다', () => {
    const webp = (type: string, header: number[]) => {
      const body = join(text(`WEBP${type}`), [0, 0, 0, 0], header, new Uint8Array(20))
      return join(text('RIFF'), [body.length & 255, body.length >> 8, 0, 0], body)
    }
    const extended = webp('VP8X', [0, 0, 0, 0, 0x1f, 0x4e, 0, 0x1f, 0x4e, 0])
    const lossless = webp('VP8L', [0x2f, 0xff, 0xff, 0xff, 0x0f])
    const lossy = webp('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, 100, 0, 50, 0])
    expect(codeOf(extended, 'webp')).toBe('TOO_LARGE')
    expect(codeOf(lossless, 'webp')).toBe('TOO_LARGE')
    expect(codeOf(lossy, 'webp')).toBeNull()
    expect(codeOf(lossy.slice(0, -5), 'webp')).toBe('CORRUPT')
  })
})

describe('stripMetadata', () => {
  it('JPEG에서 EXIF, XMP, 설명을 빼고 색상 정보와 그림은 남긴다', () => {
    const segment = (marker: number, body: string) => join([0xff, marker, 0, body.length + 2], text(body))
    const rest = jpeg(300, 200).slice(12)
    const icc = segment(0xe2, 'ICC_PROFILE\0..')
    const result = stripMetadata(join(
      [0xff, 0xd8], segment(0xe0, 'JFIF\0'), segment(0xe1, 'Exif\0\0GPS'), segment(0xe1, 'http://ns.adobe.com/xap'),
      icc, segment(0xe2, 'MPF\0'), segment(0xfe, 'memo'), segment(0xed, 'Photoshop'), rest,
    ), 'jpeg')
    expect(result).toEqual(join([0xff, 0xd8], segment(0xe0, 'JFIF\0'), icc, rest))
  })

  it('PNG에서 설명과 EXIF를 빼고 그림은 남긴다', () => {
    const [head, body] = [png(300, 200).slice(0, 33), png(300, 200).slice(33)]
    const result = stripMetadata(join(head, chunk('eXIf', [1]), chunk('sRGB', [0]), body), 'png')
    expect(result).toEqual(join(head, chunk('sRGB', [0]), chunk('IDAT', [1, 2, 3, 4]), chunk('IEND', [])))
  })
})

describe('findWebpOrientation', () => {
  const exif = (littleEndian: boolean, value: number) => {
    const u16le = (v: number) => (littleEndian ? [v, 0] : [0, v])
    const u32le = (v: number) => (littleEndian ? [v, 0, 0, 0] : [0, 0, 0, v])
    return join(text(littleEndian ? 'II' : 'MM'), u16le(42), u32le(8), u16le(1),
      littleEndian ? [0x12, 1] : [1, 0x12], u16le(3), u32le(1), u16le(value), [0, 0], u32le(0))
  }
  const webp = (body: Uint8Array) => join(
    text('RIFF\0\0\0\0WEBP'), text('ICCP'), [3, 0, 0, 0, 1, 2, 3, 0], text('EXIF'), [body.length, 0, 0, 0], body,
  )
  it('바이트 순서와 머리말이 달라도 방향을 찾는다', () => {
    expect(findWebpOrientation(webp(exif(true, 6)))?.value).toBe(6)
    expect(findWebpOrientation(webp(exif(false, 8)))?.value).toBe(8)
    expect(findWebpOrientation(webp(join(text('Exif\0\0'), exif(true, 3))))?.value).toBe(3)
  })
  it('없거나 망가진 값은 무시한다', () => {
    expect(findWebpOrientation(webp(exif(true, 9)))).toBeNull()
    for (let length = 0; length < 18; length++) expect(findWebpOrientation(webp(exif(true, 6).slice(0, length)))).toBeNull()
  })
})

describe('isDisplayP3Heic', () => {
  const file = (colr: Uint8Array) => join(box('ftyp', text('heic\0\0\0\0')), box('meta', join([0, 0, 0, 0], box('colr', colr))))
  const profile = (red: number[], green: number[]) => {
    const xyz = (values: number[]) => join(text('XYZ \0\0\0\0'), ...values.map((v) => u32(Math.round(v * 65536) >>> 0)))
    return join(text('prof'), new Uint8Array(128), u32(2), text('rXYZ'), u32(156), u32(20), text('gXYZ'), u32(176), u32(20), xyz(red), xyz(green))
  }
  it('색상 프로필과 번호 두 방식에서 모두 구분한다', () => {
    expect(isDisplayP3Heic(file(join(text('nclx'), [0, 12, 0, 13, 0, 6, 0x80])))).toBe(true)
    expect(isDisplayP3Heic(file(join(text('nclx'), [0, 1, 0, 13, 0, 6, 0x80])))).toBe(false)
    expect(isDisplayP3Heic(file(profile([0.5151, 0.2412, -0.0011], [0.292, 0.6922, 0.0419])))).toBe(true)
    expect(isDisplayP3Heic(file(profile([0.436, 0.2225, 0.0139], [0.3851, 0.7169, 0.0971])))).toBe(false)
    expect(isDisplayP3Heic(heic(10, 10))).toBe(false)
  })
})
