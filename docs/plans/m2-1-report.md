# M2-1 선행 확인 보고서 (한글 PDF, 화면 밖 3D 이미지)

작성: M2-1 구현자, 2026-12-18. 시제품과 결과는 모두 이 폴더(`/private/tmp/claude-501/s/518723206075/scratchpad/m2-1/`) 안에 있고, 저장소에는 아무것도 넣지 않았다. 저장소(`.worktrees/m2-1`)는 읽기만 했다. `samples/`는 열지 않았다. 시험 장면은 `scene-core/fixtures/home`이다.

## 1. 결론

| 항목 | 권하는 방식 | 근거 요약 |
|---|---|---|
| M2-11 축척 PDF | **PDFKit 0.21.0** + **Pretendard Regular OTF(원본 그대로, 1,574,352B)**. 둘 다 PDF를 만들 때만 같은 출처에서 불러온다 | 크롬·WebKit·Node에서 글자, 용지, 축척이 모두 맞았다. 글자 모양도 두 가지 렌더러(pdf.js, macOS CoreGraphics)로 확인했다. 후보 중 번들이 두 번째로 작고(gzip 247KB), OTF와 TTF를 모두 받으며, 꾸준히 관리된다(최근 12개월 7회 릴리스, 마지막 2026-11-20) |
| M2-11 예비안 | @cantoo/pdf-lib 2.11.1 + @cantoo/fontkit 2.0.12 | 결과는 같다. 번들 gzip 419KB. @cantoo/fontkit은 2026-09에 처음 나온 패키지다 |
| 글꼴이 안 될 때 | 300dpi 이미지 PDF(1,024px 높이 띠 4장) | 크롬·WebKit에서 시험선 1,181px = 99.991mm. 글자 검색만 안 된다 |
| M2-8 화면 밖 이미지 | **화면 밖 캔버스 하나와 R3F 루트(`createRoot`) 하나를 만들어 계속 쓴다(방안 2, `captureShared`).** 보이는 화면과 같은 `Elements`, 같은 조명, `flat`(톤 매핑 없음)을 쓴다 | 두 브라우저에서 보이는 화면과 픽셀이 같다(차이 0). 50회 반복해도 보이는 화면의 컨텍스트가 끊기지 않는다. 매번 새로 만들고 해제하는 방안 1은 **WebKit에서 실패**한다 |
| 쓰면 안 되는 것 | pdf-lib 1.17.1 + @pdf-lib/fontkit 1.1.1 | 글자 추출 시험은 통과하지만 **실제 글자 모양이 빠진다**(아래 3.3). 2021-11 이후 릴리스가 없다 |

## 2. 재현 방법

모든 명령은 `export PATH="$HOME/.nvm/versions/node/v24.22.1/bin:$PATH"` 뒤에 이 폴더에서 실행한다. 패키지는 이 폴더의 `package.json`/`node_modules`에 `--ignore-scripts`로 설치했다(`npm install --ignore-scripts`). 스크립트는 `scripts/`에만 있다.

