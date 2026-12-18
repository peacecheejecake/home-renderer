import { useEffect, useState } from 'react'
import { agentSettings, changeAgentSettings } from '../state/agent-settings.ts'
import type { AgentLinkSwitch, AgentStatus } from '../state/agent.ts'
import { plainText } from '../state/names.ts'
import { useStore } from '../state/store.ts'

const problems = {
  'wrong-code': '코드가 맞지 않습니다. 터미널에 지금 나와 있는 코드를 다시 확인해 주세요.',
  'too-many-tries': '여러 번 틀려 잠시 막혔습니다. 1분쯤 지나면 pnpm mcp를 켠 터미널에 새 코드가 나오니 그 코드를 적어 주세요. 앞의 코드는 더 쓸 수 없고, 프로그램을 다시 켜지 않아도 됩니다.',
  revoked: '앞서 한 짝짓기를 더는 쓸 수 없습니다. 터미널에 나온 코드를 적어 다시 짝지어 주세요.',
} as const

export default function AgentSettings({ link, onClose }: { link: AgentLinkSwitch; onClose(): void }) {
  const { write, enabled } = useStore(agentSettings)
  const status = useStore(link.status)
  const { obstacle } = link
  if (obstacle) {
    return (
      <>
        <p>{obstacle === 'temporary'
          ? '지금은 집을 저장하지 않고 쓰는 중이라 에이전트를 연결할 수 없습니다. 브라우저의 저장소 막힘을 풀고 새로 고치면 쓸 수 있습니다.'
          : '이 주소에서는 에이전트를 연결할 수 없습니다. 이 앱을 실행한 컴퓨터에서 http://localhost:5304 로 열면 쓸 수 있습니다.'}</p>
        <div className="modal-actions"><button type="button" className="main" autoFocus onClick={onClose}>닫기</button></div>
      </>
    )
  }
  return (
    <>
      <p>Claude Code 같은 AI 에이전트에게 말로 시켜 집을 만들고 고칩니다. 바뀐 내용은 화면에 바로 보이고, 한 번에 되돌릴 수 있습니다.</p>
      <section className="agent-sends" aria-labelledby="agent-sends">
        <h3 id="agent-sends">무엇이 어디로 가나요?</h3>
        <p>에이전트가 집을 볼 때 <b>집 정보가 그 에이전트의 AI 서비스로 전송됩니다.</b> Claude Code라면 Anthropic, Codex라면 OpenAI입니다.</p>
        <ul>
          <li><b>보내는 것:</b> 이 브라우저에 있는 모든 집의 이름, 방·벽·문·창·설비·가구의 이름과 크기, 위치, 색. 가구 라이브러리의 이름, 치수, 옵션, 비고, 링크</li>
          <li><b>에이전트가 요청하면 보내는 것:</b> 앱이 그린 평면도, 입면도, 3D 이미지. 방과 가구의 이름과 치수가 들어 있습니다.</li>
          <li><b>보내지 않는 것:</b> 올린 공간 사진, 평면도 원본 그림, 가구 사진. 있다는 사실만 알립니다.</li>
        </ul>
      </section>
      <fieldset className="agent-mode">
        <legend>에이전트가 할 수 있는 일</legend>
        {([[true, '보고 고치기', '집을 만들고 고칠 수 있습니다. 집을 지우지는 못합니다.'], [false, '보기만', '고치려고 하면 거절합니다.']] as const).map(([value, title, text]) => (
          <label key={title}>
            <input type="radio" name="agent-mode" checked={write === value} onChange={() => changeAgentSettings({ write: value })} />
            <span><b>{title}</b>{text}</span>
          </label>
        ))}
      </fieldset>
      {enabled && <div className="agent-state" data-state={status.type}><Status status={status} link={link} /></div>}
      <div className="modal-actions">
        {enabled
          ? <button type="button" className="danger" onClick={() => changeAgentSettings({ enabled: false })}>연결 끄기</button>
          : <button type="button" className="main" onClick={() => changeAgentSettings({ enabled: true })}>연결 켜기</button>}
        <button type="button" onClick={onClose}>닫기</button>
      </div>
    </>
  )
}

function Status({ status, link }: { status: AgentStatus; link: AgentLinkSwitch }) {
  switch (status.type) {
    case 'off': case 'starting': case 'connecting':
      return <p role="status">연결하는 중입니다…</p>
    case 'unloaded':
      return (
        <>
          <p role="alert"><b>연결에 필요한 부분을 불러오지 못했습니다.</b> 새로 고쳐 주세요.</p>
          <button type="button" onClick={() => location.reload()}>새로 고침</button>
        </>
      )
    case 'unreachable':
      return (
        <div role="status">
          <p><b>연결 프로그램이 켜져 있지 않습니다.</b></p>
          <p>이 앱이 있는 폴더에서 터미널을 열고 아래 명령을 실행해 주세요. 켜지면 저절로 연결됩니다.</p>
          <p><code className="address">pnpm mcp</code></p>
        </div>
      )
    case 'elsewhere':
      return (
        <>
          <p role="status"><b>다른 탭이 연결을 맡고 있습니다.</b> 에이전트는 그 탭을 통해 집을 고칩니다. 이 탭에 열어 둔 집은 이 탭으로 연결을 옮겨야 고칠 수 있습니다.</p>
          <button type="button" onClick={link.takeOver}>이 탭에서 연결</button>
        </>
      )
    case 'replaced':
      return (
        <>
          <p role="status"><b>다른 브라우저나 창이 연결을 이어받았습니다.</b> 에이전트는 지금 그쪽의 집을 봅니다.</p>
          <button type="button" onClick={link.takeOver}>여기서 다시 연결</button>
        </>
      )
    case 'pairing':
      return <Pairing status={status} link={link} />
    case 'connected':
      return status.agents.length === 0
        ? <p role="status"><b>연결되었습니다.</b> 아직 붙은 에이전트가 없습니다. 에이전트에 이 연결을 등록하는 방법은 pnpm mcp를 켠 터미널에 나옵니다.</p>
        : (
          <div role="status">
            <p><b>연결되었습니다.</b> 지금 붙어 있는 에이전트:</p>
            <ul>{status.agents.map((name, i) => <li key={i}><bdi>{plainText(name) || '이름 없는 에이전트'}</bdi></li>)}</ul>
          </div>
        )
  }
}

function Pairing({ status, link }: { status: Extract<AgentStatus, { type: 'pairing' }>; link: AgentLinkSwitch }) {
  const [code, setCode] = useState('')
  const [checking, setChecking] = useState(false)
  // 같은 이유로 또 틀려도 상태는 새 객체로 온다.
  useEffect(() => setChecking(false), [status])
  return (
    <form onSubmit={(event) => {
      event.preventDefault()
      if (!code.trim()) return
      setChecking(true)
      link.pair(code.trim())
    }}>
      <p><b>처음 한 번만 짝을 짓습니다.</b> <code>pnpm mcp</code>를 켠 터미널에 나온 코드를 적어 주세요.</p>
      <div className="agent-code">
        <input type="text" aria-label="짝짓기 코드" aria-describedby="agent-code-problem" aria-invalid={status.problem !== null} value={code} autoComplete="off"
          autoCapitalize="off" spellCheck={false} maxLength={100} autoFocus onChange={(e) => setCode(e.target.value)} />
        <button type="submit" className="main" disabled={!code.trim() || checking}>{checking ? '확인하는 중' : '짝짓기'}</button>
      </div>
      <p id="agent-code-problem" className="field-problem" role="alert">{!checking && status.problem && problems[status.problem]}</p>
    </form>
  )
}
