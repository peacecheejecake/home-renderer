import type { AssetStore } from '@home-renderer/platform'
import { categoryNames, shapeNames, sizingNames } from '@home-renderer/furniture/ui'
import { useEffect, useMemo, useState } from 'react'
import { ImageUrls } from '../state/images.ts'
import type { Library } from '../state/library.ts'
import { LibraryLog, fieldNames, revertEntry, revertible, type LogEntry } from '../state/library-log.ts'
import { useStore } from '../state/store.ts'
import { useImages } from './Photos.tsx'
import { notify, notifyError } from './toasts.tsx'

const actions: Record<LogEntry['action'], string> = { registered: '등록', updated: '고침', photo: '사진 더함' }

const show = (value: unknown) => {
  if (value === undefined) return '(없음)'
  if (typeof value === 'boolean') return value ? '예' : '아니요'
  return String(value)
}

/**
 * 에이전트가 가구 라이브러리를 바꾼 내역(계획 2.8). 라이브러리 변경은 집의 실행 취소에 들지 않으므로
 * 가구마다 바꾸기 전과 뒤의 값을 보여주고 가장 최근 변경을 직전 내용으로 되돌린다. 놓인 가구는 바뀌지 않는다.
 */
export function LibraryChanges({ library, assets }: { library: Library; assets: AssetStore }) {
  const log = useMemo(() => new LibraryLog(library.documents), [library])
  const [images, setImages] = useState<ImageUrls | null>(null)
  useEffect(() => {
    const urls = new ImageUrls(assets)
    setImages(urls)
    return () => void urls.close()
  }, [assets])
  const reloadKey = useStore(library.changes)
  const [entries, setEntries] = useState<LogEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    log.read().then(({ entries: list }) => { if (live) setEntries(list) }, () => { if (live) setError('에이전트가 바꾼 내역을 읽지 못했습니다.') })
    return () => { live = false }
  }, [log, reloadKey])

  if (error) return <p className="problem" role="alert">{error}</p>
  if (!entries) return <p role="status">내역을 읽는 중입니다…</p>
  if (entries.length === 0) return <p>에이전트가 바꾼 가구가 없습니다.</p>
  const open = revertible(entries)

  const revert = async (entry: LogEntry) => {
    setBusy(true)
    try {
      await revertEntry(log, library, entry.id)
      notify(entry.before ? `‘${entry.name}’을(를) 직전 내용으로 되돌렸습니다. 놓인 가구는 그대로입니다.` : `‘${entry.name}’의 등록을 취소해 라이브러리에서 지웠습니다. 놓인 가구는 그대로입니다.`)
    } catch (failure) {
      notifyError(failure)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="stack" aria-label="에이전트가 바꾼 가구">
      <p className="hint">최근 것이 위에 있습니다. 가구마다 가장 최근 변경만 되돌릴 수 있고, 그 뒤에 직접 고쳤으면 되돌리지 않습니다.</p>
      <ul className="library-changes">
        {[...entries].reverse().map((entry) => (
          <li key={entry.id}>
            <p>
              <b>{entry.name}</b> · {actions[entry.action]} · {entry.agent} · {new Date(entry.at).toLocaleString('ko-KR')}
              {entry.undone && ' · 되돌림'}
            </p>
            {entry.fields.length > 0 && (
              <table>
                <thead><tr><th>항목</th><th>전</th><th>후</th></tr></thead>
                <tbody>
                  {entry.fields.map((field) => (
                    <tr key={field.field}>
                      <td>{fieldNames[field.field] ?? field.field}</td><td><Value field={field.field} value={field.from} images={images} /></td><td><Value field={field.field} value={field.to} images={images} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {open.has(entry.id) && (
              <button type="button" disabled={busy} onClick={() => void revert(entry)}>
                {entry.before ? '직전 내용으로 되돌리기' : '등록 취소(라이브러리에서 지우기)'}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

const labels = { category: categoryNames, sizing: sizingNames, shape: shapeNames, mount: { floor: '바닥에 놓기', wall: '벽에 걸기' } }

/** 대표 사진은 저장된 id(해시) 대신 사진을 작게 보여준다. 사진이 지워졌으면 글로 알린다. */
function Value({ field, value, images }: { field: string; value: unknown; images: ImageUrls | null }) {
  if (field === 'primaryPhoto' && typeof value === 'string') {
    // 예전 내역은 id를 잘라 적어 사진을 찾을 수 없다.
    return images && !value.endsWith('…') ? <PhotoThumb id={value} images={images} /> : <>사진</>
  }
  // 저장된 값은 영문 코드라 화면의 이름으로 바꾼다.
  const names = (labels as Record<string, Record<string, string> | undefined>)[field]
  if (names && typeof value === 'string') return <>{names[value] ?? value}</>
  return <>{show(value)}</>
}

function PhotoThumb({ id, images }: { id: string; images: ImageUrls }) {
  const url = useImages(images)(id)
  if (url === undefined) return <span className="hint">사진 불러오는 중</span>
  if (url === null) return <>사진(지금은 없음)</>
  return <img className="library-change-photo" src={url} alt="대표 사진" />
}
