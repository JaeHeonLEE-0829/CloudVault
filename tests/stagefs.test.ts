// Which fs the staging folder is handled with. Inside Electron, Node's fs reads any file named *.asar as a
// folder (Electron's own archive format); MEGA folders hold such files (Electron-based games ship
// resources/app.asar), so staging must use Electron's untouched copy of fs, "original-fs".
import * as nodeFs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { pickStageFs } from '../src/main/stagefs'

describe('staging file access', () => {
  it("inside Electron it is Electron's untouched fs", () => {
    const original = { name: 'original-fs' }
    const asked: string[] = []
    const got = pickStageFs('45.5.0', (id) => {
      asked.push(id)
      return original
    })
    expect(got).toBe(original)
    expect(asked).toEqual(['original-fs'])
  })

  it("outside Electron (tests, scripts) it is Node's fs, and nothing else is loaded", () => {
    const got = pickStageFs(undefined, () => {
      throw new Error('must not be loaded outside Electron')
    })
    expect(got).toBe(nodeFs)
  })
})
