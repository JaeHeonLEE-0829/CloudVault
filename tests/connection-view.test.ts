import { describe, expect, it } from 'vitest'
import { MOUNTED_TEXT, UNMOUNTED_TEXT, mountExplain, toggleLabel, uploadHint } from '../src/renderer/src/screens/connectionView'

describe('connection line texts', () => {
  it('names the two states', () => {
    expect(MOUNTED_TEXT).toBe('연결됨')
    expect(UNMOUNTED_TEXT).toBe('연결 안 됨')
  })

  it('labels the toggle button, with its busy texts', () => {
    expect(toggleLabel(true, false)).toBe('연결 해제')
    expect(toggleLabel(false, false)).toBe('드라이브로 연결')
    expect(toggleLabel(true, true)).toBe('연결을 해제하는 중…')
    expect(toggleLabel(false, true)).toBe('연결하는 중…')
  })

  it('explains the connection', () => {
    expect(mountExplain({ mounted: true, mountPoint: 'X:' })).toBe(
      '보관함이 X: 드라이브로 연결되어 있습니다. 파일 탐색기에서 일반 드라이브처럼 열고 저장할 수 있습니다.'
    )
    expect(mountExplain({ mounted: false, mountPoint: 'X:' })).toBe(
      '연결하면 보관함이 파일 탐색기에 X: 드라이브로 나타나, 일반 폴더처럼 쓸 수 있습니다.'
    )
  })
})

describe('uploadHint', () => {
  it('names the folder in the middle', () => {
    const h = uploadHint('사진')
    expect(h.before + h.folder + h.after).toBe(
      '탐색기에서 파일과 폴더를 섞어 여러 개 골라 이 상자에 끌어다 놓으면 지금 보고 있는 폴더(사진)에 암호화되어 올라갑니다. 탐색기에서 고른 뒤 마우스 오른쪽 단추의 ‘CloudVault로 구글 드라이브에 업로드’ 로도 한 번에 올릴 수 있습니다.'
    )
    expect(h.folder).toBe('사진')
  })
})
