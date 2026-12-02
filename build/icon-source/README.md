# 앱 아이콘 (v7.1, 시안 A: 구름 + 자물쇠)

`build/icon.ico` 의 원본. exe·설치 파일(`package.json` `build.win.icon`)과 창·트레이(`src/main/index.ts` 의
`icon.ico?asset`)가 같은 파일을 쓴다.

- `icon.svg` — 큰 그림 (40·48·64·128·256). 256 단위: 타일 `#2c62d6` (x16 y16 w224 h224 rx52), 흰 구름, 타일 색 자물쇠와 흰 열쇠 구멍.
- `icon-32.svg` — 24·32 용으로 다듬은 그림 (열쇠 구멍 없음, 굵은 자물쇠).
- `icon-16.svg` — 16·20 용으로 다듬은 그림 (타일이 칸을 꽉 채움).
- `jobs.json` — 크기마다 어느 그림을 쓰는지.

다시 만드는 법 (Windows, Edge 와 PowerShell 5.1):
1. 빈 작업 폴더 `W` 를 만들고 SVG 세 개를 `W\src\` 에 복사한다.
2. `node render.mjs W jobs.json` — Edge(headless)가 각 크기를 투명 바탕 한 장(`W\out\sheet.png`)에 그린다.
3. `powershell -File crop.ps1 -dir W` — 크기마다 `W\out\<이름>.png` 로 자른다.
4. `powershell -File make-ico.ps1 -out W\out\icon.ico -pngs "16=W\out\s16.png;20=W\out\s20.png;…;256=W\out\s256.png"`
   — 256 은 PNG, 나머지는 32비트 BMP 항목으로 넣는다.
5. 확인: WPF `IconBitmapDecoder` 로 9개 크기가 모두 읽히는지, 작은 크기를 8배로 키워 눈으로 본다.
