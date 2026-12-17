/**
 * crypto.subtle은 HTTPS나 localhost에서만 있다. 같은 네트워크의 휴대폰에서 http 주소로 열어도
 * 저장할 수 있도록 직접 계산한다. 두 방법의 결과가 같아서 id는 환경에 따라 달라지지 않는다.
 */
export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle as SubtleCrypto | undefined
  const digest = subtle ? new Uint8Array(await subtle.digest('SHA-256', data)) : sha256(data)
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

const primes: number[] = []
for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p !== 0)) primes.push(n)
const fraction = (x: number) => ((x - Math.floor(x)) * 2 ** 32) | 0
/** FIPS 180-4: 앞 소수 64개의 세제곱근과 앞 소수 8개의 제곱근의 소수부 32비트 */
const K = Int32Array.from(primes, (p) => fraction(Math.cbrt(p)))
const INITIAL = Int32Array.from(primes.slice(0, 8), (p) => fraction(Math.sqrt(p)))

const rotate = (x: number, n: number) => (x >>> n) | (x << (32 - n))

/** FIPS 180-4의 SHA-256 */
export function sha256(data: ArrayBuffer): Uint8Array {
  const { byteLength } = data
  const fullBlocks = byteLength - (byteLength % 64)
  // 마지막 조각 뒤에 1비트, 0, 64비트 길이를 붙여 64바이트의 배수로 맞춘다.
  const tail = new Uint8Array(byteLength - fullBlocks < 56 ? 64 : 128)
  tail.set(new Uint8Array(data, fullBlocks))
  tail[byteLength - fullBlocks] = 0x80
  const tailView = new DataView(tail.buffer)
  tailView.setUint32(tail.length - 8, Math.floor(byteLength / 2 ** 29))
  tailView.setUint32(tail.length - 4, byteLength * 8)

  const state = INITIAL.slice()
  const schedule = new Int32Array(64)
  const body = new DataView(data)
  for (let at = 0; at < fullBlocks; at += 64) compress(state, schedule, body, at)
  for (let at = 0; at < tail.length; at += 64) compress(state, schedule, tailView, at)

  const digest = new DataView(new ArrayBuffer(32))
  state.forEach((word, i) => digest.setInt32(i * 4, word))
  return new Uint8Array(digest.buffer)
}

function compress(state: Int32Array, w: Int32Array, block: DataView, at: number) {
  for (let i = 0; i < 16; i++) w[i] = block.getInt32(at + i * 4)
  for (let i = 16; i < 64; i++) {
    const x = w[i - 15]!
    const y = w[i - 2]!
    const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)
    const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10)
    w[i] = w[i - 16]! + s0 + w[i - 7]! + s1
  }
  let [a, b, c, d, e, f, g, h] = state as unknown as [
    number, number, number, number, number, number, number, number,
  ]
  for (let i = 0; i < 64; i++) {
    const s1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)
    const t1 = (h + s1 + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0
    const s0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)
    const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0
    h = g
    g = f
    f = e
    e = (d + t1) | 0
    d = c
    c = b
    b = a
    a = (t1 + t2) | 0
  }
  for (const [i, value] of [a, b, c, d, e, f, g, h].entries()) state[i] = state[i]! + value
}
