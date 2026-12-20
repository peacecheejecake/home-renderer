/**
 * 웹뷰 앱용 빌드(`vite build --mode app`)인지. 웹뷰에서 동작이 바뀌는 것은 platform이 맡는다.
 * 여기서는 앱에 넣지 않을 기능(이 컴퓨터의 에이전트 연결)만 가른다.
 */
export const appShell = import.meta.env.MODE === 'app'

/**
 * 웹뷰 앱이 부를 서버의 출처(예: https://home.example). 앱 빌드의 HOME_RENDERER_SERVER_ORIGIN을 확인한 값이고 CSP의
 * connect-src와 같다(vite.config.ts). 웹은 같은 출처라 null이다. 서버 주소·WebSocket 주소를 만들 때(M5-13) 이 값만 쓴다.
 */
export const appServerOrigin: string | null = (import.meta.env.VITE_HOME_RENDERER_SERVER_ORIGIN as string | undefined) || null

/** 웹뷰 앱 로그인(M5-13) 뒤 서버가 돌려보낼 앱 주소. 앱 빌드의 HOME_RENDERER_LOGIN_REDIRECT를 확인한 값이다. 웹은 null */
export const appLoginRedirect: string | null = (import.meta.env.VITE_HOME_RENDERER_LOGIN_REDIRECT as string | undefined) || null