| 단계 | 명령 | 결과 파일 |
|---|---|---|
| 개발 서버(3D 시제품) | `scripts/serve.sh` (127.0.0.1:5391). 다른 포트는 `scripts/serve.sh --port 5401` | |
| 빌드(앱과 같은 CSP를 넣음)와 미리보기 | `node node_modules/vite/bin/vite.js build --config vite.config.mjs` 다음 `scripts/serve.sh preview` (5392). 다른 포트는 `--port 5402` | `dist/` |
| 장면을 JSON으로 | `node scripts/probe-scene.mjs` (5391 필요) | `out/home.json` |
| Node PDF(처리기×글꼴) | `node scripts/gen-node.mjs` (작업마다 따로 실행. 처리기가 잡을 수 없는 예외로 죽기 때문) | `out/pdf/*.pdf`, `out/glyphs/*.pdf`(글자만), `out/gen-node.json` |
| pdf.js로 다시 열어 확인 | `node scripts/verify.mjs` / `SRC=glyphs node scripts/verify.mjs` / `SRC=browser node scripts/verify.mjs` | `out/verify-*.json`, `out/render*/*.png` |
| 글자 모양 검사 | `node scripts/glyphcheck.mjs` (`SRC=glyphs` 검증 뒤) | `out/glyphcheck.json` |
| 브라우저 PDF(빌드+CSP) | `node scripts/test-pdf-browser.mjs chromium\|webkit [주소]` 다음 `node scripts/compare-renders.mjs` | `out/browser/*.pdf`, `out/pdf-browser-*.json`, `out/compare-renders.json` |
| 번들 크기 | `node scripts/bundle.mjs` | `out/bundle.json` |
| 글꼴 범위·크기 | `node scripts/fonts.mjs` | `out/fonts.json` |
| 3D 비교·반복·탭 | `node scripts/test-3d.mjs chromium\|webkit [주소] shared\|fresh` | `out/3d-<브라우저>-<방안>-*.png`, `-result.json` (개발 서버 결과 사본은 `out/3d-dev/`, 빌드+CSP 결과는 `out/3d-preview/`) |
| 진짜 뒤에 있는 탭(크롬) | `node scripts/bg-cdp.mjs [주소] shared\|fresh` | `out/3d-chromium-hidden-*-result.json` |
| 빠진 글자 | `node scripts/missing-glyph.mjs` | `out/missing-glyph-*.pdf/png` |

WebKit은 Playwright 1.64.0의 기본 경로로 떴다(`scripts/browsers.mjs`는 실패하면 `~/Library/Caches/ms-playwright/webkit-2359/pw_run.sh`로 다시 시도한다).

## 3. 한글 PDF

### 3.1 시험 도면

A3 가로(420×297mm), 1:50. 장면의 벽 17개(채운 다각형), 설비 6개(외곽선+이름), 방 이름 9개, 시험선(5,000mm), 축척 막대(0~5m), 제목 상자, 그리고 다음 글자 줄이다(`scripts/drawing.mjs`의 `TEXTS`).

- 받침: `닭볶음탕 앉았다 읽었다 값 넋 삶 흙 밟다 없다`
- 드문 글자(KS X 1001 2,350자 밖 포함): `똠 뷁 쀍 펲 햏 꽦 쓩 랖 걟 갌 뙠 쌰`
- 섞임: `거실 Living 3,600×4,200mm, 1:50, A3, W1800·D600·H850, (주방/식당) 12.5㎡ ~ 50%`
- 제목: `우리집 평면도 · 1층`, `축척 1:50 · A3 가로`, `2026-12-18`, `검토용, 100%로 인쇄`

### 3.2 확인 방법

1. **용지:** pdf.js `page.view`를 mm로 바꿔 420×297과 0.1mm 안인지.
2. **글자:** pdf.js `getTextContent`로 뽑은 글자에 위 29개 글자열이 모두 있는지(공백 무시).
3. **축척:** pdf.js 연산자 목록에서 변환 행렬(save/restore/transform)을 따라가며 수평선을 찾아 길이를 잰다. 기대값 100mm(283.4646pt), 허용 0.1mm.
4. **글자 모양:** 글자 추출은 ToUnicode 표만 보므로 모양이 빠져도 통과한다. 그래서 글자만 남긴 PDF를 같은 글꼴 **전체**를 넣은 기준 PDF와 함께 pdf.js로 150dpi로 그리고, 글자 칸마다 검은 화소 수의 비율을 비교했다(0.85~1.15 밖이면 실패). 눈으로도 보았고(`out/montage-a.png`, `out/montage-browser.png`), macOS CoreGraphics(`sips`)로도 다시 그렸다(`out/crop-coregraphics.png`).

### 3.3 결과 (Node에서 생성. 크기는 바이트)

