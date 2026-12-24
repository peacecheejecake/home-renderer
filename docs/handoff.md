# 다른 컴퓨터로 이어받기

작성 2026-12-22, 2026-12-23 두 번째·세 번째 컴퓨터에서 갱신. 다른 컴퓨터의 Claude Code(또는 Codex)가 이 저장소만 보고 작업을 이어갈 수 있게 지금 상태와 남은 일을 적는다. 이전 대화 맥락은 넘어가지 않으므로 새 세션은 이 문서부터 읽는다.

## 1. 새 컴퓨터 준비

1. 저장소 받기: `git clone https://github.com/peacecheejecake/home-renderer.git`
2. Node 24(`.nvmrc`)와 pnpm을 준비하고 `pnpm install --frozen-lockfile`.
3. 확인: `pnpm typecheck && pnpm test`(모두 종료 코드 0이어야 한다).
4. `.worktrees/`는 `.gitignore`에 없으므로 `echo .worktrees/ >> .git/info/exclude`로 로컬에서 숨긴다.
5. 브라우저 시험이 필요하면 `pnpm exec playwright install chromium webkit`(Playwright 1.64는 chromium headless shell v1248을 찾는다. 두 번째 컴퓨터는 chromium만 받았고 webkit은 없다). WebKit 경로가 다르면 `WEBKIT_PATH`를 맞춘다.
6. git에 없는 것(직접 옮긴다. 외부 서비스로 보내지 않는다):
   - `samples/`(약 100MB, 개인 사진과 지인 정보, M4-1 실측 자료 `samples/m4-1/`). 필요할 때만 USB나 AirDrop 등으로 옮긴다.
   - `~/.secrets/home-renderer/local.env`(권한 600). AI를 쓰려면 키 대신 `HOME_RENDERER_AI_AUTH=sign-in` 한 줄이면 되고, 그 컴퓨터에서 사용자가 `ant auth login`을 직접 한다. macOS가 아니면 로그인 자격은 켜지지 않는다(설계상 막음, [로컬 실사용](local-use.md) 7장).
   - `ant` CLI는 따로 설치한다(두 번째 컴퓨터에는 없었다). 설치 뒤 사용자가 `ant auth login`.
   - 로컬 실사용 데이터 `~/Library/Application Support/home-renderer-local`(옮기지 않아도 된다).
7. 로컬 실행: `pnpm local` → http://localhost:5370 (서버 5371).
8. 커밋 작성자 이메일은 기존 커밋과 같게 한다(`git log -1 --format=%ae`). 컴퓨터의 전역 git 이메일이 다르면 저장소 안에서만 `git config user.email`로 맞춘다.
9. 앱 껍데기(M5-14)를 돌리려면 Xcode(iOS 시뮬레이터 런타임), Android SDK(emulator, system-images google_apis), JDK 21이 필요하다. 시험용 시뮬레이터 'home-renderer iPhone 17'과 AVD 'home-renderer-36'은 `pnpm mobile ios|android`가 없으면 만든다. 사용자 소유 AVD·시뮬레이터는 쓰지 않는다. [mobile.md](mobile.md).

## 2. 작업 방식

`AGENTS.md`, `CLAUDE.md`, [구현 규칙](implementation-rules.md)을 그대로 따른다. 요약:

- main thread는 orchestrator다. 코드는 구현 subagent가 쓰고, 구현을 모르는 리뷰어 subagent가 통과시켜야 끝난다. 둘은 SendMessage로 직접 주고받는다.
- 병렬 task는 `.worktrees/<task>`에 worktree를 만들어 한다(`git worktree add .worktrees/<task> -b <task>` 뒤 `pnpm install --frozen-lockfile`).
- 통합 순서: task worktree에서 커밋 → `git rebase main` → `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm test`, 관련 브라우저 시험(app은 `packages/app`에서 `PORT=5356`) → main에 fast-forward → worktree와 브랜치 삭제. 이전 컴퓨터는 `.worktrees/t7`(브랜치 `t7-app`)을 거쳐 합쳤지만 새 컴퓨터에서는 main에 바로 합쳐도 된다.
- 시험 포트: 5340~5359는 task 시험용, 5370·5371은 `pnpm local`.
- 커밋 메시지는 한국어. 원격 push, 유료 호출, samples 열기·전송, Apple 계정 사용, Lightsail·R2, 집 PC에서 상품 가져오기 켜기는 할 때마다 사용자 승인을 받는다.

subagent에게 줄 공통 지시는 아래 부록에 옮겨 두었다.

## 3. 지금 상태(main `738c97a` 이후)

