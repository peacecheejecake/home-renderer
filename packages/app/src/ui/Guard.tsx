import { Component, createContext, type ReactNode } from 'react'
import type { Desk } from '../state/desk.ts'
import { errorMessage } from '../state/errors.ts'

/** 안내에서 열린 집을 백업 파일로 내보낼 때 쓴다. */
export const Backup = createContext<Desk | null>(null)

/** 나중에 내려받는 코드를 받지 못했다. 브라우저가 실패를 기억하므로 새로 고쳐야 다시 받는다. */
export class PartLoadError extends Error {
  override name = 'PartLoadError'
}

interface Props {
  children: ReactNode
  /** 무엇을 그리다 멈췄는지. 안내에 그대로 쓴다. */
  what: string
  /** 안내를 보여줄 자리가 없는 창과 알림에 쓴다. 안내 대신 비워 두고 이것을 부른다. */
  onFail?: () => void
  /** 바뀌면 다시 그려 본다. 같은 것을 곧바로 되풀이하면 오류가 끝없이 이어져 바깥까지 무너진다. */
  resetKey?: unknown
  close?: { label: string; run(): void }
}

interface State { error: unknown; failed: boolean; key: unknown; backup: string | null }

/**
 * 안쪽을 그리다 난 오류를 여기서 멈춘다. 막지 않으면 React가 화면 전체를 없애 저장하지 못한 편집까지 잃는다.
 * 편집 내용은 HomeSession에 있으므로 다시 그리면 그대로 이어진다.
 */
export class Guard extends Component<Props, State> {
  static override contextType = Backup
  declare context: Desk | null
  override state: State = { error: null, failed: false, key: this.props.resetKey, backup: null }
  static getDerivedStateFromError(error: unknown) { return { error, failed: true } }
  static getDerivedStateFromProps({ resetKey }: Props, { key }: State) {
    return key === resetKey ? null : { key: resetKey, error: null, failed: false, backup: null }
  }

  private readonly retry = () => this.setState({ error: null, failed: false, backup: null })

  /** 알림도 잘못되었을 수 있으므로 결과를 이 안내에 바로 적는다. */
  private readonly backup = async () => {
    let backup = '백업 파일을 만들었습니다.'
    try {
      const missing = await this.context!.backup()
      if (missing > 0) backup += ` 저장소에서 찾지 못한 이미지 ${missing}장은 빠졌습니다.`
    } catch (error) {
      backup = errorMessage(error)
    }
    this.setState({ backup })
  }

  override componentDidCatch() { this.props.onFail?.() }

  override render() {
    const { children, what, onFail, close } = this.props
    const { error, failed, backup } = this.state
    if (!failed) return children
    if (onFail) return null
    const open = this.context?.get() != null
    const unloaded = (error as unknown) instanceof PartLoadError
    return (
      <div className="part-message" role="alert">
        <p>
          {unloaded ? `‘${what}’ 부분을 불러오지 못했습니다. 연결을 확인하고 새로 고쳐 주세요.` : `‘${what}’ 부분에 문제가 생겼습니다.`}
          {open && ' 편집한 내용은 남아 있습니다.'}
        </p>
        <div className="part-actions">
          {unloaded
            ? <button type="button" className="main" onClick={() => location.reload()}>새로 고침</button>
            : <button type="button" className="main" onClick={this.retry}>다시 시도</button>}
          {open && <button type="button" onClick={() => void this.backup()}>백업 파일로 내보내기</button>}
          {close && <button type="button" onClick={close.run}>{close.label}</button>}
        </div>
        {backup && <p role="status">{backup}</p>}
      </div>
    )
  }
}
