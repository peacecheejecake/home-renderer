import { useEffect, useState } from 'react'
import type { LicenseEntry } from '../licenses.ts'
import { Modal } from './Modal.tsx'

export function LicensesDialog({ onClose }: { onClose(): void }) {
  const [entries, setEntries] = useState<LicenseEntry[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    import('virtual:licenses').then((m) => setEntries(m.default), () => setFailed(true))
  }, [])
  return (
    <Modal title="오픈소스 라이선스" className="wide" onClose={onClose} actions={<button type="button" className="main" onClick={onClose}>닫기</button>}>
      <p>이 앱은 아래의 오픈소스 소프트웨어를 사용합니다. 이름을 누르면 라이선스 전문을 볼 수 있습니다.</p>
      {failed ? <p role="alert">목록을 불러오지 못했습니다. 창을 닫고 다시 열어 주세요.</p> : !entries ? <p role="status">불러오는 중입니다…</p> : (
        <ul className="licenses">
          {entries.map(({ name, version, license, source, note, texts }) => (
            <li key={`${name}@${version}`}>
              <details>
                <summary><b>{name}</b> {version} <span>{license}</span></summary>
                {note && <p className="license-note">{note}</p>}
                <p>소스: <span className="address">{source}</span></p>
                {texts.map(({ file, text }) => (
                  <div key={file}>
                    {texts.length > 1 && <h3>{file}</h3>}
                    <pre>{text}</pre>
                  </div>
                ))}
              </details>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
