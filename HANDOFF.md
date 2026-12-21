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
