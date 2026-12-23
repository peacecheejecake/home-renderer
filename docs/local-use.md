# 로컬 실사용 안내

웹에 배포하기 전에 내 Mac에서 앱을 실제로 써 보는 방법이다. 서버와 앱을 이 컴퓨터에서 함께 띄우고, 브라우저로 연다. 데이터는 저장소 밖 고정 폴더에 남아 다시 켜도 그대로다.

운영 서버(Lightsail, 집 컴퓨터 + 터널)는 [운영](operations.md)을, iOS 시뮬레이터·Android 에뮬레이터에서 앱으로 띄우는 것은 [앱 껍데기](mobile.md)를 본다. 이 안내의 실행은 그것과 다르다: 이 컴퓨터 안에서만 열리고, 로그인은 비밀번호 없는 가짜 로그인이다.

## 1. 시작

저장소 폴더에서 처음 한 번 `pnpm install`을 해 둔다. 그다음부터는 이것만 실행한다.

```sh
pnpm local
```

앱을 빌드하고(몇 초), 서버와 앱을 띄운 뒤 다음처럼 알린다.

```text
home-renderer 로컬 실행
  데이터: /Users/<사용자>/Library/Application Support/home-renderer-local
  AI: 꺼짐(환경 파일 없음: /Users/<사용자>/.secrets/home-renderer/local.env)
  앱을 빌드하는 중…

브라우저로 여세요: http://localhost:5370
```

- 주소는 `http://localhost:5370`이다. 서버는 `127.0.0.1:5371`에서 듣고, 브라우저는 앱 주소만 쓴다(앱이 `/api`, `/auth`, `/mcp`를 서버로 넘긴다).
- 포트 5370·5371은 개발과 시험이 쓰는 포트(5304, 5308~5311, 5330대, 5340~5359)와 겹치지 않게 골랐다. 다른 포트를 쓰려면 `pnpm local --port 5380`(서버는 5381).
- 쓰는 동안 터미널을 열어 둔다. 화면에는 처음 안내만 나오고, 서버·앱의 기록은 데이터 폴더의 `logs/`(`server.log`, `app.log`, `build.log`)에 쌓인다.
- 시작할 때마다 지금 저장소의 코드로 앱을 다시 빌드한다. 코드를 받은 뒤(`git pull`) 끄고 다시 켜면 새 버전이 된다. DB 변경은 서버가 시작하며 적용한다.

## 2. 끝내기

터미널에서 `Ctrl+C`. 서버는 실시간 방이 남은 일을 저장한 뒤 닫고, 앱도 함께 끝난다. "끝냈다. 데이터는 그대로 남아 있다."가 나오면 다 끝난 것이다.

터미널 창을 그냥 닫아도 같은 정리를 한다. 같은 데이터 폴더로 두 번 켜면 "이미 실행 중"이라며 거절하고, 포트(5370·5371)를 다른 프로그램이 쓰고 있으면 그 포트를 알리고 멈춘다. 그때는 그 프로그램을 끄거나 `--port`로 다른 포트를 준다.

활동 모니터의 강제 종료나 `kill -9`로 실행기만 죽이면 서버와 앱이 남는다. 그때는 `lsof -nP -iTCP:5370-5371 -sTCP:LISTEN`으로 남은 프로세스를 찾아 `kill <pid>`로 끈다.

## 3. 로그인

- 앱의 **Google로 로그인**을 누르면 실제 Google 대신 **가짜 로그인(시험용)** 화면이 나온다. 비밀번호가 없고, 적은 `sub`가 곧 그 사람이다.
- 기본값 `sub = dev-user`를 그대로 두고 **로그인**을 누르면 늘 같은 사람으로 들어간다. 이름과 이메일은 화면에 보일 이름일 뿐이다.
- 로그인은 30일 동안 유지되고 서버를 다시 켜도 이어진다.
- 서버는 이 컴퓨터(루프백) 안에서만 열린다. 가짜 로그인은 아무 이름으로나 들어올 수 있으므로 이 조건에서만 켜진다.

### 두 번째 사람으로 시험하기(공유, 실시간 동시 편집)

로그인은 브라우저마다 쿠키 하나다. 혼자서 두 사람이 되려면 쿠키를 나눠 쓰지 않는 창을 하나 더 연다.

