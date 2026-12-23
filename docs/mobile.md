# 앱 껍데기(iOS·Android)

웹뷰 앱(M5-14)을 이 Mac의 iOS 시뮬레이터와 Android 에뮬레이터에서 빌드해 실행하는 방법이다. 앱은 app의 앱 빌드(`vite build --mode app`, `packages/app/dist-app/`)를 Capacitor 9로 감싼 것이고, 코드는 `packages/mobile/`에 있다. 실제 기기 설치·서명·스토어는 M5-15(사용자 승인 뒤)에서 한다.

## 1. 준비

- Xcode(시뮬레이터 런타임 포함). CocoaPods는 쓰지 않는다(Capacitor 9는 Swift Package Manager).
- Android SDK(`~/Library/Android/sdk`, 다른 곳이면 `ANDROID_HOME`), 에뮬레이터, 시스템 이미지 `system-images;android-36;google_apis;arm64-v8a`, JDK 21(Homebrew `openjdk@21`, 다른 곳이면 `JAVA_HOME`).
- 저장소에서 `pnpm install`.
- Apple 계정·서명 팀은 필요 없다. 시뮬레이터 빌드는 임시(ad-hoc) 서명(`CODE_SIGN_IDENTITY=-`)으로 한다. 서명을 아예 끄면 Keychain 권한이 없어 로그인 토큰을 저장하지 못한다(앱은 '서버에 닿지 않습니다'로 보인다).

## 2. 실행

터미널 하나에서 앱이 붙을 개발 서버(가짜 로그인)를 띄운다.

```sh
pnpm mobile serve            # http://127.0.0.1:5375, 데이터 packages/mobile/.data/5375/
```

다른 터미널에서 플랫폼을 고른다.

```sh
pnpm mobile ios              # 웹 빌드 → cap sync → xcodebuild → 시뮬레이터 'home-renderer iPhone 17'에 설치·실행
pnpm mobile android          # 웹 빌드 → cap sync → gradle assembleDebug → 에뮬레이터 'home-renderer-36'에 설치·실행
```

- 시뮬레이터·AVD가 없으면 만든다(가장 새 iOS 런타임의 iPhone 17, Pixel 7 + android-36). 다른 것을 쓰려면 `--simulator <이름>`, `--avd <이름>`.
- `--server <출처>`로 다른 서버를 쓴다(기본 `http://127.0.0.1:5375`, `--port`로 serve 포트를 바꾸면 같이 바꾼다). https 운영 서버도 되지만 로그인 뒤 돌아올 주소가 `<서버>/app/callback`이 되어 Universal Link·App Link가 있어야 한다(M5-15). 
- `--no-build`는 웹 빌드를 건너뛴다(지난 `dist-app`을 그대로 싣는다. 서버 주소가 같을 때만). `--headless`는 창을 띄우지 않는다.
- Android 에뮬레이터는 `adb reverse`로 서버 포트를 Mac의 같은 포트에 잇는다. 평문 http는 `127.0.0.1`·`localhost`만 허용한다(`res/xml/network_security_config.xml`).
- 끝나면 시뮬레이터는 `xcrun simctl shutdown 'home-renderer iPhone 17'`, 에뮬레이터는 `adb -s emulator-5554 emu kill`로 끈다.

## 3. 앱에서 무엇이 다른가

| 항목 | 웹 | 앱 |
|---|---|---|
| 출처 | 서버 주소 | iOS `capacitor://localhost`, Android `https://localhost`(바꾸면 기기의 집 저장소가 사라진다) |
| 로그인 | 같은 탭이 서버로 갔다 돌아옴(쿠키) | iOS `ASWebAuthenticationSession`, Android Custom Tab → 앱 세션 토큰(M5-13) |
| 로그인 토큰 | 없음(쿠키) | iOS Keychain, Android Keystore로 암호화(`Platform.secrets`) |
| 서버 이미지 | `<img src>`가 서버 주소 | 토큰을 붙여 받아 `blob:` 주소로 보인다 |
| 공유 링크 | 주소 복사 | 주소 복사와 시스템 공유 창 |
| 백업 저장 | 내려받기 | 시스템 공유 창(파일에 저장, 다른 앱으로 보내기) |
| 사진 고르기 | 파일 선택 | 같은 `<input type=file>`(iOS 사진 보관함·카메라·파일, Android 파일 선택기) |
| 버전 맞지 않음(M3-8) | '새 버전 필요', 새로 고치기 | '업데이트 필요', 앱 업데이트 안내(새로 고치기 단추 없음) |

