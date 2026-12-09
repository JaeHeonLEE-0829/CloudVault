// The names rclone's local backend writes on a Windows disk: every pair below was measured with rclone 1.76
// (2026-12-08, a sandbox crypt remote and a mount of it; see the v13 bundle A report). Characters are built from
// their code points: several of them look like the ASCII ones.
import { describe, expect, it } from 'vitest'
import { fromLocalName, fromLocalPath, toLocalName, toLocalSegments } from '../src/main/vault/rcloneNames'

const c = (...codes: number[]): string => String.fromCharCode(...codes)
const Q = c(0x201b) // the quote
const FW = { lt: c(0xff1c), gt: c(0xff1e), colon: c(0xff1a), quote: c(0xff02), backslash: c(0xff3c), bar: c(0xff5c), what: c(0xff1f), star: c(0xff0a) }
const SPACE = c(0x2420)
const PERIOD = c(0xff0e)
const CTL1 = c(0x2401)
const TAB = c(0x2409)
const DEL = c(0x2421)

describe('toLocalName: a vault name as rclone writes it on a Windows disk', () => {
  it('the characters Windows forbids become their fullwidth forms', () => {
    expect(toLocalName('a?b|c*d:e<f>g"h')).toBe(`a${FW.what}b${FW.bar}c${FW.star}d${FW.colon}e${FW.lt}f${FW.gt}g${FW.quote}h`)
    expect(toLocalName('bs\\x')).toBe(`bs${FW.backslash}x`)
    expect(toLocalName('n?w|file.txt')).toBe(`n${FW.what}w${FW.bar}file.txt`)
  })

  it('a space or a period that ends the name, and only that one', () => {
    expect(toLocalName('sp ')).toBe(`sp${SPACE}`)
    expect(toLocalName('dot.')).toBe(`dot${PERIOD}`)
    expect(toLocalName('mid x.y z')).toBe('mid x.y z')
    expect(toLocalName(' lead')).toBe(' lead')
    expect(toLocalName('.lead')).toBe('.lead')
  })

  it('control characters become their pictures; the picture a vault name holds stays', () => {
    expect(toLocalName('raw\u0001')).toBe(`raw${CTL1}`)
    expect(toLocalName(`std${CTL1}`)).toBe(`std${CTL1}`)
    expect(toLocalName('tab\there')).toBe(`tab${TAB}here`)
    expect(toLocalName('del\u007fx')).toBe('del\u007fx')
    expect(toLocalName(`del${Q}${DEL}z.txt`)).toBe(`del${DEL}z.txt`)
  })

  it('a form the vault name really holds goes behind the quote, and the quote is doubled', () => {
    expect(toLocalName(`full${FW.what}width.txt`)).toBe(`full${Q}${FW.what}width.txt`)
    expect(toLocalName(`fwq${FW.quote}x${FW.bar}y`)).toBe(`fwq${Q}${FW.quote}x${Q}${FW.bar}y`)
    expect(toLocalName(`lit${SPACE}`)).toBe(`lit${Q}${SPACE}`)
    expect(toLocalName(`mid${SPACE}x`)).toBe(`mid${SPACE}x`)
    expect(toLocalName(`fw${PERIOD}`)).toBe(`fw${Q}${PERIOD}`)
    expect(toLocalName(`fwm${PERIOD}x`)).toBe(`fwm${PERIOD}x`)
    expect(toLocalName(`q${Q}${FW.what}y`)).toBe(`q${Q}${Q}${Q}${FW.what}y`)
    expect(toLocalName(`z${Q}${Q}w`)).toBe(`z${Q}${Q}w`)
    expect(toLocalName(`t${Q}a`)).toBe(`t${Q}${Q}a`)
  })

  it('every other name is written as it is', () => {
    for (const n of ['사진.jpg', 'a b', 'con', 'aux.txt', 'a#b&c', 'ｆｕｌｌ']) expect(toLocalName(n), n).toBe(n)
  })
})