| 처리기 + 글꼴 | PDF 크기 | 용지 | 글자 추출 | 시험선 | 글자 모양(최저 비율) | 판정 |
|---|---|---|---|---|---|---|
| **PDFKit 0.21.0 + Pretendard OTF** | 40,388 | 420×297 | 29/29 | 100.0000mm | 0.967 | 통과 |
| PDFKit + Pretendard TTF | 17,215 | 맞음 | 29/29 | 100.0000 | 0.968 | 통과 |
| PDFKit + Noto Sans KR OTF | 48,421 | 맞음 | 29/29 | 100.0000 | 0.882 | 통과 |
| @cantoo/pdf-lib 2.11.1 + @cantoo/fontkit + Pretendard OTF | 41,107 | 맞음 | 29/29 | 100.0000 | 0.967 | 통과 |
| @cantoo/pdf-lib + Pretendard TTF | 17,249 | 맞음 | 29/29 | 100.0000 | 0.968 | 통과 |
| @cantoo/pdf-lib + Noto OTF | 49,767 | 맞음 | 29/29 | 100.0000 | 0.882 | 통과 |
| jsPDF 4.2.1 + Pretendard TTF (OTF는 받지 않음) | 111,654 | 맞음 | 29/29 | 100.0000 | 0.969 | 통과 |
| **pdf-lib 1.17.1 + @pdf-lib/fontkit 1.1.1 + Pretendard TTF** | 15,902 | 맞음 | 29/29 | 100.0000 | **0**(28개 줄 실패) | **실패: 글자 모양 빠짐** |
| pdf-lib 1.17.1 + Noto OTF | 48,084 | 맞음 | 29/29 | 100.0000 | **0.051**(21개 줄 실패) | **실패**. CoreGraphics에서는 엉뚱한 라틴 글자로 보인다 |
| pdf-lib 1.17.1 + Pretendard OTF | 만들지 못함 | | | | | `Not a CFF Font` |
| pdf-lib 1.17.1 + Pretendard WOFF2 | 만들지 못함 | | | | | **잡을 수 없는 비동기 예외로 프로세스가 죽음**(`RangeError: Index out of range`, fontkit 내부 setTimeout) |
| @cantoo/pdf-lib + WOFF2 | 만들지 못함 | | | | | `RangeError`(잡힘) |
| harfbuzz로 미리 일부만 남긴 글꼴 + pdf-lib/cantoo(subset 끔) | 24,578~29,834 | 맞음 | **실패**(6~8줄 못 뽑음) | 100.0000 | 0.969~1 | 실패: 글자 검색·복사 깨짐, `:`·`×`·`~` 뒤 간격 틀어짐 |
| harfbuzz 미리 남김 + jsPDF | 20,496 | 맞음 | 29/29 | 100.0000 | 0.969 | 통과(하지만 wasm 277KB gzip이 더 든다) |
| Noto Sans KR 가변 TTF(`[wght]`) | 15,020~107,601 | 맞음 | 29/29 | 100.0000 | | **부적합:** 기본 인스턴스가 Thin(wght 100)이라 아주 가늘게 나온다(`out/crop-noto.png`) |

시험선은 모든 벡터 PDF에서 x 20.0000→120.0000mm, 종이 위에서 220.0000mm, 길이 100.0000mm였다(pdf.js가 좌표를 Float32로 주므로 소수 넷째 자리까지).

### 3.4 브라우저에서 생성 (빌드 결과 + 앱과 같은 CSP)

`dist/pdf.html`에 앱 `vite.config.ts`의 CSP(에이전트 주소만 뺌)를 그대로 넣었다. 처리기와 글꼴은 `import()`와 같은 출처 `fetch`로만 불러왔다.

| 작업 | Chromium | WebKit | 비고 |
|---|---|---|---|
| PDFKit + Pretendard OTF | 68ms, 41,201B | 82ms, 41,201B | Node 결과와 pdf.js 렌더가 픽셀까지 같음(차이 0) |
| @cantoo/pdf-lib + Pretendard OTF | 106ms, 41,107B | 118ms, 41,107B | 같음(차이 0) |
| jsPDF + Pretendard TTF | 91ms, 111,654B | 115ms, 111,654B | 같음(차이 0) |
| 300dpi 이미지 PDF(@cantoo/pdf-lib로 넣음) | 741ms, 197,891B | 1,314ms, 203,543B | 용지 420×297, 시험선 1,181px = 99.991mm |
| 300dpi 이미지 PDF(PDFKit로 넣음) | 806ms, 198,091B | 1,341ms, 203,741B | 같음 |

