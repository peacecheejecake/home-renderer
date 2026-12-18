import { PlatformError, type FileSaver, type OutputFile } from '../index.ts'

/** 내려받기 링크를 눌러 저장한다. */
function anchorDownload({ data, name }: OutputFile) {
  const url = URL.createObjectURL(data)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  // 문서에 붙이지 않은 링크는 눌러도 내려받지 않는 옛 Firefox가 있다.
  link.style.display = 'none'
  document.body.append(link)
  link.click()
  link.remove()
  // 바로 해제하면 내려받기가 끊기는 브라우저가 있다.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

const toFile = ({ data, name }: OutputFile) => new File([data], name, { type: data.type })

/** download는 시험에서 바꿔 넣는다. */
export function createFileSaver(download: (file: OutputFile) => void = anchorDownload): FileSaver {
  // http로 연 휴대폰 등 보안 연결이 아니면 navigator.share가 없다. 파일 공유를 받지 않으면 canShare가 false다.
  const canShare = (file: OutputFile) => {
    const nav = globalThis.navigator as Partial<Navigator> | undefined
    if (typeof nav?.share !== 'function' || typeof nav.canShare !== 'function') return false
    try {
      return nav.canShare({ files: [toFile(file)] })
    } catch {
      return false
    }
  }
  return {
    canShare,
    download,
    async share(file) {
      if (!canShare(file)) {
        download(file)
        return 'downloaded'
      }
      try {
        await navigator.share({ files: [toFile(file)], ...(file.title && { title: file.title }) })
        return 'shared'
      } catch (error) {
        const name = error instanceof Error || error instanceof DOMException ? error.name : ''
        // 사용자가 공유 창을 닫았다.
        if (name === 'AbortError') return 'cancelled'
        // 누른 뒤 파일을 만드느라 시간이 지나 브라우저가 막았거나(NotAllowedError), 이 파일 종류를 받지 않는다(TypeError, DataError).
        if (name === 'NotAllowedError' || name === 'TypeError' || name === 'DataError') {
          download(file)
          return 'downloaded'
        }
        throw new PlatformError('SHARE_FAILED', '공유하지 못했습니다. 내려받기로 저장해 주세요.', { cause: error })
      }
    },
  }
}
