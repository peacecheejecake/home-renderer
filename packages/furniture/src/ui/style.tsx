import type { FurnitureCategory } from '@home-renderer/scene-core'
import type { ShapeKind, SizingMode } from '../model.ts'

/**
 * 가구 화면의 모양. editor-2d처럼 모듈 접두사(hrf-)를 붙인 클래스로 컴포넌트 안에 넣는다.
 * 앱의 CSS에 기대지 않아 데모와 앱에서 같게 보인다.
 * 입력란 글자는 16px이다. iOS가 그보다 작은 입력란에 들어가면 화면을 확대한다.
 */
const STYLE = `
.hrf { font: 15px system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; color: #1f2937; line-height: 1.45; }
.hrf *, .hrf *::before, .hrf *::after { box-sizing: border-box; }
.hrf h2 { font-size: 18px; margin: 0 0 8px; }
.hrf h3 { font-size: 15px; margin: 0 0 6px; }
.hrf p { margin: 0; }
.hrf fieldset { border: 1px solid #d1d5db; border-radius: 10px; margin: 0 0 12px; padding: 10px 12px 12px; min-width: 0; }
.hrf legend { font-weight: 600; padding: 0 4px; }
.hrf label { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; max-width: 100%; }
.hrf label:has(> input[type=checkbox]), .hrf label:has(> input[type=radio]) { min-height: 44px; }
.hrf input:not([type=checkbox]):not([type=radio]):not([type=color]), .hrf select, .hrf textarea {
  min-height: 44px; padding: 0 10px; border: 1px solid #6b7280; border-radius: 6px; background: #fff; color: inherit;
  font: inherit; font-size: 16px; min-width: 0; }
.hrf textarea { padding: 8px 10px; width: 100%; min-height: 88px; resize: vertical; }
.hrf input[type=checkbox], .hrf input[type=radio] { width: 20px; height: 20px; margin: 0; }
.hrf input[type=color] { width: 44px; height: 44px; padding: 2px; border: 1px solid #6b7280; border-radius: 6px; background: #fff; }
.hrf input[aria-invalid=true], .hrf select[aria-invalid=true] { border-color: #b91c1c; border-width: 2px; }
.hrf button, .hrf .hrf-link { min-height: 44px; min-width: 44px; padding: 0 12px; border: 1px solid #9ca3af; border-radius: 6px;
  background: #fff; color: inherit; font: inherit; cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; text-decoration: none; }
.hrf button:disabled { opacity: .5; cursor: default; }
.hrf button[data-main] { background: #2563eb; border-color: #2563eb; color: #fff; font-weight: 600; }
.hrf button[data-danger] { border-color: #b91c1c; color: #b91c1c; }
.hrf button[aria-pressed=true] { background: #1f2937; border-color: #1f2937; color: #fff; }
.hrf :is(button, input, select, textarea, a, [tabindex]):focus-visible { outline: 3px solid #2563eb; outline-offset: 1px; }
.hrf .hrf-row { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: flex-end; }
.hrf .hrf-row + .hrf-row { margin-top: 8px; }
.hrf .hrf-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.hrf .hrf-field > label { font-size: 13px; color: #374151; }
.hrf .hrf-field input { width: 100%; }
.hrf .hrf-length { width: 7.5em; }
.hrf .hrf-length input { width: 100%; text-align: right; font-variant-numeric: tabular-nums; }
/* 추정값은 점선, 확인이 필요한 값은 굵은 빨간 테두리. 옆에 글자 표시도 있어 색만으로 구분하지 않는다. */
.hrf [data-estimated] .hrf-length input { border-style: dashed; border-color: #b45309; border-width: 2px; }
.hrf [data-check] .hrf-length input { border-color: #b91c1c; border-width: 2px; }
.hrf .hrf-grow { flex: 1 1 200px; }
.hrf .hrf-problem { color: #b91c1c; font-size: 13px; font-weight: 600; }
.hrf .hrf-problem:empty { display: none; }
.hrf .hrf-hint { color: #4b5563; font-size: 13px; }
.hrf .hrf-badge { display: inline-block; padding: 0 6px; border-radius: 4px; font-size: 12px; font-weight: 600; line-height: 20px; white-space: nowrap; }
.hrf .hrf-badge[data-tone=estimated] { background: #fef3c7; color: #92400e; border: 1px dashed #b45309; }
.hrf .hrf-badge[data-tone=check] { background: #fee2e2; color: #991b1b; border: 1px solid #b91c1c; }
.hrf .hrf-badge[data-tone=draft] { background: #e5e7eb; color: #374151; border: 1px solid #6b7280; }
.hrf .hrf-badge[data-tone=info] { background: #dbeafe; color: #1e40af; }
.hrf .hrf-notice { border-radius: 8px; padding: 8px 10px; margin: 0 0 10px; border: 1px solid #93c5fd; background: #eff6ff; }
.hrf .hrf-notice[data-tone=warn] { border-color: #f59e0b; background: #fffbeb; }
.hrf .hrf-notice[data-tone=error] { border-color: #b91c1c; background: #fef2f2; }
.hrf .hrf-notice ul { margin: 4px 0 0; padding-left: 20px; }
.hrf .hrf-notice .hrf-row { margin-top: 8px; }
.hrf .hrf-chips { display: flex; flex-wrap: wrap; gap: 6px; list-style: none; margin: 0; padding: 0; }
.hrf .hrf-chips li { display: inline-flex; align-items: center; gap: 2px; padding-left: 10px; border: 1px solid #9ca3af; border-radius: 22px;
  background: #f9fafb; font-variant-numeric: tabular-nums; }
.hrf .hrf-chips li button { border: none; background: none; border-radius: 22px; min-width: 40px; }
.hrf .hrf-swatch { display: inline-block; width: 18px; height: 18px; border-radius: 4px; border: 1px solid #6b7280; flex: none; }
.hrf .hrf-card { border: 1px solid #d1d5db; border-radius: 8px; padding: 8px 10px; background: #fff; }
.hrf .hrf-card + .hrf-card { margin-top: 8px; }
.hrf .hrf-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; position: sticky; bottom: 0; padding: 8px 0;
  background: linear-gradient(transparent, #fff 12px); }
.hrf .hrf-visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

/* 목록 */
.hrf-list { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.hrf-list .hrf-results { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.hrf-list .hrf-results button { width: 100%; justify-content: flex-start; text-align: left; padding: 6px 8px; gap: 10px; min-height: 56px; }
.hrf-list .hrf-thumb { width: 44px; height: 44px; flex: none; border-radius: 6px; object-fit: cover; background: #e5e7eb; display: grid;
  place-items: center; font-size: 11px; color: #6b7280; overflow: hidden; }
.hrf-list .hrf-item-text { display: flex; flex-direction: column; min-width: 0; }
.hrf-list .hrf-item-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hrf-list .hrf-item-meta { font-size: 13px; color: #4b5563; font-variant-numeric: tabular-nums; }
.hrf-list details summary { min-height: 44px; display: flex; align-items: center; cursor: pointer; }

/* 양식 */
.hrf-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0 16px; }
.hrf-form > .hrf-head { grid-column: 1 / -1; order: -2; }
.hrf-form .hrf-side { display: flex; flex-direction: column; gap: 10px; order: -1; }
@media (min-width: 900px) {
  .hrf-form[data-viewing] { grid-template-columns: minmax(0, 1fr) minmax(280px, 40%); }
  .hrf-form[data-viewing] .hrf-side { position: sticky; top: 0; align-self: start; max-height: 100dvh; overflow: auto; }
  .hrf-form[data-viewing] .hrf-side { order: 0; }
}
@media (max-width: 899px) {
  /* 휴대폰에서도 사진을 보며 적도록 사진만 위에 붙여 둔다. 화면의 3분의 1을 넘기지 않는다.
     옆 칸을 풀어 사진이 양식 전체를 기준으로 붙어 있게 한다. */
  .hrf-form .hrf-side { display: contents; }
  .hrf-form .hrf-side > * { order: -1; }
  .hrf-form .hrf-viewer { position: sticky; top: 0; z-index: 1; background: #fff; padding-bottom: 6px; }
  .hrf-form .hrf-viewer img { max-height: 32dvh; }
  .hrf-form .hrf-side { order: -1; }
}
.hrf .hrf-viewer img { display: block; max-width: 100%; max-height: 70dvh; margin: 0 auto; border-radius: 6px; object-fit: contain; }
.hrf .hrf-photos { display: flex; flex-wrap: wrap; gap: 8px; list-style: none; margin: 0; padding: 0; }
.hrf .hrf-photos li { display: flex; flex-direction: column; gap: 4px; width: 172px; }
.hrf .hrf-photos img { width: 172px; height: 129px; object-fit: cover; border-radius: 6px; border: 2px solid transparent; }
.hrf .hrf-photos li[data-primary] img { border-color: #2563eb; }
.hrf .hrf-photos .hrf-row { gap: 4px; }
.hrf .hrf-photos button { padding: 0 6px; font-size: 13px; }
.hrf .hrf-preview { display: flex; flex-wrap: wrap; gap: 8px; }
.hrf .hrf-preview figure { margin: 0; flex: 1 1 140px; min-width: 0; }
.hrf .hrf-preview figcaption { font-size: 13px; color: #4b5563; }
.hrf .hrf-preview svg { width: 100%; height: auto; max-height: 220px; background: #f9fafb; border-radius: 6px; }
.hrf .hrf-crop { position: relative; touch-action: none; user-select: none; display: inline-block; max-width: 100%; }
.hrf .hrf-crop img { display: block; max-width: 100%; max-height: 60dvh; }
.hrf .hrf-crop .hrf-crop-box { position: absolute; border: 2px solid #2563eb; box-shadow: 0 0 0 9999px rgb(0 0 0 / .45); pointer-events: none; }
.hrf .hrf-dialog { position: fixed; inset: 0; z-index: 10; display: grid; place-items: center; background: rgb(0 0 0 / .4); padding: 12px; }
.hrf .hrf-dialog > div { background: #fff; border-radius: 12px; padding: 14px; max-width: min(720px, 100%); max-height: 100%; overflow: auto; }
.hrf table.hrf-table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
.hrf table.hrf-table :is(th, td) { text-align: left; padding: 4px 6px; border-bottom: 1px solid #e5e7eb; }
@media (max-width: 480px) {
  .hrf .hrf-length { width: 6.2em; }
  .hrf fieldset { padding: 8px; }
}
`

export function Style() {
  return <style href="home-renderer-furniture" precedence="default">{STYLE}</style>
}

export const categoryNames: Record<FurnitureCategory, string> = {
  sofa: '소파', chair: '의자', table: '테이블·식탁', desk: '책상', bed: '침대', bookshelf: '책장', drawers: '서랍장',
  cabinet: '수납장', appliance: '가전', rug: '깔개', other: '기타',
}

export const sizingNames: Record<SizingMode, string> = {
  fixed: '고정 (정해진 크기만)', stretch: '구간 늘이기 (범위로 고르기)', module: '모듈 반복 (개수로 너비)',
}

export const shapeNames: Record<ShapeKind, string> = {
  table: '테이블', chair: '의자', sofa: '소파', 'modular-sofa': '모듈 소파', bed: '침대', bookshelf: '책장', drawers: '서랍장',
  cabinet: '문 달린 장', appliance: '가전', rug: '깔개', box: '상자',
}

/** 숫자를 천 단위로 끊어 mm를 붙인다. */
export const mm = (value: number) => `${value.toLocaleString('ko-KR')}mm`
