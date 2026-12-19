# M5-1b 웹뷰 시제품 결과

작성 2026-12-19. main 435fcd2 기준. 제품 패키지(`packages/*`)는 바꾸지 않았다. 시제품은 `prototypes/webview/`(pnpm 워크스페이스 밖)에 두고 app 빌드 결과(`packages/app/dist`)와 renderer-3d 데모 빌드를 가져다 쓴다. 유료 계정, 실제 기기, 서명 키, 실제 Google 로그인은 쓰지 않았다. 외부로 보낸 것은 없다(npm·Gradle·Google Maven에서 빌드 도구와 라이브러리를 받기만 했다).

**모든 수치는 Mac(Apple Silicon) 위의 iOS 시뮬레이터와 Android 에뮬레이터에서 잰 것이다.** 둘 다 Mac의 CPU와 GPU를 쓰므로 실제 iPhone·Android 기기의 fps와 메모리 한도와 다르다. 실제 기기 수치(6장의 30fps, 5초 안에 조작 가능, iOS 메모리)는 M5-15에서 잰다.

## 1. 결론

| 완료 기준 | iOS 시뮬레이터 | Android 에뮬레이터 |
|---|---|---|
| 1. 이 기기의 집 만들기, 3D 걷기, 사진 고르기 | 됨(iOS 27.0). iOS 26.2 런타임에서는 WebContent가 가끔 죽었다(3.1) | 됨 |
| 2. 껐다 켜도 이 기기의 집이 남음 | 됨. 앱을 다시 설치(덮어쓰기)해도 남았다 | 됨(강제 종료 뒤) |
| 3. 가짜 로그인 왕복 | 됨: SFSafariViewController → 딥링크 → 앱 세션 토큰 → 서버 세션 확인 | 됨: Custom Tab → 딥링크(단추 없이 바로) → 앱 세션 |
| 4. 3D 하나·둘의 메모리와 fps | 4장 | 4장 |
| 5. platform 밖에서 바뀌어야 하는 것 | 6장 | |

- Capacitor는 앱 빌드 결과를 거의 그대로 싣는다. 앱 코드를 고치지 않고 CSP 한 줄만 바꿔 두 플랫폼에서 시작 화면, 이 기기의 집, 평면도, 3D 걷기, 파일 선택(`<input type=file>`)이 돌았다.
- 3D 둘은 3D 하나보다 iOS WebContent 메모리가 약 30MB 많았다(설치 직후 첫 측정을 빼면 111·117MB → 145·145MB). 시뮬레이터 fps는 둘 다 60이라 차이를 보여 주지 못한다. 휴대폰 A/B 전환 결정(결정 4)을 뒤집을 근거는 없고, 실제 기기 측정이 필요하다.
- `navigator.storage.persist()`는 두 플랫폼 모두 false였다. 지워지는 조건은 5장에 적었다.
- **"백업 파일로 내보내기"가 두 웹뷰 모두에서 파일을 남기지 않는다.** 앱은 "백업 파일을 만들었습니다"라고 알리지만 iOS는 아무 창도 뜨지 않고, Android는 내려받기 폴더에 파일이 없다(blob 주소 + `<a download>`를 웹뷰가 처리하지 않음). 그래서 "IndexedDB를 그대로 쓰고 백업을 안내한다"는 권장은 **백업 저장을 앱 구현(공유 창 또는 Capacitor Filesystem)으로 바꾼다는 조건에서만** 성립한다(5장, 6장).
- 앱 안에서 서버를 쓰려면 app의 서버 연결 코드(주소, 쿠키, WebSocket, 공유 주소, 로그인 이동, 안내 문구, 내려받기)와 서버 설정(출처 검사)이 바뀌어야 한다(6장). 계획 2.9의 `platform` 인터페이스만으로는 부족하다.

## 2. 만든 것과 다시 돌리는 방법

### 2.1 파일

