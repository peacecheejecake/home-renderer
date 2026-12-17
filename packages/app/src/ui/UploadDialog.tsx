import type { FilePicker } from '@home-renderer/platform'
import { LazyPart, lazyPart } from './LazyPart.tsx'
import { Modal } from './Modal.tsx'
import type { PlanImage } from './Upload.tsx'

const Upload = lazyPart(() => import('./Upload.tsx'))

/** HEIC는 종류를 알려주지 않는 브라우저가 있어 확장자도 적는다. */
export const pickPlan = async (files: FilePicker): Promise<File | undefined> =>
  (await files.pick({ accept: ['image/*', 'application/pdf', '.heic', '.heif', '.pdf'] }))[0]

export const UploadDialog = ({ file, onDone, onCancel }: {
  file: File
  onDone(image: PlanImage): Promise<void>
  onCancel(): void
}) => (
  <Modal title="평면도 다듬기" className="full" onClose={onCancel}>
    <LazyPart what="평면도 다듬기" close={{ label: '닫기', run: onCancel }} waiting="평면도를 여는 중입니다…"><Upload file={file} onDone={onDone} onCancel={onCancel} /></LazyPart>
  </Modal>
)
