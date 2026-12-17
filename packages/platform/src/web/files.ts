import { PlatformError, type FilePicker } from '../index.ts'

export function createFilePicker(): FilePicker {
  let cancelPrevious: (() => void) | undefined

  return {
    async pick({ accept, multiple = false }) {
      // 사용자 동작 없이 부른 click()은 아무 일도 하지 않아 영원히 기다리게 된다.
      const { userActivation } = navigator as { userActivation?: UserActivation }
      if (userActivation && !userActivation.isActive) {
        throw new PlatformError('PICKER_BLOCKED', '사용자의 동작 안에서만 파일을 고를 수 있습니다')
      }

      // cancel 이벤트가 없는 오래된 브라우저에서 취소했더라도 다음 선택 때는 끝난다.
      cancelPrevious?.()

      const input = document.createElement('input')
      input.type = 'file'
      input.accept = accept.join(',')
      input.multiple = multiple
      input.style.display = 'none'
      // 문서에 붙이지 않은 input은 선택 중에 사라지거나 열리지 않는 WebKit 버전이 있다.
      document.body.append(input)

      let cancel: (() => void) | undefined
      try {
        return await new Promise<File[]>((resolve) => {
          cancel = () => resolve([])
          cancelPrevious = cancel
          input.addEventListener('change', () => resolve(Array.from(input.files ?? [])))
          input.addEventListener('cancel', cancel)
          // showPicker()는 WebKit에서 파일 선택 창을 열지 않고 조용히 끝난다.
          input.click()
        })
      } finally {
        input.remove()
        if (cancelPrevious === cancel) cancelPrevious = undefined
      }
    },
  }
}