- 2026-12-23 세 번째 컴퓨터에서 한 일(모두 리뷰 통과, 합친 뒤 전체 검사·관련 브라우저 시험 통과):
  - M5-8 후속(`a44fa8e`): 교체 원인 `cause`(revert·merge·move)를 collab 선택 필드로 보내 예고·보내지 못한 변경 문구를 맞춘다. DB 변경 `0150-room-reset-cause`. PROTOCOL_VERSION 그대로.
  - M5-11(`90dd959`): 접속 상태의 시점, 미니맵·3D에 남의 위치·시선, 따라가기. 서버가 welcome의 `presenceViewpoint`로 중계 가능을 알려야 탭이 viewpoint를 보낸다(예전 서버는 모르는 필드가 든 접속 상태를 통째로 버림).
  - M5-14(`4e42cb4`): `packages/mobile` Capacitor 껍데기. iOS 시뮬레이터 7개, Android 에뮬레이터 8개 자동 확인 통과. Universal Link·App Link, 앱 안 공유 링크 열기, 한 앱 세션만 끊는 화면은 하지 않음(M5-15 또는 남김, m5.md M5-14 메모).

- 2026-12-22 두 번째 컴퓨터에서 한 일: mcp 시험 '이 컴퓨터의 127.0.0.1에서만 연다'가 답 없이 패킷을 버리는 주소(가상 머신 브리지 192.168.64.1 등)에서 시간 초과로 실패하던 것을 TCP 연결만 1초 안에 확인하도록 고침(`7a00fcb`). furniture 스크린샷 초안에서 단위 없는 옵션 치수도 기본 치수와 같은 질문으로 되묻게 함(`4a55fb9`). 둘 다 리뷰 통과, 합친 뒤 전체 검사 통과.
- 2026-12-23: app 후속(`a88a25b`). 스크린샷 등록·링크로 채우기 화면이 답을 넣은 뒤의 묶음으로 질문을 그려, 옵션 답으로 새로 생긴 질문이 보이고 답하면 초안에 들어간다. 답을 바꾸거나 되돌려 사라진 질문의 답은 지운다. `questionKey`에 옵션 이름·값을 넣었다(옵션 없는 질문의 열쇠는 그대로, 답은 화면 상태에만 있어 저장 형식 변화 없음). 답한 표시는 "옵션 '색상 베이지'의 깊이"처럼 보인다. 넣지 못한 답(복사한 묶음 등)은 답한 것으로 보이지 않고 `console.error`를 남긴다. 리뷰 1회 통과, 합친 뒤 전체 검사 통과(app 378). 브라우저 시험은 chromium·이 기기의 집에서만 확인했고 WebKit·서버 집 경로는 확인하지 않았다.
- 부하가 높을 때(load 20 이상) editor-2d '기울어진 벽을 조금씩 끌어도…'와 server `rooms/isolation.test.ts` 성능 시험이 시간 초과로 실패할 수 있다. 따로 돌리면 통과한다.
- 두 번째 컴퓨터에는 `~/.secrets/home-renderer/local.env`(`HOME_RENDERER_AI_AUTH=sign-in` 한 줄)만 만들었고, `ant` 설치·로그인과 samples 옮기기는 아직이다. 세 번째 컴퓨터에는 `ant`(로그인함), `cloudflared`, Xcode 27.3, Android SDK가 있었다.

- M1~M3 완료. M3-17은 로컬 부분과 집 PC 공개 시험(2026-12-24, Google 로그인) 완료. Lightsail 배포는 승인 대기.
- M4: M4-13 1번을 뺀 모든 task 완료. M4-1 실측 보고서는 [plans/m4-1-report.md](plans/m4-1-report.md), 그 뒤 결정은 [M4 계획](plans/m4.md) 8장 'M4-1 결과와 그 뒤 결정'.
- M5: M5-1~M5-14 완료(M5-11·M5-14는 2026-12-23, 남긴 한계는 m5.md 각 메모). 남은 것은 M5-15. 앱 껍데기 사용법은 [mobile.md](mobile.md).
- 다른 컴퓨터에서 server `deploy.test.ts`가 ERR_PNPM_NO_OFFLINE_META로 실패하면 `pnpm install --lockfile-only --force`로 pnpm 캐시를 채운다.
- 브라우저 시험: `playwright test`는 `packages/app/dist`를 그대로 띄우므로 rebase 뒤에는 `pnpm --filter @home-renderer/app test:browser`처럼 빌드를 포함해 돌린다(오래된 dist로 돌리면 엉뚱하게 실패한다).
- 작업표는 [tasks.md](tasks.md)의 'M4 자동화, M5 비교·병합·앱' 표가 최신이다.

## 4. 남은 일