- 콘솔 오류·경고 0건, CSP 위반 0건, 외부 요청 0건(두 브라우저).
- 이미지 PDF: 4961×3508px를 높이 1,024px 띠 4장으로 나누었다(iOS 캔버스 넓이 한도 약 1,677만 화소를 넘지 않게. 한 장이면 1,740만 화소다). 띠를 그릴 때 화소 수로 크기를 정하므로 그림의 폭은 420.031mm이고 오른쪽 0.03mm가 용지 밖이다. 축척은 바뀌지 않는다. 이미지 PDF는 글자 검색이 안 되며(글자 추출 0/29), 벡터와 렌더 차이는 경계 화소 약 1%다.
- PDFKit 브라우저 빌드는 표준 글꼴 자료가 없어, 생성자에 `font: 글꼴바이트`를 주지 않으면 `Standard font "Helvetica" is not registered`로 실패한다(`registerStdFonts`를 쓰거나 우리 글꼴을 기본으로 준다).

### 3.5 글꼴에 없는 글자 (M2-11 3번)

- Pretendard에는 이모지와 한자가 없다(`家 韓 國 金` 모두 없음). 현대 한글 11,172자와 `㎡ × → · ~`는 있다. Noto Sans KR OTF는 한자는 있고 이모지는 없다.
- PDFKit과 @cantoo/pdf-lib 모두 **오류 없이 빈 네모(.notdef)로 넣는다**(`out/missing-crop.png`). 그러므로 그리기 전에 찾아야 한다.
- 찾는 방법은 확인했다: `fontkit`의 `create(bytes).hasGlyphForCodePoint(cp)`가 `😀 家 具`를 정확히 골라냈다. PDFKit이 같은 `fontkit` 3.1.1을 import하므로 앱 번들에 추가되는 크기는 없다(같은 패키지로 묶인다. 실측은 하지 않음).
- 빠진 글자를 다른 방법으로 그리는 것(그 부분만 캔버스 이미지로)은 **시제품으로 만들지 않았다.** M2-11에서 정한다.

### 3.6 번들과 유지보수

번들 크기는 처리기마다 `vite 8.4.4` 라이브러리 빌드(압축함)로 쟀다(`bundle-entries/`, `out/bundle.json`). 모두 `import()`로 나중에 불러오므로 첫 화면 크기는 늘지 않는다.