describe('fromLocalName: the vault name of a name on a Windows disk', () => {
  it('fullwidth forms become the characters Windows forbids', () => {
    expect(fromLocalName(`a${FW.what}b${FW.bar}c${FW.star}d${FW.colon}e${FW.lt}f${FW.gt}g${FW.quote}h`)).toBe('a?b|c*d:e<f>g"h')
    expect(fromLocalName(`bs${FW.backslash}x`)).toBe('bs\\x')
    expect(fromLocalName(`${FW.what}lead`)).toBe('?lead')
    expect(fromLocalName(`d${FW.bar}e`)).toBe('d|e')
  })

  it('the forms of a trailing space and period, only at the end', () => {
    expect(fromLocalName(`sp${SPACE}`)).toBe('sp ')
    expect(fromLocalName(`dot${PERIOD}`)).toBe('dot.')
    expect(fromLocalName(`mid${SPACE}x`)).toBe(`mid${SPACE}x`)
    expect(fromLocalName(`fwm${PERIOD}x`)).toBe(`fwm${PERIOD}x`)
  })

  it('a quoted form is that form in the vault name', () => {
    expect(fromLocalName(`full${Q}${FW.what}width.txt`)).toBe(`full${FW.what}width.txt`)
    expect(fromLocalName(`fwq${Q}${FW.quote}x${Q}${FW.bar}y`)).toBe(`fwq${FW.quote}x${FW.bar}y`)
    expect(fromLocalName(`lit${Q}${SPACE}`)).toBe(`lit${SPACE}`)
    expect(fromLocalName(`fw${Q}${PERIOD}`)).toBe(`fw${PERIOD}`)
  })

  it('pictures of control characters stay (rclone names them so), DEL gets its picture, quotes double', () => {
    expect(fromLocalName(`raw${CTL1}`)).toBe(`raw${CTL1}`)
    expect(fromLocalName(`tab${TAB}here`)).toBe(`tab${TAB}here`)
    expect(fromLocalName(`q${Q}${CTL1}z`)).toBe(`q${Q}${CTL1}z`)
    expect(fromLocalName('del\u007fx')).toBe(`del${DEL}x`)
    expect(fromLocalName(`del${DEL}x`)).toBe(`del${Q}${DEL}x`)
    expect(fromLocalName(`q${Q}${Q}${Q}${FW.what}y`)).toBe(`q${Q}${Q}${FW.what}y`)
    expect(fromLocalName(`z${Q}${Q}w`)).toBe(`z${Q}${Q}w`)
    expect(fromLocalName(`t${Q}${Q}a`)).toBe(`t${Q}${Q}a`)
    expect(fromLocalName(`t${Q}a`)).toBe(`t${Q}${Q}a`)
    expect(fromLocalName(`end${Q}`)).toBe(`end${Q}${Q}`)
  })

  it('a name the app can show round-trips', () => {
    for (const n of ['사진.jpg', 'a?b', 'fold|er', 'q"uote.txt', 'co:lon', 'lt<gt>', 'st*ar', 'sp ', 'dot.', `full${FW.what}width.txt`, `std${CTL1}`, 'plain'])
      expect(fromLocalName(toLocalName(n)), n).toBe(n)
  })
})

describe('paths', () => {
  it('a vault path as the segments on the disk', () => {
    expect(toLocalSegments('d|e/n?w|file.txt')).toEqual([`d${FW.bar}e`, `n${FW.what}w${FW.bar}file.txt`])
    expect(toLocalSegments('사진/2024/a.jpg')).toEqual(['사진', '2024', 'a.jpg'])
    expect(toLocalSegments('')).toEqual([])
    // Only the end of each segment counts as an end.
    expect(toLocalSegments('a./b /c')).toEqual([`a${PERIOD}`, `b${SPACE}`, 'c'])
  })

  it('a path read from the cache of the drive is the vault path (v13 A1: the files being copied in)', () => {
    // As the cache folders of a sandbox mount named a file written through the drive as d|e/n?w|file.txt.
    expect(fromLocalPath(`d${FW.bar}e/n${FW.what}w${FW.bar}file.txt`)).toBe('d|e/n?w|file.txt')
    expect(fromLocalPath(`ct${c(0x2403)}l${FW.quote}q.txt`)).toBe(`ct${c(0x2403)}l"q.txt`)
    expect(fromLocalPath('사진/2024/a.jpg')).toBe('사진/2024/a.jpg')
    expect(fromLocalPath('')).toBe('')
  })
})
