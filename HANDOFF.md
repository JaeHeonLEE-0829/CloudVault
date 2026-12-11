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
