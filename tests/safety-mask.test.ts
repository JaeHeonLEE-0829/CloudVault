// v13.4 S4: the masking of the diagnostics file with hostile inputs — Korean names, names with spaces, paths of this PC
// and of the vault, rclone connection strings, URLs with tokens, `pass =` / `token =` lines, stacks.
import { describe, expect, it } from 'vitest'
import { maskLine, maskText, vocabFrom, type MaskOptions } from '../src/main/safety/mask'

// The words the app's own lines use (in the app this comes from its bundle).
const vocab = vocabFrom(`
  보관함 삭제 새 폴더 파일 이름 바꿈 옮김 개 개에서 멈춤 합치기 둘 다 두기 개 옮김 번호 붙임 합친
  우클릭 올리기 확인 외 실패 같은 이름이 이미 있습니다 옮기지 않았습니다 옮길 수 없는 항목 그 폴더에
  전송 묶음 이 다시 시작되어 이어서 보냅니다 번째 임시 보관 폴더가 예상과 다름 앱이 보는 곳 끊긴 복사를 가려내지 못함
  색인 만들기 읽지 다시 연결 가 설치되어 있지 않습니다 썸네일 시작 못했습니다 열기 \\uc548\\ub155
`)
const o: MaskOptions = { vocab, remotes: ['gcrypt', 'gdrive', 'mega'], keep: ['vault:move', 'bin:list'], names: ['ProjectX', 'Vacation2024'] }
const m = (line: string, extra: Partial<MaskOptions> = {}): string => maskLine(line, { ...o, ...extra })

const SEEDED = ['사진', '가족', '여행', '홍길동', '김철수', 'IMG 001', 'Secret Plan', 'Holiday', 'Plans', 'My Docs', 'pllop', '東京', 'ya29', 'hunter2', 'abc123', 'xyz', 'ProjectX', 'Vacation2024']

describe('the app’s own name-bearing lines', () => {
  it('보관함 삭제 / 새 폴더 / 이름 바꿈 / 옮김 / 우클릭 올리기', () => {
    expect(m('2026-12-10T05:00:00.000Z 보관함 삭제: 사진/가족 여행/IMG 001.jpg (폴더)')).toBe('2026-12-10T05:00:00.000Z 보관함 삭제: <이름> (폴더)')
    expect(m('보관함 새 폴더: 가족 여행 2024')).toBe('보관함 새 폴더: <이름>')
    expect(m('보관함 이름 바꿈: 일기/홍길동 메모.txt → 홍길동 비밀.txt')).toBe('보관함 이름 바꿈: <이름> → <이름>')
    expect(m('보관함 옮김: 3개 → 프로젝트/My Docs, 1개에서 멈춤 (합치기: 2개 옮김, 번호 붙임 0개, 합친 폴더 1개)')).toBe(
      '보관함 옮김: 3개 → <이름>, 1개에서 멈춤 (합치기: 2개 옮김, 번호 붙임 0개, 합친 폴더 1개)'
    )
    expect(m('보관함 옮김: 2개 → Holiday')).toBe('보관함 옮김: 2개 → <이름>')
    expect(m('우클릭 올리기 확인: Secret Plan.docx 외 4개')).toBe('우클릭 올리기 확인: <이름> 외 4개')
  })

  it('refusals that name an item, the channel name kept', () => {
    expect(m('vault:move 실패 (12ms): 같은 이름이 이미 있습니다: Holiday')).toBe('vault:move 실패 (12ms): 같은 이름이 이미 있습니다: <이름>')
    expect(m('vault:move 실패 (5ms): 옮기지 않았습니다. 옮길 수 없는 항목: Plans — 이미 그 폴더에 있습니다. 외 2개')).toBe(
      'vault:move 실패 (5ms): 옮기지 않았습니다. 옮길 수 없는 항목: <이름> — 이미 그 폴더에 있습니다. 외 2개'
    )
    expect(m('전송 묶음 ‘김철수 사진 외 3개’: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)')).toBe(
      '전송 묶음 ‘<이름>’: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)'
    )
  })
})