| 처리기 | 라이선스(전이 의존성 포함) | 최신/릴리스일 | 최근 12개월 릴리스 | 번들 raw / gzip / brotli (라이브러리 단독 빌드. 앱 빌드 안의 pdfkit 청크는 vite 보고로 224KB gzip이라 이 표가 더 보수적이다) | 한글 글꼴 일부만 넣기 |
|---|---|---|---|---|---|
| **pdfkit** | MIT. 의존성 fontkit, fflate, @noble/ciphers, @noble/hashes, brotli, dfa, restructure, unicode-properties, unicode-trie, linebreak, png-js 모두 MIT | 0.21.0 / 2026-11-20 | 7 | 793KB / **247KB** / 211KB | 됨(OTF, TTF) |
| @cantoo/pdf-lib + @cantoo/fontkit | MIT(culori, fflate, node-html-better-parser, html-entities MIT, tslib 0BSD). fontkit 쪽 brotli, dfa, restructure MIT | 2.11.1 / 2026-09-15, fontkit 2.0.12 / 2026-09-11 | 21 / 9 (@cantoo/fontkit은 2026-09-09 첫 배포) | 1,189KB / 420KB / 355KB | 됨(OTF, TTF) |
| jspdf | MIT(@babel/runtime, fflate, fast-png, iobuffer, @types/pako MIT, pako MIT AND Zlib). 선택 의존성 html2canvas·canvg는 MIT, dompurify는 MPL-2.0 OR Apache-2.0. 우리 쓰임에서는 불러오지 않는다 | 4.2.1 / 2026-03-17 | 4 | 핵심 550KB / 142KB (html 기능용 지연 청크 115KB gzip은 쓰지 않으면 안 불러옴) | 됨(TTF만). 글꼴을 base64 문자열로 넘겨야 한다 |
| pdf-lib + @pdf-lib/fontkit | MIT(@pdf-lib/standard-fonts, @pdf-lib/upng MIT, pako MIT AND Zlib, tslib 0BSD) | 1.17.1 / 2021-11-06, fontkit 1.1.1 / 2020-11-28 | 0 | 1,336KB / 520KB / 426KB | **글자 모양 빠짐** |
| 이미지 PDF 전용(@cantoo/pdf-lib) | MIT | | | 685KB / 258KB | 해당 없음 |
| 이미지 PDF 전용(pdf-lib) | MIT | | | 502KB / 183KB | 해당 없음 |
| harfbuzzjs(hb-subset wasm) | MIT | 1.6.4 / 2026-10-22 | 26 | wasm 684KB / 277KB | 미리 남기기만. CSP의 `wasm-unsafe-eval`로 돈다(브라우저에서는 실행하지 않음) |
| pdfjs-dist(시험에만) | Apache-2.0 | 6.5.438 / 2026-11-01 | 11 | 앱에 넣지 않음 | |

### 3.7 글꼴

크기는 바이트. gzip -9, brotli 기본값. "남긴 크기"는 harfbuzz(subset-font 2.10.0)로 잘라 본 값이다.

| 글꼴 | 라이선스 | 원본 | gzip / brotli | 한글 11,172 / KS X 1001 2,350 | 없는 글자 | 남긴 크기: KS 2,350+ASCII+기호 (sfnt / woff2) | 남긴 크기: 11,172+ASCII+기호 (sfnt / woff2) |
|---|---|---|---|---|---|---|---|
| **Pretendard Regular OTF** (npm `pretendard` 1.3.9, 2023-11-05) | OFL-1.1, **예약 글꼴 이름 "Pretendard"** | 1,574,352 | 1,051,612 / 800,972 | 11,172 / 2,350 | 이모지, 한자 | 360,916 / 191,300 | 1,273,284 / 670,940 |
| Pretendard Regular TTF | 같음 | 2,725,828 | 1,180,876 / 878,458 | 같음 | 같음 | 442,108 / 177,240 | 2,172,476 / 612,896 |
| Pretendard Regular WOFF2 | 같음 | 765,892 | | 같음 | | PDF 처리기가 못 읽음 | |
| Noto Sans KR Regular OTF (notofonts/noto-cjk `SubsetOTF/KR`) | OFL-1.1, 예약 이름 "Source" | 4,644,748 | 3,751,195 / 3,179,143 | 11,172 / 2,350 | 이모지 | 406,268 / 256,656 | 1,689,880 / 1,018,948 |
| Noto Sans KR 가변 TTF (google/fonts) | 같음 | 10,414,588 | 5,365,531 / 4,306,028 | 같음 | 이모지 | 기본이 Thin이라 부적합 | |

PDF 안에 들어가는 것은 쓴 글자만이다(Pretendard OTF로 이 도면 전체가 약 40KB).

**권장:** Pretendard OTF **원본을 고치지 않고** 앱 자산으로 두고, PDF를 만들 때 같은 출처에서 받는다(전송은 brotli 약 0.8MB, gzip 약 1.05MB). 미리 잘라 작게 만들면 아래 4번의 이름 조건이 생긴다.

## 4. 사용자에게 물어야 할 라이선스 조건

