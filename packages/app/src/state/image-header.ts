/** 앱이 저장하는 이미지의 형식. 평면도와 사진은 모두 PNG나 JPEG로 바꿔 저장한다. */
export type StoredImageType = 'image/png' | 'image/jpeg'

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/**
 * 그림을 풀지 않고 형식과 픽셀 크기를 읽는다. 작은 파일이 거대한 그림으로 풀려 메모리를 다 쓰는 일을 막으려고
 * 풀기 전에 쓴다. PNG나 JPEG가 아니거나 크기를 찾지 못하면 null이다.
 */
export function readImageHeader(bytes: Uint8Array): { type: StoredImageType; width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length >= 24 && PNG.every((b, i) => bytes[i] === b) && view.getUint32(12) === 0x49484452) {
    return { type: 'image/png', width: view.getUint32(16), height: view.getUint32(20) }
  }
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return null
  let at = 2
  while (at + 9 <= bytes.length) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1]!
    if (marker === 0xff) {
      at += 1
      continue
    }
    // 크기는 SOF 구간에 있다. C4, C8, CC는 번호만 비슷한 다른 구간이다.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { type: 'image/jpeg', height: view.getUint16(at + 5), width: view.getUint16(at + 7) }
    }
    if (marker === 0xda || marker === 0xd9) return null
    at += 2 + view.getUint16(at + 2)
  }
  return null
}