describe('secrets', () => {
  it('`pass =`, `token =`, password:, Bearer and Google tokens', () => {
    expect(m('pass = abc123')).toBe('pass = <숨김>')
    expect(m('token = {"access_token":"ya29.a0AfH6SMB","expiry":"2026-12-10"}')).toBe('token = <숨김>')
    expect(m('  password: hunter2')).toBe('  password = <숨김>')
    expect(m('"client_secret": "GOCSPX-abcdef"')).toBe('client_secret = <숨김>')
    expect(m('header Authorization: Bearer ya29.xyz')).not.toMatch(/ya29|xyz/)
    expect(m('refresh 1//0gAbCdEfGhIjKlMnOp')).toBe('refresh <숨김>')
    expect(m('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefgh')).toBe('jwt <숨김>')
    expect(m('job 7 id AbCdEf0123456789AbCdEf0123456789XYZ ended')).toBe('job 7 id <id> ended')
  })
  it('a URL with a token in it goes whole, and so does an e-mail address', () => {
    const out = m('fetch failed: https://oauth2.googleapis.com/token?refresh_token=1//0gABC&client_secret=xyz')
    expect(out).toContain('<주소>')
    expect(out).not.toMatch(/googleapis|refresh_token=1|0gABC|xyz/)
    expect(m('login as someone.name+x@gmail.com done')).toBe('login as <주소> done')
    expect(m('see http://127.0.0.1:53682/auth?state=abc')).toBe('see <주소>')
  })
})

describe('paths', () => {
  it('a Windows path with spaces and Korean goes to the end of the line', () => {
    const out = m('X: 임시 보관 폴더가 예상과 다름 (rclone: C:\\Users\\홍 길동\\AppData\\Local\\rclone\\vfs\\gcrypt, 앱이 보는 곳: D:\\cache dir\\x) - 끊긴 복사를 가려내지 못함')
    expect(out).toBe('X: 임시 보관 폴더가 예상과 다름 (rclone: <경로>')
  })
  it('long paths, forward slashes and UNC paths', () => {
    expect(m('failed \\\\?\\C:\\Users\\pllop\\a b.txt')).toBe('<경로>')
    expect(m('failed C:/Users/pllop/a.txt')).toBe('<경로>')
    expect(m('open \\\\nas\\share\\홍길동\\a.txt failed')).toBe('<경로>')
    // A drive letter alone is not a path.
    expect(m('X: 다시 연결 실패: WinFsp 가 설치되어 있지 않습니다.')).toBe('X: 다시 연결 실패: WinFsp 가 설치되어 있지 않습니다.')
  })
  it('rclone paths of the remotes, with connection strings too', () => {
    expect(m("couldn't list directory: gcrypt:사진/2024 여행: directory not found")).toBe("couldn't list directory: <경로>")
    expect(m('Failed to copy: gcrypt,remote="gdrive,description=cv-abc-def:vault":사진/a.jpg: object not found')).toBe('Failed to copy: <경로>')
    expect(m('open gcrypt:사진/a.jpg now')).toBe('<경로>')
    expect(m('vault:move 시작')).toBe('vault:move 시작')
  })

  it('rclone-style error lines: the whole path goes, ASCII words with spaces included (review S7)', () => {
    expect(m('Failed to copy: Personal Finance/Bank Statements/March statement.pdf: failed to open source object: x')).toBe('Failed to copy: <경로>')
    expect(m('2026/12/10 05:00:00 ERROR : Family Photos/Summer Trip 2024/beach day.jpg: Failed to copy: x')).toBe('2026/12/10 05:00:00 ERROR : <경로>')
    expect(m('Medical Records: error reading source directory: directory not found')).toBe('<경로>: error reading source directory: directory not found')
    expect(m('2026-12-10T05:00:00.000Z vault:move 실패 (3ms): 옮기지 못했습니다: Tax Papers 2023: directory not found')).toBe(
      '2026-12-10T05:00:00.000Z vault:move 실패 (3ms): 옮기지 못했습니다: <경로>: directory not found'
    )
    expect(m('2026-12-10T05:00:00.000Z Old Taxes: object not found')).toBe('2026-12-10T05:00:00.000Z <경로>: object not found')
    expect(m('색인 만들기 실패: directory not found')).toBe('색인 만들기 실패: directory not found')
    expect(m('couldn\'t move Wedding Album: permission denied')).toBe('<경로>')
    for (const name of ['Personal', 'Finance', 'Family', 'Trip', 'Medical', 'Records', 'Tax', 'Papers', 'Wedding']) {
      expect(
        maskText(
          [
            'Failed to copy: Personal Finance/Bank Statements/March statement.pdf: x',
            'ERROR : Family Photos/Summer Trip 2024/beach day.jpg: x',
            'Medical Records: error reading source directory: directory not found',
            'vault:move 실패 (3ms): 옮기지 못했습니다: Tax Papers 2023: directory not found',
            "couldn't move Wedding Album: permission denied"
          ].join('\n'),
          o
        )
      ).not.toContain(name)
    }
  })
  it('vault paths and file names in free text', () => {
    expect(m('색인 만들기 실패: 가족앨범/2024 여행/a.jpg 읽지 못함')).toBe('색인 만들기 실패: <경로> 읽지 못함')
    expect(m('copy of report.pdf failed')).toBe('<이름>')
    expect(m("can't open 'My Secret.txt'")).toBe('<경로>')
    expect(m("it is 'My Secret.txt' here")).toBe('<이름>')
    expect(m('썸네일 3 / 5, 3/5 done, v1.69.1')).toBe('썸네일 3 / 5, 3/5 done, v1.69.1')
  })
  it('a stack keeps the app’s own file and line, not the install folder', () => {
    expect(m('    at Object.<anonymous> (C:\\Users\\pllop\\AppData\\Local\\Programs\\CloudVault\\resources\\app.asar\\out\\main\\index.js:12:34)')).toBe(
      '    at Object.<anonymous> (<앱>\\out\\main\\index.js:12:34)'
    )
    expect(m('    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)')).toBe(
      '    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)'
    )
    expect(m('    at f (D:\\CloudVault\\out\\main\\index.js:1:2)')).toBe('    at f (<앱>\\out\\main\\index.js:1:2)')
  })
})