| 경로(`prototypes/webview/` 아래) | 내용 |
|---|---|
| `package.json`, `pnpm-lock.yaml` | Capacitor 패키지(버전 고정). `pnpm install --ignore-workspace`로 따로 설치 |
| `capacitor.config.json` | 앱 id `dev.homerenderer.webviewproto`, `webDir: www`, cleartext 허용(시제품의 http 다리용), 웹뷰 디버깅 켬 |
| `scripts/build-web.ts` | app 빌드 → `www/`, CSP에서 에이전트 연결(`ws://127.0.0.1:5310/app`)을 빼고 다리 출처를 넣음, 시제품 판 끼우기, renderer-3d 데모를 `www/measure/`로 빌드 |
| `web/proto.js` | 앱에 끼우는 시제품 판: 가짜 로그인 시작, 딥링크 받기, 코드 교환, 앱 세션 확인·로그아웃, 저장 공간 상태, `persist()` 요청, 측정 화면 열기 |
| `web/measure.js` | 측정 화면: 예시 집에 가구 50개(배치 53, 방 9), 걷기 시점으로 매 프레임 시점을 바꿔 20초 동안 프레임 간격을 잰다 |
| `bridge/main.ts` | 앱 로그인 다리. 서버(`packages/server`, 가짜 로그인)를 자식 프로세스로 띄우고 그 앞에서 `/auth`, `/api`를 넘기며, `/app-login/*`로 앱 로그인 흐름을 흉내 낸다(2.3) |
| `ios/`, `android/` | `cap add`로 만든 네이티브 프로젝트. 고친 것: Info.plist(URL 스킴, `NSAllowsLocalNetworking`, 사진·카메라 사용 문구), AndroidManifest(딥링크 intent-filter) |
| `ios-uitest/` | 손 대신 누르는 XCUITest 프로젝트(대상 앱은 번들 id로 연다) |
| `scripts/ios.sh`, `scripts/android.sh` | 빌드해서 설치. Android는 `adb reverse tcp:5337`도 한다 |
| `scripts/ios-uitest.sh` | XCUITest 하나 실행(`test1PickPhoto`, `test2ExampleWalk`, `test3Login`, `test4Relaunch`, `test5Measure`, `test6Backup`) |
| `scripts/android-drive.ts` | Android 시나리오: 웹 화면은 Playwright `_android`(packages/app의 1.64.0), 네이티브 화면은 uiautomator + `adb input` |
| `scripts/sample-ios-memory.sh` | 시뮬레이터 프로세스의 `footprint`를 2초마다 읽어 최댓값 |
| `scripts/login-check.ts` | 다리의 앱 로그인 흐름을 브라우저 없이 확인: 정상 흐름, 틀린 검증값, 코드 다시 쓰기, 공격자가 시작한 흐름(6개 모두 통과) |
| `.gitignore` | `node_modules`, `www`, `.data`, `ios/DerivedData`, `ios-uitest/DerivedData`, Pods, Gradle·빌드 결과, `results/shots` |

### 2.2 실행

```
cd prototypes/webview
pnpm install --ignore-workspace
node scripts/build-web.ts                 # app 빌드 포함
node bridge/main.ts                       # 다리 5337 + 서버 5336(가짜 로그인, DB는 .data/)
scripts/ios.sh <시뮬레이터 UDID>           # 빌드·설치(서명 없음)
scripts/ios-uitest.sh <UDID> test3Login   # 시나리오 하나
scripts/android.sh emulator-5554          # 빌드·설치·adb reverse
node scripts/android-drive.ts emulator-5554 all
```

Android 빌드는 `JAVA_HOME`(JDK 21)과 `ANDROID_HOME`이 필요하다. 화면은 `results/shots/`에 남는다(커밋하지 않음).

판정: 사진 고르기는 "평면도 다듬기" 화면이 뜨는지, 다시 열기는 저장 공간 보고의 집 수가 1 이상이고 앱 세션이 살아 있는지, 로그인은 `"signedIn":true`가 보이는지를 시험이 단언한다(iOS XCUITest, Android android-drive.ts). 3D 걷기와 백업은 화면으로 판정했다. 측정값은 다리 로그(`.data/reports.jsonl`)에 남는다.

### 2.3 가짜 로그인 흐름(시제품)

