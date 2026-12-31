# HANDOFF — 개발 중 얻은 노하우 (누적)

## 저장소 / 배포 메모
- 실제 git 이력은 2026-12-18부터 `D:\CloudVault\.git` 에 있습니다(예전 `%APPDATA%\cloudvault\source-history.git` 을 그대로 옮김). 이 폴더에서 보통의 `git` 명령을 쓰면 됩니다.
  (버전별 브랜치 + `main` 은 최신과 동일, origin = GitHub `CloudVault`.)
- 설치본 빌드: `node scripts/release.mjs <버전>` → `C:\Users\pllop\dev\cloudvault-dist\<버전>\CloudVault Setup 0.1.0.exe`. 설치는 앱을 종료한 뒤 `/S` (조용한 설치).
- vitest 전체는 약 4분. PowerShell 에서 테스트 코드를 here-string(`@"…"@`)로 쓰면 `${…}` 가 치환되어 깨지므로 작은따옴표 here-string 이나 edit 도구를 쓸 것.

## 썸네일 (v13.11.1 수정)
- 동영상은 Windows 셸 썸네일(`createThumbnailFromPath`, X: 마운트)로만 만들어진다. 4개 숨은 창 슬롯, 직접 측정: 한 파일 1.5~6.5초(차가운 파일), 병렬로 돌려도 처리량은 거의 그대로(2~3개/초).
- 증상 "시간 초과" / "없음" 이 계속 뜨던 원인
  1. 워커가 `createThumbnailFromPath` 의 **예외를 "썸네일 없음(none)"으로 처리**했다. 실제로는 정상 mp4 가 `Failed to get thumbnail from local thumbnail cache reference` 로 한 번 실패하고 재시도하면(335ms) 성공한다. → 이제 예외는 `error: true` 로 보내고 main 이 1회 더 시도(THUMB_SHELL_TRIES=2) 후에도 실패하면 `failed`(기억 안 함).
  2. 셸 15초 제한이 4개 동시 + 차가운 파일에는 짧아 정상 파일이 시간 초과 → 그 결과를 **세션 내내 기억**(`gaveUp`)하고 렌더러도 `null` 로 영구 기억해 다시 시도하지 않았다. → 제한 30초, 기억은 20초 TTL(`ExpiringSet`), 렌더러는 `timeout`/`failed` 를 기억하지 않고 25초 뒤 최대 3번 다시 요청.
  3. 스크롤하면 `wantNow` 가 화면 밖으로 나간 행의 대기(view ask)를 **전부 버려** 대기줄이 사라졌다(배경 목록은 폴더당 한 번만 보내서 그때 화면에 있던 행은 목록에 없음). → 버리지 않고 background ask 로 강등(`demote`), 읽는 중이던 작업이 재시도될 때도 같은 처리(`requeue`).
- 새 테스트: `tests/vault-thumbnails.test.ts` (강등, TTL, 셸 실패 재시도), `tests/thumb-worker.test.ts` (예외 → error).

