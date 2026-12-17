import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as floorplan from '../src/index.ts'
import { FloorplanImageEditor, type ImageResult } from '../src/index.ts'
import { renderEdit } from '../src/canvas.ts'
import { INITIAL_EDIT } from '../src/edit.ts'
import './demo.css'
import * as samples from './samples.ts'

function Demo() {
  const [file, setFile] = useState<Blob | null>(null)
  const [result, setResult] = useState<(ImageResult & { url: string }) | null>(null)

  const makePhoto = () => samples.toFile(samples.drawPhoto(), 'photo.jpg', 'image/jpeg')
  const openPhoto = async () => setFile(await makePhoto())
  useEffect(() => {
    // StrictMode가 두 번 실행해도 파일을 한 번만 바꾼다. 두 번 바꾸면 편집기가 다시 시작된다.
    let active = true
    void makePhoto().then((photo) => { if (active) setFile(photo) })
    return () => { active = false }
  }, [])
  useEffect(() => {
    if (result) return () => URL.revokeObjectURL(result.url)
  }, [result])

  return (
    <div className="demo">
      <div className="demo-bar">
        <button type="button" onClick={() => void openPhoto()}>예시 사진</button>
        <button type="button" onClick={() => setFile(samples.samplePdf())}>예시 PDF</button>
        <input
          type="file" aria-label="파일 열기"
          onChange={(event) => { const picked = event.currentTarget.files?.[0]; if (picked) setFile(picked) }}
        />
      </div>
      <main className="demo-main">
        {file
          ? (
            <FloorplanImageEditor
              file={file}
              onComplete={(next) => {
                // 주소를 결과와 함께 넣는다. effect에서 만들면 이미지가 잠시 주소 없이 나온다.
                setResult({ ...next, url: URL.createObjectURL(next.blob) })
                setFile(null)
              }}
              onCancel={() => { setResult(null); setFile(null) }}
            />
          )
          : (
            <div className="demo-result">
              {result
                ? <><p role="status">{`${result.blob.type} ${result.width} × ${result.height}`}</p><img src={result.url} alt="보정 결과" /></>
                : <p role="status">취소했습니다.</p>}
            </div>
          )}
      </main>
    </div>
  )
}

// 자동 시험이 빌드한 화면에서도 함수를 직접 부를 수 있게 한다
Object.assign(window, { floorplan, samples, internals: { renderEdit, INITIAL_EDIT } })
createRoot(document.getElementById('root')!).render(<StrictMode><Demo /></StrictMode>)