1. 앱(`proto.js`)이 검증값(32바이트)과 state를 만들고, 그 해시(challenge)만 담아 시스템 브라우저(`@capacitor/browser`: iOS SFSafariViewController, Android Custom Tab)로 `다리/app-login/start`를 연다.
2. 다리는 그 시도에 묶인 쿠키(`hr_app_attempt`, 경로 `/app-login/`)를 이 브라우저에 심고 서버의 `/auth/login?returnTo=/app-login/finish?attempt=…`로 보낸다. 서버의 가짜 로그인 화면에서 "로그인"을 누른다.
3. 서버가 쿠키 세션을 만들고 `/app-login/finish`로 돌려보낸다. 다리는 시도 쿠키가 start를 연 브라우저의 것인지 확인한 뒤 그 세션을 한 번 쓰는 코드(60초)로 바꿔 `homerenderer-proto://auth/callback?code=…&state=…`로 넘긴다. 토큰은 주소에 싣지 않는다.
4. 앱이 state를 맞춰 보고 코드와 검증값을 `POST /app-login/token`으로 보내 앱 세션 토큰을 받는다(코드는 한 번만, 검증값의 해시가 challenge와 같아야 함). 토큰은 `@capacitor/preferences`에 둔다.
5. 앱이 `Authorization: Bearer`로 `/app-login/session`을 부르면 다리가 쿠키로 바꿔 서버 `/api/session`에 묻는다. 결과 `{"signedIn":true,"name":"개발자"}`.

**공격자가 시작한 흐름(리뷰에서 찾음).** PKCE는 정상 앱의 코드를 남이 가로채는 경우만 막는다. 처음 만든 다리는 공격자가 자기 검증값으로 `/app-login/start`를 부르고(브라우저 없이도 된다) 응답의 `attempt` 주소를 피해자 기기의 시스템 브라우저에서 열게 하면, 피해자 브라우저에 서버 세션 쿠키가 남아 있을 때 확인 없이 코드가 나왔고 공격자가 그 코드와 자기 검증값으로 피해자의 세션을 얻었다(Android Custom Tab은 Chrome 쿠키를 함께 쓴다). 지금 다리는 start에서 심은 시도 쿠키를 finish에서 확인해 이 경우를 막는다(`scripts/login-check.ts`의 마지막 확인). 그래도 남는 위험과 M5-13에 넘길 요구:
- 사용자 정의 스킴(`homerenderer-proto`)은 같은 스킴을 등록한 다른 앱이 딥링크(코드)를 받을 수 있다. 정상 흐름에서는 PKCE 때문에 그 코드를 쓰지 못하지만, 공격자 앱이 스스로 흐름을 시작하면 피해자의 브라우저 세션으로 로그인이 끝날 수 있다 → Universal Link·App Link를 필수로 하고, 브라우저에 세션이 있어도 "이 앱에 로그인할까요" 확인 단계를 둔다.
- 시제품의 앱 토큰은 브라우저 쿠키 세션 값 그 자체라 토큰이 새면 웹 세션도 넘어간다 → 앱 세션 토큰을 브라우저 세션과 다른 값으로 만들고 따로 회수할 수 있게 한다.
- 검증값을 `sessionStorage`에 둔다. 시스템 브라우저에 있는 동안 OS가 앱을 끝내면 콜백이 `getLaunchUrl`로 와도 검증값이 없어 실패한다 → 제품은 대기 중인 시도를 지속 저장소에 둔다.

이것은 M5-13이 서버 안에 만들 흐름의 모양만 보인 것이다. 시제품은 서버의 쿠키 세션 값을 그대로 앱 토큰으로 쓰고, 브라우저 쪽 쿠키 세션도 남는다. Preferences는 Keychain·Keystore가 아니다(UserDefaults·SharedPreferences). 딥링크는 사용자 정의 스킴이다(제품은 Universal Link·App Link 권장, 계획 2.9).

### 2.4 쓴 버전

