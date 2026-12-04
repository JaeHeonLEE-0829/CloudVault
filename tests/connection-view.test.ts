import { describe, expect, it } from 'vitest'
import {
  MOUNTED_TEXT,
  UNMOUNTED_TEXT,
  UPLOAD_HINT_SHORT,
  connectionNote,
  connectionText,
  dropText,
  mountExplain,
  toggleLabel,
  toggleShort,
  uploadHint,
  uploadHintText,
  winfspMissingText
} from '../src/renderer/src/screens/connectionView'

// v12 (A6 + A5): one sentence for both places; only the words saying where uploading still works differ.
describe('winfspMissingText', () => {
  it('keeps the vault screen text as it was', () => {
    expect(winfspMissingText('vault')).toBe(
      '이 기능에는 WinFsp라는 프로그램이 필요한데, 이 PC에 설치되어 있지 않습니다. 설치한 뒤 앱을 다시 켜 주세요. 아래의 올리기·내려받기는 WinFsp 없이도 쓸 수 있습니다.'
    )
  })
  it('names the vault screen in the settings, where nothing below it uploads', () => {
    expect(winfspMissingText('settings')).toBe(
      '이 기능에는 WinFsp라는 프로그램이 필요한데, 이 PC에 설치되어 있지 않습니다. 설치한 뒤 앱을 다시 켜 주세요. ‘보관함’ 화면의 올리기·내려받기는 WinFsp 없이도 쓸 수 있습니다.'
    )
    expect(winfspMissingText('settings')).not.toContain('아래의')
  })
})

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
      '보관함이 X: 드라이브로 연결되어 있습니다. 파일 탐색기에서 일반 드라이브처럼 열고 저장할 수 있습니다. 탐색기로 X: 에 넣은 파일은 같은 것이 보관함에 있어도 다시 올립니다. 많은 파일은 ‘보관함’ 화면의 [올리기]나 끌어다 놓기를 쓰면 이미 있는 것을 건너뜁니다.'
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
      '탐색기에서 파일과 폴더를 섞어 여러 개 골라 이 상자에 끌어다 놓으면 지금 보고 있는 폴더(사진)에 암호화되어 올라갑니다. 탐색기에서 고른 뒤 마우스 오른쪽 단추의 ‘CloudVault로 구글 드라이브에 업로드’ 로도 한 번에 올릴 수 있습니다. 어느 쪽이든 이미 보관함에 있는 같은 파일은 건너뜁니다.'
    )
    expect(h.folder).toBe('사진')
  })

  it('is one sentence for the tooltip of the status line', () => {
    expect(uploadHintText('보관함 맨 위')).toBe(
      '탐색기에서 파일과 폴더를 섞어 여러 개 골라 이 상자에 끌어다 놓으면 지금 보고 있는 폴더(보관함 맨 위)에 암호화되어 올라갑니다. 탐색기에서 고른 뒤 마우스 오른쪽 단추의 ‘CloudVault로 구글 드라이브에 업로드’ 로도 한 번에 올릴 수 있습니다. 어느 쪽이든 이미 보관함에 있는 같은 파일은 건너뜁니다.'
    )
  })

  it('has the short line of the status line', () => {
    expect(UPLOAD_HINT_SHORT).toBe(
      '탐색기에서 끌어다 놓으면 지금 폴더에 올라갑니다 (이미 있는 파일은 건너뜀) · 우클릭 ‘CloudVault로 구글 드라이브에 업로드’ 도 됩니다'
    )
  })
})

describe('the command row', () => {
  it('says the letter and the state in one piece', () => {
    expect(connectionText({ mounted: true, mountPoint: 'X:' })).toBe('X: 연결됨')
    expect(connectionText({ mounted: false, mountPoint: 'Y:' })).toBe('Y: 연결 안 됨')
  })

  it('says, as the tooltip of a connected drive, that files put on it are sent again and what skips them', () => {
    expect(connectionNote({ mounted: true, mountPoint: 'Y:' })).toBe(
      '탐색기로 Y: 에 넣은 파일은 같은 것이 보관함에 있어도 다시 올립니다. 많은 파일은 [올리기]나 이 창에 끌어다 놓기를 쓰면 이미 있는 것을 건너뜁니다.'
    )
    expect(connectionNote({ mounted: false, mountPoint: 'Y:' })).toBeUndefined()
  })

  it('labels its small button, the same while busy', () => {
    expect(toggleShort(true)).toBe('연결 해제')
    expect(toggleShort(false)).toBe('연결')
  })
})

describe('dropText', () => {
  it('names the folder the files would go to', () => {
    expect(dropText('보관함 맨 위')).toBe('여기에 놓으면 ‘보관함 맨 위’에 올라갑니다')
    expect(dropText('사진/2024')).toBe('여기에 놓으면 ‘사진/2024’에 올라갑니다')
  })
})
