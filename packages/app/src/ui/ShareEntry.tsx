import { useEffect, useState } from 'react'
import { externalSteps, inAppBrowser, originalShareUrl } from '../state/share-entry.ts'
import { JOIN_ROUTE, serverRouteOf } from '../state/route.ts'
import { isServerError, OfflineError, ServerError } from '../state/server/api.ts'
import { serverMessage } from '../state/server/server-library.ts'
import { useStore } from '../state/store.ts'
import type { ServerSide } from './Server.tsx'
import { appShell } from '../target.ts'
import { notify } from './toasts.tsx'

/** 공유 주소를 연 뒤의 화면 상태 */
export type ShareEntry =
  | { phase: 'opening' }
  /** 쓰기 링크인데 로그인하지 않았다. 토큰은 서버의 공유 쿠키에 있고, 기본 브라우저로 다시 열 때만 여기의 것을 쓴다. */
  | { phase: 'signIn'; token: string }
  | { phase: 'failed'; message: string }

/** 링크를 열지 못한 까닭 */
export function shareProblem(error: unknown): string {
  if (error instanceof OfflineError) return '서버에 닿지 못했습니다. 연결을 확인한 뒤 링크를 다시 열어 주세요.'
  if (error instanceof ServerError) {
    if (error.status === 404) return '없는 링크입니다. 주소가 잘렸거나 소유자가 폐기했을 수 있습니다.'
    if (error.code === 'GONE') return '만료되었거나 폐기된 링크입니다. 소유자에게 새 링크를 받아 주세요.'
    if (error.code === 'REVOKED') return '이 계정은 소유자가 내보내 이 링크로 다시 들어갈 수 없습니다. 소유자에게 다시 허용해 달라고 해 주세요.'
    if (error.status === 429) return '링크를 너무 자주 열었습니다. 1분쯤 뒤에 다시 열어 주세요.'
  }
  return serverMessage(error)
}

/** 로그인한 뒤 돌아올 곳(#/join)으로 로그인 화면을 연다. 토큰은 돌아올 주소에 넣지 않는다(서버의 공유 쿠키에 있다). */
export function signInToJoin(server: ServerSide) {
  void server.account.signIn(`${location.pathname}${location.search}${JOIN_ROUTE}`)
}

/**
 * 메신저 안의 브라우저에서는 Google 로그인이 막힐 수 있다. 기본 브라우저로 여는 방법을 알리고, 그 브라우저에서 원래 링크로 이어지게 한다.
 * url은 기본 브라우저가 열 주소(공유 주소면 토큰이 든 원래 주소)다. 알아보지 못한 앱 안 브라우저를 위해 접어 둔 안내를 늘 둔다.
 */
export function InAppNotice({ url }: { url: string }) {
  // 웹뷰 앱(M5-13)은 시스템 브라우저로 로그인하므로 메신저 안 브라우저의 제약이 없다. 앱 웹뷰를 메신저 브라우저로 잘못 알아보기도 한다.
  if (appShell) return null
  const agent = navigator.userAgent
  const app = inAppBrowser(agent)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      notify('주소를 복사했습니다. 기본 브라우저의 주소 칸에 붙여 넣어 주세요.')
    } catch {
      notify('복사하지 못했습니다. 메신저의 원래 메시지에서 주소를 길게 눌러 복사해 주세요.', { error: true })
    }
  }
  const body = (
    <>
      <p>{app ? `${app.name} 안의 브라우저에서는 Google 로그인이 막힐 수 있습니다. ` : ''}기본 브라우저(Safari, Chrome 등)로 이 링크를 열어 로그인하면 이어서 들어갑니다. {externalSteps(agent)}</p>
      <div>
        {app?.openExternal && <a className="button main" href={app.openExternal(url)}>기본 브라우저로 열기</a>}
        <button type="button" onClick={() => void copy()}>주소 복사</button>
      </div>
    </>
  )
  if (app) return <div className="notice in-app" role="note">{body}</div>
  return (
    <details className="in-app">
      <summary>메신저 안에서 열어 로그인이 안 되나요?</summary>
      {body}
    </details>
  )
}

/** 공유 주소를 여는 중이거나, 로그인이 필요하거나, 열지 못한 화면 */
export function ShareEntryScreen({ entry, server, onLeave }: { entry: ShareEntry; server: ServerSide; onLeave(): void }) {
  if (entry.phase === 'opening') return <p className="part-message" role="status">공유 링크를 여는 중입니다…</p>
  if (entry.phase === 'failed') {
    return (
      <div className="part-message" role="alert">
        <p>{entry.message}</p>
        <button type="button" className="main" onClick={onLeave}>첫 화면으로</button>
      </div>
    )
  }
  return (
    <main className="part-message share-entry">
      <h1>함께 고치는 집에 초대받았습니다</h1>
      <p>Google로 로그인하면 이 집의 구성원이 되어 함께 고칠 수 있습니다. 로그인하기 전에는 집 내용을 보여주지 않습니다.</p>
      <div><button type="button" className="main" onClick={() => signInToJoin(server)}>Google로 로그인하고 들어가기</button></div>
      <InAppNotice url={originalShareUrl(location.origin, entry.token)} />
      <button type="button" className="quiet" onClick={onLeave}>들어가지 않고 첫 화면으로</button>
    </main>
  )
}

/**
 * 로그인 뒤 돌아오는 곳(#/join). 로그인 전에 연 쓰기 링크(서버의 공유 쿠키)로 들어온다(/api/share/join).
 * 들어오면 그 집의 편집 화면을 연다.
 */
export function JoinScreen({ server, onLeave }: { server: ServerSide; onLeave(): void }) {
  const account = useStore(server.account)
  const [problem, setProblem] = useState<string | null>(null)
  const signedIn = account.status === 'signedIn'
  useEffect(() => {
    if (!signedIn) return
    let alive = true
    server.api.joinShared().then((result) => {
      if (!alive) return
      const [first] = result.joined
      if (first) {
        notify(`‘${first.name}’ 집에 들어왔습니다.`)
        location.hash = serverRouteOf(first.spaceId)
        return
      }
      const refused = result.refused[0]
      setProblem(refused ? shareProblem(new ServerError(refused.error === 'REVOKED' ? 403 : 410, refused.error))
        : '들어갈 링크가 없습니다. 이미 들어왔거나 링크를 연 브라우저가 다를 수 있습니다. 공유 링크를 이 브라우저에서 다시 열어 주세요.')
    }, (error: unknown) => {
      if (alive) setProblem(isServerError(error) && error.status === 401 ? '로그인이 풀렸습니다. 다시 로그인해 주세요.' : shareProblem(error))
    })
    return () => { alive = false }
  }, [signedIn])
  if (account.status === 'checking' || (signedIn && !problem)) return <p className="part-message" role="status">공유 링크로 들어가는 중입니다…</p>
  return (
    <div className="part-message" role="alert">
      <p>{problem ?? (account.status === 'offline' ? '서버에 닿지 못했습니다. 연결을 확인한 뒤 다시 해 주세요.' : '로그인하지 않아 들어가지 못했습니다.')}</p>
      {account.status === 'signedOut' && <button type="button" className="main" onClick={() => signInToJoin(server)}>Google로 로그인</button>}
      {account.status === 'offline' && <button type="button" onClick={() => void server.account.refresh()}>다시 확인</button>}
      <button type="button" onClick={onLeave}>첫 화면으로</button>
    </div>
  )
}
