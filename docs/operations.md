# 운영 안내

서버(`packages/server`)를 설치하고, 새 버전을 올리고 되돌리고, 백업하고 복구하는 방법이다(M3-17). 명령은 모두 `packages/server/scripts/ops.ts` 하나로 한다.

운영 대상은 두 가지다.

- **AWS Lightsail 서울 1GB**(Ubuntu, systemd). 앞단 Caddy가 HTTPS를 맡는다. 지인 초대부터 쓴다.
- **집 컴퓨터 + Cloudflare Tunnel**. 시험 기간에 쓴다.

이 문서의 명령 중 계정, 결제, 외부 서버, 외부 저장소가 필요한 것은 사용자가 승인한 뒤에 실행한다. 목록은 [10. 사용자 승인이 필요한 단계](#10-사용자-승인이-필요한-단계)에 있다. 지금까지 실제로 돌려 본 것은 이 컴퓨터의 임시 폴더에서 하는 배포·되돌리기·백업·복구(자동 시험 `packages/server/test/ops/`)뿐이다.

## 1. 구성

```text
브라우저 ──HTTPS──> Caddy(:443) ─┬─ /api/*, /auth/*, /mcp ──> node 서버(127.0.0.1:5331, HTTP)
                                 └─ 그 밖 ──> 앱 정적 파일(current/packages/app/dist)
매시간 timer ──> ops.ts backup ──> 암호화한 사본 ──> 백업 대상(지금은 폴더, 나중에 R2)
10분 timer ──> ops.ts heartbeat ──> 서버·알림 확인 ──HTTPS──> 바깥 감시(Healthchecks 등, 7장)
```

서버 폴더(아래에서 `/srv/home-renderer`):

```text
/srv/home-renderer/
  src/                       저장소 복제(배포할 커밋을 가져오는 곳)
  releases/<id>/             배포한 코드 한 벌. release.json에 id와 아는 DB 변경 목록
  current -> releases/<id>   지금 버전. Caddy와 systemd는 이 경로만 본다
  shared/home-renderer.env   설정과 비밀값(0600)
  shared/deploy/             배포 기록(state.json)과 배포 직전에 떠 둔 DB
  shared/logs/, shared/run/  직접 띄운 프로세스(집 컴퓨터)의 기록과 pid
/var/lib/home-renderer/
  db.sqlite                  DB(WAL)
  images/                    이미지 파일(내용 해시 이름)
  backup-state/              백업 상태(status.json), 잠금, 임시 파일
```

- 서버는 루프백(127.0.0.1)에서 HTTP로만 듣는다. TLS는 앞단(Caddy, cloudflared)이 끝낸다.
- 웹뷰 앱(M5-13)은 앱 안의 출처에서 같은 `/api/*`, `/auth/*`를 부른다. 쿠키 대신 앱 세션 토큰을 쓴다(3장 '앱 로그인').
- 운영 설정(`HOME_RENDERER_ENV=production`)에서 서버는 앞단이 HTTPS로 받았다고 알린 요청만 받는다. 그 머리글은 요청한 쪽이 직접 적을 수도 있으므로 `HOME_RENDERER_TRUST_PROXY`로 앞단을 믿는다고 했을 때만 본다: `1`~`10`이면 `X-Forwarded-Proto`(여러 값이면 마지막), `cloudflare`면 Cloudflare가 붙이는 `CF-Visitor`의 scheme(이때 `X-Forwarded-Proto`는 보지 않는다). `http`면 GET은 같은 경로의 HTTPS 주소로 308, 나머지는 403 `HTTPS_REQUIRED`, WebSocket은 403이다. 믿을 머리글이 없으면 이 기기 안에서 연결한 요청(루프백, 또는 서버가 묶인 주소 자신)만 받는다(배포의 건강 확인). 그래서 앞단을 두는 운영에서는 `HOME_RENDERER_TRUST_PROXY`를 꼭 정한다. 정하지 않으면 같은 기기의 앞단이 넘긴 요청은 모두 받으므로 HTTP를 HTTPS로 넘기는 일은 앞단에만 맡기게 된다. 운영 설정에서 이 값이 `0`인데 서버가 루프백에 묶여 있으면 서버는 시작할 때 `config.warning` 기록으로 이것을 경고한다. 모든 응답에 `Strict-Transport-Security: max-age=31536000`을 붙이고, 쿠키는 `__Host-` 이름에 `Secure; HttpOnly; Path=/`다.

## 2. 설치(Lightsail, Ubuntu 24.04)

사용자 승인 뒤에 한다. 서버에 접속해 차례로 실행한다.

```sh
# 1. 운영 사용자와 폴더
sudo adduser --system --group --home /srv/home-renderer homerenderer
sudo mkdir -p /var/lib/home-renderer && sudo chown homerenderer:homerenderer /var/lib/home-renderer && sudo chmod 700 /var/lib/home-renderer

# 2. Node 24와 pnpm(corepack), Caddy
#    Node는 nodesource 또는 공식 바이너리로 24.x를 설치한다. node --version이 v24 이상이어야 한다(node:sqlite).
sudo corepack enable
sudo apt install -y caddy git

# 3. 1GB 서버는 앱 빌드(vite)에 메모리가 모자랄 수 있다. 스왑 2GB를 둔다.
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# 4. 저장소와 첫 의존성(운영 명령을 돌리려면 필요하다)
sudo -u homerenderer git clone <저장소 주소> /srv/home-renderer/src
cd /srv/home-renderer/src && sudo -u homerenderer pnpm install --frozen-lockfile --prod
```

### 환경 파일

`/srv/home-renderer/shared/home-renderer.env`를 만들고 소유자만 읽게 한다. 값은 [3장](#3-환경-변수)을 본다.

```sh
sudo -u homerenderer mkdir -p /srv/home-renderer/shared
sudo -u homerenderer install -m 600 /dev/null /srv/home-renderer/shared/home-renderer.env
sudo -u homerenderer editor /srv/home-renderer/shared/home-renderer.env
```

```sh
HOME_RENDERER_ENV=production
HOME_RENDERER_HOST=127.0.0.1
HOME_RENDERER_PORT=5331
HOME_RENDERER_PUBLIC_ORIGIN=https://<도메인>
HOME_RENDERER_TRUST_PROXY=1
HOME_RENDERER_DB=/var/lib/home-renderer/db.sqlite
HOME_RENDERER_IMAGE_DIR=/var/lib/home-renderer/images
HOME_RENDERER_IMAGE_KEY=<openssl rand -base64 32 | tr '+/' '-_' | tr -d '='의 결과>
GOOGLE_CLIENT_ID=<Google OAuth 클라이언트 id>
GOOGLE_CLIENT_SECRET=<Google OAuth 클라이언트 비밀>
HOME_RENDERER_BACKUP_TARGET=<백업 폴더 절대 경로, 나중에 s3://버킷/접두어>
```

백업 열쇠는 명령으로 만들어 이 파일 끝에 더한다. 화면에는 열쇠 대신 열쇠 표시(앞 16자)만 나온다.

```sh
cd /srv/home-renderer/src/packages/server
sudo -u homerenderer node scripts/ops.ts keygen --env-file /srv/home-renderer/shared/home-renderer.env
sudo -u homerenderer node scripts/ops.ts check-env --env-file /srv/home-renderer/shared/home-renderer.env
```

`check-env`는 설정을 모두 읽어 보고 이름만 출력한다. 환경 파일이 0600이 아니거나 다른 사용자의 것이면 운영 명령은 모두 거절한다. 만든 뒤 바로 [6. 열쇠 보관](#6-열쇠-보관)을 한다.

### systemd 단위

`/etc/systemd/system/home-renderer.service`:

```ini
[Unit]
Description=home-renderer 서버
After=network-online.target
Wants=network-online.target

[Service]
User=homerenderer
Group=homerenderer
WorkingDirectory=/srv/home-renderer
EnvironmentFile=/srv/home-renderer/shared/home-renderer.env
ExecStart=/usr/bin/node /srv/home-renderer/current/packages/server/src/main.ts
Restart=on-failure
RestartSec=2
# SIGTERM을 받으면 방이 남은 일을 저장하고 닫는다.
TimeoutStopSec=25
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/home-renderer /srv/home-renderer/shared

[Install]
WantedBy=multi-user.target
```

매시간 백업. 저장소의 `packages/server/ops-examples/home-renderer-backup.service`와 `home-renderer-backup.timer`를 `/etc/systemd/system/`에 복사한다(아래와 같다). 비밀값은 단위 파일에 적지 않고 환경 파일 경로만 준다.

`/etc/systemd/system/home-renderer-backup.service`:

```ini
[Unit]
Description=home-renderer 백업
# 실패는 status.json에 남고, 바깥 감시 신호(heartbeat)가 BACKUP_FAILED로 알린다(7장).

[Service]
Type=oneshot
User=homerenderer
Group=homerenderer
UMask=0077
ExecStart=/usr/bin/node /srv/home-renderer/current/packages/server/scripts/ops.ts backup --env-file /srv/home-renderer/shared/home-renderer.env
```

`/etc/systemd/system/home-renderer-backup.timer`:

```ini
[Unit]
Description=home-renderer 매시간 백업

[Timer]
OnCalendar=hourly
RandomizedDelaySec=300
Persistent=true

[Install]
WantedBy=timers.target
```

바깥 감시 신호(7장). `packages/server/ops-examples/home-renderer-heartbeat.service`와 `home-renderer-heartbeat.timer`를 `/etc/systemd/system/`에 복사한다. 10분마다 `ops.ts heartbeat --env-file …`을 돌린다. 서버가 죽어 있을 때도 돌아야 하므로 서버 단위에 묶지 않는다. 감시 주소(`HOME_RENDERER_HEARTBEAT_URL`)를 환경 파일에 넣은 뒤에 켠다.

배포 사용자(homerenderer)가 서버를 멈추고 켤 수 있게 `/etc/sudoers.d/home-renderer`(visudo로 편집):

```text
homerenderer ALL=(root) NOPASSWD: /usr/bin/systemctl start home-renderer, /usr/bin/systemctl stop home-renderer
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable home-renderer home-renderer-backup.timer
# 감시 주소를 넣은 뒤
sudo systemctl enable --now home-renderer-heartbeat.timer
```

### Caddy

`/etc/caddy/Caddyfile`. Caddy가 인증서를 받고, HTTP로 온 요청을 HTTPS로 넘기고, `X-Forwarded-Proto`와 `X-Forwarded-For`를 붙인다(그래서 `HOME_RENDERER_TRUST_PROXY=1`).

```text
<도메인> {
	encode zstd gzip
	header Strict-Transport-Security "max-age=31536000"

	@server path /api/* /auth/* /mcp
	handle @server {
		reverse_proxy 127.0.0.1:5331
	}

	handle {
		root * /srv/home-renderer/current/packages/app/dist
		header /assets/* Cache-Control "public, max-age=31536000, immutable"
		header X-Content-Type-Options nosniff
		header Referrer-Policy no-referrer
		header X-Frame-Options DENY
		try_files {path} /index.html
		file_server
	}
}
```

Lightsail 방화벽은 80, 443만 연다(22는 내 주소로 좁힌다). 5331은 열지 않는다.

## 3. 환경 변수

설정은 환경 파일 하나로만 준다. 비밀값(★)은 기록과 오류 문장에 나오지 않는다.

### 서버

| 이름 | 필수 | 기본 | 뜻 |
|---|---|---|---|
| `HOME_RENDERER_ENV` | | `production` | `production`, `development`, `test`. 없으면 운영으로 본다(빠뜨린 설정으로 가짜 로그인이 켜지지 않게) |
| `HOME_RENDERER_HOST` | | `127.0.0.1` | 듣는 주소. 운영은 루프백에 둔다 |
| `HOME_RENDERER_PORT` | | `5331` | 듣는 포트 |
| `HOME_RENDERER_PUBLIC_ORIGIN` | 운영 | 개발 `http://localhost:<포트>` | 바깥 주소(`https://도메인`, 끝에 / 없이). 운영은 https만 |
| `HOME_RENDERER_APP_ORIGIN` | | 운영은 PUBLIC_ORIGIN | 로그인 뒤 돌아갈 앱 주소. 운영은 https만 |
| `HOME_RENDERER_ALLOWED_ORIGINS` | | 없음 | 쓰기 요청과 WebSocket을 더 받을 Origin(쉼표로 여럿) |
| `HOME_RENDERER_WEBVIEW_ORIGINS` | 앱 로그인 | 없음(꺼짐) | 웹뷰 앱의 Origin(쉼표로 여럿, 예: `capacitor://localhost,https://localhost`). 이 출처의 요청은 쿠키를 보지 않고 앱 세션 토큰으로만 인증한다(아래 '앱 로그인'). 웹 출처(PUBLIC·APP·ALLOWED)와 겹치면 시작하지 않는다. 운영은 http를 받지 않는다 |
| `HOME_RENDERER_WEBVIEW_REDIRECTS` | 앱 로그인 | 없음(꺼짐) | 앱 로그인 뒤 한 번 쓰는 코드를 돌려줄 앱 주소(쉼표로 여럿). 앱 빌드의 `HOME_RENDERER_LOGIN_REDIRECT`와 글자까지 같아야 한다. https(Universal Link·App Link, 권장) 또는 앱 스킴, 쿼리·# 없이. http는 개발의 루프백만. `WEBVIEW_ORIGINS`와 함께 정해야 켜진다 |
| `HOME_RENDERER_TRUST_PROXY` | | `0` | 앞단 머리글을 믿을지. 요청 제한이 볼 사용자 주소와 HTTPS 판단(1장)에 쓴다. `0`(없음): 믿지 않음(앞단 뒤에서는 모든 사람이 제한 하나를 함께 쓰고, HTTPS 판단은 앞단에 맡긴다). `1`~`10`: `X-Forwarded-For` 오른쪽에서 그 단수째 값과 `X-Forwarded-Proto`(Caddy 하나면 `1`). `cloudflare`: `CF-Connecting-IP`와 `CF-Visitor`만(이때 서버는 루프백에 묶고 cloudflared만 닿게 한다) |
| `HOME_RENDERER_LOGIN` | | `google` | `google` 또는 `fake`(시험용). 운영에서는 `fake`를 켤 수 없다 |
| `HOME_RENDERER_FAKE_LOGIN_REMOTE` | | 없음 | `1`이면 가짜 로그인을 루프백이 아닌 주소에 묶어도 켠다(휴대폰 시험). 운영에서는 무시되고 거절된다 |
| `HOME_RENDERER_FAKE_LOGIN_RATE` | | `30` | 가짜 로그인일 때만 분당 로그인 요청 한도를 바꾼다(앱 브라우저 시험이 크게 올린다). 그 밖에는 무시하고 늘 30이다 |
| `GOOGLE_CLIENT_ID` | google | | Google OAuth 클라이언트 id |
| `GOOGLE_CLIENT_SECRET` ★ | google | | Google OAuth 클라이언트 비밀 |
| `HOME_RENDERER_DB` | 운영 | 개발 `~/.home-renderer/server-dev.sqlite` | DB 파일 |
| `HOME_RENDERER_IMAGE_DIR` | 운영 | 개발 `~/.home-renderer/server-images` | 이미지 폴더 |
| `HOME_RENDERER_IMAGE_KEY` ★ | 권장 | 시작마다 새로 만듦 | 이미지 주소 서명 열쇠(base64url 32바이트 이상). 없으면 다시 시작할 때마다 앱이 이미지 주소를 다시 받는다 |
| `HOME_RENDERER_SPACE_GRACE_DAYS` | | `30` | 공간 삭제와 탈퇴의 유예(1~365일). 백업 보존보다 길어야 한다 |
| `HOME_RENDERER_REVERT_NOTICE_MS` | | `3000` | 되돌리기 예고 뒤 기다리는 시간(0~30000) |
| `HOME_RENDERER_DISK_MIN_FREE_MB` | | `1024` | 남은 디스크가 이보다 적으면 이미지 업로드와 집 옮기기를 507 `DISK_FULL`로 막는다 |

### 백업과 알림

| 이름 | 필수 | 기본 | 뜻 |
|---|---|---|---|
| `HOME_RENDERER_BACKUP_TARGET` | 운영 권장 | 없음 | 백업 대상. 절대 경로(폴더) 또는 `s3://버킷/접두어`(R2 자리. 아직 구현하지 않아 쓰면 거절한다). 없으면 운영 서버는 `BACKUP_UNCONFIGURED`를 알린다 |
| `HOME_RENDERER_BACKUP_S3_ENDPOINT` | | 없음 | S3 호환 주소(R2는 `https://<계정>.r2.cloudflarestorage.com`). 구현 때 쓴다 |
| `HOME_RENDERER_BACKUP_KEY` ★ | 대상이 있으면 | | 백업 암호화 열쇠(base64url 32바이트). `ops.ts keygen`으로 만든다 |
| `HOME_RENDERER_BACKUP_STATE_DIR` | | DB 폴더의 `backup-state` | 상태 파일(status.json)과 잠금, 임시 파일. 서버도 여기서 백업 상태를 읽는다 |
| `HOME_RENDERER_BACKUP_KEEP_HOURS` | | `48` | 모든 매시간 사본을 남기는 시간 |
| `HOME_RENDERER_BACKUP_KEEP_DAYS` | | `14` | 하루 하나씩 남기는 날 수. 유예(`SPACE_GRACE_DAYS`)보다 짧아야 한다 |
| `HOME_RENDERER_BACKUP_STALE_MINUTES` | | `120` | 마지막 성공이 이보다 오래되면 `BACKUP_STALE`을 알린다 |
| `HOME_RENDERER_HEARTBEAT_URL` ★ | 운영 권장 | 없음 | 바깥 감시(죽은 사람 스위치)의 신호 주소(예: Healthchecks의 `https://hc-ping.com/<uuid>`). https만 받는다. 아는 사람 누구나 '괜찮다'는 신호를 보낼 수 있으므로 비밀값으로 다룬다. `ops.ts heartbeat`만 읽고 서버와 다른 운영 명령은 읽지 않는다(7장) |

### AI(M4-3)

키가 없으면(그리고 로그인 자격을 켜지 않았으면) AI 경로만 `AI_DISABLED`(503)로 답하고 서버의 다른 기능은 그대로다. 브라우저는 키를 모르고 서버의 `/api/ai/*`만 부른다.

| 이름 | 필수 | 기본 | 뜻 |
|---|---|---|---|
| `ANTHROPIC_API_KEY` ★ | AI를 쓰려면 | 없음 | Claude API 키. 서버 환경 파일에만 둔다. 서버 시작 기록에는 켜졌는지(`"ai":"on"`)만 나온다. 바깥 운영 서버(Lightsail)는 이것만 쓴다 |
| `HOME_RENDERER_AI_AUTH` | | `api-key` | 자격. `sign-in`이면 키 대신 서버를 돌리는 사용자의 `ant auth login` 로그인 자격을 쓴다. **로컬·집 컴퓨터(macOS) 서버 전용**이다(9장). macOS가 아니면 시작을 거절해, 환경 파일을 Lightsail로 옮겨도 켜지지 않는다. `ANTHROPIC_API_KEY`와 함께 두거나 `ANTHROPIC_BASE_URL`이 있으면 시작을 거절한다. 켜면 시작 기록에 `"ai":"sign-in"`과 경고가 나온다 |
| `HOME_RENDERER_AI_USERS` | AI를 쓰려면 | 없음(아무도 못 씀) | AI를 쓸 수 있는 사람의 Google 로그인 sub(쉼표로 여럿). 처음에는 운영자 본인만 넣는다. 그 사람이 한 번 로그인한 뒤 `sqlite3 <DB> "SELECT subject FROM users WHERE email = '<메일>'"`로 찾는다. 목록에 없으면 `AI_FORBIDDEN`(403) |
| `HOME_RENDERER_AI_MONTHLY_USD` | | `10` | 서버 전체의 달마다 상한(달러, 소수 둘째 자리까지). 한국 날짜로 매달 1일 0시에 다시 찬다. 허용 사용자 3명까지를 가정한 값이다(M4-1 실측 뒤 사용자 결정) |
| `HOME_RENDERER_AI_USER_MONTHLY_USD` | | `3` | 사람마다의 달마다 상한. 실측으로 한 사람 한 달 보통 약 $1.3, 많을 때 약 $2.1이고, 작업마다 최대 비용(평면도 1회 약 $0.36)을 먼저 예약하므로 여유를 두었다 |
| `HOME_RENDERER_AI_MODEL_<기능>` | | `claude-sonnet-5-5` | 기능별 모델. 기능은 `FLOORPLAN`, `PHOTO`, `SCREENSHOT`, `PARTS`, `PAGE`. 가격표에 있는 모델만 받는다 |
| `HOME_RENDERER_AI_PRICE_FILE` | | ai 패키지의 가격표 | 가격표 JSON 파일(`version`, `source`, `models`). 공식 가격이 바뀌면 이 파일로 바꾼다 |
| `HOME_RENDERER_AI_KRW_PER_USD` | | 없음 | 원화 참고 표시의 환율. 없으면 원화를 보이지 않는다 |
| `HOME_RENDERER_AI_FAKE` | | 없음 | 개발 설정(`HOME_RENDERER_ENV=development`)에서 `1`이면 키 대신 바깥으로 요청하지 않는 가짜 전송과 시험 기능(`TEST_POINTS`, `TEST_SUGGEST`)을 쓴다. 앱 브라우저 시험용이며 운영 설정에서는 무시한다 |

- 작업을 시작할 때 그 작업의 최대 비용(최대 출력 기준, 형식 재요청 포함)을 예약하고, 끝나면 실제 비용으로 장부(`ai_ledger`)에 넣는다. 상한 확인과 예약이 한 트랜잭션이라 동시에 눌러도 넘지 않는다. 넘으면 `AI_BUDGET`(402)과 남은 금액, 다시 차는 시각을 돌려준다.
- 호출 중에 끊겨(취소, 시간 초과, 서버 재시작) 실제 비용을 모르면 예약한 최대 비용을 장부에 넣고 '비용 불확실'로 표시한다. 정확한 금액은 Anthropic 콘솔에서 확인한다.
- 작업은 서버 전체에서 하나씩 돈다(이미지 준비의 메모리). 기다리는 작업이 5개, 한 사람이 3개를 넘으면 `BUSY`(429)다.
- 보존: 결과 90일, 비용 장부 1년. 이 기기의 집에서 올린 분석 입력은 이미지 폴더의 `ai-inputs`에 두고 작업이 끝나면(성공, 실패, 취소) 바로 지운다. 작업에 쓰지 않은 입력은 한 시간 뒤 지운다. 탈퇴 정리는 작업·결과·입력을 지우고, 장부는 사람과의 연결만 끊어 서버 전체 합계에 남긴다.
- 기록(`ai.call`, `ai.job`)에는 기능, 모델, 결과 종류, 비용, 요청 id만 남고 키, 지시문, 이미지, 응답 내용은 남지 않는다.

### 상품 주소 가져오기(M4-12)

로그인한 사람이 상품 주소를 주면 서버가 그 페이지와 대표 이미지(최대 3장)를 직접 받아 라이브러리 양식 제안을 만든다(`POST /api/library/import`). 서버가 사용자가 준 바깥 주소에 연결하므로 **기본은 꺼짐**이다. 꺼져 있으면 `IMPORT_DISABLED`(503)로 답하고 바깥에 요청하지 않는다.

| 이름 | 필수 | 기본 | 뜻 |
|---|---|---|---|
| `HOME_RENDERER_PRODUCT_IMPORT` | | `off` | `on`이면 켠다. 서버 시작 기록에 `"productImport":"on"`이 나온다 |
| `HOME_RENDERER_FETCH_DENY` | | 없음 | 바깥 주소라도 거절할 IP 주소·CIDR 목록(쉼표나 공백으로 가름, 예: `121.134.5.6, 2001:2d8:1234::/48`). 주소 글, 이름 풀기의 답(하나라도 걸리면 거절), 넘겨준 곳 모두에 적용한다. 잘못된 항목(이름, 범위를 벗어난 길이, `/0` 등)이 있으면 가져오기가 꺼져 있어도 서버가 시작하지 않는다. 시작 기록의 `fetchDeny`가 항목 수다 |
| `HOME_RENDERER_PRODUCT_IMPORT_FAKE` | | 없음 | 개발 설정에서 `1`이면 바깥 사이트 대신 가짜 쇼핑몰 페이지를 읽는다. 앱 브라우저 시험용이며 운영 설정에서는 무시한다. 켜져 있는지는 앱이 `GET /api/library/import`(로그인 필요)로 묻는다 |

- 막는 것: http는 포트 80, https는 443만 받고 주소 안 사용자 정보는 거절한다. 이름을 직접 풀어 답이 모두 바깥 주소일 때만 검사한 그 주소로 연결한다(루프백, 사설, 링크 로컬과 클라우드 메타데이터, CGNAT, 멀티캐스트, 예약 대역, IPv6 ULA·링크 로컬, IPv4 사상·NAT64·6to4·Teredo 거절). 넘겨주기는 최대 3번, 매번 같은 검사. 페이지는 3MB·10초(압축을 푼 크기도 3MB), 이미지는 8MB·10초이고 풀기 전에 픽셀 수(4096×4096)를 본다. 가져오기 하나는 모두 합쳐 20초 안에 끝내고, 시간이 모자라면 남은 사진을 건너뛴다.
- 받은 이미지는 다시 그려 JPEG로 저장한다(메타데이터 없음, 긴 변 2048). 그 사람의 라이브러리 이미지가 되며, 하루 안에 가구에 넣지 않으면 이미지 정리가 지운다.
- robots.txt를 따르고(우리 이름은 `home-renderer`), 403·429와 봇 확인 화면은 '가져올 수 없음'과 스크린샷 안내다. 우회하지 않는다.
- 제한: 사람마다 한 시간에 30번, 같은 도메인(하위 도메인을 합침)은 모든 사람을 합쳐 페이지와 넘겨준 곳이 1분에 10번, 사진 요청이 따로 1분에 40번(robots.txt는 출처마다 한 시간 기억해 세지 않는다), 사람마다 동시에 1개, 서버 전체 3개. 넘으면 `RATE`·`BUSY`(429). 넘겨준 곳의 도메인이 제한에 걸리면 결과가 '잠시 뒤 다시'(`RATE`)이고, 사진은 건너뛰고 그 수를 알린다.
- 기록(`product.import`)과 DB(`product_imports`)에는 도메인과 결과 코드만 남는다. 주소의 경로·쿼리와 응답 본문은 남지 않는다. DB 기록은 30일 뒤 지우고 탈퇴하면 지운다.
- 집 컴퓨터 서버(9장)에서는 **켜지 않기를 권한다**(계획 5장 위험 6의 대비책대로 운영 서버(Lightsail)에서만 켠다). 위 검사는 내부 주소를 막지만, 다음은 막지 못한다.
  - 공유기 WAN 주소: 집 서버 자신의 공인 주소는 '바깥 주소'라 검사를 통과한다. 누구든 그 주소(또는 그 주소로 풀리는 이름)를 상품 주소로 주면 서버가 자기 집 공유기의 바깥 쪽으로 요청한다.
  - NAT 루프백(헤어핀): 공유기가 WAN 주소로 온 안쪽 요청을 되돌려 주면, 공유기 관리 화면(80·443)이나 포트 포워딩한 집 안의 기기에 닿는다. 상품 메타데이터가 없는 페이지(공유기 관리 화면이 그렇다)는 페이지 글(최대 6000자)이 가져오기 결과로 요청자에게 그대로 돌아가고, 그 밖에도 제목·대표 이미지·결과 코드로 무엇이 있는지 알 수 있다.
  - 서버 주소 노출: 가져오기를 요청한 사람이 자기 사이트 주소를 주면 그 사이트 기록에 집의 공인 IP가 남는다. Cloudflare Tunnel로 숨긴 집 주소가 드러난다.
  - 가벼운 프록시: 제한(사람마다 한 시간 30번 등) 안에서 다른 사이트에 집 IP로 요청을 보내게 할 수 있다. 상대 사이트가 집 IP를 막거나 신고할 수 있다.
- 집 컴퓨터에서 꼭 켜야 한다면 `HOME_RENDERER_FETCH_DENY`에 공유기 WAN 주소를 넣는다(IPv6를 쓰면 받은 접두사도, 예: `/56`). 집 WAN 주소는 바뀔 수 있으므로 바뀌면 고치고 다시 시작한다. 이 목록은 위의 처음 두 가지만 막는다. 서버 주소 노출과 프록시 사용은 켜 두는 한 남는다. 켤지는 사용자가 정한다.

### 앱 로그인(M5-13)

웹뷰 앱은 앱 안의 출처(`capacitor://localhost` 등)에서 열리므로 서버 쿠키를 쓸 수 없다. 앱은 시스템 브라우저에서 로그인하고, 서버는 한 번 쓰는 코드를 앱 주소로 돌려주며, 앱은 그 코드를 앱 세션 토큰으로 바꾼다.

1. 앱이 검증값과 state를 만들어 기기의 비밀값 저장소에 두고, 시스템 브라우저로 `GET /auth/app/start?challenge=<S256>&state=…&redirect=<허용한 앱 주소>`를 연다. 서버는 시도(10분)를 만들고 그 브라우저에 묶는 쿠키(`__Host-hr_app_login`)를 심는다.
2. `/auth/app/confirm`: 묶음 쿠키가 없는 브라우저는 거절한다. 로그인하지 않았으면 Google 로그인을 거쳐 돌아온다. 브라우저에 세션이 있어도 늘 "앱에 로그인할까요?"를 묻는다(남이 시작한 시도의 주소를 열게 하는 공격을 사용자가 알아챌 자리).
3. 확인하면 한 번 쓰는 코드(60초, 확인한 브라우저 세션에 매임)를 허용한 앱 주소로 보낸다. 취소하면 `error=access_denied`.
4. 앱이 `POST /auth/app/token`(앱 출처에서만)으로 코드와 검증값을 보내면 앱 세션 토큰(30일)을 준다. 코드는 한 번만 쓰이고, 검증값이 틀려도 써 버린다. 앱 토큰은 브라우저 세션과 다른 값이며 서로 바꿔 쓸 수 없다(`sessions.kind`).
5. 앱은 서버 요청에 `Authorization: Bearer <토큰>`을, WebSocket에는 하위 프로토콜 `home-renderer`, `home-renderer.token.<토큰>`을 붙인다. 토큰은 주소에 싣지 않는다. 앱 출처의 요청은 쿠키를 보지 않고, 앱 출처가 아닌 요청의 `Authorization`은 403 `BAD_ORIGIN`이다.

- 권한: 앱 토큰도 쿠키 세션과 같은 세션 표와 권한 함수를 거친다. 앱의 로그아웃은 그 토큰만, 모든 기기 로그아웃·탈퇴는 웹과 앱 세션을 모두 끝내고 열린 실시간 연결도 바로 닫는다. 구성원 회수도 같다. 한 사람의 앱 세션만 골라 끊는 화면은 아직 없다. 급하면 그 사람이 '모든 기기에서 로그아웃'을 하거나, 운영자가 `sqlite3 <DB> "DELETE FROM sessions WHERE kind = 'app' AND user_id = '<id>'"` 뒤 서버를 다시 시작한다(열린 연결은 다시 시작할 때 끊긴다).
- CORS: 앱 출처에만 `Access-Control-Allow-Origin: <그 출처>`를 주고 자격 증명(쿠키)은 허용하지 않는다. 예비 요청(OPTIONS)은 `authorization, content-type, x-image-sha256` 머리글을 받는다.
- `capacitor://localhost`, `https://localhost`는 같은 껍데기를 쓰는 모든 앱이 내는 출처다. 출처만으로는 아무것도 열리지 않고 토큰이 있어야 한다.
- 돌아올 주소: 앱 스킴은 같은 스킴을 등록한 다른 앱이 코드를 받을 수 있다. 정상 흐름의 코드는 PKCE 때문에 쓰지 못하지만, 남이 스스로 시작한 시도에서 스킴 쪽을 골라 피해자가 확인을 누르면 그 앱이 토큰을 얻을 수 있다. **운영에서는 Universal Link·App Link(https)만 넣는다.** 운영 설정에 https가 아닌 주소가 있으면 서버가 시작할 때 `config.warning`으로 경고한다. 그 도메인 연결 파일(`apple-app-site-association`, `assetlinks.json`)과 앱 쪽 연결은 서명 팀 ID·인증서 지문이 필요해 M5-15에서 둔다([앱 껍데기](mobile.md) 5장). 지금 Caddy는 `/app/callback`을 앱 정적 파일로 보낸다.
- 복구(5장)와 DB를 되돌리는 배포는 웹 세션과 함께 앱 세션, 앱 로그인 시도와 코드를 모두 지운다. 앱은 다음 요청에서 로그인하지 않은 상태가 되고 토큰을 지운다.
- 기록: `app-login.confirmed`, `app-login.ok`(사용자 id만), `app-login.rejected`(이유 코드만). 토큰·코드·state는 남기지 않는다.
- 앞단 접근 기록: 앱의 WebSocket은 토큰을 `Sec-WebSocket-Protocol` 머리글에 싣는다. Caddy 등 앞단의 접근 기록을 켤 때는 `Authorization`, `Cookie`와 함께 이 머리글도 가린다(Caddy는 앞의 둘만 기본으로 가린다). 지금 Caddyfile에는 접근 기록이 없다.

### 서버가 아닌 것

`HOME_RENDERER_SERVER`(앱 개발 서버의 프록시 대상), `HOME_RENDERER_MCP_PORT`, `HOME_RENDERER_APP_ORIGINS`, `HOME_RENDERER_CONFIG_DIR`(이 컴퓨터의 에이전트 연결 프로그램, [에이전트 연결 안내](agent-setup.md))는 운영 서버 설정이 아니다. 세션 수명(30일)과 로그인 시도 수명(10분)은 코드에 정해져 있다.

앱(웹뷰) 빌드는 `HOME_RENDERER_SERVER_ORIGIN=https://<서버 주소> pnpm --filter @home-renderer/app build:app`으로 `packages/app/dist-app/`에 만든다(M5-12). 이 값은 빌드할 때만 읽는 출처(https, 개발용으로 localhost http만 허용, 경로 없음)이고, 앱의 CSP `connect-src`와 앱 코드의 서버 주소에 들어간다. 앱 빌드에는 에이전트 연결이 없다. 서버 설정이 아니다.

`HOME_RENDERER_LOGIN_REDIRECT`(앱 빌드, M5-13)는 로그인 뒤 서버가 돌려보낼 앱 주소다. 없으면 `<서버 주소>/app/callback`이다. 서버의 `HOME_RENDERER_WEBVIEW_REDIRECTS`에 같은 글자로 넣는다. 앱 빌드를 일반 브라우저에서 시험하는 `pnpm --filter @home-renderer/app test:browser:app`은 앱을 `http://localhost:5352`, 서버를 `http://127.0.0.1:5353`에 띄우고 돌아올 주소를 `http://localhost:5352/`로 둔다(포트는 `APP_PORT`, `APP_SERVER_PORT`로 바꾼다). 이 시험에서 토큰은 탭의 sessionStorage(platform 웹 구현의 시험용 대용품)에 두며, 실제 앱은 iOS Keychain, Android Keystore로 암호화해 둔다(M5-14, [앱 껍데기](mobile.md)).

## 4. 배포와 되돌리기

### 배포

명령 하나로 한다. 배포할 커밋을 `src`에 가져온 뒤, 지금 버전의 운영 명령으로 실행한다(처음에는 `src`의 것).

```sh
cd /srv/home-renderer/src && sudo -u homerenderer git fetch && sudo -u homerenderer git checkout <태그 또는 커밋>
sudo -u homerenderer node /srv/home-renderer/current/packages/server/scripts/ops.ts deploy \
  --root /srv/home-renderer --git /srv/home-renderer/src --rev <태그 또는 커밋> --service systemd:home-renderer
```

하는 일:

1. `git archive`로 그 커밋을 `releases/<시각>-<커밋>`에 풀고 `pnpm install --frozen-lockfile`, 앱 빌드(`--app build`, 기본)를 한다. 다 만든 뒤에만 그 이름으로 보인다. 1GB 서버에서 빌드가 어려우면 집에서 `pnpm build`한 `packages/app/dist`를 올려 두고 `--app <그 폴더>`로 준다.
2. 서버를 멈춘다(`systemctl stop`. SIGTERM을 받은 서버는 방이 남은 일을 저장하고 닫는다).
3. DB를 `shared/deploy/db-before-<id>.sqlite`로 떠 둔다.
4. `current`를 새 release로 한 번에 바꾸고 서버를 시작한다. DB 변경은 서버가 시작하며 적용한다.
5. `/api/health`가 새 release id로 답할 때까지 기다린다(`--health-timeout`, 기본 60초). 이 기기 안에서 바로 부르므로 자세한 상태(release id)를 받는다(7장). 통과하면 `--stable-seconds`(기본 5초) 뒤에 프로세스가 살아 있고 다시 답하는지 한 번 더 본다(답은 같은 `--health-timeout`만큼 기다린다. 프로세스가 죽으면 바로 실패다). 뜨자마자 죽는 버전을 성공으로 치지 않기 위해서다. 그보다 늦게 죽는 버전은 systemd가 다시 띄우고(`Restart=on-failure`), 계속 죽으면 되돌리기로 돌아간다.
6. 실패하면 자동으로 되돌린다: 새 버전을 멈추고, DB 변경이 적용되었으면 떠 둔 DB로 돌아가고, 앞 버전으로 `current`를 바꿔 다시 시작한다. 종료 코드 1과 함께 "되돌렸다"고 알린다.

서버가 멈춘 몇 초 동안 편집하던 사람은 앱이 저절로 다시 연결하고, 그사이 한 편집(대기 묶음)을 다시 보내 확정받는다(M3-8). 자동 시험 `test/ops/deploy.test.ts`가 이것을 실제 배포 명령으로 확인한다.

release는 최근 5개와 지금·바로 앞 버전을 남기고, 떠 둔 DB도 최근 5개를 남긴다.

### 되돌리기

```sh
sudo -u homerenderer node /srv/home-renderer/current/packages/server/scripts/ops.ts rollback --root /srv/home-renderer --service systemd:home-renderer
```

- `--to <release>`가 없으면 지금 버전으로 오기 직전의 버전으로 간다. `releases` 명령이 목록을 보여 준다.
- DB 변경은 내리는 방법이 없다. 되돌릴 버전이 모르는 DB 변경이 DB에 있으면 명령이 종료 코드 3으로 멈추고 이유를 알린다. 그때 `--restore-db`를 더하면 그 버전에서 올라올 때 떠 둔 DB로 돌아간다. **그 배포 뒤의 편집은 사라진다.** 지금 DB는 `shared/deploy/db-at-rollback-<시각>.sqlite`로 남긴다.
- DB를 과거로 돌리면 백업 복구와 같이 세션을 모두 지우고 공유 링크와 에이전트 토큰을 모두 회수하며, 실시간 방을 새 세대로 연다(5장 복구의 3). 모두 다시 로그인하고, 소유자는 링크와 토큰을 새로 만든다. 열려 있던 편집 화면은 새 장면을 받고, 보내지 못한 편집은 파일로 보존된다.

## 5. 백업과 복구

### 백업이 하는 일

- 매시간 `ops.ts backup`이 돈다(timer). 서버를 멈추지 않는다.
- DB는 SQLite 온라인 백업으로 일관된 사본을 만들고 검사(quick_check)한 뒤 압축해 암호화한다.
- 이미지는 사본 DB에 있는 것 중 대상에 아직 없는 것만 올린다. 이미지 이름은 해시가 아니라 열쇠로 만든 HMAC이다.
- 암호화는 AES-256-GCM(인증 암호화)이고 대상 안의 이름을 함께 인증한다. 바뀌거나 바꿔치기한 파일은 풀리지 않는다.
- 목록(manifest)을 마지막에 올린다. 목록이 없는 사본은 끝나지 않은 것으로 보고 복구에 쓰지 않는다.
- 보존 기간이 지난 사본과, 남은 어느 사본에도 없는 이미지를 지운다.
- AI 작업·결과·비용 장부는 DB에 있어 함께 백업된다. 이 기기의 집에서 올린 분석 입력(`ai-inputs`)은 작업이 끝나면 지우는 임시 파일이라 백업하지 않는다.
- 결과를 `backup-state/status.json`에 남긴다. 서버가 이것을 읽어 알린다(7장).

### 보존 기간(정한 값)

최근 **48시간은 매시간 사본을 모두**, 그 앞 **14일은 (한국 날짜로) 하루에 하나**를 남긴다.

- 48시간: 주말 동안 알아채지 못한 사고(잘못된 배포, 실수로 지운 것)도 시간 단위로 되돌릴 수 있다.
- 14일: 탈퇴·공간 삭제 유예(30일)보다 짧아야 한다. 그래야 탈퇴 정리가 끝난 사람의 자료를 담은 사본이 모두 그 사람의 탈퇴 요청도 담고 있어, 복구해도 서버가 시작하며 정리를 다시 끝낸다. 소유자가 완전히 지운 사진도 최대 14일 뒤에는 백업에서 사라진다. 설정에서 유예보다 길게 주면 서버와 명령이 거절한다.
- 크기: DB 사본 62개 + 이미지 한 벌이다. 지인 몇 명 규모면 R2 무료 10GB 안으로 본다(추정).

### 손실 범위

최대 1시간(백업 간격)의 변경을 잃을 수 있다. 그 사이 열려 있던 편집 화면은 보내지 못한 편집을 파일로 보존한다.
AI 비용 장부도 그만큼 빠질 수 있어 복구한 달의 사용량이 실제보다 적게 보일 수 있다. Anthropic 콘솔의 사용량과 맞춰 본다. 복구한 서버가 시작하면 끝나지 않은 AI 작업은 '실패, 다시 시도 가능'이 된다.

### 복구(빈 서버)

1. 2장대로 새 서버를 설치한다. 환경 파일에는 **같은** `HOME_RENDERER_BACKUP_KEY`와 `HOME_RENDERER_BACKUP_TARGET`, 가능하면 같은 `HOME_RENDERER_IMAGE_KEY`를 넣는다. `HOME_RENDERER_DB`와 `HOME_RENDERER_IMAGE_DIR`는 비어 있어야 한다.
2. 코드를 배포한다(4장). 첫 배포는 빈 DB로 서버를 켜므로, 끝나면 멈추고 빈 DB와 이미지 폴더를 지운다.

   ```sh
   sudo systemctl stop home-renderer
   sudo -u homerenderer rm -rf /var/lib/home-renderer/db.sqlite /var/lib/home-renderer/db.sqlite-wal /var/lib/home-renderer/db.sqlite-shm /var/lib/home-renderer/images
   ```

3. 사본을 고르고 복구한다.

   ```sh
   cd /srv/home-renderer/current/packages/server
   sudo -u homerenderer node scripts/ops.ts snapshots --env-file /srv/home-renderer/shared/home-renderer.env
   sudo -u homerenderer node scripts/ops.ts restore --env-file /srv/home-renderer/shared/home-renderer.env --snapshot latest
   ```

   복구는 DB를 먼저 풀어 검사하고, 이미지를 넣은 뒤(해시 확인) DB를 마지막에 놓는다. DB나 이미지 폴더에 무엇이 있으면 거절한다. 중간에 실패하면(사본이 상했거나 열쇠가 다르거나 디스크가 찼다) 이번에 넣은 이미지를 치우고 끝내므로, 원인을 고친 뒤 같은 명령을 다시 돌리면 된다. 30일(유예)보다 오래된 사본은 `--allow-older-than-grace` 없이는 쓰지 않는다.

   백업 대상에 없는 이미지가 있으면 복구는 끝내되 경고를 내고 종료 코드 2로 끝난다(출력의 `missingImages`). 그 사진은 앱에서 '없는 사진'으로 보인다. 다른 사본에 있는지 `--snapshot`으로 확인하거나 소유자에게 다시 올리게 한다. 출력은 마지막에 "사본 시각 이후의 권한 변경은 되살아날 수 있으니 구성원을 다시 확인하라"고 알린다(아래).
4. 복구한 DB는 놓기 전에 다음을 한다(회수된 권한이 되살아나지 않게).
   - 세션(웹과 앱)과 로그인 시도, 앱 로그인 코드를 모두 지운다. 모두 다시 로그인한다.
   - 공유 링크와 에이전트 토큰을 모두 회수한다. 소유자가 새로 만든다.
   - 실시간 방의 세대를 올리고 클라이언트 기록을 지운다. 사본 뒤의 확정을 받은 탭이 서버보다 앞서 있어도 새 장면을 받고, 보내지 못한 편집은 파일로 보존하고, 다음 편집부터 확정받는다.
5. `sudo systemctl start home-renderer` 뒤 로그인해 집, 커밋, 사진이 보이는지 확인한다. 출력의 `pendingWithdrawals`(유예 중 탈퇴), `expiredWithdrawals`(시작할 때 정리될 탈퇴)를 기록해 둔다.

복구로 알 수 없게 되는 것(사용자에게 알린다):

- 사본 뒤에 한 편집, 커밋, 구성원 내보내기, 사진 완전 삭제, 탈퇴 요청과 탈퇴 취소는 사라진다. 사본은 최대 1시간 전이다. 소유자는 구성원 목록과 사진을 다시 확인한다.
- 탈퇴 유예 중인 사람은 사본의 유예 기한 그대로다. 유예 안에 다시 로그인하면 지금처럼 탈퇴가 취소된다. 기한이 지난 사람은 서버가 시작하며 정리한다.

### 복구 연습

달마다 한 번, 같은 서버의 다른 폴더와 포트로 복구해 본다(서비스 포트와 겹치지 않게).

```sh
umask 077; mkdir -p /tmp/hr-drill
cp /srv/home-renderer/shared/home-renderer.env /tmp/hr-drill/drill.env
# drill.env에서 HOME_RENDERER_DB=/tmp/hr-drill/db.sqlite, HOME_RENDERER_IMAGE_DIR=/tmp/hr-drill/images,
# HOME_RENDERER_BACKUP_STATE_DIR=/tmp/hr-drill/state, HOME_RENDERER_PORT=5399 로 바꾼다.
node /srv/home-renderer/current/packages/server/scripts/ops.ts restore --env-file /tmp/hr-drill/drill.env
node --env-file=/tmp/hr-drill/drill.env /srv/home-renderer/current/packages/server/src/main.ts   # 확인 뒤 Ctrl+C
rm -rf /tmp/hr-drill
```

자동 시험 `test/ops/restore.test.ts`가 같은 일을 이 컴퓨터에서 한다: 실제 서버로 집·이미지·편집·커밋·링크·토큰·탈퇴 요청을 만들고, 서버가 도는 중에 백업하고, 빈 폴더에 복구해 다시 띄운 뒤 로그인·집·커밋·작업본·이미지가 되고 예전 세션·링크·토큰은 안 되는 것을 본다.

## 6. 열쇠 보관

- `HOME_RENDERER_BACKUP_KEY`가 없으면 백업을 풀 수 없다. 서버를 잃으면 환경 파일도 함께 잃으므로 **서버 밖에 두 곳 이상** 둔다: 사용자의 암호 관리자, 그리고 종이나 오프라인 USB.
- 백업 대상(R2)의 접근 열쇠와 백업 열쇠를 같은 곳에 두지 않는다. 대상의 열쇠만 새면 암호문만 보이고, 백업 열쇠만 새면 대상에 닿지 못한다.
- `keygen`이 출력하는 열쇠 표시(16자)를 함께 적어 두면, 나중에 어느 열쇠인지 맞춰 볼 수 있다(복구는 다른 열쇠를 바로 알아본다).
- `GOOGLE_CLIENT_SECRET`은 Google Cloud 콘솔에서 다시 만들 수 있으므로 백업하지 않아도 된다. `HOME_RENDERER_IMAGE_KEY`는 잃어도 이미지 주소만 다시 받으면 된다.
- 열쇠를 바꿀 때: 새 열쇠와 새 대상(다른 폴더나 접두어)으로 바꾸고, 옛 열쇠는 옛 사본이 보존 기간(14일)으로 모두 사라질 때까지 보관한다.
- 환경 파일은 0600이고 저장소에 넣지 않는다(`.gitignore`의 `.env*`). 자동 시험 `test/ops/secrets.test.ts`가 저장소에 비밀값 모양이 없는지, 운영 설정의 서버 기록과 운영 명령 출력에 비밀값이 나오지 않는지 본다.

## 7. 알림

서버는 10분마다 다음을 확인하고, 새로 생기거나 풀린 알림을 바로, 계속되는 알림은 6시간마다 서버 기록(`journalctl -u home-renderer`)에 `ops.alert` 줄로 남긴다.

| 코드 | 뜻 |
|---|---|
| `BACKUP_FAILED` | 마지막 백업이 실패했다(이유는 기록과 status.json) |
| `BACKUP_STALE` | 마지막 성공이 120분보다 오래되었다(timer가 멈춘 경우 포함) |
| `BACKUP_NEVER` | 성공한 백업이 아직 없다 |
| `BACKUP_UNCONFIGURED` | 운영 서버에 백업 대상이 없다 |
| `BACKUP_MISSING_IMAGES` | DB에는 있는데 파일이 없어 백업하지 못한 이미지가 있다 |
| `DISK_LOW` | 남은 디스크가 기준(1024MB)보다 적어 업로드를 막았다 |

- 같은 코드가 `GET /api/health`의 `alerts`에도 나온다(`{"ok":true,"release":"…","alerts":[]}`). 이 자세한 상태는 프록시를 거치지 않고 이 기기 안에서 바로 부른 요청(`curl http://127.0.0.1:5331/api/health`, 배포의 건강 확인)에만 보인다. 바깥에서 부르면 `{"ok":true}`만 답한다(release id와 알림을 아무에게나 보이지 않기 위해서다). 자세한 문장은 기록에만 있다.
- 운영 명령으로도 볼 수 있다: `ops.ts alerts --env-file …`(알림이 있으면 종료 코드 1).
- 백업 명령은 실패하면 종료 코드 1로 끝나므로 systemd가 실패로 기록한다(`systemctl status home-renderer-backup`).

### 바깥 알림: 죽은 사람 스위치(M3-17h)

서버 기록과 `/api/health`는 운영자가 들여다봐야 보인다. 그래서 바깥 감시 서비스(예: Healthchecks.io)를 **죽은 사람 스위치**로 쓴다. 주기 실행(systemd timer, launchd)이 10분마다 `ops.ts heartbeat --env-file …`을 돌리고, 문제가 없을 때만 '괜찮다'는 신호를 보낸다. 정해진 시간 안에 신호가 오지 않으면 그 서비스가 운영자에게 메일 등으로 알린다. 서버나 기기가 통째로 죽어 아무것도 보내지 못해도 알림이 오는 것이 이 방식의 요점이다.

`heartbeat`가 하는 일:

1. 이 기기 안에서 바로 `/api/health`를 부른다(자세한 상태를 받는다). 답이 없으면 30초 동안 2초 간격으로 다시 묻는다(`--server-wait 초`). 배포·되돌리기가 서버를 몇 초 멈춘 사이에 실패를 보내지 않기 위해서다. 끝내 답이 없으면 `SERVER_DOWN`, 알림 코드가 없는 답(바깥용 `{"ok":true}`)이면 `SERVER_HEALTH_UNREADABLE`로 본다.
2. 위 표의 알림을 직접 본다(백업 상태 파일과 디스크). 서버는 10분마다 확인하므로 서버의 코드는 늦을 수 있다(예: 방금 성공한 백업에도 `BACKUP_NEVER`가 남아 있다). 이 명령이 볼 수 있는 코드는 직접 본 것을 따르고, 서버에서는 이 명령이 모르는 코드만 더한다.
3. 문제가 없으면 `HOME_RENDERER_HEARTBEAT_URL`을 부른다(GET, 본문 없음). 종료 코드 0.
4. 문제가 있으면 그 주소의 **실패 주소 `<주소>/fail`을 부른다**(POST, 본문은 알림 코드만, 한 줄에 하나). 종료 코드 1. 설정 오류(주소가 없거나 https가 아니거나 환경 파일이 틀림)도 신호를 보내지 않고 종료 코드 1로 끝난다. 이때는 `오류:`로 시작하는 줄이 나오고, 신호가 끊기므로 감시 서비스가 결국 알린다.
5. 바깥 주소에 닿지 못하면(10초 시간 제한, 네트워크 오류, 2xx가 아닌 응답) 종료 코드 4로 끝나고 이유(`timeout`, `network`, `http-<코드>`)만 출력한다. 다시 시도하지 않는다. 다음 차례가 보내고, 계속 닿지 않으면 감시 서비스가 '신호 없음'으로 알린다.

정한 것과 이유:

- **알림이 있으면 실패 주소를 부른다.** 부르지 않기만 해도 감시 서비스는 기간과 유예가 지난 뒤 알린다. 하지만 실패 주소를 부르면 유예를 기다리지 않고 바로 알리고, 다음 성공 신호에 '풀렸다'를 따로 알린다. 백업 오래됨처럼 이미 기다림을 거친 알림을 25분 더 늦출 까닭이 없다. 배포 중 잠깐 멈춘 서버로 헛알림이 가지 않게 1번에서 기다린다.
- 실패 본문에는 코드만 넣는다. 자세한 문장에는 경로나 오류가 들 수 있어 바깥으로 보내지 않는다. 자세한 것은 서버 기록과 `ops.ts alerts`로 본다.
- 주소는 https만 받는다(사용자 이름·암호가 든 주소도 거절). 다른 주소로 넘기는 응답은 따르지 않는다. 주소와 응답 본문은 기록과 명령 출력에 나오지 않는다(`test/ops/secrets.test.ts`, `test/ops/heartbeat.test.ts`). 감시 주소를 아는 사람은 거짓 '괜찮다'를 보낼 수 있으므로 백업 열쇠처럼 환경 파일(0600)에만 둔다. 새면 감시 서비스에서 주소를 새로 만든다.
- 감시 주소는 `heartbeat`만 읽는다. 주소가 틀리거나 바깥이 닿지 않아도 서버, 백업, 배포 같은 다른 운영 명령은 그대로 돈다(`check-env`는 틀린 주소를 알린다). 주기 실행도 백업과 따로 돈다.
- 자동 시험은 바깥 서비스를 부르지 않는다. 이 기기 안의 가짜 https 감시(시험마다 만든 자체 서명 인증서)와 주입한 fetch로 본다.

예시 파일(저장소의 `packages/server/ops-examples/`):

- Lightsail: `home-renderer-heartbeat.service`, `home-renderer-heartbeat.timer`(10분마다, 2장).
- 집 컴퓨터: `com.home-renderer.heartbeat.plist`(10분마다, 9장).

사용자가 할 일(바깥 쪽 설정, 10장의 승인 뒤):

1. Healthchecks.io(무료 등급) 계정을 만들고 감시(check)를 하나 만든다. **기간(Period) 10분, 유예(Grace) 15분** 이상으로 둔다. 유예가 짧으면 주기 실행이 30초쯤 늦거나 바깥 한 번 실패한 것도 알림이 된다. 알림을 받을 메일(또는 메신저)을 붙인다.
2. 그 감시의 ping 주소를 환경 파일의 `HOME_RENDERER_HEARTBEAT_URL`에 넣고 `ops.ts check-env`로 "바깥 감시 설정됨"을 확인한 뒤, 손으로 `ops.ts heartbeat --env-file …`을 한 번 돌려 감시 서비스에 신호가 왔는지 본다. 그다음 주기 실행을 켠다.
3. **`/api/health` 바깥 감시**를 따로 둔다. 죽은 사람 스위치는 서버 기기 안에서 보내므로, 기기와 서버는 멀쩡한데 바깥에서 닿지 않는 경우(Caddy·터널·DNS·인증서 문제)는 잡지 못한다. UptimeRobot 같은 무료 감시로 `https://<도메인>/api/health`가 200인지 5분마다 보게 한다(바깥에서는 `{"ok":true}`만 답한다).
4. 감시 서비스에서 한 번 일부러 알림을 받아 본다(예: 주기 실행을 잠깐 끄거나 손으로 `ops.ts heartbeat`를 서버가 꺼진 상태에서 돌린다).

## 8. 디스크가 부족할 때

- 남은 공간이 `HOME_RENDERER_DISK_MIN_FREE_MB`(기본 1024MB)보다 적으면 이미지 업로드와 집 옮기기의 장면 올리기를 본문을 읽기 전에 507 `DISK_FULL`로 막는다. 앱은 "서버 저장 공간이 부족해 … 편집은 계속할 수 있습니다"라고 알린다. 편집, 커밋, 메모는 그대로 받는다.
- 그래도 디스크가 가득 차 SQLite가 쓰지 못하면 방은 그 묶음을 확정으로 알리지 않고 방을 다시 연다. 앱은 그 편집을 대기로 들고 있다가 공간이 생기면 다시 보내 한 번만 확정받는다(`test/ops/disk.test.ts`).
- 백업은 DB 크기의 두 배와 64MB가 상태 폴더에 남아 있지 않으면 시작하지 않고 실패로 알린다.
- 할 일: `journalctl --vacuum-size=200M`, 오래된 `shared/deploy/*.sqlite`와 release 지우기, Lightsail 디스크 늘리기(승인 필요).

## 9. 집 컴퓨터 + Cloudflare Tunnel 시험

시험 기간에 집 컴퓨터(macOS)로 운영하는 방법이다. 2026-12-24에 가짜 로그인으로 처음 열었다(`https://homul.red-10-proto.xyz`, 터널 `homul`). 처음 한 번은 `cloudflared tunnel login`(사용자), `cloudflared tunnel create <이름>`, `cloudflared tunnel route dns <이름> <도메인>`을 한다. 도메인의 네임서버는 Cloudflare여야 한다.

1. 폴더와 환경 파일. 예: `~/home-renderer-run/shared/home-renderer.env`(0600).

   ```sh
   HOME_RENDERER_ENV=production
   HOME_RENDERER_HOST=127.0.0.1
   HOME_RENDERER_PORT=5331
   HOME_RENDERER_PUBLIC_ORIGIN=https://<도메인>
   HOME_RENDERER_TRUST_PROXY=cloudflare
   HOME_RENDERER_DB=/Users/<사용자>/home-renderer-run/data/db.sqlite
   HOME_RENDERER_IMAGE_DIR=/Users/<사용자>/home-renderer-run/data/images
   HOME_RENDERER_IMAGE_KEY=<base64url 32바이트>
   GOOGLE_CLIENT_ID=<…>
   GOOGLE_CLIENT_SECRET=<…>
   HOME_RENDERER_BACKUP_TARGET=/Volumes/<외장 디스크>/home-renderer-backup
   ```

   Google OAuth 클라이언트: Google Cloud 콘솔에서 프로젝트를 만들고 Google Auth Platform에서 브랜딩(앱 이름, 지원 메일, 승인된 도메인), 대상(게시 상태 '테스트', 테스트 사용자에 들어올 사람의 계정), 클라이언트(유형 '웹 애플리케이션', 승인된 리디렉션 URI `https://<도메인>/auth/callback`, JavaScript 출처는 필요 없음)를 차례로 만든다. 범위는 `openid email profile`뿐이라 Google 검토가 필요 없다. '테스트' 상태에서는 테스트 사용자만 로그인하므로 그 목록이 들어올 수 있는 사람의 목록이 된다. 처음 로그인할 때 '확인되지 않은 앱' 경고가 나오는 것은 정상이다. id와 비밀은 사용자가 환경 파일에 직접 넣는다(대화나 저장소를 거치지 않는다). 넣은 뒤 `ops.ts check-env`로 확인하고 `ops.ts deploy`로 다시 띄우면 `/auth/login`이 `accounts.google.com`으로 넘어간다. 가짜 로그인으로 만든 사람은 Google 계정과 다른 사람으로 본다.

   Google 로그인 전이라 가짜 로그인으로 시험하려면 `HOME_RENDERER_ENV=development`, `HOME_RENDERER_LOGIN=fake`로 둔다. 개발 설정은 앱 출처 기본값이 `http://localhost:5304`이므로 `HOME_RENDERER_APP_ORIGIN`도 공개 주소로 준다. 가짜 로그인은 아무나 아무 이름으로 들어오므로 터널을 연 동안에는 지인에게 주소를 주지 않는다.

2. 배포(서버를 직접 띄우는 방식):

   ```sh
   node packages/server/scripts/ops.ts deploy --root ~/home-renderer-run --source <저장소 폴더> --service process
   ```

   기록은 `~/home-renderer-run/shared/logs/server.log`에 쌓인다. 끄기: `kill -TERM "$(cat ~/home-renderer-run/shared/run/server.pid)"`.

3. 앱 정적 파일: 저장소에서 `pnpm build` 뒤 `pnpm --filter @home-renderer/app preview --host 127.0.0.1`(5304).

4. 터널(`~/.cloudflared/config.yml`). 서버 경로는 서버로, 나머지는 앱으로 보낸다.

   ```yaml
   tunnel: <터널 id>
   credentials-file: /Users/<사용자>/.cloudflared/<터널 id>.json
   protocol: http2
   ingress:
     - hostname: <도메인>
       path: ^/(api|auth)/|^/mcp$
       service: http://127.0.0.1:5331
     - hostname: <도메인>
       service: http://127.0.0.1:5304
       originRequest:
         httpHostHeader: 127.0.0.1:5304
     - service: http_status:404
   ```

   `protocol: http2`는 바깥 UDP(QUIC, 7844)를 막는 망에서 연결이 `failed to dial to edge with quic`로 되풀이 실패하기 때문에 넣는다. TCP로 붙는다.

   켜기: `cloudflared tunnel run <이름>`(터미널을 열어 둔다). 끄면 공개 주소가 530을 돌려준다.

   Cloudflare 대시보드에서 SSL/TLS의 "Always Use HTTPS"와 HSTS를 켠다. HSTS는 최대 기간 1개월로 시작하고, 같은 도메인을 다른 서비스가 쓰면 하위 도메인 적용과 preload는 끈다. 서버는 http 요청을 넘기지 않고 403(`HTTPS_REQUIRED`)으로 거절하며 앱 정적 서버도 넘기지 않으므로 넘기기 반복은 생기지 않는다. Web Analytics 자동 삽입은 앱의 CSP에 막혀 콘솔 오류만 남기므로 끈다. Cloudflare는 요청마다 받은 scheme을 `CF-Visitor`에 적어 넘기고(바깥에서 보낸 같은 이름의 머리글은 덮어쓴다), `cloudflare` 모드의 서버는 그것으로 HTTPS를 판단한다.

5. 백업: 저장소의 `packages/server/ops-examples/com.home-renderer.backup.plist`에서 `USERNAME`과 node 경로를 바꿔 `~/Library/LaunchAgents/`에 두고 `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.home-renderer.backup.plist`로 켠다. 매시 7분에 `ops.ts backup --env-file …`을 돌리고, 잠들어 놓친 차례는 깨어날 때 돌린다. 기록은 `shared/logs/backup.log`다. 끄기: `launchctl bootout gui/$(id -u)/com.home-renderer.backup`.
6. 바깥 감시 신호(7장): 환경 파일에 `HOME_RENDERER_HEARTBEAT_URL=<감시 주소>`를 넣고, `packages/server/ops-examples/com.home-renderer.heartbeat.plist`에서 `USERNAME`과 node 경로를 바꿔 `~/Library/LaunchAgents/`에 둔 뒤 `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.home-renderer.heartbeat.plist`로 켠다. 10분마다(그리고 켤 때 한 번) 돈다. 기록은 `shared/logs/heartbeat.log`이고 주소는 나오지 않는다. 끄기: `launchctl bootout gui/$(id -u)/com.home-renderer.heartbeat`. 컴퓨터가 잠들거나 꺼지면 신호가 끊겨 감시 서비스가 알린다. 그동안 바깥에서 서버에 닿지 못하므로 맞는 알림이다.
7. 주의: 절전을 끈다. Cloudflare가 조용한 연결을 끊어도 서버가 10초마다 보내는 tick과 앱의 다시 연결이 이어 준다.
8. AI 자격(선택): 집 컴퓨터 서버는 API 키 대신 `ant auth login` 로그인 자격을 쓸 수 있다. 서버를 돌리는 사용자로 직접 `ant auth login`을 한 뒤, 환경 파일에서 `ANTHROPIC_API_KEY`를 빼고 `HOME_RENDERER_AI_AUTH=sign-in`을 넣는다(3장 'AI(M4-3)'). 요금은 그 로그인 계정으로 난다. 월 상한과 허용 사용자(`HOME_RENDERER_AI_USERS`)는 키를 쓸 때와 같다. 로그인이 풀리거나 없으면 서버는 뜨지만 AI 작업이 실패하므로 다시 로그인한다. 이 설정은 Lightsail 같은 바깥 운영 서버에는 옮기지 않는다(macOS가 아니면 시작을 거절한다).

### 다른 Mac으로 옮기기

같은 터널, 도메인, Google 클라이언트를 그대로 쓰고 서버를 돌리는 Mac만 바꾼다. Cloudflare DNS와 Google Cloud 설정은 바꾸지 않는다.

1. **옛 Mac을 먼저 끈다.** 같은 터널을 두 Mac에서 띄우면 Cloudflare가 요청을 둘에 나눠 보내 서로 다른 DB를 번갈아 보게 된다. 옛 Mac에서 터널 터미널을 Ctrl+C로 끄고, 서버를 `kill -TERM "$(cat ~/home-renderer-run/shared/run/server.pid)"`로 끄고, 앱 `vite preview`도 끈다.
2. **데이터(옮길 때만).** 서버를 끈 뒤 옛 Mac에서 `sqlite3 ~/home-renderer-run/data/db.sqlite ".backup /tmp/homul-db.sqlite"`로 DB 사본을 만들고, 그 사본과 `~/home-renderer-run/data/images/` 폴더를 AirDrop이나 외장 디스크로 새 Mac의 `~/home-renderer-run/data/`(`db.sqlite`, `images/`)에 옮긴다. 개인 데이터이므로 클라우드 드라이브나 메신저로 보내지 않는다. 옮기지 않으면 새 Mac은 빈 DB로 시작하고, 같은 Google 계정으로 로그인하면 같은 사람이지만 집은 없다.
3. **새 Mac 준비.** Node 24(`.nvmrc`), pnpm, `brew install cloudflared`. 저장소를 받아 `pnpm install`.
4. **터널 자격.** 새 Mac에서 `cloudflared tunnel login`(도메인 선택) 뒤 `cloudflared tunnel token --cred-file ~/.cloudflared/<터널 id>.json homul`로 자격 파일을 다시 받는다. 터널 id는 `cloudflared tunnel list`로 본다. 위 4번의 `config.yml`을 새 Mac의 사용자 경로로 적는다. 새 Mac의 망이 UDP를 막지 않으면 `protocol: http2`는 빼도 되고, 넣어 두어도 문제없다.
5. **환경 파일.** `~/home-renderer-run/shared/home-renderer.env`(0600)를 1번 형식으로 새로 만든다. `HOME_RENDERER_DB`, `HOME_RENDERER_IMAGE_DIR`는 새 Mac의 사용자 경로로 바꾼다. `GOOGLE_CLIENT_ID`·`GOOGLE_CLIENT_SECRET`은 옛 파일에서 옮기거나(AirDrop 등, 대화나 저장소를 거치지 않는다) Google Cloud 콘솔의 클라이언트에서 다시 확인한다. `HOME_RENDERER_IMAGE_KEY`는 옛 값을 옮기면 앱의 이미지 주소가 그대로 맞고, 새로 만들어도 이미지 주소만 다시 받는다. `node packages/server/scripts/ops.ts check-env --env-file ~/home-renderer-run/shared/home-renderer.env`로 확인한다.
6. **띄우기.** 2번 배포(`ops.ts deploy … --service process`, DB 변경은 이때 적용된다), 3번 앱(`pnpm --filter @home-renderer/app build` 뒤 `preview`), 4번 터널(`cloudflared tunnel run homul`) 순서로 띄운다.
7. **확인.** `curl -s https://<도메인>/api/health`가 `{"ok":true}`이고, `curl -s -o /dev/null -w '%{redirect_url}\n' https://<도메인>/auth/login`이 `accounts.google.com`으로 시작하고, 브라우저에서 Google로 로그인해 데이터를 옮겼다면 집이 보이는지 본다. 끝나면 옛 Mac의 `~/.cloudflared/<터널 id>.json`과 환경 파일은 지워도 된다(다시 쓰려면 4·5번을 다시 한다).

## 10. 사용자 승인이 필요한 단계

계획 M3-17 기준 6에 따라 아래는 사용자가 승인한 뒤에 한다. 비용은 계획 2.10의 값이다.

1. 도메인 구입(연 $10~20 추정).
2. Cloudflare 계정과 Tunnel 만들기, DNS 연결(집 컴퓨터 시험).
3. Google Cloud에서 OAuth 클라이언트 만들기(로그인 동의 화면, 콜백 `https://<도메인>/auth/callback`). 집 PC 시험용으로 2026-12-24 만들었다(9장 1번).
4. AWS 계정과 결제, Lightsail 서울 1GB 인스턴스(월 $7), 고정 IP, 스냅샷(GB당 월 $0.05).
5. Cloudflare R2 버킷과 API 토큰, 그리고 S3 호환 대상 구현(`openTarget`의 `s3` 자리). 백업 사본을 외부 사업자로 보내기 시작하는 단계다.
6. 바깥 알림: Healthchecks.io(무료 등급) 계정과 감시 만들기, 기간·유예 정하기, ping 주소를 환경 파일에 넣기, 그리고 UptimeRobot 같은 무료 감시로 바깥에서 `/api/health` 보기(7장의 '사용자가 할 일'). 코드(`ops.ts heartbeat`)와 주기 실행 예시는 있다(M3-17h). 감시 주소를 넣고 주기 실행을 켜면 그때부터 10분마다 그 서비스로 신호(알림 코드 포함)가 나간다.
7. 첫 외부 배포(서버로 코드 복제, `pnpm install`이 npm 저장소에서 내려받음), DNS를 서버로 바꾸기, 지인 초대.

### 알림 수단(정한 것)

- **죽은 사람 스위치 + 건강 확인 감시**로 정했다(M3-17h, 7장). 서버 안의 timer가 `ops.ts heartbeat`를 돌려 서버가 살아 있고 알림이 없을 때만 감시 주소를 부르고, 알림이 있으면 실패 주소를 부른다. 서버가 통째로 죽어도 알림이 온다. 바깥에서 `/api/health`가 200인지는 따로 감시한다. 추가 비용 없음(추정).
- 메일 직접 발송(Resend)이나 메신저(Telegram 봇, Slack 웹훅)로 `AlertSink`가 보내는 방식은 쓰지 않는다. 서버가 죽으면 보내지 못하기 때문이다. 자세한 문장까지 받고 싶어지면 그때 `AlertSink`에 붙인다.