1. **M4-13 1번(사용자 참여 중).** `pnpm local`(AI 켬)에서 같은 평면도 1장을 수동 입력과 AI 초안 수정으로 각각 시간을 재고, 가구 3개(수동 대 스크린샷 등록)와 방 2개(수동 대 사진 색 제안)도 잰다. 결과를 m4.md M4-13 결과와 tasks.md 묶음 7에 적는다. 초안 수정이 수동보다 느리면 평면도는 축소안(벽은 수동, 축척·가려진 치수·방 이름·문·창·설비만 제안)으로 바꾸는 task를 만든다. 승인받은 유료 비용은 약 $0.5.
2. **부품 '알아볼 만함' 평가(사용자 몫).** `samples/m4-1/review/`의 6개를 1~3점으로 `ratings.json`에 넣으면 `prototypes/m4-1`로 무료 재채점한다.
3. ~~M5-14 Capacitor 웹뷰 껍데기~~ 완료(2026-12-23, `4e42cb4`). 사용자에게 유료 Apple Developer 계정이 있다. 계정을 쓰는 일마다 승인받는다.
4. **M5-15 실제 기기 시험.** Apple Developer 계정 사용(서명 팀, iPhone 설치)은 승인 필요(2026-12-23 물었으나 답 없음). 할 일은 m5.md M5-14 메모 'M5-15로 넘긴 것'(Universal Link·App Link, 개발용 스킴을 debug 매니페스트로, 스토어 단추, 운영 빌드의 루프백 평문 허용 제거, blob 캐시 메모리, 실제 기기 fps·메모리).
5. ~~M5-11(선택)~~ 완료(2026-12-23).
6. **집 PC 공개 시험(2026-12-24 열림, Google 로그인).** 공개 주소 `https://homul.red-10-proto.xyz`. 도메인 `red-10-proto.xyz`(가비아 등록)의 네임서버를 Cloudflare로 옮겼다(2026-12-23 사용자 결정). 다른 서비스의 레코드(루트, `workout`, `quiz`, 메일)는 모두 'DNS only'로 옮겨 Cloudflare를 거치지 않는다.
   - 한 일: 터널 `homul`을 만들고 `homul` CNAME을 터널로 이었다. `~/.cloudflared/config.yml`은 [운영](operations.md) 9장 그대로에 `protocol: http2`를 더했다. 환경 파일은 `~/home-renderer-run/shared/home-renderer.env`(production, Google 로그인, AI 꺼짐). 처음에는 development·가짜 로그인으로 열었다가 같은 날 바꿨다. 서버는 `ops.ts deploy --source`로 띄우고 앱은 `vite preview`(5304)로 띄웠다. Cloudflare에서 Always Use HTTPS, HSTS(1개월, 하위 도메인·preload 끔), Web Analytics 자동 삽입 끄기를 했다.
   - 바깥에서 확인한 것(2026-12-24): http는 https로 301, 모든 응답에 HSTS, `/api`·`/auth`·`/mcp`는 서버로, 나머지는 앱으로 간다. 가짜 로그인, 서버 집 열기, 실시간 연결이 공개 주소에서 된다. 확인하며 시험 계정 '확인용'으로 '공개 확인' 집을 만들었다.
   - 터널 실행(`cloudflared tunnel run homul`)은 auto mode가 막으므로 사용자가 따로 터미널에서 띄운다. 끄면 공개 주소가 530을 돌려준다.
   - 서버를 다른 Mac으로 옮기는 순서는 [운영](operations.md) 9장 '다른 Mac으로 옮기기'. 옛 Mac의 터널·서버를 먼저 끈다(두 곳에서 띄우면 요청이 나뉜다). 지금 DB에는 Google로 로그인한 사용자 1명과 가짜 로그인 시험 데이터만 있다.
   - Google 로그인(2026-12-24): 사용자가 Google Cloud에 OAuth 클라이언트(웹 애플리케이션, 콜백 `https://homul.red-10-proto.xyz/auth/callback`)를 만들고 id·비밀을 환경 파일에 직접 넣었다. 동의 화면은 '테스트' 상태라 테스트 사용자로 넣은 계정만 들어온다. 지인을 부르려면 먼저 그 사람의 Google 계정을 테스트 사용자에 넣는다. `ops.ts deploy`로 다시 띄운 뒤 `/auth/login`이 Google로 넘어가고 사용자가 실제로 로그인했다.
   - 가짜 로그인 때 만든 사람과 '공개 확인' 집은 Google 계정과 다른 사람의 것이라 Google로 들어가면 보이지 않는다. DB에 남아 있을 뿐 쓰지 않는다.
   - 백업이 없어 서버가 시작할 때 `BACKUP_UNCONFIGURED` 알림을 남긴다. 백업·바깥 감시(9장 5·6번)는 사용자가 원할 때. Lightsail·R2는 여전히 승인 필요.