1. **글꼴 고지(OFL-1.1):** 앱에 글꼴 파일을 넣으면 저작권 문구, 라이선스 고지, 라이선스 전문을 함께 배포해야 한다(OFL-FAQ 1.20). 앱의 라이선스 고지(`app/build/licenses.ts`)는 npm 패키지를 모으므로, 글꼴 파일을 따로 넣으면 고지에 직접 추가해야 한다. Pretendard 저작권 문구: `Copyright (c) 2021, Kil Hyung-jin (https://github.com/orioncactus/pretendard), with Reserved Font Name Pretendard.` (`fonts/Pretendard-LICENSE.txt`).
2. **PDF에 일부만 넣기:** OFL-FAQ 1.12에 따르면 문서에 글꼴 전체나 일부를 넣어도 되고, 그때는 수정·재배포 제한이 적용되지 않는다. 만들어진 PDF의 라이선스도 바뀌지 않는다(1.13). 추가 조건은 없다.
3. **예약 글꼴 이름(RFN):** 글꼴 파일을 미리 잘라 작게 하거나(예: KS X 1001만) 형식을 바꿔(WOFF2 등) 앱에 넣으면 변경본이 되며, "Pretendard"라는 이름을 쓸 수 없다(OFL-FAQ 1.21, 2.6). 그래서 **원본을 그대로 넣는 것을 권한다.** Noto Sans KR은 예약 이름이 "Source"뿐이라 이름 문제는 작다. 사용자가 정할 것: (가) Pretendard 원본 OTF를 넣는다(권장, 약 1.6MB 자산) (나) Noto Sans KR OTF를 넣는다(4.6MB, 한자 있음) (다) 잘라서 넣고 이름을 바꾼다.
4. **처리기:** PDFKit와 의존성은 모두 MIT다. 조건은 저작권·허가 문구를 함께 배포하는 것뿐이며, 기존 npm 라이선스 고지 방식으로 처리된다. jsPDF를 고르면 선택 의존성 dompurify(MPL-2.0 OR Apache-2.0)가 설치된다. 우리 쓰임에서는 불러오지 않는다.
5. 글꼴은 `pretendard` npm 패키지(압축 풀면 97MB)로 받기보다 OTF 한 파일만 저장소에 두는 편이 가볍다. 어느 쪽으로 할지는 main thread가 정한다.

## 5. 화면 밖 3D 이미지

### 5.1 방식

`web/capture.tsx` (시제품). 저장소의 `renderer-3d/src`의 `Elements`, `buildLevelModel`, `fieldOfView`, `pivotDistance`, `BACKGROUND`를 그대로 import했다. 조명은 `SceneView` 안의 `Lights`가 export되지 않아 같은 값을 복사했다(M2-8에서 한 곳에서 내보내야 한다). 카메라는 `CameraRig.place()`와 같은 계산이다.

- R3F `createRoot(캔버스)` + `configure({ flat: true, frameloop: 'never', dpr: 1, size, gl: { antialias: true, preserveDrawingBuffer: true } })`. 그리고 `gl.render` → `canvas.toBlob`.
- **`createRoot`는 `<Canvas>`와 달리 `extend(THREE)`를 하지 않는다.** 빠뜨리면 `Color is not part of the THREE namespace` 오류가 나고, 오류가 약속(promise)을 끝내지 않아 **함수가 영원히 기다린다.** 시제품에서는 오류 경계(Boundary)로 거절하게 했다.
- 방안 1 `captureFresh`: 매번 캔버스와 루트를 만들고 `root.unmount()`(R3F 9.8.2는 이때 `dispose`와 `forceContextLoss`를 한다).
- 방안 2 `captureShared`: 캔버스와 루트 하나를 계속 쓰고, 부를 때마다 크기만 다시 정한다. 끝나면 `root.render(null)`로 기하를 비운다. 동시에 부르면 차례로 처리한다.
- 크기 한도: `min(MAX_TEXTURE_SIZE, MAX_RENDERBUFFER_SIZE)`보다 크면 거절한다(Chromium 8,192, WebKit 16,384). 한도+1은 "최대 …px까지 만들 수 있습니다."로 거절했고, 4096×3072는 성공했다(Chromium 378ms, WebKit 182ms).

