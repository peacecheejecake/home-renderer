import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { open, rename, rm, stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { createGunzip, createGzip } from 'node:zlib'

/**
 * 백업 암호화(M3-17 기준 2). AES-256-GCM(인증 암호화)이고, 파일 하나의 모양은
 * `HRB1`(4) | 열쇠 표시(8) | nonce(12) | 암호문 | 인증 태그(16)이다.
 * 머리(앞 24바이트)와 대상 안의 이름을 추가 인증 데이터로 넣어, 같은 열쇠로 만든 다른 파일과 바꿔치기하면 풀리지 않는다.
 * 풀 때는 태그를 확인하기 전의 평문을 임시 파일에만 쓰고, 확인이 끝난 뒤에 이름을 바꾼다.
 */
const MAGIC = Buffer.from('HRB1')
const HEADER = 4 + 8 + 12
const TAG = 16

export const BACKUP_KEY_BYTES = 32

export class BackupKeyError extends Error {
  override name = 'BackupKeyError'
}

/** 열쇠 원문을 드러내지 않고 어느 열쇠인지 알려 주는 표시. 다른 열쇠로 풀려 할 때 바로 알린다. */
export function keyId(key: Uint8Array): Buffer {
  return createHash('sha256').update('home-renderer backup key id').update(key).digest().subarray(0, 8)
}

/** 대상에 둘 이미지 이름. 해시를 그대로 쓰면 저장소를 볼 수 있는 사람이 알려진 사진이 있는지 맞춰 볼 수 있다. */
export function blindName(key: Uint8Array, hash: string): string {
  return createHmac('sha256', key).update(`image:${hash}`).digest('hex')
}

function aad(header: Buffer, name: string): Buffer {
  return Buffer.concat([header, Buffer.from(name, 'utf8')])
}

/** source 파일을 (선택적으로 압축하고) 암호화해 target에 쓴다. target은 다 쓴 뒤에만 보인다. */
export async function encryptFile(key: Uint8Array, name: string, source: string, target: string, options: { gzip?: boolean } = {}): Promise<void> {
  const nonce = randomBytes(12)
  const header = Buffer.concat([MAGIC, keyId(key), nonce])
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(aad(header, name))
  const temp = `${target}.${randomBytes(6).toString('hex')}.part`
  try {
    // 태그는 암호문을 다 만든 뒤에야 나오므로 마지막 단계에서 머리와 태그를 앞뒤에 붙인다.
    async function* framed(chunks: AsyncIterable<Buffer>) {
      yield header
      for await (const chunk of chunks) yield chunk
      yield cipher.getAuthTag()
    }
    const out = createWriteStream(temp, { flags: 'wx', mode: 0o600 })
    if (options.gzip) await pipeline(createReadStream(source), createGzip(), cipher, framed, out)
    else await pipeline(createReadStream(source), cipher, framed, out)
    await fsync(temp)
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

/** 메모리의 작은 값(목록 등)을 암호화한다. */
export function encryptBytes(key: Uint8Array, name: string, plain: Uint8Array): Buffer {
  const nonce = randomBytes(12)
  const header = Buffer.concat([MAGIC, keyId(key), nonce])
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(aad(header, name))
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([header, body, cipher.getAuthTag()])
}

function checkHeader(key: Uint8Array, header: Buffer) {
  if (header.length < HEADER || !header.subarray(0, 4).equals(MAGIC)) throw new BackupKeyError('백업 파일 형식이 아니다')
  if (!header.subarray(4, 12).equals(keyId(key))) throw new BackupKeyError('다른 열쇠로 만든 백업이다')
}

export function decryptBytes(key: Uint8Array, name: string, data: Buffer): Buffer {
  if (data.length < HEADER + TAG) throw new BackupKeyError('백업 파일이 잘렸다')
  const header = data.subarray(0, HEADER)
  checkHeader(key, header)
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(12, 24))
  decipher.setAAD(aad(header, name))
  decipher.setAuthTag(data.subarray(data.length - TAG))
  try {
    return Buffer.concat([decipher.update(data.subarray(HEADER, data.length - TAG)), decipher.final()])
  } catch {
    throw new BackupKeyError('백업 파일이 바뀌었거나 열쇠가 맞지 않는다')
  }
}

/** encryptFile로 만든 파일을 풀어 target에 쓴다. 인증에 실패하면 target을 만들지 않는다. */
export async function decryptFile(key: Uint8Array, name: string, source: string, target: string, options: { gzip?: boolean } = {}): Promise<void> {
  const size = (await stat(source)).size
  if (size < HEADER + TAG) throw new BackupKeyError('백업 파일이 잘렸다')
  const handle = await open(source, 'r')
  const header = Buffer.alloc(HEADER)
  const tag = Buffer.alloc(TAG)
  try {
    await handle.read(header, 0, HEADER, 0)
    await handle.read(tag, 0, TAG, size - TAG)
  } finally {
    await handle.close()
  }
  checkHeader(key, header)
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(12, 24))
  decipher.setAAD(aad(header, name))
  decipher.setAuthTag(tag)
  const temp = `${target}.${randomBytes(6).toString('hex')}.part`
  try {
    const input = createReadStream(source, { start: HEADER, end: size - TAG - 1 })
    const out = createWriteStream(temp, { flags: 'wx', mode: 0o600 })
    if (options.gzip) await pipeline(input, decipher, createGunzip(), out)
    else await pipeline(input, decipher, out)
    await fsync(temp)
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true })
    // 바뀐 암호문은 태그 확인 전에 압축 풀기부터 깨질 수 있다. 둘 다 같은 뜻으로 알린다.
    const code = (error as { code?: unknown }).code
    if ((typeof code === 'string' && code.startsWith('Z_')) || (error instanceof Error && /authenticate/i.test(error.message))) {
      throw new BackupKeyError('백업 파일이 바뀌었거나 열쇠가 맞지 않는다')
    }
    throw error
  }
}

async function fsync(path: string) {
  const handle = await open(path, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}