| 항목 | 버전 |
|---|---|
| `@capacitor/core`, `cli`, `ios`, `android` | 9.2.0 |
| `@capacitor/app`, `browser`, `preferences` | 9.0.2 |
| Xcode | 27.3(27C47). iOS는 Swift Package Manager로 빌드(CocoaPods 불필요) |
| iOS 시뮬레이터 런타임 | 26.2(23C54), 27.0(24A434). 기기 iPhone 17 |
| Android | 에뮬레이터 37.2.12.0, 이미지 android-36 google_apis arm64, `-gpu host`, WebView 133.0.6943.137 |
| Gradle·SDK | Gradle 9.8.2(wrapper), compileSdk·targetSdk 37, JDK 21. **Gradle이 SDK에 platform android-37.0을 스스로 내려받았다**(`~/Library/Android/sdk/platforms/android-37.0`) |
| Playwright | 1.64.0(packages/app의 것, `_android`) |

시제품용으로 만든 기기: iOS 시뮬레이터 "home-renderer iPhone 17"(iOS 26.2)과 "home-renderer iPhone 17 (iOS 27)", Android AVD "home-renderer-36". 끝난 뒤 모두 껐다. 원래 켜져 있던 시뮬레이터(iPhone 17 Pro)와 AVD(coffee36)는 건드리지 않았다.

## 3. 기준 1·3: 화면 흐름

| 흐름 | iOS(27.0) | Android |
|---|---|---|
| 시작 화면, 예시 집 만들기, "저장됨" | 됨 | 됨 |
| 3D → 걷기, 조이스틱 밀기 | 됨 | 됨 |
| 평면도로 시작 → 사진 고르기 | WKWebView 메뉴(사진 보관함) → PHPicker → 4032×3024 사진이 "평면도 다듬기"에 들어옴 | Capacitor가 파일 선택기(DocumentsUI)를 띄움 → 1200×900 사진이 들어옴. 사진 선택기(photopicker)가 아니다 |
| 가짜 로그인 왕복 | 됨. 앱 세션이 앱을 다시 켜도 유지 | 됨. Custom Tab이 바로 앱으로 넘어감 |
| 백업 파일로 내보내기 | **안 됨.** "백업 파일을 만들었습니다"가 뜨지만 저장·공유 창이 없고 파일도 없다 | **안 됨.** 같은 알림, `/sdcard/Download`에 파일 없음 |

### 3.1 iOS 26.2 시뮬레이터에서 WebContent가 죽음

iOS 26.2 런타임에서 3D를 띄운 뒤 화면이 하얗게 되는 일이 세 번 있었다(측정 2번 모두, 예시 집 3D 1번). 충돌 기록은 `com.apple.WebKit.WebContent`의 SIGBUS(KERN_PROTECTION_FAILURE)이고 위치는 `JSC::globalFuncParseInt`, DFG 컴파일 스레드 등으로 매번 달랐다. 메모리는 63MB 안팎이라 메모리 한도 때문은 아니다. 같은 앱이 iOS 27.0 런타임에서는 측정 6번과 시나리오 전부에서 한 번도 죽지 않았다. 새 Xcode·macOS 위의 옛 시뮬레이터 런타임 문제로 추정하고 이 이상 파지 않았다. 실제 기기(M5-15)에서 같은 일이 생기는지 본다. Capacitor는 WebContent가 죽으면 다시 불러오지 않았고 흰 화면으로 남았다(M5-14에서 `webViewWebContentProcessDidTerminate` 처리 필요, M5-15 기준 1 "그래픽 문맥을 잃어도 작업을 잃지 않는다"와 이어진다).

## 4. 기준 4: 3D 하나·둘의 메모리와 fps (시뮬레이터 수치)

측정 화면: renderer-3d 데모에 예시 집 + 가구 50개(방 9개, 배치 53개), 걷기 모드, 거실에서 매 프레임 3°씩 돌며 20초. 둘은 데모의 `?pair`(두 SceneView가 시점 하나를 함께 씀)이며 폭을 반씩 나눈다. 휴대폰 세로 화면(iOS 402×874pt, DPR 3).

**fps**

| | iOS 27.0 시뮬레이터 | Android 에뮬레이터 |
|---|---|---|
| 3D 하나 | 59.6, 60, 60(p95 17ms) | 56.8, 60, 60, 60(p95 19~23ms) |
| 3D 둘 | 60.1, 60, 60(p95 17ms) | 59.3, 50.1, 55.7, 60, 60(p95 19~36ms) |