### 5.2 결과 (800×600, 기기 배율 1, 시점 두 개: 궤도 / 1인칭)

| 시험 | Chromium 방안 2 | WebKit 방안 2 | Chromium 방안 1 | WebKit 방안 1 |
|---|---|---|---|---|
| 보이는 화면 스크린샷 대 화면 밖 이미지(궤도, 1인칭) | 차이 0 / 0 | 차이 0 / 0 | 0 / 0 | 0 / 0 |
| 3D 화면이 없는 페이지(캔버스 0개)에서 만든 것 대 보이는 화면 | 차이 0 | 0 | 0 | 0 |
| 만든 뒤 보이는 화면이 바뀌었나(전후 스크린샷) | 차이 0 | 0 | 0 | 0 |
| 대조군: 톤 매핑을 일부러 ACES로 | 평균 4.21, 56% 화소 >2 | 4.21, 56% | 같음 | 같음 |
| 50회 반복 시간(400×300) | 623ms | 577ms | 8,274ms | 810ms |
| 50회 뒤 보이는 화면의 컨텍스트 끊김 | 0 | 0 | 0 | **1(끊김)** |
| 50회 뒤 보이는 화면 다시 그림 대 이전 | 차이 0 | 0 | 0 | **평균 16.6, 31% 화소 >16** |
| 대조군: 해제하지 않고 50회 | | | 끊김 1, "Too many active WebGL contexts" | 끊김 1 |
| rAF를 막은 상태(숨은 탭 흉내)에서 만들기 | 끝남, 차이 0 | 끝남, 차이 0 | | |

- **WebKit은 `forceContextLoss`로 해제한 컨텍스트도 개수에 넣는다.** 방안 1은 16개쯤에서 "There are too many active WebGL contexts on this page, the oldest context will be lost."가 나고 **보이는 3D 화면이 끊긴다.** 방안 2는 페이지에 컨텍스트를 하나만 더 쓰므로 생기지 않는다. 같은 이유로 `SceneView`의 `hasWebGL()` 검사(다시 시도할 때마다 컨텍스트를 하나 만든다)도 WebKit에서는 개수에 쌓인다. 고칠 대상인지는 확인하지 않았다.
- 빌드 결과(CSP 포함, 5392)에서도 방안 2의 결과가 같았다(`out/3d-preview/`).
- Playwright headless Chromium은 SwiftShader(소프트웨어 GPU)를 쓰므로 시간은 참고만 한다.

### 5.3 뒤에 있는 탭

- Playwright는 탭을 숨길 수 없다(다른 탭을 앞으로 보내거나 창을 최소화해도, 백그라운드 억제 옵션을 빼도 `visibilityState`가 `visible`이었다).
- 그래서 Playwright가 받아 둔 Chrome for Testing(chromium-1248)을 headless로 직접 띄우고 CDP로 다른 탭을 앞으로 보냈다(`scripts/bg-cdp.mjs`). 이때 `visibilityState`는 `hidden`, rAF는 3초 동안 오지 않았다.
  - 방안 2: 숨은 탭에서 만드는 데 124ms. 같은 브라우저에서 앞에 있을 때 만든 것과 차이 0. 20회 반복 1,198ms, 끊김 0.
  - 방안 1: 224ms, 차이 0. 20회 2,244ms, 끊김 0.
- **WebKit의 진짜 숨은 탭은 확인하지 못했다**(Playwright로 숨길 수 없고 CDP가 없다). rAF를 막은 흉내 시험은 통과했다. 캡처 경로가 rAF를 쓰지 않으므로(방안 2는 타이머도 쓰지 않는다) 숨은 탭에서도 될 것으로 보지만 **가정**이다.

### 5.4 M2-8에 권하는 구현