1. 시크릿 창(Chrome `Cmd+Shift+N`, Safari `Cmd+Shift+N`)이나 다른 브라우저로 `http://localhost:5370`을 연다.
2. 가짜 로그인 화면에서 `sub`를 다른 값(예: `friend`)으로 바꾸고 로그인한다.
3. 첫 창에서 서버의 집에 공유 링크를 만들어 두 번째 창에 붙여 넣으면, 두 창에서 같은 집을 함께 고치는 것을 볼 수 있다.

같은 브라우저의 일반 창 두 개는 같은 사람이다. 시크릿 창은 닫으면 그 로그인이 사라진다(서버 쪽 데이터는 남는다).

## 4. 이 기기의 집(로그인 없이)

같은 주소에서 로그인하지 않고도 **이 기기의 집**을 쓸 수 있다. 이 집은 서버가 아니라 브라우저 저장소(IndexedDB)에 있다.

- 브라우저와 주소(`http://localhost:5370`)마다 따로다. 다른 브라우저나 시크릿 창, `127.0.0.1:5370`에서는 보이지 않는다. `pnpm dev`(5304)에서 만든 집도 여기서 보이지 않는다.
- 브라우저의 방문 기록·사이트 데이터를 지우면 함께 지워진다. 오래 둘 집은 로그인한 뒤 **서버로 옮기기**로 서버에 둔다.
- 아래 5장의 데이터 폴더 백업·초기화와 상관없다.

## 5. 데이터 위치

```text
~/Library/Application Support/home-renderer-local/
  db.sqlite (+ -wal, -shm)   DB: 사람, 집, 커밋, 메모, 공유, AI 장부
  images/                    올린 사진(내용 해시 이름)
  image.key                  이미지 주소 서명 열쇠(처음 켤 때 만듦, 0600)
  logs/                      server.log, app.log, build.log
  local.lock                 실행 중 표시(끝내면 지워짐)
```

이 자리로 정한 이유:

- 저장소 밖이라 `git clean`, worktree 정리, 커밋에 휩쓸리지 않는다.
- 문서·데스크톱 폴더와 달리 iCloud로 동기화되지 않는다. 동기화가 SQLite의 `-wal` 파일을 따로 옮기면 DB가 깨질 수 있다.
- macOS 앱이 데이터를 두는 표준 자리이고 Time Machine에 들어간다.
- 개발 서버의 기본 DB(`~/.home-renderer/server-dev.sqlite`)와 섞이지 않는다.

폴더는 나만 읽을 수 있다(0700). 폴더 이름에 공백이 있으므로 터미널에서는 따옴표로 감싼다: `cd ~/"Library/Application Support/home-renderer-local"`.

## 6. 백업과 초기화

둘 다 **끈 상태에서** 한다(실행 중이면 거절한다). 옮기거나 복사한 것은 `~/Library/Application Support/home-renderer-local-backups/`에 `backup-2026-12-21_14-50-00+0900`처럼 이 컴퓨터의 현지 시각과 시간대를 붙인 이름으로 남는다.

```sh
pnpm local backup   # 데이터 폴더를 통째로 복사해 둔다
pnpm local reset    # 데이터 폴더를 사본 자리로 옮긴다. 다음에 켜면 빈 상태로 시작한다
```

- 초기화는 지우지 않고 옮긴다. 정말 지우려면 사본 폴더에서 그 폴더를 지운다.
- 백업으로 되돌리기: 끈 상태에서 지금 데이터 폴더를 지우거나 다른 이름으로 바꾸고, 사본 폴더(예: `backup-2026-12-21_14-50-00+0900`)를 `home-renderer-local`이라는 이름으로 옮긴 뒤 켠다.

  ```sh
  cd ~/"Library/Application Support"
  mv home-renderer-local home-renderer-local.old
  cp -R home-renderer-local-backups/backup-<시각> home-renderer-local
  ```

- 운영의 암호화 백업(`ops.ts backup`, 매시간)은 로컬 실행에 붙이지 않았다. Time Machine이 켜져 있으면 데이터 폴더도 함께 백업된다. 다만 실행 중에 뜬 Time Machine 사본은 DB와 `-wal`이 어긋날 수 있으므로, 중요한 시점에는 끈 뒤 `pnpm local backup`을 한다.
- 브라우저의 **이 기기의 집**(4장)은 이 백업에 들어가지 않는다.

## 7. AI 켜기(Claude API 키)

키가 없으면 AI 기능만 꺼지고(서버가 `AI_DISABLED`로 답한다) 나머지는 그대로다.

1. 키 파일을 저장소 밖에 만들고 나만 읽게 한다.

   ```sh
   mkdir -p ~/.secrets/home-renderer && chmod 700 ~/.secrets ~/.secrets/home-renderer
   install -m 600 /dev/null ~/.secrets/home-renderer/local.env
   open -e ~/.secrets/home-renderer/local.env
   ```