## 동영상 썸네일 (v13.12: ffmpeg + 범위 읽기)
- v13.11.1 의 보정(오류≠없음, 포기 TTL, 스크롤 강등)은 증상 완화였고, v13.12 는 구조를 바꿨다. 상세 측정·설계: `docs/superpowers/specs/2026-12-12-v13.12-video-thumbnails-design.md`.
- 측정 요약: Windows 셸 방식은 4개 동시에 33% 실패(작은 mp4 포함) · 0.65개/초. 새 방식은 22/22 성공 · 8개 동시 1.1~1.9개/초(영상당 Drive 호출 3~4회, 6~12MB).
- 구성: `src/main/vault/videoThumb.ts`(블록 캐시 `RangeSession` + 127.0.0.1 서버 `VideoProxy` + ffmpeg 실행기), `thumbFetch.ts` 의 `Fetcher.range`, `thumbnails.ts` 의 `'video'` 경로와 `readRange`(토큰 버킷·거절 중단 공유). 실패하면 셸 방식으로 폴백.
- **ffmpeg.exe(128MB)는 git 에 없다**(GitHub 100MB 제한). `node scripts/fetch-ffmpeg.mjs` 가 `build/ffmpeg/` 에 채운다(고정 zip: `C:\Users\pllop\dev\ffmpeg-pinned\`, 없으면 다운로드, SHA-256 검증). `release.mjs` 가 빌드 전에 자동 실행. 새 PC/클론에서는 이 스크립트를 먼저 실행해야 `tests/video-thumb.test.ts` 의 실제 ffmpeg 시험이 돈다(없으면 건너뜀).
- 블록 읽기 함정: 읽기 확장을 매 블록마다 한 칸씩 밀면 호출이 2배가 된다(7.7→3.7). 비어 있는 블록에서만 4블록을 한 번에 읽는다. 순회 중 바뀌는 변수를 클로저로 잡으면(`a`) 엉뚱한 구간이 잘린다.
- 동시 16개 이상은 이득 없음(4코어 CPU 포화). 8개 동시 + below-normal 우선순위. `-skip_frame nokey`, 작은 probesize, 더 큰 블록은 효과 없음(측정).
- 2026-12-18부터 git 이력은 `D:\CloudVault\.git` 에 있다(`%APPDATA%\cloudvault\source-history.git` 은 없어졌다). 커밋·푸시는 이 폴더에서 보통의 `git` 으로 한다.
- PowerShell: 소스 파일의 CRLF/LF 가 섞여 있다(tests/vault-thumbnails.test.ts 는 CRLF, src 는 LF). 여러 줄 치환은 edit 도구를 쓸 것. 큰따옴표 here-string 은 `${…}`·백틱을 먹는다.

## 동영상 썸네일 v13.13 (1.85배)
- 병목은 두 가지였다. ① 대역폭: 이 PC의 Drive 다운로드 합계는 약 16~21MB/s다. ffmpeg가 `bytes=N-`로 요청하자 프록시가 소켓을 앞질러 채우면서 필요 없는 블록까지 읽었다(영상당 13~23MB). `-request_size 262144 -multiple_requests 1`을 주면 범위가 정해진 요청이 와서 4MB 안팎이 된다. ② CPU: 정확한 탐색은 키프레임부터 목표까지 디코딩한다(1080p HEVC는 3~4 CPU초).
- **함정:** `-noaccurate_seek`만 주면 image2pipe가 음수 시각의 키프레임을 버리고 계속 디코딩한다. `-fps_mode passthrough`를 함께 줘야 0.1초가 된다.
- 측정 시 주의: 사용자 PC는 평소 게임과 브라우저로 CPU 50%를 쓴다. 대역폭 확인은 `bw.js`식 병렬 범위 읽기, ffmpeg CPU는 `-benchmark`(utime)로 한다. 같은 설정도 편차가 커서(0.8↔1.5개/초) 번갈아 반복 측정해야 한다.

## 동영상 썸네일 미리 만들기: 취소됨 (v13.14 → 되돌림)
- 볼트 전체 동영상을 미리 만드는 기능(v13.14, 커밋 `ffef838`)은 사용자가 비용을 보고 취소했다. 7,950개 기준 약 32GB를 내려받고 1~2시간이 걸리기 때문이다. 코드는 되돌렸고, 필요하면 `ffef838`에서 다시 가져올 수 있다.
- 대규모 백그라운드 작업은 내려받는 양과 걸리는 시간을 먼저 숫자로 보여 주고 확인을 받은 뒤 구현할 것.

## 로그에 이미지 흔적을 남기지 않음 (v13.15)
- 사용자 요구: 진단 로그와 사용 기록에 이미지는 절대 남지 않아야 한다. `src/main/safety/imageLog.ts`의 `hideImages`가 이미지 이름·경로·data URL을 `<이름>`으로 바꾼다. 새 로그 파일을 만들면 반드시 `appLog` 또는 `appendBounded`를 거칠 것.
- `rclone.log`는 이제 `--log-file`이 아니라 앱이 rclone의 stderr를 받아 쓴다(20MB에서 뒤쪽 10MB만 남김). `--log-file`을 되살리면 이름이 그대로 디스크에 적힌다.
- 예전 로그는 첫 실행 때 한 번 정리하고 `logs/.images-hidden`을 남긴다.
- 전송 목록, 휴지통, 최근 검색 같은 기능용 목록은 대상이 아니다.

## v13.16: 확장자 넓히기 · 움짤 webm · 화면 다듬기
- **썸네일 대상**: `src/shared/vaultNames.ts`의 `IMAGE_EXTENSIONS`(Chromium이 직접 디코딩), `FFMPEG_IMAGE_EXTENSIONS`(psd·tga·dds·exr·hdr·jp2·jxl·svg·qoi·pcx·pbm 등: 동영상과 같은 ffmpeg 경로, 48MB 이하만), `VIDEO_EXTENSIONS`(flv·mpg·3gp·rm·mxf 등 추가). 카메라 RAW(cr2·nef…)는 ffmpeg에 디코더가 없어 아이콘만 나온다.
- **함정 2개**: ① tga는 파일 서명이 없어 ffmpeg가 URL 끝의 확장자로만 알아본다 → 프록시 URL에 `.<확장자>`를 붙인다(`VideoProxy.add(session, ext)`). ② image2 디먹서는 `-ss 0.00` 뒤에 아무 프레임도 내지 않는다 → 시작 위치(0)일 때는 `-ss`를 아예 주지 않는다.
- **움짤**: 호버 미리보기에서 webm은 `<video loop muted>`, gif는 `<img>`로 원본을 재생한다(`motionKind`, 64MB 이하). 주 프로세스의 `vault:motionUrl`이 127.0.0.1 주소를 주고(한 번에 하나), 포인터가 떠나면 `vault:dropMotion`. CSP에 `media-src http://127.0.0.1:*`가 필요하다.
- **타이틀바**: 주 창은 `titleBarStyle: 'hidden'` + `titleBarOverlay`(투명, 높이 40×배율). 보관함 화면은 경로 줄이 타이틀바가 되고(`-webkit-app-region: drag`, 오른쪽은 `--wc-w`만큼 비움), 다른 화면과 배너가 떠 있을 때는 `.titlebar-strip`이 그 자리를 맡는다. 드래그 영역 안에 새 버튼을 넣으면 `no-drag` 규칙(styles.css 끝)에 걸리는지 확인할 것.
- **화면 확인 방법**: 풀어 놓은 빌드가 없어도 된다. `npx electron-vite build` 뒤 `node_modules/electron/dist/electron.exe . --user-data-dir=<시험 프로필> --remote-debugging-port=19333` + `RCLONE_CONFIG`·`RCLONE_CACHE_DIR`·`CLOUDVAULT_RCLONE` 환경 변수. `app.quit()`만으로는 끝나지 않으니(트레이에 남음) 연결을 해제한 뒤 프로세스를 끝낸다.
- **테스트**: `tests/transfer-queue.test.ts`의 파일 잠금 계열 6개는 2026-12-19 현재 v13.15 코드에서도 실패한다(이번 변경과 무관, D: 디스크를 바꾼 뒤부터로 보임). 원인은 아직 보지 않았다.

## 자동 업데이트 (v13.20)
- 저장소가 PRIVATE 이라 토큰 없이는 GitHub API·릴리즈 자산이 404 다. 앱은 설정에서 넣은 GitHub 토큰(CloudVault Contents: Read)을 Electron safeStorage(DPAPI)로 암호화해 `<profile>\update-token.json` 에 저장한다. 공개 저장소로 바꾸면 토큰 없이도 동작한다.
- release.mjs 가 `--config.extraMetadata.version=<semver>` (v13.19 → 13.19.0) 을 넘겨 `app.getVersion()` 이 릴리즈 버전이 된다(소스 package.json 은 0.1.0 그대로). 설치 파일 이름도 `CloudVault Setup 13.19.0.exe` 가 된다.
- 다운로드는 `%LOCALAPPDATA%\cloudvault-updater\downloads\`, 설치는 앱 종료 후 PowerShell 도우미가 `/S` 로 조용히, 재시작은 [지금 다시 시작해 업데이트]를 눌렀을 때만. `pending` 표시는 시작 점검이 이미 보는 파일이다.
- 설계·릴리즈 절차: `docs/superpowers/specs/2026-12-21-v13.20-auto-update-design.md`

## 경량 사본 부분 파일 오류 고침과 설정 탭 일괄 생성 (v13.20)
- **증상**: `경량 사본을 만들지 못했습니다: … stream 0, offset 0x20: partial file … Cannot determine format of input 0:0 after EOF`.
- **원인**: ffmpeg 의 HTTP 클라이언트는 탐색(예: moov 가 파일 끝에 있는 MP4)할 때마다 새 연결로 다른 `Range` 요청을 보내고, 읽던 이전 연결은 **다 내려받기 전에 스스로 닫는다**. `LiteInputProxy` 가 그 정상적인 클라이언트 종료로 `up.destroy()` 하면 생기는 upstream `error/aborted` 를 세션 실패(`s.failure='read'`)로 굳혀 두어, 다음 `Range` 요청이 502 를 받았다. 2초짜리 작은 영상은 한 연결의 버퍼 안에서 다 읽혀 탐색을 하지 않아 테스트가 놓쳤다.
- **고침**(`src/main/vault/liteCopy.ts` `LiteInputProxy`): 요청마다 `clientGone` 을 두고 `res.on('close')` 가 본문 끝 전에 오면(클라이언트가 떠남) upstream 을 버리되 세션 실패로 적지 않는다. 416(파일 끝을 넘는 `Range`)은 502 로 바꾸지 않고 `Content-Range: bytes */<size>` 와 함께 그대로 넘기며 세션을 살려 둔다. 진짜 upstream 이 끊긴 경우는 그대로 실패다.
- **재현·검증**: `CLOUDVAULT_RCLONE_TEST=<rclone 바이너리> npx vitest run tests/lite-copy-rclone.test.ts` — 15초 1280×720(약 14MB, moov 끝)으로 키워 ffmpeg 가 탐색하게 했다. 고치기 전 코드로 `stream 1, offset 0x30: partial file` 와 `HTTP error 502` 가 그대로 재현됐다. 단위 회귀는 `tests/lite-copy.test.ts` 의 LiteInputProxy 시험들(클라이언트 중도 종료 → 다음 Range 206, 416 통과, 진짜 upstream 단절은 실패).
- **설정 탭 일괄 생성**: `src/main/vault/liteBatch.ts`(`listVaultForLite`, `LiteBatchRunner`) + `src/renderer/src/screens/LiteCopyCard.tsx`/`liteCopyView.ts`. 범위(보관함 전체/폴더별 선택, 폴더는 이동 창과 같은 `FolderTreeView`), 화질(480p/720p), 한 파일씩 `LiteCopyService.start` 재사용, 유효한 사본이 있으면 `planLiteBatch` 가 건너뜀, 진행률·현재 파일·완료/건너뜀/실패·중지, 이벤트 `lite:batch`, IPC `lite:batchGet/Start/Stop`.

## 경량 사본 지우기 · 일괄 정리 (v13.21)
- **오른쪽 클릭 메뉴(동영상 선택 시)**: `vault:liteCopies` 로 고른 동영상들의 폴더에 실제 사본(`.__cv*.mp4`)이 있는지 세고(폴더당 한 번 `operations/list`, 1.5초 안에 답이 없거나 실패하면 메뉴는 지우기 항목 없이 뜬다), 1개 이상일 때만 `경량 사본 지우기`(id `liteDelete`)를 보여 준다. 실행(`vault:liteDelete`)은 `removeLinkedCompanions` 가 같은 폴더 목록에서 이름이 그 동영상의 사본으로 파싱되는 파일만 `companionOps().deleteFile`(→ `deleteVaultPath` → rclone deletefile → Drive 휴지통)로 지우고, 지운 폴더마다 `forgetFolder` 로 X: 캐시를 비운다. 원본 동영상·다른 영상의 사본·사진은 절대 `deleteFile` 로 넘기지 않는다.
- **설정 › 영상 경량 사본 › `경량 사본 정리`**: 기존 범위(`보관함 전체` / `폴더별 선택`)를 그대로 쓰고 화질은 필요 없다. `lite:cleanupGet/Start/Stop` + 이벤트 `lite:cleanup`, 상태 `LiteCleanupState`. `LiteCleanupRunner` 가 `planLiteCleanup`(scope 목록에서 `parseCompanionName` 이 통과하는 파일만; standing `orphan` 을 `원본 없음` 으로 셈)을 하나씩 삭제하고 폴더를 `forgetFolder` 한다. 결과 문구는 `정리 완료. 삭제됨 N · 원본 없음 M · 실패 K`.
- **공유 잠금**: `LiteRunLock` 하나를 `LiteBatchRunner` 와 `LiteCleanupRunner` 가 함께 쓴다. 한쪽이 도는 동안 다른 쪽 `start` 는 busy 문구로 거절되고, 카드의 범위/폴더/화질/두 버튼도 모두 비활성이다.
- **테스트**: `tests/lite-batch.test.ts`(planLiteCleanup, LiteCleanupRunner, 공유 잠금, 정리 카드 문구), `tests/lite-copy.test.ts`(linkedCompanionPaths/removeLinkedCompanions, 메뉴 `liteDelete`). Linux 샌드박스에서는 `7z.exe`/rclone/Windows 경로에 기대는 기존 테스트들이 실패한다(이번 변경과 무관).

## 경량 사본 속도·GPU 인코더·일시정지, 설정 카드 줄바꿈 (v13.22)
- **설정 카드 넘침**: `.set-path`(한 줄 말줄임)를 상태 문구에 쓰고 있었고 `.set-row` 의 `1fr` 열이 내용 min-width 아래로 줄지 않아 긴 문구가 카드 밖으로 잘렸다. 상태 문구는 새 `.set-text`(white-space: normal, overflow-wrap: anywhere, word-break: keep-all, min-width: 0), `.set-row` 는 `minmax(150px, 220px) minmax(0, 1fr)`, `.set-control { min-width: 0 }`, `.set-path` 는 inline-block + max-width 100% 로 고쳤다. UpdateCard·SettingsScreen(색인/썸네일)·TroubleshootScreen·PlaybackCacheCard 상태 줄을 `.set-text` 로 바꿨다.
- **인코더**: `encoderCandidates` / `chooseEncoder` 우선순위 `h264_nvenc → h264_qsv → h264_amf → libx264 → libopenh264`. 목록에 있어도 드라이버가 없으면 실패하므로 `LiteCopyService` 가 각 후보를 `probeArgs`(lavfi 색 1프레임 → `-f null -`, 디스크·보관함 접촉 없음)로 실제로 열어 보고 되는 것만 쓴다. 실패는 서비스 수명 동안 기억. 실제 변환 중 ffmpeg 가 비정상 종료하면(원본 스트림 실패가 아닐 때) 그 인코더를 failed 로 기억하고 다음 인코더(마지막은 소프트웨어)로 한 번 더 시도한다 — 실패한 시도는 `uploadStream` 이 요청을 destroy 해서 Drive 에 객체가 남지 않는다. libx264/libopenh264 에 `-threads 0`.
- **프록시 블록 캐시**: `LiteInputProxy` 가 원본을 `LITE_PROXY_BLOCK`(2MB) 블록으로 rclone 에 Range 요청하고 메모리에 캐시한다. 없는 블록을 요청하면 그 블록부터 `LITE_PROXY_AHEAD`(2) 개 뒤까지 한 번의 Range 요청으로 받아 도착하는 대로 내준다(다운로드가 인코더보다 앞서 달림, Drive 왕복 감소). 캐시는 `LITE_PROXY_MAX_BLOCKS`(8, 16MB) LRU — 오래된 것부터 버리고 다시 찾으면 다시 읽는다. `parseRangeHeader` 로 416/접미사 범위 처리, HEAD 는 목록 크기로 바로 응답(상위 호출 없음). 원본 크기(Content-Range `/total` 또는 Content-Length)가 목록과 다르면 세션 `changed`(409), 읽기 실패는 세션 `read`(다음 요청 502) — 기존 보안 원칙(평문 디스크 0, 원본 변경 시 업로드 차단) 그대로.
- **동시성**: `LITE_COPY_CONCURRENCY = 2`, `LITE_BATCH_CONCURRENCY = 2`. `LiteCopyService.start` 는 이제 직렬 queue 가 아니라 슬롯 세마포어(최대 2개 동시, 대기 중 abort 는 즉시 cancelled). `LiteBatchRunner` 는 worker 2개가 남은 대기열을 공유하며, 상태에 `active: {path, bytes}[]` 를 추가로 싣는다(`current`/`currentBytes` 는 첫 active 의 것). 메모리 상한: 세션당 캐시 16MB + 선조회 블록 → 동시 2개라도 ~40MB 수준. `lite:batch`/`lite:cleanup` 이벤트는 그대로.
- **일시정지 / 계속**: 상태 phase 에 `pausing`, `paused` 추가(배치·정리 모두). `LiteBatchRunner.pause()` 는 실행 중인 사본들을 abort(부분 업로드는 destroy → 저장 안 됨, 실패로 세지 않음)하고 그 항목들을 원래 순서대로 대기열 앞에 되돌린 뒤 `paused` 로 간다; 완료/건너뜀/실패/총계와 대기열 유지, 잠금도 계속 보유(다른 시작은 busy). 스캔 중 일시정지하면 스캔 결과를 queue 로 보관하고 paused. `resume()` 은 새 AbortController 로 남은 대기열부터 worker 를 다시 돌린다. `stop()` 은 paused 상태에서도 `cancelled` 로 끝난다(완료 집계 유지). IPC `lite:batchPause/batchResume/cleanupPause/cleanupResume`(types.ts, main/index.ts), 카드 버튼 `[일시정지]`/`[계속]`/`[중지]`.
- **문구**: paused 배치 = `일시정지됨 · 이미 만든 N개는 Drive에 저장됨 · 남은 K개 대기 중`. cancelled 배치 = `중지했습니다. 완료된 N개는 Drive에 그대로 유지되고, 지금 변환 중이던 파일은 저장되지 않았으며, 남은 K개는 시작하지 않았습니다. (완료 N · 건너뜀 S · 실패 F)`. 정리도 같은 형식으로 paused/`중지했습니다. 지운 N개는 Drive 휴지통으로 옮겨졌고...`. 현재 파일 줄은 활성 2개면 `지금 변환 중: a.mp4 · 1.00 MB · b.mp4`.
- **테스트**: `tests/lite-copy.test.ts` 35개(인코더 우선순위/probe 인자, 블록 경계 Range·캐시 재사용·LRU 축출·상한, 10초 720p moov-at-end 탐색, GPU 인코더 런타임 실패 → 소프트웨어 폴백(객체 1개만 업로드), 동시 2개 변환). `tests/lite-batch.test.ts` 33개(동시성 2, 일시정지/계속(스캔 중 포함), paused 에서 중지, 정리 일시정지/계속, 새 상태 문구).

## 자동 업데이트 설치·재시작 고침 (v13.23)
- **증상(2026-12-21, v13.21 → v13.22 실제 사고)**: [지금 다시 시작해 업데이트] 를 누르면 앱은 닫히는데 (1) 다시 켜지지 않고, (2) 수동으로 켜 보면 버전이 그대로이며, (3) 다시 눌러도 앱만 곧바로 꺼지고 설치가 안 됐다.
- **원인 1 — 도우미가 종료 코드를 못 읽었다** (`src/main/update/install.ts`): Windows PowerShell 5.1 에서 `Start-Process -PassThru -Wait` 가 돌려주는 Process 객체에는 핸들이 없어 `.ExitCode` 가 예외를 삼키고 `$null` 이 된다. `if ($cv -and $cv.ExitCode -eq 0)` 는 거짓이라 설치가 성공(코드 0)해도 pending 지우기·앱 다시 띄우기를 통째로 건너뛰었다(→ 수동으로 켜야 했고, 시작 점검에 "끝나지 않은 업데이트 파일" 경고가 남았다). 이제 .NET `ProcessStartInfo`(UseShellExecute=false)로 띄워 `WaitForExit()` 뒤 `ExitCode` 를 그대로 읽는다.
- **원인 2 — Electron 26.18.0 NSIS 의 "실행 중" 검사가 프로세스가 딱 하나 남으면 "없음"으로 답한다** (electron-builder #10454): `(... | ? {...}).Count -gt 0` 은 PowerShell 5.1 에서 한 개짜리 결과(CimInstance)에 `.Count` 가 없어 거짓. 앱이 `app.exit(0)` 로 끝난 직후 남은 자식 하나가 그대로면 설치본이 끝내지 않고 옛 언인스톨러로 넘어가고, 옛 언인스톨러가 잠긴 파일을 옮기지 못해 되돌린 뒤 코드 2 로 끝나 **설치가 아예 적용되지 않는다**. `build/installer.nsh` 의 `customCheckAppRunning` 으로 검사를 바꿔 `@(...)` 로 감싸 세고, 끝내고, 사라질 때까지(최대 15초) 기다린다. 도우미도 설치 전에 같은 이름의 프로세스가 없어질 때까지 기다리고 남으면 이 exe 경로의 것만 강제 종료한다.
- **원인 3 — assisted(oneClick:false) 옛 언인스톨러의 0 아닌 종료 코드와, 조용한 설치에서도 뜨는 MessageBox**: 옛 판이 다 지워졌어도 종료 코드가 0 이 아니면 설치본이 실패로 보고 `MessageBox`(no /SD → 숨은 설치에서도 화면에 떠서 OK 를 기다리며 설치본과 `ALLOW_ONLY_ONE_INSTALLER_INSTANCE` 뮤텍스를 붙잡는다). 두 번째 업데이트 시도는 그 뮤텍스에 막혀 시작하자마자 Abort — 앱만 꺼지고 아무 일도 없었다. `customUnInstallCheck` 로: 옛 `CloudVault.exe` 가 이미 없으면 코드와 무관하게 계속 설치; 파일이 남아 있으면 `$INSTDIR` 의 프로세스를 강제 종료하고 옛 언인스톨러를 한 번 더(그래도 옛 exe 가 없으면 계속); 정말 실패면 조용한 설치에서는 창 없이 코드 2 로 종료.
- **원인 4 — v13.22 이하 도우미는 `/S` 만 주고(--updated 없음) 재시작을 포기했다**: `customInit` 이 옛 설치 존재 여부(`$CvHadOldInstall`)를 기억하고, `customInstall` 에서 "조용한 설치 + `${isUpdated}` 아님 + 옛 설치 있었음" 일 때만 설치본이 `ExecShell "open" "$INSTDIR\CloudVault.exe"` 로 앱을 직접 띄운다. 그래서 **v13.22 도우미로 설치되는 v13.23 은 이번 한 번 다시 켜진다**. v13.23 도우미는 `/S --updated` 를 주고 스스로 띄우므로(=isUpdated) 설치본은 조용하고, 사용자가 직접 실행하는 창 있는 설치는 마지막 화면의 실행 상자가 맡는다.
- **동작 차이**: 앱을 그냥 종료하면(v13.23 부터) 조용히 설치만 하고 다시 켜지 않는다(사용자가 끈 것). [지금 다시 시작해 업데이트] 만 relaunch:true 로 설치 폴더를 WorkingDirectory 로 두고 다시 띄우며, 1.8초 뒤 살아 있는지 보고, 곧바로 끝나면(단일 인스턴스 경합·파일 잠금) 6번까지 재시도, 이미 다른 인스턴스가 있으면 성공으로 본다. 설치된 exe 는 20×300ms 재시도로 나타나는지 확인한다.
- **진단 로그**: `%LOCALAPPDATA%\cloudvault-updater\install.log` 에 비밀 없는 진행만 남긴다(`start pid= relaunch= waitMs=`, `main-exited=`, `app-processes-left=`, `app-processes-after-kill=`, `installer-exit=`, `pending-cleared`, `exe-present=`, `relaunched pid= try=`, `relaunch-failed`, `done`).
- **검증**: `tests/update-core.test.ts`(도우미 스크립트: 대기·.NET 실행·성공 시에만 pending 제거·재시작·로그), `tests/shell-contract.test.ts`(설치본 훅 3개와 makensis 양쪽 패스 컴파일). 이 환경에는 node 가 `/workspace/.node/bin` 에 있고, `node_modules/.bin` 대신 `node node_modules/...` 로 실행한다.
- **남은 pending 표시 정리**: 옛 도우미(v13.22 이하)는 설치가 성공해도 `pending` 을 지우지 못하므로, v13.23 앱은 시작 점검 때 `pending` 의 버전이 지금 설치된 버전 이하이면(`pendingInstalled`) 이미 설치된 것으로 보고 표시를 조용히 지운다(더 새 버전이거나 읽을 수 없으면 그대로 남겨 경고).
- **남는 한계**: v13.22 의 도우미·언인스톨러는 이미 배포돼 바꿀 수 없으므로, v13.22 → v13.23 업데이트는 자동으로 켜지지만 첫 설치는 새 스크립트가 아니라 새 설치본 훅(customCheckAppRunning/customUnInstallCheck/customInstall)이 버틴다. 사용자가 어느 경로로 부르든(앱을 닫든 [지금 다시 시작]을 누르든) v13.23 설치본은 조용한 설치에서 앱을 한 번 띄운다.

## 보관함 우클릭 경량 사본 확장·건너뜀 사유 (v13.24)
- **우클릭 메뉴** (`browserMenu.ts`): `liteCopyLines` 가 이제 한 동영상(사본 이름이 들어가는 화질만, v13.19 그대로)뿐 아니라 **폴더 1개**와 **여러 행 선택**(선택에 동영상 파일이나 폴더가 1개 이상)에도 `경량 사본 만들기 ▸ 480p — 가볍게 / 720p — 더 선명하게` 를 띄운다. 배치가 이미 실행 중이면(`MenuContext.liteRunning`) `경량 사본 만들기 (실행 중)` 으로 비활성 표시. `menuChoice` id 는 그대로 `liteCopy:480p|720p`.
- **실행**: 보관함에서 동영상 1개만 고르면 기존 `vault:liteCopy`(직접 변환, 진행 메모) 그대로. 폴더나 여러 행이면 `lite:batchStart` 에 `{ quality, paths?, folders? }` 를 보내 `LiteBatchRunner` 로 실행한다. `LiteBatchScope` 에 `{ kind: 'pick', paths, folders }` 를 추가했고 `litePickScopeOf`(main)가 `isVaultPath`·중복·10,000개 상한을 검사한다. `listVaultForLite` 는 pick 일 때 고른 동영상의 폴더를 한 단계만, 고른 폴더는 재귀 목록으로 읽고(다른 고른 폴더 안의 폴더는 부모 목록에 맡김) 경로로 중복을 지운다. `planLiteBatch(entries, quality, filter?)` 가 `paths` 와 `folders` 아래의 동영상만 계획에 넣는다 — 그래야 같은 폴더의 고르지 않은 동영상은 건드리지 않는다.
- **보관함 화면 공유 상태**: `VaultScreen.tsx` 가 `useLive('lite:batch', lite:batchGet)` 로 설정 카드(`LiteCopyCard`)와 같은 상태·이벤트를 읽고, 목록 아래 `<Notes>` 의 `LiteBatchNote` 에 진행률·상태 줄(건너뜀 사유 포함)·현재 변환 중인 영상·최근 실패·`[일시정지]/[계속]/[중지]` 를 띄운다. 끝난 결과는 `[닫기]` 로 닫을 수 있고(`liteClosedAt` = `endedAt`), `phase === 'failed'` 는 사유를 오류로 보여 준다. 우클릭 시작 오류는 기존 `openError` 로 나온다.
- **건너뜀 사유 분리**: `planLiteBatch` 가 `LiteScanPlan` 에 `skippedExisting`(이미 있음)·`skippedTooLong`(이름 143B 초과)·`skippedEmpty`(빈 파일)를 싣고(합이 `skip.length`), `LiteBatchState` 와 `IDLE_LITE_BATCH`·러너 `base` 가 같은 필드를 유지한다. `liteCopyView.ts` 의 `liteSkippedDetail`/`liteBatchCounts` 가 0 이 아닌 사유만 이름 붙여 `건너뜀 12 (이미 있음 9 · 이름 너무 김 3)` 처럼 표시하고, done/cancelled/running/pausing/stopping 문구와 설정 카드 결과 요약에 그대로 쓰인다. `skipped` 총계는 그대로 유지.
- **테스트**: `tests/lite-batch.test.ts`(사유 카운트, pick 필터 계획, pick 러너, pick 목록 호출, 카드 문구), `tests/lite-copy.test.ts`(메뉴: 폴더 1개/여러 동영상/혼합 선택/실행 중 비활성).

## 종료 정리 예외 격리 — 인앱 업데이트 재발 고침 (v13.25)
- **증상(2026-12-21, v13.23 → v13.24 실제 사고)**: [지금 다시 시작해 업데이트] 를 누르면 `app.log` 에 `update:install 시작` → 3.3~6.2초 뒤 `update:install 실패 (Nms)` 만 남았고(실패 이유는 비어 있었음), `%LOCALAPPDATA%\cloudvault-updater\install.log` 는 만들어지지 않았다. 앱은 종료되지 않고 계속 살아 있었다.
- **원인**: `shutdown()` 이 설치 도우미(`spawnInstaller()`)에 넘기기 전에 어느 정리 단계가 던진 예외(동기 예외든, 거부된 promise 든)가 `shutdown()` 전체를 끝내 `installUpdateAndRestart()` → `handle('update:install')` 의 catch(`update:install 실패`)로 갔다. 정리 단계 대부분은 `try/catch` 나 `.catch` 없이 이어져 있었다.
- **고침** (`src/main/shutdown.ts` 새 파일 + `src/main/index.ts`):
  - `runStep(name, run, {log, ms})` 가 한 단계를 격리한다: 동기 예외·비동기 거부는 `종료 정리 실패 (<name>): <이유>` 로 기록, `ms` 안에 못 끝나면 `종료 정리 시간 초과 (<name>, <ms>ms): 다음 단계로 계속`, 무엇도 밖으로 던지지 않는다. `runSteps(steps, log)` 가 순서대로 모두 부른다.
  - `shutdown()` 의 정리 단계(v13.23 과 같은 순서: `warm.reset` … `safety.marker.ended`)이 모두 `steps.push({ name, run, ms? })` 로 들어가고 `await runSteps(steps, log)` 하나로 실행된다. 조건부 단계(`cacheRun`, `queue.pause`, `megacmd.cancelAll`)는 조건을 격리해 보고 push.
  - 마지막의 설치 파일 고르기·`spawnInstaller()`·`app.relaunch`·`app.exit(0)` 도 각각 `attemptSync(name, fn, log)` 로 격리하고, `app.exit(0)` 이 던지거나 8초 안에 프로세스를 끝내지 못하면 `forceExit(0)`(`process.reallyExit` → 없으면 `process.kill(pid,'SIGKILL')`) 로 반드시 끝낸다 — 도우미가 기다리는 PID 가 사라져야 설치가 시작된다. `installUpdateAndRestart()` 의 `markInstalling()`·태그 읽기도 격리.
  - `failureText(e)` — message 가 빈 오류(`new Error('')`)도 `Error (메시지 없음)`·`code`·`name` 으로 이유를 남기고, 줄바꿈을 접고, `github_pat_…`/`ghp_…` 토큰 모양은 지우고, 200자에서 자른다. `handle()` 의 실패 로그·반환 error 도 이걸 쓴다.
- **도우미**: `spawnInstaller()` 가 PATH 대신 `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` 절대 경로를 먼저 쓰고(`psExecutableOf`), 자식에 `error` 리스너를 붙이고, `child.pid` 가 있을 때만 true 를 돌려준다(실패를 감추고 '넘김'을 기록하지 않게).
- **한 번은 수동 설치**: v13.23 은 이 버그를 안고 이미 배포됐으므로, PC 에 v13.23 이 깔린 상태에서는 인앱 업데이트가 또 실패할 수 있다. GitHub Releases 의 `CloudVault.Setup.13.25.0.exe` 를 한 번 수동 실행(덮어설치, `deleteAppDataOnUninstall: false` 라 데이터 유지)하면 그 뒤(v13.25 → … )부터 인앱 재시작 업데이트가 동작한다.
- **검증**: `tests/shutdown.test.ts` (failureText, runStep 격리·시간 초과·늦은 거부, runSteps 뒤 최종 동작 도달, psExecutableOf, index.ts 소스 계약: 모든 정리 단계 등록·`await runSteps` 하나·spawnInstaller/app.exit 격리·handle failureText). `tsc`, `electron-vite build`, 관련 update 테스트.

## 전수 점검 (v13.26, 2026-12-22)
- **경량 사본**: 10분 넘는 변환이 항상 실패하던 것(응답 제한이 업로드 시작부터 흐름)과, 100 KiB 전에 끊긴 변환이 깨진 사본으로 남던 것을 고쳤다. rclone `uploadfile`은 작은 스트림을 온전한 파일로 저장하므로 `_config={"StreamingUploadCutoff":"0"}`을 함께 보낸다(rclone 1.76에서 확인). 인코더는 같은 영상을 다른 인코더가 성공했을 때만 제외한다.
- **업데이트**: 60초 동안 데이터가 없으면 오류로 바꿔 다시 시도할 수 있다. 설치가 실패해도 앱을 다시 띄운다. 도우미는 **설치되어 있던 옛 버전**의 것이 돌므로 이 고침은 v13.26 다음 업데이트부터 적용된다.
- **안 올라간 파일 기록**: 고른 캐시 드라이브가 없어 기본 캐시로 켰을 때 빈 큐를 보고 0으로 덮지 않는다(`XDriveDeps.cacheElsewhere`).
- **종료 확인 창**: 보관함 안 옮기기와 경량 사본 작업도 알린다(`busy.ts`의 `moving`, `lite`). 새 장기 작업을 만들면 `Work`에 넣을 것.
- **삭제·옮기기 검사**: 항목×대기 목록을 비교하던 것을 `indexOnce`(목록마다 색인 한 번)로 바꿨다. 전달하는 배열을 만든 뒤에 고치면 색인이 낡으니 새 배열로 넘길 것.
- **MEGA 이전**: 이름 조회 실패 같은 네트워크 오류는 로그인 만료로 보지 않고 시도 횟수에도 넣지 않는다.
- **남겨 둔 것**: rclone 시작 20초 초과 때의 정책, [경량 사본 정리]의 확인 창, 압축을 여러 개 고를 때 합계 크기로 빈 공간을 보는 규칙, 캐시가 대체된 동안의 [목록 지우기].
- **시험**: PC가 바쁘면 rclone 시험이 5초 제한을 넘긴다. `npx vitest run --testTimeout 60000`으로 돌릴 것.

## 업데이트 도우미가 돌지 않던 원인 (v13.27, 2026-12-22)
- 증상: [지금 다시 시작해 업데이트]를 누르면 앱만 꺼지고 설치되지 않으며 `install.log`도 없다. v13.25 → v13.26 에서 이 PC로 재현.
- 원인: PowerShell 을 Node `spawn`의 `detached: true`로 바로 띄우면 콘솔이 없어 **스크립트를 실행하지 않고 코드 0으로 끝난다**. `detached: false`면 앱이 끝날 때 함께 죽는다.
- 고침: `cmd /c start /min powershell …`로 띄우고, 스크립트는 환경 변수 `CV_UPDATE_HELPER`로 넘긴다(cmd 명령줄 한도 8191자). 도우미를 실제로 끝까지 돌리는 시험이 `tests/update-core.test.ts`에 있다.
- v13.26 이하에서는 앱 안 업데이트가 이 고침을 받지 못하므로 v13.27 설치 파일을 한 번 직접 실행해야 한다.

## 남겨 둔 항목 개선 (v13.28, 2026-12-22)
- **rclone 시작**: 프로세스가 살아 있으면 최대 2분 기다리고, 끝났으면 바로 실패로 본다(`START_WAITS`). 응답 없는 프로세스는 끝낸 뒤 실패로 처리한다(전에는 남아서 다음 시작이 거짓 성공). 동시에 부른 `start()`는 하나로 합친다.
- **캐시 대체 중 [목록 지우기]**: 확인 창을 띄운다. 막지 않은 이유는 목록이 남으면 캐시 위치를 바꿀 수 없기 때문이다. 안 올라간 파일 수는 대체 중에 줄이지 않는다.
- **[경량 사본 정리]**: `lite:cleanupPreview`로 개수·용량을 먼저 보여 준다. 시작할 때 목록을 다시 읽으므로 그 사이 생긴 사본도 지워진다. 우클릭 단일 변환도 `liteRunLock.single`을 쓴다.
- **압축 풀기**: 압축마다 필요한 공간을 따로 검사하고, 앞선 압축이 올라가는 중이면 자리가 날 때까지 기다린다. 비밀번호는 내용이 있는 파일로만 확인한다(빈 ZipCrypto 파일은 틀린 비밀번호가 약 1/256로 통과, 실제 7-Zip으로 재현).
- **MEGA 이전**: 항목의 `movedBefore`에 앞선 회차 용량을 따로 둔다. v13.28 이전 기록은 마지막 회차만 남아 있다.
- **휴지통**: 보관함 목록과 같은 키 규칙(`nextSelection`). **업데이트**: 실패 원인별 문구, 로그에는 코드만.
- **시험**: `transfer-queue`의 파일 잠금 시험 6개는 시험 도우미가 읽기 전용으로 잠가서 실패했다(앱 결함 아님, 고침). `video-thumb`은 PC가 바쁘면 시간 초과한다.
- **스트레스**: 실제 X: 시험 폴더에서 169개 파일(특수 이름, 동시 쓰기, 200MB, 쓰자마자 이름 바꾸기·옮기기·지우기)을 올리고 `gcrypt:`에서 직접 받아 SHA-256이 모두 같음을 확인했다(v13.27).
- **설치 확인**: 앱 안의 단추로 v13.27 → v13.28 업데이트가 끝까지 됐다(`install.log`에 `installer-exit=0`, `relaunched`). v13.28에서도 같은 169개 파일 시험이 모두 일치했다.
- **화면 자동화 주의**: 창이 다른 창에 완전히 가려지면 Chromium이 그리지 않아 빈 화면·빈 접근성 트리로 보인다(결함 아님). exe를 다시 실행해 앞으로 꺼낸 뒤 시험한다.
- **직접 확인하지 못한 것**: 실제 앱에서 [경량 사본 정리] 확인 창과 휴지통 키보드 조작. 단일 경량 변환에는 취소 단추가 없다.

## 숨기기 (v13.29, 2026-12-25)
- 우클릭 [숨기기] → 왼쪽 메뉴 [숨김 파일]은 Windows Hello(PIN·지문·얼굴) 확인 뒤에만 열린다. 이 PC의 앱 화면에서만 가리고 보관함과 X:는 그대로다. 규칙은 `src/shared/hidden.ts`, 저장은 프로필의 `hidden.json`(경로 기준, 백업 대상).
- **거르기는 main에서 한다**: `fs:list`·검색·즐겨찾기·폴더 고르기·썸네일 등이 숨긴 이름을 화면에 보내지 않는다. 잠긴 숨긴 폴더는 `directory not found`로 답해 기존 "없어진 폴더" 처리를 탄다. 이름을 화면에 주는 채널을 새로 만들면 `lockedAway`/`shownIn`을 거칠 것.
- 잠기는 때: 숨김 화면과 숨긴 폴더를 떠날 때, 최소화·창 닫기·새로고침·PC 잠금·절전. 잠기면 목록 화면을 새로 만들어(`browserRun`) 미리보기·알림의 이름까지 지운다.
- **Windows Hello** (`src/main/hello.ts`): Electron에 없어 PowerShell로 WinRT를 부른다. 스크립트를 `-EncodedCommand`로 넘기면 켜지는 데 5~9초, 표준 입력으로 넘기면 0.5~1.5초다(측정). 창 핸들을 넘겨야 확인 창이 앱 위에 뜬다. 확인 창은 화면 캡처에 찍히지 않는다.
- **로그**: 숨긴 이름은 그림 이름처럼 모든 로그에서 `<이름>`이 되고, 숨기는 순간 이미 쓴 로그에서도 지운다(`imageLog.ts`의 `keepOutOfLogs`). 숨긴 폴더 안 기준의 상대 경로만 적힌 rclone 줄은 가리지 못한다.
- 그대로 보이는 곳: 전송 목록, 휴지통, 옮기기·압축·경량 사본 진행 줄, 속성의 폴더 합계. 탐색기에서 이름을 바꾸면 숨김이 따라가지 못한다. 숨긴 것을 지우고 같은 이름을 새로 올리면 새 파일도 숨겨진다.
- **시험**: 임시 프로필 + 로컬 폴더 alias `gdrive` + `gcrypt`로 띄우고 CDP(19333)로 조작했다. 기본 메뉴와 Hello는 빌드 복사본에서 응답을 파일로 바꿔 넣었다. 진짜 Hello는 창이 뜨는 것과 취소까지 확인했고, PIN을 넣은 성공은 사용자 확인이 필요하다.

## 우클릭·끌어다 놓기 올리기가 안 되던 원인 (v13.30, 2026-12-25)
- **증상**: 탐색기에서 우클릭 업로드나 끌어다 놓기를 하면 아무 창도 안 뜨고, 앱의 [올리기] 단추만 됐다.
- **원인**: 앱이 관리자 권한으로 돌고 있었다. Windows는 일반 권한인 탐색기가 관리자 권한 창에 파일을 놓거나 신호(두 번째 실행)를 보내지 못하게 막는다. 12-22에 관리자 터미널(Claude Code)에서 설치하고 켠 뒤, 앱 안 업데이트가 다시 켤 때마다 권한을 물려줬다. 확인법: 프로세스의 권한 상승 여부, `inbox`에 남은 목록 파일.
- **고침** (`src/main/elevation.ts`): 포장된 앱이 관리자 권한으로 켜지면 탐색기를 거쳐 일반 권한으로 다시 켜고 끝난다(`--lowered`가 붙어 한 번만). 못 하면 그대로 켜진다. 탐색기를 거치면 환경 변수는 넘어가지 않는다.
- **시험**: 시험용 빌드에서 고치기 전(관리자 권한, 요청이 사라짐)과 뒤(일반 권한, 고르기 창이 뜸)를 비교했다. 시험용 빌드(`release.mjs probe`)는 버전이 0.1.0이라 자동 업데이트를 준비하므로, 정상 종료하지 말고 프로세스를 끝낼 것(정상 종료하면 사용자 설치본에 설치될 수 있다). 끌어다 놓기는 자동으로 시험하지 못했다.

## 커밋마다 시험판 · 버전 고르기 (v13.31, 2026-12-25)
- **시험판**: main에 올린 커밋마다 `.github/workflows/test-build.yml`이 GitHub prerelease `test-13.31.N`(N = 마지막 정식 태그 뒤 커밋 수)을 만든다. 문서·시험만 바뀐 것과 정식 태그가 붙은 커밋은 제외, 최근 15개만 남김(`scripts/trialBuild.mjs`). 정식은 지금처럼 이 PC에서 `release.mjs`로 만들고, **main과 태그를 한 번에 푸시**해야 같은 커밋의 시험판이 생기지 않는다.
- **앱**: 설정 > 업데이트의 [받는 방식](정식만 / 시험판도)과 [다른 버전 고르기](릴리스 / 커밋 목록). 13.28까지 되돌린다(그 아래는 앱 안 업데이트가 고장 나 있어 스스로 못 돌아온다). 고르면 `autoUpdate=false`+`updatePinned`로 그 버전에 머문다: 옛 버전도 `autoUpdate`는 안다. 낮은 버전은 설치 직전에 상태 파일을 백업하고, 못 하면 설치하지 않는다.
- 백업 사유는 기존 `manual`을 쓴다. 새 사유를 만들면 옛 버전이 그 백업을 읽지 못한다. 상태 파일의 형식을 바꿀 때는 옛 버전이 읽을 수 있는지 볼 것.
- `release.yml`은 손으로만 돌린다: 고정해 둔 ffmpeg 주소가 없어졌고(이제 우리 설치 파일에서 꺼낸다), 같은 태그의 설치 파일을 또 만들면 앱이 확인한 해시와 달라진다.
- 저장소는 2026-12-05부터 공개다(토큰 없이 업데이트가 된다). 2026-12-25에 이력 전체에서 비밀번호·토큰을 찾았고 나오지 않았다.
- **시험**: 분리한 프로필에서 실제 GitHub 목록으로 13.28 고르기 → 내려받기·해시 확인 → 머물기까지. 낮은 버전의 실제 설치는 사용자 PC에서 처음 돈다.

## 썸네일 보기 끄기 · `--previews-off` (v13.32, 2026-12-31)
- **설정 > 보관함 > 썸네일 보기**(`ui.thumbnails`, 기본 켜기). 끄면 목록·큰 아이콘·즐겨찾기에 종류 아이콘만 나오고, 마우스 미리보기도 뜨지 않는다. 폴더 안 미리보기·마우스 미리보기의 자기 값은 그대로 두어 다시 켜면 돌아온다.
- main 이 막는다: 꺼져 있으면 `vault:wantThumbnails`·`largeThumbnail`·`previewStored`·`motionUrl`·`folderPreviews` 가 그림을 주지 않고, 올린 파일의 썸네일도 만들지 않는다. 저장된 `thumbs` 폴더는 지우지 않는다(설정의 비우기 단추).
- **`CloudVault.exe --previews-off`**: 셋(썸네일·폴더 안·마우스)을 모두 끄고 저장한다. 처음 켤 때는 창이 생기기 전에, 이미 켜져 있으면 그 창에 바로 적용된다. 피시방 세팅 앱이 이것으로 켠다.
- **시험**: 별도 프로필에서 확인. 켠 상태에서 그림 6개와 마우스 미리보기가 뜨고, 두 번째 실행(`--previews-off`) 뒤 0.5초 안에 모두 사라진다. 처음부터 `--previews-off` 로 켜면 그림이 한 번도 나오지 않는다. 시험에서 창이 가려져 있으면 썸네일을 부르지 않으므로 `--disable-features=CalculateNativeWinOcclusion` 이 필요하다.

## 숨긴 목록 함께 쓰기 (v13.33, 2026-12-31)
- 같은 보관함을 쓰는 PC끼리 숨긴 목록이 저절로 맞춰진다. 규칙은 `src/shared/hiddenSync.ts`(순수 함수), 주고받기는 `src/main/vault/hiddenSync.ts`.
- **어디에**: Google Drive의 보관함 폴더 옆 `cloudvault-sync` 폴더에 파일 하나(`hidden.json`). 보관함과 같은 열쇠로 이름과 내용이 모두 암호화된다. 보관함 폴더 밖이라 목록·검색·용량·X:에 나오지 않는다. 주소는 `gcrypt,remote="gdrive,description=<한 번 쓰는 값>:cloudvault-sync":` 꼴이다: rclone이 폴더를 기억해 다른 PC가 바꾼 것을 못 보는 일을 막으려고 세션마다(실패하면 다시) 새 값을 준다.
- **형식**(iOS가 나중에 함께 쓸 때도 이것): `{"version":1,"items":[{"path","isDir","at"}],"shown":[{"path","at"}]}`. `path`는 보관함 맨 위 기준, `at`은 밀리초. 경로마다 나중 것이 이기고 같으면 숨김이 이긴다. 모르는 `version`은 쓰지도 덮지도 않는다. iOS 앱은 숨긴 것을 Drive ID로 기억하므로 경로로 바꾸는 일이 먼저다.
- **안전 쪽으로**: 없거나 오래된 목록은 아무것도 다시 보이게 하지 않는다. 보이게 하는 것은 [숨김 해제]가 남긴 표시(`shown`)뿐이다. 이 PC의 표시는 프로필의 `hidden-sync.json`에 있고, `hidden.json` 형식은 그대로라 옛 버전도 읽는다.
- **새 PC**: `hidden.json`이 없고 한 번도 맞춘 적이 없으면(`synced`가 아님) 먼저 받는다. 받지 못하면 목록·검색·폴더 고르기가 이름을 주지 않고 `HIDDEN_NOT_YET` 안내를 낸다. 피시방 세팅 앱은 `hidden-sync.json`의 `synced`를 기다린다.
- **언제**: 켤 때, 10분마다, 창을 앞으로 꺼낼 때(1분에 한 번), 잠금 해제 5초 뒤, 여기서 바꾼 직후. 실패하면 15초·60초·5분 뒤 다시. 다른 PC에서 바꾼 것이 오면 `hidden:elsewhere`로 열려 있는 화면이 폴더를 다시 읽는다. 안전 모드에서는 쉰다.
- **시험**: `CLOUDVAULT_RCLONE_TEST=<rclone.exe> npx vitest run tests/hidden-sync.test.ts`가 진짜 rclone으로 두 PC를 흉내 낸다. 프로필 셋을 띄운 화면 시험도 했다: 집에서 숨긴 파일이 새 PC에 한 번도 나오지 않고, 다른 PC의 변경이 화면에 반영되며, 목록이 손상되면 이름을 보이지 않다가 고쳐지면 열린다. 실제 Google Drive로는 사용자 PC에서 처음 돈다.