describe('names', () => {
  it('a Hangul word that is no word of the app is a name; the app’s words stay', () => {
    expect(m('색인 만들기 실패: 가족앨범 읽지 못함')).toBe('색인 만들기 실패: <이름> 읽지 못함')
    expect(m('색인 만들기 실패: 東京の写真 Привет')).toBe('색인 만들기 실패: <이름>')
    expect(m('보관함 안녕')).toBe('보관함 안녕')
  })
  it('names the stores hold are masked wherever they appear', () => {
    expect(m('upload ProjectX done, then Vacation2024.')).toBe('<이름>.')
  })
  it('without the app’s words every Hangul word goes (nothing leaks when the bundle can not be read)', () => {
    expect(m('보관함 홍길동', { vocab: new Set() })).toBe('<이름>')
  })
  it('masking twice changes nothing more', () => {
    for (const line of ['보관함 삭제: 사진/가족 (폴더)', 'pass = x', 'gcrypt:a/b', '    at f (C:\\x\\app.asar\\out\\main\\index.js:1:2)']) {
      expect(m(m(line))).toBe(m(line))
    }
  })
})

describe('names with spaces (sandbox review FAIL 3)', () => {
  it('the line the sandbox seeded: the whole name goes, not only its last word', () => {
    expect(m('2026-12-10T05:00:00.000Z vault:rename 실패: ZZNAMEZZ 파일.txt (Y:\\ZZPATHZZ\\안쪽\\x)')).toBe('2026-12-10T05:00:00.000Z vault:rename 실패: <경로>')
    expect(m('vault:rename 실패: ZZNAMEZZ 파일.txt')).toBe('vault:rename 실패: <이름>')
  })
  it('its neighbours: spaces, parentheses, Korean and ASCII mixed, quoted and unquoted', () => {
    const cases: [string, string][] = [
      ['열기 실패: Annual Report (final) v2.pdf', '열기 실패: <이름>'],
      ['열기 실패: Annual Report (final) v2.pdf (폴더)', '열기 실패: <이름> (폴더)'],
      ['열기 실패: 가족 Trip 2024 사진.jpg', '열기 실패: <이름>'],
      ['열기 실패: ZZ 홍길동 notes', '열기 실패: <이름>'],
      ['열기 실패: "ZZ Secret Plan.docx" 외 2개', '열기 실패: "<이름>" 외 2개'],
      ['열기 실패: ‘ZZ Secret Plan’ 외 2개', '열기 실패: ‘<이름>’ 외 2개'],
      ['열기 실패: My Docs/Plan A.txt 읽지 못함', '열기 실패: <경로> 읽지 못함'],
      ['보관함 삭제: ZZ My Photos 2024 (폴더)', '보관함 삭제: <이름> (폴더)'],
      ['보관함 이름 바꿈: Old Name.txt → New Name (1).txt', '보관함 이름 바꿈: <이름> → <이름>']
    ]
    for (const [line, want] of cases) expect(m(line)).toBe(want)
    for (const [line] of cases) for (const w of ['ZZNAMEZZ', 'ZZ', 'Annual', 'Report', 'final', 'Trip', 'Secret', 'Plan', 'Docs', 'Photos', 'Old', 'New']) {
      expect(m(line).split(/[^A-Za-z]+/)).not.toContain(w)
    }
  })
  it('lines without a name are not touched by it', () => {
    expect(m('2026-12-10T05:00:00.000Z vault:move 실패 (3ms): 옮기지 못했습니다: directory not found')).toBe(
      '2026-12-10T05:00:00.000Z vault:move 실패 (3ms): 옮기지 못했습니다: directory not found'
    )
    expect(m('보관함 옮김: 3개 → My Docs, 1개에서 멈춤 (합치기: 2개 옮김, 번호 붙임 0개, 합친 폴더 1개)')).toBe(
      '보관함 옮김: 3개 → <이름>, 1개에서 멈춤 (합치기: 2개 옮김, 번호 붙임 0개, 합친 폴더 1개)'
    )
  })
})

