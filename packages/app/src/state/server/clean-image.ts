import { stripMetadata } from '@home-renderer/floorplan/format'
import { readImageHeader } from '../image-header.ts'

/**
 * 메타데이터(EXIF, XMP, IPTC, 설명)를 뺀 이미지. 서버는 메타데이터가 있는 이미지를 모두 거절한다(M3-6, 422 METADATA).
 * 앱이 새로 저장하는 사진은 처음부터 빼지만, 예전에 자른 사진(Safari는 캔버스 JPEG에 EXIF를 넣는다)에는 남아 있을 수 있다.
 * 그림 데이터는 다시 압축하지 않고 구간만 빼므로 화질이 그대로이고, 같은 입력이면 늘 같은 결과(같은 id)다.
 *
 * 이미 깨끗하면 받은 Blob을 그대로 돌려준다. PNG나 JPEG가 아니면 그대로 돌려주고, 서버가 판정한다.
 */
export async function withoutMetadata(blob: Blob): Promise<Blob> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const header = readImageHeader(bytes)
  if (!header) return blob
  const clean = stripMetadata(bytes, header.type === 'image/png' ? 'png' : 'jpeg')
  if (clean.length === bytes.length) return blob
  return new Blob([clean], { type: header.type })
}
