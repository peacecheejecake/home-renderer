/**
 * 가구 화면(M2-6). React가 필요하므로 계산만 쓰는 쪽(mcp 등)이 React를 불러오지 않도록 '@home-renderer/furniture/ui'로 따로 내보낸다.
 * 앱 조립(저장소, 사진, 색 찍기 연결)은 app이 한다.
 */
export { FurnitureList } from './FurnitureList.tsx'
export { FurnitureForm, type FormAssist } from './FurnitureForm.tsx'
export { applyFormSuggestions, blankItem, formItem, withFills, type FormFill, type FormApplyResult } from './form-suggestions.ts'
export { axisLabel, fieldNames } from './draft.ts'
export { VariantPicker, SelectionFields, type Picked } from './VariantPicker.tsx'
export { SpaceForm, FitFinder } from './Space.tsx'
export { ShapePreview } from './Preview.tsx'
export { useLibrary, type LibraryState } from './library.ts'
export type { PhotoInput, ColorInput, CropRect } from './fields.tsx'
export { categoryNames, shapeNames, sizingNames } from './style.tsx'