2. 파일에 적는다(값은 Anthropic 콘솔에서 만든 키).

   ```sh
   ANTHROPIC_API_KEY=<키>
   # 선택: 바꾸지 않으면 아래 기본값
   # HOME_RENDERER_AI_USERS=dev-user
   # HOME_RENDERER_AI_MONTHLY_USD=10
   # HOME_RENDERER_AI_USER_MONTHLY_USD=3
   # HOME_RENDERER_AI_KRW_PER_USD=1400
   ```

3. 끄고 다시 켠다. 처음 안내에 `AI: 켜짐(실제 Claude API, 유료). 쓸 수 있는 로그인 sub: dev-user`가 나오면 된다.

알아 둘 것:

- **유료다.** AI 작업을 실행할 때마다 Anthropic에 요금이 나간다.
- 월 상한 기본값: 서버 전체 **$10**, 사람마다 **$3**(한국 날짜로 매달 1일에 다시 찬다). 넘으면 AI 요청을 거절하고 남은 금액과 다시 차는 시각을 알린다. 바꾸려면 위의 `HOME_RENDERER_AI_MONTHLY_USD`, `HOME_RENDERER_AI_USER_MONTHLY_USD`. 정확한 사용 금액은 Anthropic 콘솔에서 확인한다.
- AI를 쓸 수 있는 사람은 `HOME_RENDERER_AI_USERS`의 sub뿐이다. 적지 않으면 가짜 로그인의 기본값 `dev-user`만 쓸 수 있다. 두 번째 사람(`friend`)은 AI를 쓸 수 없다(`AI_FORBIDDEN`).
- 모델은 기능마다 기본 `claude-sonnet-5-5`다. 다른 설정 이름과 뜻은 [운영](operations.md) 3장의 'AI(M4-3)' 표에 있다.
- 이 파일에서 읽는 이름은 `ANTHROPIC_API_KEY`와 `HOME_RENDERER_AI_*`(아래 `HOME_RENDERER_AI_AUTH` 포함)뿐이다. 다른 이름(예: `HOME_RENDERER_HOST`)은 쓰지 않고, 처음 안내에 이름만 알린다. 셸에 내보낸 `ANTHROPIC_API_KEY` 등도 쓰지 않는다. 다른 용도의 키가 실수로 쓰이지 않게 하기 위해서다.
- 파일 권한이 600(또는 400)이 아니면 시작하지 않고 `chmod 600 …`을 알린다.
- 키는 서버 프로세스에만 넘긴다. 화면, `logs/`, 저장소 어디에도 나오지 않는다(서버 기록에는 `"ai":"on"`만). 키 파일을 바꾸려면 끄고 고친 뒤 다시 켠다.
- 다른 경로의 파일을 쓰려면 `HOME_RENDERER_LOCAL_ENV=/절대/경로 pnpm local`.

### 키 대신 `ant auth login` 로그인으로 켜기

API 키를 만들지 않고, 이 컴퓨터에서 `ant auth login`으로 로그인한 자격을 쓸 수도 있다. 로컬 실행과 집 컴퓨터 서버(macOS)에서만 되는 설정이다. 바깥 운영 서버(Lightsail)는 키를 쓴다([운영](operations.md) 3장).

1. 터미널에서 직접 로그인한다. 자격은 `ant`가 이 사용자의 설정 폴더에 둔다. 이 앱은 그 파일을 열어 보이지 않는다.

   ```sh
   ant auth login
   ```

2. 위 환경 파일(`~/.secrets/home-renderer/local.env`)에서 `ANTHROPIC_API_KEY` 줄을 지우고 다음을 넣는다. 둘을 함께 두면 서버가 시작하지 않는다(어느 계정으로 요금이 나는지 흐려지지 않게).

   ```sh
   HOME_RENDERER_AI_AUTH=sign-in
   ```

3. 끄고 다시 켠다. 처음 안내에 `AI: 켜짐(실제 Claude API, 유료, ant auth login 로그인 자격)`이 나오면 된다.

알아 둘 것:

- **유료다.** 요금은 로그인한 계정으로 난다. 월 상한과 쓸 수 있는 사람(`HOME_RENDERER_AI_USERS`)은 키를 쓸 때와 같다.
- 기본(활성) 프로필을 쓴다. 셸의 `ANTHROPIC_*` 값(`ANTHROPIC_PROFILE`, `ANTHROPIC_BASE_URL` 등)은 서버에 넘기지 않는다.
- 로그인하지 않았거나 풀렸으면(자격 파일이 없거나 토큰을 새로 받지 못함) 서버는 뜨지만 AI 작업이 '자격이 틀렸거나 권한이 없다'로 실패한다. 이때는 Claude에 요청을 보내지 않으므로 비용도 장부에 넣지 않는다. `ant auth login`을 다시 하고 서버를 다시 켠다.
- 끄려면 `HOME_RENDERER_AI_AUTH` 줄을 지운다(기본값 `api-key`는 키만 쓴다).

### 가짜 AI로 화면만 보기

```sh
pnpm local --fake-ai
```

바깥으로 요청하지 않는 가짜 AI를 쓴다. 비용이 없고 결과는 정해진 시험용 값이다. 가짜 결과와 비용 장부가 실제 데이터에 섞이지 않도록 **다른 데이터 폴더**(`home-renderer-local-fake-ai`)를 쓴다. 그래서 평소 실행에서 만든 서버의 집은 보이지 않는다. 키 파일이 있어도 키를 서버에 넘기지 않는다. 초기화·백업은 `pnpm local reset --fake-ai`처럼 같은 옵션을 붙인다. 평소 실행과 동시에 켜려면 포트를 달리한다(`pnpm local --fake-ai --port 5380`).

## 8. 휴대폰으로 같은 와이파이에서 보기(선택, 위험)

```sh
pnpm local --lan
```

처음 안내의 주소가 `http://192.168.x.x:5370`처럼 이 컴퓨터의 와이파이 주소가 된다. 휴대폰과 이 컴퓨터의 브라우저 모두 그 주소로 연다(로그인 쿠키가 주소마다 따로라 `localhost`로 열면 로그인이 이어지지 않는다).

위험:

- **같은 와이파이의 누구나** 그 주소로 들어와 가짜 로그인으로 **아무 이름으로나** 로그인할 수 있다. `dev-user`로 들어오면 내 집을 모두 보고 고칠 수 있고, AI 키가 있으면 내 비용으로 AI를 쓸 수 있다. 서버 자체는 루프백에서 듣지만 앱이 요청을 그대로 넘기므로 막아 주지 않는다.
- 연결이 암호화되지 않은 http다. 같은 망에서 오가는 내용(집 데이터, 로그인 쿠키)을 볼 수 있다.
- 그래서 집이나 믿는 망에서만, 보는 동안만 켜고 다 보면 바로 `Ctrl+C`로 끈다. 카페·회사 등 공용 와이파이에서는 켜지 않는다. AI 키를 넣었다면 이때는 `--fake-ai`를 함께 쓰는 것을 권한다.
- macOS 방화벽이 들어오는 연결을 물으면 허용해야 휴대폰에서 열린다.

## 9. 알려진 한계

- 로그인은 가짜 로그인뿐이다. 실제 Google 로그인은 OAuth 클라이언트(운영 10장의 승인 단계)가 생긴 뒤 운영 설정으로 쓴다. 여기서 만든 사람(`fake` 제공자의 sub)은 나중의 Google 계정과 다른 사람으로 본다. 웹 배포 때 이 DB를 그대로 옮겨 쓰는 방법은 아직 없다.
- 상품 주소 가져오기(서버가 바깥 쇼핑몰 페이지를 받는 기능)는 꺼져 있다(`IMPORT_DISABLED`).
- 매시간 암호화 백업, 알림(죽은 사람 스위치), 디스크 감시 같은 운영 기능은 붙이지 않았다(6장 참고). 남은 디스크가 1GB보다 적으면 사진 올리기가 막힌다(운영 8장).
- 이 컴퓨터가 잠들면 서버도 멈춘다. 깨어나면 앱이 다시 연결한다.
- 에이전트 연결: 서버의 집에 붙는 에이전트(에이전트 토큰, [에이전트 연결 안내](agent-setup.md)의 서버 절)는 `<서버>` 자리에 `http://localhost:5370`을 쓴다. 이 기기의 집에 붙는 연결 프로그램(`pnpm mcp`)은 기본으로 5304 앱만 받으므로 `HOME_RENDERER_APP_ORIGINS=http://localhost:5370 pnpm mcp`로 켜야 한다. 두 경로 모두 로컬 실행에서 직접 시험하지는 않았다.
- `--lan`에서는 일부 브라우저 기능(보안 문맥이 필요한 것)이 http 주소에서 다르게 동작할 수 있다.