- 서버 설정: `HOME_RENDERER_WEBVIEW_ORIGINS=capacitor://localhost,https://localhost`, `HOME_RENDERER_WEBVIEW_REDIRECTS`에 앱 빌드의 돌아올 주소. `pnpm mobile serve`가 개발 값을 넣는다.
- 개발의 돌아올 주소는 앱 스킴 `homerenderer://auth/callback`이다. iOS는 `ASWebAuthenticationSession`이 그 스킴을 직접 받으므로 Info.plist에 스킴을 등록하지 않는다. Android는 Custom Tab에서 돌아오도록 `AndroidManifest.xml`에 intent filter를 둔다. 운영은 https(`/app/callback`)만 쓴다([운영](operations.md) '앱 로그인').
- 앱 바깥 링크, 로그인, 공유, 저장, 백그라운드 들어가고 나오기는 모두 `@home-renderer/platform/native`가 한다(app은 Platform만 부른다).

## 4. 자동 확인

```sh
pnpm --filter @home-renderer/mobile check ios       # 또는 android. --port(기본 5344), --simulator·--avd, --no-build
```

새 데이터 폴더(`packages/mobile/.data/check-<포트>/`)로 가짜 로그인 서버를 띄우고, 그 서버로 앱을 빌드·설치한 뒤 차례로 확인한다. 화면과 기록은 `packages/mobile/results/<플랫폼>-<시각>/`(저장소에 넣지 않는다)에 남는다.

1. 사진 고르기: '평면도로 시작' → 사진 → 평면도 다듬기 화면.
2. 로그인: 로그인 창 → 가짜 로그인 → '앱에 로그인' → 앱으로 돌아와 로그인됨. 앱을 다시 켜도 남는다(Keychain·Keystore).
3. 서버 집 편집: 예시 집 이름을 바꾸고 서버로 옮겨 실시간으로 열고 천장 높이를 바꾼다.
4. 다시 연결: 앱을 홈 화면으로 보낸 사이 서버를 다시 시작하고, 돌아와 '실시간 연결됨'이 된 뒤 다시 고친다. 끝나면 서버 DB에 그 값이 확정되었는지 본다.
5. 공유: 읽기 링크를 만들고 '공유'로 시스템 공유 창.
6. 백업 저장: 메뉴 → 백업 파일로 내보내기 → 시스템 공유 창.

- iOS는 XCUITest(`packages/mobile/ios-uitest/`)로 누른다. 시작할 때 앱을 지우고 시뮬레이터 Keychain을 비우며, 사진 접근을 미리 허락한다. 시뮬레이터 기본 사진을 고른다.
- Android는 Playwright의 Android 지원으로 앱 WebView에 붙는다. 로그인 창(Custom Tab)은 Chrome 원격 디버깅 소켓을 이 Mac의 5347 포트로 이어 누르고(접근성 트리에 웹 내용이 늦게 잡혀 `uiautomator`로는 불안정했다), 파일 선택기와 공유 창은 `uiautomator`와 `adb input`으로 누른다. 시작할 때 앱 데이터를 지우고, 단색 PNG를 기기의 `Download/`에 넣어 고른다.
- 버전이 맞지 않는 경우(기준 3)는 앱 빌드를 일반 브라우저에서 시험하는 `pnpm --filter @home-renderer/app test:browser:app`이 서버의 welcome을 바꿔 확인한다(시뮬레이터에서는 하지 않는다).

## 5. M5-15로 넘긴 것

- 실제 기기 설치와 서명 팀, 스토어 제출(계정·결제 승인 뒤).
- Universal Link·App Link: `apple-app-site-association`, `assetlinks.json`, 앱의 Associated Domains·`autoVerify` intent filter와 `/app/callback`. 서명 팀 ID와 인증서 지문이 필요하다.
- 업데이트 안내에서 스토어로 가는 단추(스토어 주소가 생긴 뒤).
- 개발용 `NSAllowsLocalNetworking`(Info.plist)과 Android 평문 허용(루프백만)을 운영 빌드에서 뺄지.