화면 주사율 상한(60)에 붙어 있다. Mac GPU를 쓰므로 실제 휴대폰 GPU의 부담을 보여 주지 못한다. Android 3D 둘의 50.1·55.7(p95 36·26ms)은 연달아 돌린 둘째·셋째 회차로, 같은 Mac에서 iOS 시뮬레이터와 빌드가 함께 돌던 때다. 측정 시작은 16회, 끝은 15회다. 끝나지 않은 1회는 iOS 26.2 런타임의 첫 측정(3D 하나)으로 WebContent가 죽었다(3.1). 같은 런타임의 3D 둘 측정은 시작 보고 전에 죽어 기록이 없다. 원자료는 부록.

**메모리**

| | iOS: WebContent footprint | iOS: GPU 프로세스 | iOS: 앱 프로세스 | Android: 앱(PSS) | Android: WebView 렌더러(PSS) |
|---|---|---|---|---|---|
| 시작 화면(아무것도 하지 않음) | 41MB | 14MB | 24MB | 93MB | 69MB |
| 앱의 예시 집 3D 걷기(가구 3개) | 95MB | 21MB | 31MB | 120, 100MB | 127, 101MB |
| 측정 3D 하나 | 163(설치 직후 첫 회), 111, 117MB | 29, 24, 25MB | 35, 34, 35MB | 98, 98MB | 118, 138MB |
| 측정 3D 둘 | 154(첫 회), 145, 145MB | 34, 31, 32MB | 35, 31, 34MB | 100, 100MB | 123, 123MB |

- iOS footprint는 iOS가 메모리 한도(jetsam)에 쓰는 값과 같은 종류다. 다만 시뮬레이터의 GPU 메모리는 Mac 쪽이고 한도도 걸리지 않으므로 실제 iPhone의 여유를 말해 주지 않는다.
- Android 앱 PSS에는 WebView GPU 스레드가 들어간다. `dumpsys meminfo`를 2초마다 읽은 최댓값이라 흔들림이 크다(하나 118~138MB).
- 3D 둘의 추가 비용은 iOS에서 WebContent +30MB, GPU +7MB 정도였다. 장면(기하·재질)을 두 Canvas가 따로 만들기 때문으로 보인다. 둘을 실제 기기에서 쓸지는 M5-15의 수치로 정한다. 그때까지는 결정 4(휴대폰 3D는 A/B 전환)를 유지한다.

## 5. 기준 2: 이 기기의 집 유지와 지워지는 조건

확인한 것:

- iOS: 앱을 끝내고(`terminate`) 다시 열어도, 앱을 다시 설치(덮어쓰기)해도 집 목록과 앱 세션 토큰이 남았다. 출처는 `capacitor://localhost`, 할당량 약 10.3GB, `persisted()`와 `persist()`는 false.
- Android: 강제 종료 뒤 다시 열어도 남았다. 출처 `https://localhost`, 할당량 약 6.2GB, `persist()` false.

아는 대로 적는 지워지는 조건([추정]은 공식 문서로 다시 확인할 것):

- 두 플랫폼 공통: 앱 삭제, 기기 초기화. 앱 출처(스킴·호스트)를 바꾸면 다른 저장소가 된다. Capacitor 설정의 `iosScheme`·`hostname`·`androidScheme`을 나중에 바꾸면 기존 집이 보이지 않는다. 출처는 M5-14에서 정하고 바꾸지 않는다.
- iOS: 데이터는 앱 컨테이너의 `Library/WebKit/…/WebsiteData`에 있다. 앱 정리(Offload)는 데이터를 남긴다[추정]. Safari의 "7일 동안 쓰지 않은 사이트 저장소 삭제"(ITP)는 WKWebView 앱에도 기본으로 켜져 있을 수 있다[추정]. 다만 앱을 여는 것 자체가 그 출처를 쓰는 것이라 앱을 7일 넘게 열지 않은 경우가 문제다[추정, M5-15에서 기기 날짜를 옮겨 확인]. 저장 공간이 부족하면 WebKit이 persist되지 않은 출처를 지울 수 있다[추정].
- Android: 설정의 "저장용량 지우기"·"캐시 지우기"(캐시는 IndexedDB가 아니다[추정]). 저장 공간이 부족하면 Chromium이 best-effort 저장소를 지울 수 있다[추정].
- 대응 권장: IndexedDB는 그대로 쓰고, 첫 실행과 큰 변경 뒤 백업을 안내한다. **단 지금의 "백업 파일로 내보내기"는 웹뷰에서 파일을 남기지 않으므로(3장) 이 권장은 백업 저장을 앱 구현(공유 창 또는 Capacitor Filesystem)으로 바꾸는 것이 먼저다.** 백업 불러오기(`<input type=file>`)는 파일 선택이 되므로 될 것으로 보이나 시험하지 않았다. 실제 기기에서 지워짐이 보이면 파일 저장 구현으로 `documents`·`assets`를 바꾼다(계획 2.9).

