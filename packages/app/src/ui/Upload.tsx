import { FloorplanImageEditor } from '@home-renderer/floorplan'
import { useRef } from 'react'

export interface PlanImage { blob: Blob; width: number; height: number }

/** 고른 평면도 파일을 다듬는 화면. 처리기가 커서 필요할 때만 불러온다. */
export default function Upload({ file, onDone, onCancel }: {
  file: File
  onDone(image: PlanImage): Promise<void>
  onCancel(): void
}) {
  const busy = useRef(false)
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
  return (
    <div className="upload">
      <p className="upload-guide">
        집 부분만 남도록 파란 점을 끌어 자르세요. 비스듬히 찍은 사진은 ‘원근 보정’으로 펼 수 있습니다. 다 되면 ‘적용’을 누르세요.
        {isPdf && <strong> PDF는 일부가 빠진 채 열릴 수 있습니다. 원본과 같은지 확인해 주세요.</strong>}
      </p>
      <div className="upload-editor">
        <FloorplanImageEditor file={file} onCancel={onCancel}
          onComplete={(image) => {
            if (busy.current) return
            busy.current = true
            void onDone(image).finally(() => { busy.current = false })
          }} />
      </div>
    </div>
  )
}
