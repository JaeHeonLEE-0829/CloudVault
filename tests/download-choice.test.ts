// Whether a download goes straight to the chosen folder or asks (the folder may be gone since it was chosen).
import { describe, expect, it } from 'vitest'
import { downloadChoice } from '../src/main/transfer/downloadTarget'

describe('downloadChoice', () => {
  it('asks when no folder is chosen', async () => {
    expect(await downloadChoice(null, async () => true, 'X:')).toEqual({ kind: 'ask' })
  })

  it('goes straight to a chosen folder that is there', async () => {
    expect(await downloadChoice('D:/받은 파일', async () => true, 'X:')).toEqual({ kind: 'direct', dir: 'D:/받은 파일' })
  })

  it('asks when the folder is gone', async () => {
    expect(await downloadChoice('D:/없음', async () => false, 'X:')).toEqual({ kind: 'ask' })
  })

  it('asks when checking the folder throws', async () => {
    expect(
      await downloadChoice(
        'D:/x',
        async () => {
          throw new Error('EIO')
        },
        'X:'
      )
    ).toEqual({ kind: 'ask' })
  })
})
