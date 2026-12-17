# HANDOFF — 개발 중 얻은 노하우 (누적)

## 저장소 / 배포 메모
- 실제 git 이력은 `%APPDATA%\cloudvault\source-history.git` (core.worktree = `D:/CloudVault`) 입니다. `D:\CloudVault\.git` 은 커밋이 없는 빈 저장소이므로 커밋·푸시는 아래처럼 합니다.
  `git --git-dir=%APPDATA%\cloudvault\source-history.git --work-tree=D:\CloudVault <명령>` (버전별 브랜치 + `main` 은 최신과 동일, origin = GitHub `CloudVault`).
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
- 이 PC 의 `D:\CloudVault\.git` 은 빈 저장소다. 커밋·푸시는 `%APPDATA%\cloudvault\source-history.git`(core.worktree=D:/CloudVault) 로: `git --git-dir=... --work-tree=D:\CloudVault ...`.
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
