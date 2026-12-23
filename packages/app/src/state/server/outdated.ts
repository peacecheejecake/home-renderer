import { appShell } from '../../target.ts'

/**
 * 앱과 서버의 실시간 프로토콜 버전이 맞지 않을 때(M3-8, 상태 outdated)의 안내. 편집은 막히고 보내지 못한 변경은 남는다.
 * 웹은 새로 고치면 서버에서 새 앱을 받는다. 웹뷰 앱(M5-14)은 앱 안에 실린 코드라 새로 고쳐도 같으므로 앱을 업데이트하게 한다.
 */
export interface OutdatedText {
  /** 연결 표시의 짧은 이름 */
  label: string
  /** 연결 표시의 설명 */
  detail: string
  /** 편집 화면의 '고칠 수 없습니다' 안내 */
  blocked: string
  /** 편집 명령을 막은 까닭(짧게) */
  reason: string
  /** 집을 열다 멈춤 */
  open: string
  commit: string
  merge: string
  /** 안내 옆 단추. 웹은 새로 고치기, 앱은 없다(스토어 주소는 배포 때 정한다, M5-15) */
  reload: boolean
}

export function outdatedText(app: boolean): OutdatedText {
  return app
    ? {
        label: '업데이트 필요',
        detail: '앱과 서버의 버전이 맞지 않습니다. 앱을 업데이트하면 보내지 못한 변경을 이어서 보냅니다.',
        blocked: '앱과 서버의 버전이 맞지 않아 지금은 고칠 수 없습니다. 앱을 최신 버전으로 업데이트해 주세요. 보내지 못한 변경은 이 기기에 남아 업데이트한 뒤 이어서 보냅니다.',
        reason: '앱을 업데이트해야 합니다.',
        open: '앱과 서버의 버전이 맞지 않습니다. 앱을 최신 버전으로 업데이트한 뒤 다시 열어 주세요.',
        commit: '앱과 서버의 버전이 맞지 않아 커밋할 수 없습니다. 앱을 업데이트한 뒤 다시 해 주세요.',
        merge: '앱과 서버의 버전이 맞지 않아 병합할 수 없습니다. 앱을 업데이트한 뒤 다시 해 주세요.',
        reload: false,
      }
    : {
        label: '새 버전 필요',
        detail: '앱이 서버와 맞지 않습니다. 새로 고치면 보내지 못한 변경을 이어서 보냅니다.',
        blocked: '앱이 새 버전으로 바뀌어 지금 화면으로는 고칠 수 없습니다. 새로 고쳐 주세요. 보내지 못한 변경은 이 브라우저에 남아 새로 고친 뒤 이어서 보냅니다.',
        reason: '앱을 새로 고쳐야 합니다.',
        open: '앱이 새 버전으로 바뀌었습니다. 새로 고친 뒤 다시 열어 주세요.',
        commit: '앱이 새 버전으로 바뀌어 커밋할 수 없습니다. 새로 고친 뒤 다시 해 주세요.',
        merge: '앱이 새 버전으로 바뀌어 병합할 수 없습니다. 새로 고친 뒤 다시 해 주세요.',
        reload: true,
      }
}

/** 이 빌드의 안내 */
export const OUTDATED = outdatedText(appShell)
