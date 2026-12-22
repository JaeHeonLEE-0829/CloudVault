// v13.4 S4: the diagnostics file — settings without secrets or paths, counts never names, masked log tails, rclone.log
// only when asked.
import { describe, expect, it } from 'vitest'
import { diagnosticsText, settingsLines, tailLines, type DiagnosticsInput } from '../src/main/safety/diagnostics'
import { vocabFrom } from '../src/main/safety/mask'

describe('the settings', () => {
  it('numbers, flags and remote names as they are; paths and folder names only as set or not; secrets hidden', () => {
    const lines = settingsLines({
      vaultRemote: 'gcrypt',
      mountPoint: 'X:',
      autoMount: true,
      stagingDir: 'D:\\홍길동\\stage',
      lastDownloadFolder: '',
      lastUploadFolder: '사진/가족',
      vaultFolder: 'vault',
      transferWindow: { x: 10, y: 20, width: 600, height: 400 },
      extraProtected: ['mega2'],
      apiToken: 'abc',
      somethingNew: 'C:\\x',
      ui: { theme: 'dark', zoom: 125, downloadDir: 'E:\\받은 파일', previewPx: 768 }
    })
    expect(lines).toEqual([
      'vaultRemote: gcrypt',
      'mountPoint: X:',
      'autoMount: true',
      'stagingDir: (정해짐)',
      'lastDownloadFolder: (없음)',
      'lastUploadFolder: (정해짐)',
      'vaultFolder: (정해짐)',
      'transferWindow: {x=10, y=20, width=600, height=400}',
      'extraProtected: 1개',
      'apiToken: (숨김)',
      'somethingNew: (string)',
      'ui.theme: dark',
      'ui.zoom: 125',
      'ui.downloadDir: (정해짐)',
      'ui.previewPx: 768'
    ])
    expect(settingsLines(null)).toEqual(['(읽지 못함)'])
  })
})

describe('the text', () => {
  const base: DiagnosticsInput = {
    at: Date.UTC(2026, 11, 10, 5),
    versions: [
      ['앱', '0.1.0 (빌드 abc)'],
      ['Windows', '10.0.19045']
    ],
    safeMode: { on: true, reason: 'crashes' },
    runs: [{ at: Date.UTC(2026, 11, 10, 4), ok: false, clean: false }],
    check: { at: Date.UTC(2026, 11, 10, 5), worst: 'problem', withDrive: false, lines: [{ id: 'rclone', verdict: 'problem', text: 'rclone 이 응답하지 않습니다.' }] },
    settings: { vaultRemote: 'gcrypt', stagingDir: 'C:\\Users\\pllop\\x' },
    files: [{ name: 'favorites.json', state: 'bad', bytes: 12 }],
    counts: [['즐겨찾기', '폴더 1개, 항목 3개']],
    appLog: ['old line'].concat(Array.from({ length: 400 }, (_, i) => `2026-12-10T05:00:${i} 보관함 삭제: 사진/홍길동 ${i}.jpg (파일)`)).join('\n'),
    crashLog: '=== 2026 uncaughtException\nError: boom C:\\Users\\pllop\\secret.txt\n    at f (C:\\Users\\pllop\\AppData\\Local\\Programs\\CloudVault\\resources\\app.asar\\out\\main\\index.js:1:2)\n',
    mask: { vocab: vocabFrom('보관함 삭제 파일 rclone 이 응답하지 않습니다'), remotes: ['gcrypt'], keep: [], names: [] }
  }

  it('holds the sections, the check, the counts, and the masked tails; no name, no path, no secret', () => {
    const text = diagnosticsText(base)
    for (const s of ['[판]', '[시작 점검', '[설정]', '[기록 파일]', '[개수]', '[app.log 마지막 300줄]', '[crash.log 마지막 200줄]']) expect(text).toContain(s)
    expect(text).toContain('안전 모드: 예 (crashes)')
    expect(text).toContain('문제 | rclone 이 응답하지 않습니다.')
    expect(text).toContain('즐겨찾기 (favorites.json): 깨짐, 12바이트')
    expect(diagnosticsText({ ...base, files: [{ name: 'favorites.json', state: 'other', bytes: 12 }] })).toContain('다른 판의 형식, 12바이트')
    expect(text).toContain('stagingDir: (정해짐)')
    expect(text).toContain('<앱>\\out\\main\\index.js:1:2')
    expect(text).not.toMatch(/홍길동|사진|pllop|secret\.txt/)
    expect(text).not.toContain('old line')
    expect(text).not.toContain('rclone.log')
    expect(text.split('\r\n').every((l) => !l.includes('\n'))).toBe(true)
  })

  it('rclone.log only when asked, with its names but without secrets or paths of this PC', () => {
    const text = diagnosticsText({ ...base, rcloneLog: '2026/12/10 INFO : 문서/a.txt: Copied\n2026/12/10 INFO : 가족/b.jpg: Copied\n2026/12/10 DEBUG : pass = hunter2\nopen C:\\Users\\pllop\\x' })
    expect(text).toContain('[rclone.log 마지막 200줄 (파일 이름 포함)]')
    expect(text).toContain('문서/a.txt: Copied')
    expect(text).not.toMatch(/hunter2|pllop|가족|b\.jpg/)
  })

  it('a log tail keeps the last lines', () => {
    expect(tailLines('a\nb\nc\n', 2)).toBe('b\nc')
    expect(tailLines('', 5)).toBe('')
  })
})