## 6. 기준 5: platform 밖에서 바뀌어야 하는 것

시제품에서 실제로 막히거나 우회한 것과, 코드를 읽어 앱에서 문제가 될 자리다. "M5-12"는 계획대로 platform 인터페이스로 해결되는 것이 아니라 그 밖의 파일을 고쳐야 한다는 뜻이다.

| 자리 | 무엇이 바뀌어야 하나 | 근거 |
|---|---|---|
| app `vite.config.ts` CSP | 앱 빌드에서 에이전트 연결 항목을 빼고 서버 출처(https, wss)를 `connect-src`에 넣는다 | 시제품은 빌드 결과의 HTML을 고쳐 우회(build-web.ts). 계획 2.9에 있음 |
| app `state/server/api.ts`, `main.tsx`(`new ServerApi()`) | `baseUrl`이 ''(같은 출처)다. 앱에서는 서버 주소를 설정으로 받아야 한다. `credentials: 'same-origin'`이라 쿠키가 가지 않는다 → 앱 세션 토큰을 `Authorization`으로 붙이는 fetch를 넣는다 | 앱에서 `/api/session`이 `capacitor://localhost/api/session`으로 가서 서버에 닿지 않았다(로그아웃 상태로 보임) |
| app `state/server/server-library.ts`, 이미지 주소 | 서버 이미지 주소는 서명이 있어도 요청마다 권한을 다시 본다(server `images/signing.ts`). `<img src>`는 `Authorization`을 붙일 수 없고 다른 출처 쿠키는 웹뷰에서 막힐 수 있다 → fetch로 받아 blob으로 보이거나, 주소에 권한을 싣는 방식을 M5-13에서 정한다 | 코드 읽기[추정] |
| app `state/server/open-server.ts` | WebSocket 주소를 `location.host`·`location.protocol`로 만든다 → 서버 주소 설정에서 만들고, 인증은 쿠키 대신 토큰(첫 메시지나 짧은 표)으로 | 코드 읽기. memo 실시간 연결도 같은지 M5-12에서 확인 |
| app `state/server/account.ts`, `ui/ShareEntry.tsx` | `location.assign(api.loginUrl(…))`로 페이지를 옮겨 로그인한다 → `platform.auth.openLogin`으로(계획 2.9). 로그인 뒤 돌아올 경로(returnTo)도 딥링크로 받아 앱 안에서 이동해야 한다 | 시제품은 별도 판(proto.js)으로 우회 |
| app `ui/Share.tsx`, `ShareEntry.tsx` | 공유 주소를 `location.origin`으로 만든다 → 앱에서는 `capacitor://localhost/…`가 된다. 서버 공개 주소(또는 Universal Link 도메인)로 만들어야 한다 | 코드 읽기. 중요 |
| app `ui/Server.tsx`, `ShareEntry.tsx`의 `InAppNotice` | 앱 웹뷰를 "메신저 안 브라우저"로 보고 "앱 안의 브라우저에서는 Google 로그인이 막힐 수 있습니다"를 띄운다(Android 화면에서 보임) → 앱 빌드에서는 숨긴다 | 시제품 화면 |
| app `ui/Start.tsx` 등 문구 | "이 기기의 브라우저에만 저장" 같은 브라우저 전제 문구 → 앱에서는 "이 앱에" | 시제품 화면 |
| app 에이전트 연결 화면 | 앱 빌드에는 `ws://127.0.0.1:5310` 연결이 없으므로 메뉴에서 빼야 한다 | 계획 2.9 |
| app `App.tsx` 등 `location.replace(viewRouteOf(…))` | 해시 경로 이동이라 웹뷰에서도 동작한다. 바꿀 필요 없음(확인만) | 코드 읽기 |
| server `config.ts` | `HOME_RENDERER_ALLOWED_ORIGINS`가 `http`·`https`만 받는다. iOS 앱 출처 `capacitor://localhost`를 넣을 수 없다 → 앱 출처 목록을 따로 두거나 iOS도 `https` 스킴(`iosScheme`)을 쓴다. Android 출처는 `https://localhost` | 시제품은 다리가 CORS를 따로 처리해 우회 |
| server 로그인 경로 | `/auth/callback`은 쿠키를 심고 `appOrigin`(http·https)으로 돌려보낸다 → 앱 로그인용 경로(한 번 쓰는 코드, 앱 딥링크, 토큰 교환)를 더한다. 쿠키 세션과 같은 권한 함수를 거치는 토큰 인증 | M5-13 |
| server CORS | 서버는 같은 출처만 전제한다. 앱 출처에서 오는 요청에 CORS 응답(`Authorization` 머리글 허용, 예비 요청)이 필요하다 | 시제품 다리가 대신함 |
| Capacitor 플러그인 부르기 | 네이티브 다리 전역에는 `registerPlugin`이 없다. `@capacitor/core`를 platform의 앱 구현 번들에 넣는다 | 시제품에서 막힘(STARTUP JS ERROR), `nativePromise`로 우회 |
| 네이티브 프로젝트 설정 | iOS Info.plist: URL 스킴 또는 Associated Domains, 사진·카메라 사용 문구(없으면 카메라를 고를 때 앱이 죽는다[추정]). Android: 딥링크 intent-filter 또는 App Link. 개발용 http 허용(`NSAllowsLocalNetworking`, cleartext)은 배포 빌드에서 뺀다 | 시제품에서 고침 |
| WebContent가 죽었을 때 | Capacitor iOS는 흰 화면으로 남는다. 다시 불러오고 대기 중인 변경을 지키는 처리 | 3.1 |
| app `browser.ts`(`downloadBackup`, `downloadLibrary`, `downloadUnsent`), platform `web/saver.ts`의 `download` | blob 주소 + `<a download>`로 내려받는다. 두 웹뷰 모두 파일이 남지 않는데 앱은 "만들었습니다"라고 알린다 → 앱 구현의 saver(공유 창, Filesystem)로 저장하고, app의 내려받기 세 곳도 platform의 saver를 거치게 바꾼다(지금은 platform 밖에서 직접 내려받음). 평면도·입면도 PNG·PDF 저장도 같은 길인지 M5-12에서 본다 | 시제품 화면(test6Backup, android-drive backup) |
| server 로그인 경로(공격자가 시작한 흐름) | 앱 로그인 시도를 시작한 브라우저에 묶고(시도 쿠키), 브라우저 세션이 있어도 확인 단계를 두고, Universal Link·App Link를 쓰고, 앱 토큰을 브라우저 세션과 다른 값으로 만든다 | 2.3. 리뷰어가 처음 다리에서 재현함 |