describe('rclone.log (the user asked for names)', () => {
  it('keeps names and dates, masks secrets, addresses and paths of this PC', () => {
    const ko = { keepNames: true }
    expect(m('2026/12/10 05:00:00 INFO  : 문서/가족 여행/a.txt: Copied (new)', ko)).toBe('2026/12/10 05:00:00 INFO  : 문서/가족 여행/a.txt: Copied (new)')
    expect(m('2026/12/10 05:00:00 DEBUG : token = {"access_token":"ya29.x"}', ko)).toBe('2026/12/10 05:00:00 DEBUG : token = <숨김>')
    expect(m('2026/12/10 ERROR : open C:\\Users\\홍길동\\a.txt: denied', ko)).toBe('2026/12/10 ERROR : open <경로>')
  })
})

describe('a whole log', () => {
  it('no seeded name or secret survives', () => {
    const log = [
      '2026-12-10T05:00:00.000Z 보관함 삭제: 사진/가족 여행/IMG 001.jpg (파일)',
      '2026-12-10T05:00:01.000Z 우클릭 올리기 확인: Secret Plan.docx 외 1개',
      '2026-12-10T05:00:02.000Z vault:move 실패 (3ms): 같은 이름이 이미 있습니다: Holiday',
      '2026-12-10T05:00:03.000Z 전송 묶음 ‘김철수 외 2개’: rclone 이 다시 시작되어 이어서 보냅니다 (1번째)',
      '2026-12-10T05:00:04.000Z 보관함 옮김: 1개 → My Docs/Plans',
      '2026-12-10T05:00:05.000Z X: 다시 연결 실패: C:\\Users\\pllop\\홍길동\\x',
      '2026-12-10T05:00:06.000Z 색인 만들기 실패: 東京 ProjectX/Vacation2024',
      'pass = hunter2',
      'token = {"access_token":"ya29.abc123","refresh_token":"1//xyz"}'
    ].join('\r\n')
    const out = maskText(log, o)
    for (const s of SEEDED) expect(out).not.toContain(s)
    expect(out.split('\n')).toHaveLength(9)
  })
})
