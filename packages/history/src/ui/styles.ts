import type { CSSProperties } from 'react'

/** 이력·비교·병합 부품이 함께 쓰는 모양. 눌리는 것은 모두 높이 40px 이상(휴대폰 손가락)이다. */
export const button: CSSProperties = {
  minHeight: 40, padding: '0 12px', borderWidth: 1, borderStyle: 'solid', borderColor: '#9ca3af', borderRadius: 6, background: '#fff', font: 'inherit',
  color: 'inherit', cursor: 'pointer', touchAction: 'manipulation',
}
export const primary: CSSProperties = { ...button, background: '#1f2937', borderColor: '#1f2937', color: '#fff' }
export const errorText: CSSProperties = { color: '#b91c1c', margin: 0 }
export const mutedText: CSSProperties = { margin: 0, color: '#6b7280' }
export const badge: CSSProperties = {
  marginLeft: 6, padding: '1px 6px', borderRadius: 4, background: '#f3f4f6', fontSize: 12, fontWeight: 400,
}
export const card: CSSProperties = { display: 'grid', gap: 8, padding: 12, border: '1px solid #d1d5db', borderRadius: 8, background: '#fff' }
