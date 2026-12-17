declare const crypto: { getRandomValues(array: Uint8Array): Uint8Array }

/** randomUUID는 HTTPS가 아닌 웹뷰에서 없을 수 있어 getRandomValues를 쓴다. */
export function createId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
}