1. renderer-3d가 `captureScene({ scene, levelId, mode, viewpoint, width, height }) → Promise<Blob>`를 내보낸다. 모듈 안에 화면 밖 캔버스와 R3F 루트를 하나만 두고 계속 쓴다(방안 2). 부름은 차례로 처리한다.
2. 보이는 화면과 같은 부품(`Elements`, `Lights`, 배경, `flat`)을 쓰고, 선택은 `null`, 궤도에서는 천장을 숨긴다. `Lights`와 카메라 배치(`place`)는 SceneView와 함께 쓰도록 꺼낸다.
3. `extend(THREE)`와 오류 경계를 넣어, 실패하면 거절한다. 렌더 뒤 `isContextLost()`면 실패로 처리한다. 빈 이미지를 성공으로 돌려주지 않는다.
4. 시제품은 준비 완료를 `useLayoutEffect`로 알리므로 장면이 동기로 다 만들어진다고 가정한다. 가구 사진 텍스처나 Suspense처럼 비동기로 불러오는 자원이 생기면, 다 불러온 뒤에 그린다(덜 그려진 이미지를 성공으로 돌려주지 않는다. M2-8 6번). 이번 장면에는 해당이 없어 시험하지 않았다.
5. 화면 밖 캔버스에서 `webglcontextlost`가 오면 루트를 버리고 다음에 새로 만든다(시제품에 넣었으나 이 경로는 시험하지 않았다).

## 6. 위험과 확인하지 못한 것

| 위험 | 상태 | 대응 |
|---|---|---|
| iOS Safari의 WebGL 컨텍스트 수 한도, 메모리 | **실기기 미확인.** 데스크톱 WebKit에서는 방안 1이 실패했다 | 방안 2로 컨텍스트를 하나만 더 쓴다. M2-9의 실제 휴대폰 확인 때 함께 본다 |
| WebKit의 진짜 숨은 탭 | 미확인(흉내만 통과) | MCP 캡처 실패 시 "3D 화면을 열어 달라"는 안내(계획 5장 2번 대안) |
| iOS 캔버스 넓이 한도 | 이미지 PDF는 띠로 나눠 피했다. 3D 이미지는 기기 한도만 검사한다 | M2-8 6번의 거절에 화소 수 한도(약 1,677만)도 넣는 것을 권한다 |
| 글꼴에 없는 글자가 빈 네모로 들어감 | 두 처리기 모두 오류 없이 넣는다(확인) | fontkit `hasGlyphForCodePoint`로 미리 찾는다(확인). 대체 그리기는 M2-11에서 |
| 글자 추출만으로는 깨진 PDF를 못 잡음 | pdf-lib 1.17.1이 그 예다 | M2-11 시험에 글자 모양 비교(기준 PDF와 잉크 비율, 또는 렌더 픽셀)를 넣는다 |
| @cantoo/fontkit이 새 패키지 | 2026-09 첫 배포 | PDFKit을 기본으로 한다 |
| PDFKit 브라우저 빌드의 표준 글꼴 | 생성자에 `font`를 주지 않으면 실패(확인) | 처음부터 우리 글꼴을 준다 |
| 글꼴 자산 크기 | Pretendard OTF 1.57MB(brotli 0.8MB) | PDF를 만들 때만 받는다. 캐시는 브라우저에 맡긴다 |
| 처리기 비동기 예외 | pdf-lib+fontkit은 WOFF2에서 잡을 수 없는 예외로 죽었다 | 고른 처리기는 WOFF2를 주지 않는다(OTF만 쓴다) |
| 시험 환경 | headless Chromium은 SwiftShader다. 실제 GPU에서의 색 차이는 확인하지 않았다 | 같은 렌더러 설정을 쓰는 한 같은 GPU 안에서 비교하므로 영향이 작다고 본다(가정) |

## 7. 끈 프로그램

종료 시점에 이 작업이 띄운 개발 서버(5391)와 미리보기 서버(5392)를 끈다. Playwright와 Chrome for Testing은 각 스크립트가 끝날 때 닫았다. 처음 시험 중 멈춘 스크립트 하나(`probe-scene.mjs` 첫 실행)는 작업 도구로 중지했다.
