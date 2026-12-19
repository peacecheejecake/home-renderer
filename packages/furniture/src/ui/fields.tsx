import { useEffect, useId, useRef, useState } from 'react'
import type { LengthUnit } from '../units.ts'
import type { LibraryPhoto } from '../model.ts'
import { formatLength, readLength } from './draft.ts'

/**
 * 사진을 고르고 보여주는 쪽. 앱이 platform의 파일 선택과 이미지 저장소로 만들어 넣는다(furniture는 platform을 참조하지 않는다).
 * 위치정보 지우기와 크기 줄이기는 이 구현이 한다.
 */
export interface PhotoInput {
  /** 사진을 골라 저장하고 저장한 사진을 돌려준다. 취소하면 빈 목록이다. */
  pick(): Promise<LibraryPhoto[]>
  /** 사진 주소. 불러오는 중이면 undefined, 찾을 수 없으면 null이다. */
  url(imageId: string): string | null | undefined
  /** url의 결과가 바뀔 수 있으면 알린다. */
  subscribe?(listener: () => void): () => void
  /** 사진의 일부(픽셀 좌표)를 새 사진으로 저장한다. 원본은 그대로 둔다. 없으면 자르기를 보여주지 않는다. */
  crop?(photo: LibraryPhoto, rect: CropRect): Promise<LibraryPhoto>
  /**
   * 앱이 만든 이미지(메타데이터 없는 PNG·JPEG, 긴 변 2048 이하)를 사진으로 저장한다. 스크린샷에서 자른 상품 사진(M4-10b) 등.
   * 없으면 그런 사진을 넣지 않는다.
   */
  add?(blob: Blob, size: { width: number; height: number }): Promise<LibraryPhoto>
}

export interface CropRect { x: number; y: number; width: number; height: number }

/** 사진에서 색을 찍는 쪽. 앱의 색 찍기 화면을 넣는다. 취소하면 null이다. */
export interface ColorInput {
  pick(photo: LibraryPhoto | undefined): Promise<string | null>
}

/** PhotoInput.url이 바뀌면 다시 그린다. */
export function usePhotoUrl(photos: PhotoInput | undefined) {
  const subscribe = photos?.subscribe
  const [version, setVersion] = useState(0)
  useEffect(() => subscribe?.(() => setVersion((v) => v + 1)), [subscribe])
  return (imageId: string) => (void version, photos?.url(imageId))
}

/**
 * 길이 하나. 적는 동안 바로 mm로 읽어 알린다(모양 미리보기가 바로 바뀌게).
 * 읽을 수 없는 글이면 null을 알리고 적은 글은 그대로 둔다. 바깥 값이 바뀌면 입력란을 떠나 있을 때만 다시 쓴다.
 * 단위를 바꾸면 이미 적은 값의 길이는 그대로 두고 새 단위로 다시 보여준다.
 */
export function LengthInput({ label, value, unit, onChange, signed = false, hideLabel = false, placeholder, describedBy, className }: {
  label: string
  value: number | undefined | null
  unit: LengthUnit
  onChange(mm: number | undefined | null): void
  signed?: boolean
  hideLabel?: boolean
  placeholder?: string | undefined
  describedBy?: string | undefined
  className?: string | undefined
}) {
  const id = useId()
  const [text, setText] = useState(() => formatLength(value, unit))
  const [problem, setProblem] = useState<string | null>(null)
  const focused = useRef(false)
  const shown = useRef({ value, unit })
  // 적는 동안에는 내가 알린 값과 바깥 값이 같다. 다르면 다른 곳(다른 탭, 에이전트, 되묻기의 '바꾸기')이 바꾼 것이므로
  // 입력란에 있어도 새 값을 보여준다. 다만 바깥이 숫자가 아닌 값(비움)을 주는 것은 적는 중의 잘못된 글을 지우지 않게 떠날 때까지 둔다.
  const external = shown.current.value !== value && (typeof value === 'number' || !focused.current)
  if (shown.current.unit !== unit || external) {
    // 렌더 중에 고치면 같은 렌더에서 바로 맞는 글이 보인다.
    const next = value === null ? text : formatLength(value, unit)
    shown.current = { value, unit }
    if (next !== text) setText(next)
    if (value !== null && problem) setProblem(null)
  }
  return (
    <div className={`hrf-field hrf-length${className ? ` ${className}` : ''}`}>
      <label htmlFor={id} className={hideLabel ? 'hrf-visually-hidden' : undefined}>{label}({unit})</label>
      <input id={id} type="text" inputMode={signed ? 'text' : 'decimal'} autoComplete="off" value={text} placeholder={placeholder}
        aria-invalid={problem !== null} aria-describedby={[problem ? `${id}-p` : '', describedBy ?? ''].join(' ').trim() || undefined}
        onFocus={() => { focused.current = true }}
        onBlur={() => {
          focused.current = false
          // 떠날 때 읽은 값을 단위에 맞는 모양으로 다시 쓴다(2,000 → 2000).
          if (value !== null && value !== undefined) setText(formatLength(value, unit))
        }}
        onChange={(e) => {
          setText(e.target.value)
          const read = readLength(e.target.value, unit, signed)
          setProblem(read.ok ? null : read.message)
          const mm = read.ok ? read.mm : null
          shown.current = { value: mm, unit }
          onChange(mm)
        }} />
      {problem && <p id={`${id}-p`} className="hrf-problem" role="alert">{problem}</p>}
    </div>
  )
}

export function UnitSelect({ unit, onChange }: { unit: LengthUnit; onChange(unit: LengthUnit): void }) {
  const id = useId()
  return (
    <div className="hrf-field">
      <label htmlFor={id}>적는 단위</label>
      <select id={id} value={unit} onChange={(e) => onChange(e.target.value as LengthUnit)}>
        <option value="mm">mm</option>
        <option value="cm">cm</option>
      </select>
    </div>
  )
}

export function Badge({ tone, children }: { tone: 'estimated' | 'check' | 'draft' | 'info'; children: string }) {
  return <span className="hrf-badge" data-tone={tone}>{children}</span>
}

