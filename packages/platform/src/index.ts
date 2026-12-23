/**
 * 실행 환경(브라우저, 네이티브 앱의 웹뷰)에 따라 구현이 바뀌는 기능의 공통 인터페이스.
 * 구현은 이 파일을 참조하고, 이 파일은 구현을 참조하지 않는다. 웹 구현은 `@home-renderer/platform/web`에 있다.
 */

/**
 * 네이티브 앱(Capacitor 웹뷰) 안인지. 네이티브 다리가 페이지 스크립트보다 먼저 `Capacitor`를 넣는다.
 * 앱 빌드를 일반 브라우저에서 시험할 때는 false다. 네이티브 구현(`@home-renderer/platform/native`)을 불러오기 전에 본다.
 */
export const isNativeApp = (): boolean =>
  (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.() === true

export interface Platform {
  readonly files: FilePicker
  readonly saver: FileSaver
  readonly assets: AssetStore
  readonly documents: DocumentStore
  readonly auth: LoginOpener
  readonly links: LinkOpener
  readonly lifecycle: Lifecycle
  readonly secrets: SecretStore
}

/**
 * 짧은 비밀값(앱 세션 토큰, 진행 중인 로그인의 검증값)을 두는 곳(M5-13). 앱은 기기의 안전한 저장소(iOS Keychain, Android
 * Keystore로 암호화한 앱 전용 저장소)에 두고(M5-14), 다시 시작해도 남는다. 웹은 쿠키로 로그인하므로 쓰지 않는다. 웹 구현은 웹뷰 앱 빌드를 브라우저에서 시험할 때만
 * 쓰는 대용품(이 탭의 sessionStorage)이라 안전한 저장소가 아니다.
 *
 * 키는 앱이 정한 짧은 이름, 값은 문자열이다. 저장하지 못하면 `STORAGE_FAILED`로 실패한다.
 */
export interface SecretStore {
  /** 없으면 null */
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  /** 없는 키를 지워도 성공한다. */
  delete(key: string): Promise<void>
}

/** 로그인을 마치고 앱으로 돌아온 주소. 앱이 이 주소의 값(한 번 쓰는 코드 등)을 서버에 보내 로그인을 끝낸다. */
export interface LoginCallback {
  url: string
}

export interface LoginOpener {
  /**
   * 로그인 화면을 연다. url은 http·https 주소이거나 이 페이지 기준의 상대 주소다. 아니면 `LINK_REFUSED`로 실패한다.
   *
   * 웹은 이 창을 그 주소로 옮긴다. 페이지를 떠나므로 돌려준 약속은 끝나지 않고, 로그인 뒤 서버가 앱 주소로 다시 연다.
   * 앱은 시스템 브라우저로 열고, 로그인 뒤 돌아온 주소로 끝난다. 사용자가 로그인 창을 닫으면 null이다.
   */
  openLogin(url: string): Promise<LoginCallback | null>
  /**
   * 앱을 연 주소. 로그인 창에 있는 동안 OS가 앱을 끝냈다가 로그인 응답 주소로 다시 연 경우 그 주소다(앱이 이 주소를 확인한다).
   * 웹은 이 페이지의 주소다. 앱을 그냥 열었으면 null이다.
   */
  launchUrl(): Promise<string | null>
}

export interface LinkOpener {
  /**
   * 이 앱 밖(웹은 새 탭, 앱은 시스템 브라우저)에서 연다. 여는 쪽에 이 페이지를 알리지 않는다.
   * 사용자의 누르기 동작 안에서 부른다. 아니면 브라우저가 막을 수 있고, 막혔는지는 알 수 없다.
   * http·https 주소만 연다. 다른 주소(javascript: 등)이거나 주소가 아니면 열지 않고 false다.
   */
  openExternal(url: string): boolean
  /** 주소를 공유 창(다른 앱으로 보내기)으로 보낼 수 있는지. 웹은 브라우저가 Web Share를 받을 때만 true다. */
  canShareLink(): boolean
  /**
   * 주소를 공유 창으로 보낸다. 사용자의 누르기 동작 안에서 바로 부른다. http·https 주소만 받는다(아니면 `LINK_REFUSED`).
   * 사용자가 닫으면 `cancelled`, 공유 창을 쓸 수 없으면 `unsupported`다. 그 밖의 실패는 `SHARE_FAILED`다.
   */
  shareLink(link: { url: string; title?: string }): Promise<'shared' | 'cancelled' | 'unsupported'>
}

export interface ResumeInfo {
  /**
   * 멈춰 둔 화면을 그대로 되살렸다(웹의 뒤로·앞으로 가기 캐시). 그동안 이 화면이 쥐던 잠금이 풀렸고
   * 저장된 내용이 바뀌었을 수 있으므로, 화면에 든 상태를 믿지 말고 저장된 것부터 다시 시작해야 한다.
   */
  restored: boolean
}

/** 화면이 가려지거나(다른 탭, 앱이 백그라운드로) 다시 보일 때를 알린다. 등록한 순서대로 부른다. */
export interface Lifecycle {
  /**
   * 가려졌다. 이 뒤로 언제든 끝날 수 있으므로 남은 편집 저장처럼 짧은 일을 바로 시작한다. 그만 들으려면 돌려준 함수를 부른다.
   */
  onPause(listener: () => void): () => void
  /**
   * 다시 보인다. 연결 다시 확인 등에 쓴다. 가려진 적 없이도(웹은 페이지를 처음 보일 때) 올 수 있으므로 여러 번 해도 되는 일만 한다.
   */
  onResume(listener: (info: ResumeInfo) => void): () => void
}

export interface PickFilesOptions {
  /** MIME 타입이나 확장자. 예: `image/*`, `.heic`. 비우면 모든 파일을 받는다. */
  accept: readonly string[]
  /** 기본값은 한 개만 선택이다. */
  multiple?: boolean
}

export interface FilePicker {
  /**
   * 취소하면 빈 배열로 끝난다. 사용자의 누르기 동작 안에서 불러야 하며, 아니면 `PICKER_BLOCKED`로 실패한다.
   * 이전 선택이 끝나지 않았는데 다시 부르면 이전 선택은 취소한 것으로 끝낸다.
   * 취소를 알리지 않는 옛 브라우저(Safari 16.4 미만 등)에서는 취소한 선택이 이때 끝난다.
   *
   * accept는 선택 창에 주는 힌트라서 다른 종류의 파일이 올 수 있다. 종류를 모르는 파일은 `type`이 비어 있다(HEIC 등).
   */
  pick(options: PickFilesOptions): Promise<File[]>
}

/** 기기에 저장하거나 다른 앱으로 보낼 파일 */
export interface OutputFile {
  data: Blob
  /** 확장자를 포함한 이름. safeFileName으로 다듬은 이름을 준다. */
  name: string
  /** 공유 창에 보일 제목 */
  title?: string
}

/**
 * - `shared`: 공유 창으로 보냈다.
 * - `downloaded`: 내려받기를 시작했다. 공유 창을 쓸 수 없는 환경(http로 연 휴대폰 등)이면 이것이다.
 * - `cancelled`: 사용자가 공유 창을 닫았다. 오류가 아니다.
 */
export type SaveResult = 'shared' | 'downloaded' | 'cancelled'

export interface FileSaver {
  /** 이 파일을 공유 창으로 보낼 수 있는지. 보안 연결(https, localhost)이 아니거나 파일 공유를 받지 않는 브라우저는 false다. */
  canShare(file: OutputFile): boolean
  /**
   * 공유 창을 쓸 수 있으면 공유하고, 없으면 내려받는다. 사용자의 누르기 동작 안에서 바로 부른다.
   * 누른 뒤 시간이 지나 브라우저가 공유 창을 막으면 내려받기로 바꾼다. 그 밖의 실패는 `SHARE_FAILED`다.
   */
  share(file: OutputFile): Promise<SaveResult>
  /** 내려받기를 시작한다. 끝났는지는 알 수 없다. */
  download(file: OutputFile): void
}

const UNSAFE_NAME = /[\\/:*?"<>|\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu
/** Windows가 장치 이름으로 쓰는 이름. 확장자가 붙어도 파일을 만들 수 없다. */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i
/** 이름 한 부분의 글자 수 한도. 여러 부분을 이어 붙이면 전체 길이(UTF-8 255바이트 등)는 쓰는 쪽이 맞춘다. */
const MAX_NAME = 80

/**
 * 파일 이름(확장자 제외)에 쓸 수 없는 글자를 '_'로 바꾸고 다듬는다.
 * 경로 구분자, Windows 금지 글자, 제어 문자, 글자 방향을 뒤집는 문자(이름을 속이는 데 쓰인다)를 바꾸고, 공백을 하나로 줄이며, 앞뒤의 공백과 마침표를 뺀다.
 * 길면 글자(코드 포인트) 단위로 자르고, 남는 것이 없으면 fallback을 쓴다.
 */
export function safeFileName(name: string, fallback = '이름 없음'): string {
  const cleaned = name.normalize('NFC').replaceAll(/\s+/gu, ' ').replaceAll(UNSAFE_NAME, '_')
  const cut = Array.from(cleaned).slice(0, MAX_NAME).join('')
  const trimmed = cut.replace(/^[\s.]+|[\s.]+$/gu, '')
  if (!trimmed) return fallback
  return RESERVED_NAME.test(trimmed) ? `_${trimmed}` : trimmed
}

/**
 * 이 탭이 쓰고 있는 이미지의 표시. 저장된 문서에 아직(또는 더는) 없는 이미지를 정리가 지우지 않게 한다.
 * 탭이 닫히거나 새로 고쳐지면 저절로 풀린다.
 */
export interface AssetHold {
  /** 끝난 뒤부터 지워지지 않는다. 이미 지워진 이미지를 되살리지는 않는다. */
  add(ids: Iterable<string>): Promise<void>
  /** 모두 놓는다. 끝난 뒤에 시작한 정리는 이 표시를 보지 않는다. 다시 쓸 수 없다. */
  release(): Promise<void>
}

export interface AssetInfo {
  /** `get`에 쓸 수 있지만 미디어 타입은 알 수 없다. `put`이 준 id와 글자가 다를 수 있으므로 견주지 않는다. */
  id: string
  /** 바이트 수 */
  size: number
}

/**
 * - `done`: 쓰지 않는 이미지를 모두 지웠다.
 * - `held`: 문서에는 없지만 열린 탭이 쥐고 있는 이미지를 남겼다.
 * - `unsupported`: 다른 탭이 쓰는지 알 수 없는 환경이라 아무것도 지우지 않았다.
 */
export type RemoveUnusedResult = 'done' | 'held' | 'unsupported'

export interface AssetStore {
  /**
   * 내용의 SHA-256에서 만든 id를 돌려준다. 같은 내용은 한 번만 저장한다.
   * 바이트가 같아도 미디어 타입이 다르면 id가 다르다. id의 형식에 의존하지 않는다.
   *
   * hold를 주면 저장한 순간부터 hold가 쥔다. 주지 않으면 문서에 적어 저장하기 전에 정리가 지울 수 있다.
   */
  put(data: Blob, hold?: AssetHold): Promise<string>
  /** 없으면 undefined. 미디어 타입은 Blob의 `type`에 있다. */
  get(id: string): Promise<Blob | undefined>
  hold(): AssetHold
  /** 저장된 모든 이미지. 문서가 쓰지 않는 것도 들어 있다. */
  list(): Promise<AssetInfo[]>
  /**
   * 어느 문서에도 없고 어느 탭도 쥐고 있지 않은 이미지를 지운다.
   *
   * idsIn은 문서 하나가 쓰는 이미지의 id를 모두 돌려준다. 저장된 문서마다 부른다. 알 수 없으면 예외를 던져야 하며,
   * 그러면 아무것도 지우지 않고 실패한다. 던진 값은 PlatformError의 `cause`에 있다.
   *
   * 문서를 읽어 쥔 이미지를 쓰려면 이 순서를 지킨다: 문서를 읽고, hold에 넣고, 문서가 그대로인지 다시 확인한다.
   */
  removeUnused(idsIn: (document: { name: string; data: unknown }) => Iterable<string>): Promise<RemoveUnusedResult>
}

export interface DocumentInfo {
  name: string
  /** 저장할 때마다 바뀌는 값. 같은지만 비교할 수 있다. */
  revision: string
  /** 마지막으로 저장한 시각(epoch ms) */
  updatedAt: number
}

export interface StoredDocument extends DocumentInfo {
  /** 저장한 JSON. 내용은 검사하지 않으므로 쓰는 쪽에서 확인한다. */
  data: unknown
}

export interface DocumentStore {
  /** 없으면 undefined. 먼저 시작한 저장이 있으면 끝난 뒤의 값을 읽는다. */
  load(name: string): Promise<StoredDocument | undefined>
  /**
   * 부른 시점의 data를 저장한다. 실패하면 이전 내용이 그대로 남는다.
   *
   * base는 이 편집의 바탕이 된 revision이다. 새 문서는 null이다. 저장된 문서가 그 뒤에 바뀌었거나
   * 지워졌으면(다른 탭에서 저장한 경우 등) `CONFLICT`로 실패한다.
   *
   * 앞선 저장이 끝나기 전에 같은 base로 다시 불러도 된다. 부른 순서대로 저장하므로 마지막에 부른 내용이 남는다.
   */
  save(name: string, data: unknown, base: string | null): Promise<DocumentInfo>
  /** 최근에 저장한 순서. 내용은 읽지 않는다. */
  list(): Promise<DocumentInfo[]>
  /** 없는 문서를 지워도 성공한다. 다른 탭의 변경 여부는 확인하지 않는다. */
  delete(name: string): Promise<void>
}

export type PlatformErrorCode =
  /** 저장 공간이 부족하다. */
  | 'STORAGE_FULL'
  /** 브라우저 설정이나 비공개 창이 저장소를 막았다. 설정을 바꾸기 전에는 다시 시도해도 같다. */
  | 'STORAGE_BLOCKED'
  /** 저장소를 열지 못했다. 막힌 것인지 잠깐의 문제인지 알 수 없으며, 저장된 내용이 있을 수 있다. */
  | 'STORAGE_UNAVAILABLE'
  /** 다른 탭이 더 새로운 버전의 앱으로 저장소를 바꿨다. 새로 고쳐야 한다. */
  | 'STORAGE_OUTDATED'
  /** 그 밖의 읽기·쓰기 실패. WebKit은 디스크가 가득 차도 원인을 알려주지 않아 여기에 공간 부족이 섞일 수 있다. */
  | 'STORAGE_FAILED'
  /** 바탕이 된 문서가 그사이 바뀌었거나 지워졌다. */
  | 'CONFLICT'
  /** JSON으로 나타낼 수 없는 값을 저장하려 했다. */
  | 'INVALID_DOCUMENT'
  /** 선택한 파일의 내용을 읽지 못했다. 선택한 뒤 지워졌거나 바뀐 경우 등 */
  | 'FILE_UNREADABLE'
  /** 사용자의 동작 없이 불러 파일 선택 창을 열 수 없다. */
  | 'PICKER_BLOCKED'
  /** 공유 창으로 보내지 못했다. 내려받기는 할 수 있다. */
  | 'SHARE_FAILED'
  /** http·https가 아닌 주소라 열지 않았다. */
  | 'LINK_REFUSED'

export class PlatformError extends Error {
  readonly code: PlatformErrorCode
  constructor(code: PlatformErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PlatformError'
    this.code = code
  }
}