`platform` 안에서 해결될 것으로 보이며 실제로 문제가 없었던 것: 파일 선택(`<input type=file>`, 두 플랫폼 모두 됨), IndexedDB 저장(`documents`·`assets`), 3D(WebGL). 공유(`navigator.share`), 카메라로 찍기, HEIC 사진, 백그라운드에서 돌아온 뒤 다시 연결은 이번에 시험하지 않았다(M5-14 기준 2).

## 7. 남은 것과 확인할 것

- 실제 기기 수치와 장기 저장 유지(M5-15).
- iOS의 `@capacitor/browser`는 SFSafariViewController다. 계획의 ASWebAuthenticationSession을 쓰려면 다른 플러그인이나 직접 만든 플러그인이 필요하다. Google OAuth는 SFSafariViewController도 허용하는 것으로 알지만[추정] M5-13에서 공식 문서로 확인한다.
- Android 사진 고르기는 Capacitor 기본 동작으로 DocumentsUI를 띄웠다. 사진 선택기(photopicker)로 바꿀지는 M5-14에서 정한다.
- `homerenderer-proto://proto/<act>`(로그인 시작, 로그아웃, 측정 화면 이동 등)는 어떤 앱이나 웹 페이지든 부를 수 있는 시험 명령이다. 시제품 판(`proto.js`)과 함께 M5-14에 옮기지 않는다.
- 대기 중인 로그인 시도(검증값, state)는 제품에서 지속 저장소에 둔다(2.3).
- 시뮬레이터 앱의 사용자 에이전트가 iOS 27에서도 "iPhone OS 18_7"로 고정되어 보인다. UA로 iOS 버전을 판단하는 코드가 있으면 틀린다.

