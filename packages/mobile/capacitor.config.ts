import type { CapacitorConfig } from '@capacitor/cli'

/**
 * 웹뷰 앱 껍데기(M5-14). app의 앱 빌드(`vite build --mode app`, packages/app/dist-app)를 싣는다.
 * 서버 주소와 로그인 뒤 돌아올 주소는 앱 빌드에 들어가므로 여기에는 없다(scripts/run.ts가 함께 빌드한다).
 *
 * 앱 출처는 Capacitor 기본값(iOS `capacitor://localhost`, Android `https://localhost`)이다. 이 기기의 집(IndexedDB)이
 * 이 출처에 묶이므로 iosScheme·hostname·androidScheme을 바꾸면 기존 집이 보이지 않는다(M5-1b 보고 5장). 바꾸지 않는다.
 * 서버의 HOME_RENDERER_WEBVIEW_ORIGINS에는 이 두 출처를 넣는다.
 */
const config: CapacitorConfig = {
  appId: 'dev.homerenderer.app',
  appName: '우리 집 3D',
  webDir: '../app/dist-app',
}

export default config