7. **넘겨받은 작은 일:**
   - (완료, 2026-12-23) M5-8 교체(replace) 경로의 알림 문구: collab에 선택 필드 `cause`를 더해 병합이면 "병합 예고"와 "큰 병합으로 집이 바뀌어"로 보인다. DB 변경 `0150-room-reset-cause` 있음.
   - 옵션 목록에 없는 값의 단위 없는 치수는 묻지 않고 비고에 '(단위 확인 필요)'로 남긴다(답을 넣을 옵션이 없음).
   - 축을 모르는 치수의 답은 참고 치수로만 들어간다(축 선택 화면 없음, 2026-12-21 사용자가 그대로 두기로 함).
   - 실제 기록 응답에서 모델은 낙서·덧쓴 치수를 읽지 않았다. 틀린 치수 알림·가짜 설비 경우는 손으로 만든 응답 시험이 맡는다.

## 5. 사용자 확정 결정(되묻지 않는다)

- 병합: 묶음은 필드 단위로 합치고, 새 구조 문제(OPEN_END, ZERO_LENGTH, OVERLAPPING_LINES, OPENING_OUTSIDE_WALL, OPENINGS_OVERLAP)가 생기면 묶음 전체를 충돌로 본다. 충돌에는 기본 쪽이 없고 고르지 않으면 병합할 수 없다('모두 main/브랜치 쪽' 버튼 있음). 삭제 충돌은 기본 '남기기'.
- AI 기본 모델 `claude-sonnet-5-5`. 월 상한 사람마다 $3, 서버 전체 $10. 평면도 벽 초안은 유지하고 M4-13 1번으로 확인. 조각·화소 다듬기는 넣지 않음. 축을 모르는 치수는 늘 되묻기.
- 나눔선(dividers) 신뢰도 낮음 기준은 방과 같은 0.5로 둔다(2026-12-23 사용자 결정).
- 서버 자격: 운영 서버는 `ANTHROPIC_API_KEY`, 로컬·집 PC(macOS)만 `HOME_RENDERER_AI_AUTH=sign-in` 허용.

## 부록. subagent 공통 지시

### 구현자

- 작업 폴더 안에서만 작업한다. 본체와 다른 `.worktrees/*`는 건드리지 않는다. 커밋하지 않는다(main thread가 한다).
- 먼저 읽기: AGENTS.md, docs/implementation-rules.md, docs/requirements.md(관련 ID와 5장), docs/tasks.md, docs/plans/README.md, 맡은 task의 계획 본문(완료 기준).
- 계획이 실제 코드와 맞지 않으면 코드에 맞춰 판단한다. 요구사항이나 확정한 결정과 다르게 해야 하면 임의로 정하지 말고 최종 보고에 적는다.
- 사용자의 평소 브라우저는 쓰지 않는다. samples/는 열지 않는다. 외부 서비스로 코드·데이터를 보내지 않는다. 자기가 띄운 프로그램만 끈다.
- 검사: `pnpm typecheck`, `pnpm test`(종료 코드), 영향받는 모듈의 브라우저 시험.
- 리뷰: 구현과 검사가 끝나면 리뷰어에게 SendMessage로 바뀐 파일과 검사 결과를 알리고 리뷰를 요청한다. 조치할 지적이 없을 때까지 고치고 같은 리뷰어에게 재리뷰를 요청한다. 리뷰가 끝나기 전에 최종 보고하지 않는다.
- 최종 보고(한국어, 원문자 숫자 금지): 바뀐 파일, 공개 타입·함수, 검사 결과(개수), 리뷰 회차와 판정, 남은 지적, 계획과 달라진 점, main thread 확인이 필요한 점.

### 리뷰어

- 구현 과정을 모르는 리뷰어다. 작업 폴더는 읽고 시험만 돌린다. 파일을 고치지 않는다.
- 먼저 읽기: 구현자와 같다.
- 요청이 오면 `git status`, `git diff main`을 직접 읽고 판단한다. 구현자 설명을 그대로 믿지 않는다. 완료 기준마다 시험이 있는지, 시험이 실제로 잡는지(임시로 로직을 망가뜨려 보고 되돌린다) 본다.
- 데모 서버는 구현자 포트 +10을 쓰고 자기가 띄운 것만 끈다.
- 판정은 implementation-rules.md 형식(통과 / 조치 필요, 지적마다 심각도)으로 구현자에게 SendMessage로 보낸다. 요구사항과 다르게 해야 할 것은 main thread 확인 사항으로 따로 적는다.