## 부록: 측정 원자료

fps는 다리 로그(`prototypes/webview/.data/reports.jsonl`, 커밋 안 함)의 `measure.done`이다. 시각은 UTC.

| 시각 | 플랫폼 | 화면 | fps | p95 | 34ms 넘는 비율 |
|---|---|---|---|---|---|
| 14:35:56 | iOS 26.2 | 하나 | 끝나지 않음(WebContent 충돌) | | |
| 14:42:10 | iOS 27.0 | 하나 | 59.6 | 17 | 0.2% |
| 14:43:47 | iOS 27.0 | 둘 | 60.1 | 17 | 0% |
| 14:47:27, 14:49:12 | iOS 27.0 | 하나 | 60, 60 | 17 | 0% |
| 14:48:19, 14:50:03 | iOS 27.0 | 둘 | 60, 60 | 17 | 0% |
| 14:53:10, 14:54:07, 14:55:37, 14:56:33 | Android | 하나 | 56.8, 60, 60, 60 | 23, 19, 19, 20 | 2.5, 0, 0, 0% |
| 14:53:40, 14:54:35, 14:55:05, 14:56:05, 14:57:01 | Android | 둘 | 59.3, 50.1, 55.7, 60, 60 | 19, 36, 26, 19, 19 | 0.4, 6.7, 2.4, 0, 0% |

iOS 메모리(`scripts/sample-ios-memory.sh`, 프로세스별 footprint 최댓값). 같은 파일에 앞 회차의 프로세스가 끝나기 전 값이 함께 잡힌 경우는 뺐다.

| 측정 | WebContent | GPU | 앱 |
|---|---|---|---|
| iOS 26.2 하나(충돌) | 63MB | 21MB | 38MB |
| iOS 26.2 둘(충돌) | 52MB | 18MB | 36MB |
| iOS 27.0 하나 첫 회 | 163MB | 29MB | 35MB |
| iOS 27.0 둘 첫 회 | 154MB | 34MB | 35MB |
| iOS 27.0 하나 | 111, 117MB | 24, 25MB | 34, 35MB |
| iOS 27.0 둘 | 145, 145MB | 31, 32MB | 31, 34MB |
| iOS 27.0 앱 예시 집 걷기 | 95MB | 21MB | 31MB |
| iOS 27.0 시작 화면 | 41MB | 14MB | 24MB |

Android 메모리(`scripts/android-drive.ts`, `dumpsys meminfo`의 TOTAL PSS 최댓값). 처음 다섯 번의 측정(14:53:10~14:55:05)은 출력이 잘려 메모리가 남지 않았고, 아래는 그 뒤 네 번(14:55:37~14:57:01)이다.

| 측정 | 측정 전 앱 / 렌더러 | 최대 앱 / 렌더러 |
|---|---|---|
| 하나 | 93 / 69MB | 98 / 118MB, 98 / 138MB |
| 둘 | 93 / 69MB | 100 / 123MB, 100 / 123MB |
| 앱 예시 집 걷기(두 번) | | 120 / 127MB, 100 / 101MB |
