// v13.2: the pure rules of the thumbnails - renditions and which one answers a request, the key's modified second, the
// files read directly and the URL that reads one (odd names), what a refusal looks like, a picture's size from its bytes.
import { describe, expect, it } from 'vitest'
import {
  DIRECT_EXTENSIONS,
  DIRECT_MAX_BYTES,
  RENDITIONS,
  decodable,
  directKind,
  fileKey,
  imageSize,
  looksRefused,
  mimeOf,
  modSecond,
  pictureFor,
  pictureMime,
  pictureUrl,
  BIG_PX,
  bigNeeded,
  previewFallbacks,
  sharpNames,
  previewRendition,
  sizesOf,
  renditionFor,
  servePath,
  servedMatches
} from '../src/main/vault/thumbRules'
import { IMAGE_EXTENSIONS } from '../src/shared/vaultNames'
import type { Picture } from '../src/shared/thumbContract'

describe('renditions (T2)', () => {
  it('makes 64, 256 and 512 px of every file', () => {
    expect([...RENDITIONS]).toEqual([64, 256, 512])
  })

  it('answers a request from the smallest rendition at least as big, the master above that', () => {
    expect([1, 32, 48, 64, 65, 96, 128, 192, 256, 257, 384, 512, 513, 1024].map(renditionFor)).toEqual([
      64, 64, 64, 64, 256, 256, 256, 256, 256, 512, 512, 512, 512, 512
    ])
  })

  it('list rows (32 css) take the 64 up to scale 2; tiles 96 / 128 / 192 take 256 at scale 1, the master on a scaled display', () => {
    expect(renditionFor(32 * 1.5)).toBe(64)
    expect(renditionFor(32 * 2)).toBe(64)
    expect(renditionFor(32 * 2.5)).toBe(256)
    expect([96, 128, 192].map((t) => renditionFor(t))).toEqual([256, 256, 256])
    expect(renditionFor(192 * 1.5)).toBe(512)
  })

  it('v13.3 P1: a preview is answered by the smallest rendition of the pixels it needs, the big one (1024) above the master', () => {
    expect(BIG_PX).toBe(1024)
    expect(previewRendition(256, 1)).toEqual({ px: 256, legacy: null })
    expect(previewRendition(256, 1.5)).toEqual({ px: 512, legacy: null })
    expect(previewRendition(384, 1)).toEqual({ px: 512, legacy: null })
    expect(previewRendition(512, 1)).toEqual({ px: 512, legacy: null })
    // 512 css on a 125 % display needs 640 px: the big one (no v13.2 picture of that kind existed).
    expect(previewRendition(512, 1.25)).toEqual({ px: 1024, legacy: null })
    // The user's 768 css at 125 %: 960 px; v13.2 kept such a preview as l960.
    expect(previewRendition(768, 1.25)).toEqual({ px: 1024, legacy: 'l960' })
    expect(previewRendition(768, 1)).toEqual({ px: 1024, legacy: 'l768' })
    expect(previewRendition(1000, 2)).toEqual({ px: 1024, legacy: 'l1024' })
    // A slider value between buckets goes to its bucket.
    expect(previewRendition(600, 1)).toEqual({ px: 1024, legacy: 'l768' })
  })

  it('v13.3 P1: every read makes the big one only while the preview setting needs more than the master', () => {
    expect(bigNeeded(768, 1.25)).toBe(true)
    expect(bigNeeded(768, 1)).toBe(true)
    expect(bigNeeded(512, 1.25)).toBe(true)
    expect(bigNeeded(512, 1)).toBe(false)
    expect(bigNeeded(256, 2)).toBe(false)
    expect(bigNeeded(384, 1.5)).toBe(true)
    expect(bigNeeded(0, 2)).toBe(false) // preview off
    expect(sizesOf(false)).toEqual([64, 256, 512])
    expect(sizesOf(true)).toEqual([64, 256, 512, 1024])
  })

  it('v13.3 P1 (review M2 / N2): the stored pictures a preview may show at once, best first: the sharp ones, then the largest smaller', () => {
    expect(previewFallbacks(1024, 'l960')).toEqual(['r1024', 'l960', 'r512', 'r256', 'r64'])
    expect(previewFallbacks(1024, null)).toEqual(['r1024', 'r512', 'r256', 'r64'])
    // A 256 preview: the 256, else a bigger one (sharp too), else the 64.
    expect(previewFallbacks(256, null)).toEqual(['r256', 'r512', 'r1024', 'r64'])
    expect(sharpNames(256, null)).toEqual(['r256', 'r512', 'r1024'])
    expect(sharpNames(512, null)).toEqual(['r512', 'r1024'])
    expect(sharpNames(1024, 'l960')).toEqual(['r1024', 'l960'])
  })

  it('picks the picture made for a size, else the next bigger, else the biggest', () => {
    const p = (px: number): Picture => ({ px, width: px, height: px, type: 'image/webp', data: new Uint8Array([px % 256]) })
    const all = [p(512), p(64), p(256)]
    expect(pictureFor(all, 256)?.px).toBe(256)
    expect(pictureFor([p(512), p(64)], 256)?.px).toBe(512)
    expect(pictureFor([p(64)], 512)?.px).toBe(64)
    expect(pictureFor([], 64)).toBeNull()
  })
})

describe('the modified time to the whole second (store key)', () => {
  it('floors any number of fraction digits and any zone to the same UTC second', () => {
    const want = '2026-12-09T14:58:32Z'
    for (const t of [
      '2026-12-09T14:58:32Z',
      '2026-12-09T14:58:32.000Z',
      '2026-12-09T14:58:32.999Z',
      '2026-12-09T14:58:32.123456789Z',
      '2026-12-09T23:58:32.5+09:00',
      '2026-12-09T23:58:32+0900',
      '2026-12-09T09:58:32.1-05:00',
      '2026-12-09t14:58:32.7z'
    ])
      expect(modSecond(t), t).toBe(want)
    expect(modSecond('2026-12-09T14:58:33.000Z')).toBe('2026-12-09T14:58:33Z')
  })

  it('keeps text that is no time as it is', () => {
    expect(modSecond('')).toBe('')
    expect(modSecond('t1')).toBe('t1')
  })

  it('a local mtime (node toISOString) and rclone listing of the same file give one key', () => {
    const local = new Date(Date.UTC(2026, 11, 9, 14, 58, 32, 123)).toISOString()
    expect(fileKey({ path: 'a/b.jpg', size: 5, modTime: local })).toBe(fileKey({ path: 'a/b.jpg', size: 5, modTime: '2026-12-09T23:58:32.123456+09:00' }))
    expect(fileKey({ path: 'a/b.jpg', size: 5, modTime: local })).not.toBe(fileKey({ path: 'a/b.jpg', size: 6, modTime: local }))
  })
})

describe('what is read directly (T1)', () => {
  it('the kinds Chromium decodes, each of them a thumbnail kind', () => {
    expect([...DIRECT_EXTENSIONS].sort()).toEqual(['apng', 'avif', 'bmp', 'cur', 'gif', 'ico', 'jfi', 'jfif', 'jpe', 'jpeg', 'jpg', 'pjp', 'pjpeg', 'png', 'webp'])
    for (const e of DIRECT_EXTENSIONS) expect(IMAGE_EXTENSIONS).toContain(e)
  })

  it('up to 48 MB; videos, heic, tif and bigger files go the Windows way', () => {
    expect(directKind('a.JPG', 1000)).toBe(true)
    expect(directKind('a.png', DIRECT_MAX_BYTES)).toBe(true)
    expect(directKind('a.png', DIRECT_MAX_BYTES + 1)).toBe(false)
    expect(DIRECT_MAX_BYTES).toBe(48 * 1024 * 1024)
    for (const n of ['a.mp4', 'a.heic', 'a.tif', 'a.tiff', 'a.txt', 'noext']) expect(directKind(n, 10), n).toBe(false)
    expect(directKind('a.png', NaN)).toBe(false)
  })

  it('names the type of each kind', () => {
    expect(mimeOf('a.jfif')).toBe('image/jpeg')
    expect(mimeOf('a.AVIF')).toBe('image/avif')
    expect(mimeOf('a.bmp')).toBe('image/bmp')
  })
})

describe('the --rc-serve URL', () => {
  it('is /[remote:]/ and every segment percent-encoded (checked against rclone 1.76 with these names)', () => {
    expect(servePath('gcrypt:', 'plain.png')).toBe('/[gcrypt%3A]/plain.png')
    expect(servePath('gcrypt:', 'dir [x] #y/sub ?q&r/a [1] #2 %3 ?4 &5 +6 .png')).toBe(
      '/[gcrypt%3A]/dir%20%5Bx%5D%20%23y/sub%20%3Fq%26r/a%20%5B1%5D%20%232%20%253%20%3F4%20%265%20%2B6%20.png'
    )
    expect(servePath('gcrypt:', '한글 사진 (1).jpg')).toBe('/[gcrypt%3A]/%ED%95%9C%EA%B8%80%20%EC%82%AC%EC%A7%84%20(1).jpg')
    expect(servePath('gcrypt:', '100%.webp')).toBe('/[gcrypt%3A]/100%25.webp')
    // A '%2F' in a name stays a name, not a slash.
    expect(servePath('gcrypt:', 'percent%2F.png')).toBe('/[gcrypt%3A]/percent%252F.png')
    expect(servePath('gcrypt:', 'x+y=z;a,b@c$d.gif')).toBe('/[gcrypt%3A]/x%2By%3Dz%3Ba%2Cb%40c%24d.gif')
  })
})

describe('a refusal by Google', () => {
  it('403 and 429 are refusals', () => {
    expect(looksRefused(403, '')).toBe(true)
    expect(looksRefused(429, '')).toBe(true)
  })

  it('an error answer is one when its text names a rate limit or the quota', () => {
    const quota = `{"error":"failed to find object: googleapi: Error 403: Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user'"}`
    expect(looksRefused(500, quota)).toBe(true)
    expect(looksRefused(500, 'googleapi: Error 403: User Rate Limit Exceeded., userRateLimitExceeded')).toBe(true)
    expect(looksRefused(503, 'rateLimitExceeded')).toBe(true)
    expect(looksRefused(404, 'pacer: low level retry ... Rate limited')).toBe(true)
  })

  it('a file not found, a broken remote or a plain server error is not', () => {
    expect(looksRefused(404, '{"error":"failed to find object: object not found"}')).toBe(false)
    expect(looksRefused(500, `{"error":"failed to make Fs: didn't find section in config file"}`)).toBe(false)
    expect(looksRefused(500, '')).toBe(false)
    expect(looksRefused(401, 'rate limit')).toBe(false)
    expect(looksRefused(200, 'rate limit')).toBe(false)
  })
})

describe('whether what was served is the listed file', () => {
  const item = { path: 'a.jpg', size: 100, modTime: '2026-12-09T14:58:32.123Z' }
  it('its length is the listed size and its Last-Modified the listed second', () => {
    expect(servedMatches(item, 100, 'Wed, 09 Dec 2026 14:58:32 GMT')).toBe(true)
    expect(servedMatches(item, 101, 'Wed, 09 Dec 2026 14:58:32 GMT')).toBe(false)
    expect(servedMatches(item, 100, 'Wed, 09 Dec 2026 14:59:40 GMT')).toBe(false)
  })
  it('allows a second either way, and a missing or odd header', () => {
    expect(servedMatches(item, 100, 'Wed, 09 Dec 2026 14:58:33 GMT')).toBe(true)
    expect(servedMatches(item, null, null)).toBe(true)
    expect(servedMatches(item, 100, 'yesterday')).toBe(true)
  })
})

describe("a picture's size from its first bytes", () => {
  const bytes = (...parts: (number[] | string)[]): Uint8Array =>
    Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)))
  const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
  const le16 = (n: number): number[] => [n & 255, (n >>> 8) & 255]
  const le32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]

  it('PNG, GIF and BMP', () => {
    expect(imageSize(bytes([0x89], 'PNG\r\n\x1a\n', be32(13), 'IHDR', be32(4000), be32(3000), [8, 6, 0, 0, 0]))).toEqual({ width: 4000, height: 3000 })
    expect(imageSize(bytes('GIF89a', le16(320), le16(200), [0, 0]))).toEqual({ width: 320, height: 200 })
    // A bottom-up BMP has a negative height.
    expect(imageSize(bytes('BM', le32(0), le32(0), le32(54), le32(40), le32(640), le32(-480 >>> 0), [0, 0]))).toEqual({ width: 640, height: 480 })
  })

  it('JPEG: the frame size after other segments', () => {
    const app0 = [0xff, 0xe0, 0x00, 0x10, ...'JFIF\0'.split('').map((c) => c.charCodeAt(0)), 1, 1, 0, 0, 1, 0, 1, 0, 0]
    const sof = [0xff, 0xc0, 0x00, 0x11, 8, ...[3000 >> 8, 3000 & 255], ...[4000 >> 8, 4000 & 255], 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]
    expect(imageSize(Uint8Array.from([0xff, 0xd8, ...app0, ...sof]))).toEqual({ width: 4000, height: 3000 })
    // A progressive one (SOF2) too; a DHT before it is skipped.
    const dht = [0xff, 0xc4, 0x00, 0x04, 0, 0]
    const sof2 = [0xff, 0xc2, 0x00, 0x0b, 8, 0, 10, 0, 20, 1, 1, 0x11, 0]
    expect(imageSize(Uint8Array.from([0xff, 0xd8, ...dht, ...sof2]))).toEqual({ width: 20, height: 10 })
  })

  it('WebP: lossy, lossless and extended', () => {
    const riff = (chunk: string, body: number[]): Uint8Array => bytes('RIFF', le32(100), 'WEBP', chunk, le32(body.length), body)
    expect(imageSize(riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(1600), ...le16(1200), 0, 0]))).toEqual({ width: 1600, height: 1200 })
    // VP8L: 14 bits each of width-1 and height-1 after the 0x2f signature.
    const w = 1599, h = 1199
    const vp8l = [0x2f, w & 0xff, ((w >> 8) & 0x3f) | ((h & 0x3) << 6), (h >> 2) & 0xff, (h >> 10) & 0x0f, 0, 0, 0, 0, 0]
    expect(imageSize(riff('VP8L', vp8l))).toEqual({ width: 1600, height: 1200 })
    expect(imageSize(riff('VP8X', [0, 0, 0, 0, 1599 & 255, (1599 >> 8) & 255, 0, 1199 & 255, (1199 >> 8) & 255, 0]))).toEqual({ width: 1600, height: 1200 })
  })

  it('review S6: AVIF by its biggest ispe box; GIF grown to its first image', () => {
    const box = (type: string, body: number[]): number[] => [...be32(8 + body.length), ...[...type].map((c) => c.charCodeAt(0)), ...body]
    const ispe = (w: number, h: number): number[] => box('ispe', [0, 0, 0, 0, ...be32(w), ...be32(h)])
    const avif = Uint8Array.from([
      ...box('ftyp', [...'avifmif1'].map((c) => c.charCodeAt(0))),
      ...box('meta', [0, 0, 0, 0, ...box('iprp', [...box('ipco', [...ispe(512, 512), ...ispe(40_000, 30_000)])])])
    ])
    expect(imageSize(avif)).toEqual({ width: 40_000, height: 30_000 })
    expect(decodable(avif)).toBe(false)
    expect(imageSize(Uint8Array.from(box('ftyp', [...'avif'].map((c) => c.charCodeAt(0)))))).toBeNull()
    // GIF: a 10 × 10 screen, a global table of 2 colours, a graphic control extension, then a 30,000 × 20 frame at 5, 5.
    const gif = bytes('GIF89a', le16(10), le16(10), [0x80, 0, 0], [0, 0, 0, 255, 255, 255], [0x21, 0xf9, 4, 0, 0, 0, 0, 0], [0x2c], le16(5), le16(5), le16(30_000), le16(20), [0])
    expect(imageSize(gif)).toEqual({ width: 30_005, height: 25 })
    // Without the first image (cut short), the screen.
    expect(imageSize(bytes('GIF89a', le16(320), le16(200), [0, 0, 0]))).toEqual({ width: 320, height: 200 })
  })

  it('null for what it does not know or a cut-off header', () => {
    expect(imageSize(bytes('hello world, no picture'))).toBeNull()
    expect(imageSize(Uint8Array.from([0xff, 0xd8, 0xff]))).toBeNull()
    expect(imageSize(new Uint8Array(0))).toBeNull()
  })

  it('a picture of more than 100 MP is not decoded in the app; an unknown size is tried', () => {
    const png = (w: number, h: number): Uint8Array => bytes([0x89], 'PNG\r\n\x1a\n', be32(13), 'IHDR', be32(w), be32(h), [8, 6, 0, 0, 0])
    expect(decodable(png(12000, 8000))).toBe(true)
    expect(decodable(png(12000, 9000))).toBe(false)
    expect(decodable(bytes('????????????'))).toBe(true)
  })
})

describe('stored pictures', () => {
  it('are told by their first bytes, and only pictures become data URLs', () => {
    const webp = Uint8Array.from([...'RIFF'].map((c) => c.charCodeAt(0)).concat([1, 0, 0, 0], [...'WEBP'].map((c) => c.charCodeAt(0))))
    expect(pictureMime(webp)).toBe('image/webp')
    expect(pictureUrl(webp)).toBe(`data:image/webp;base64,${Buffer.from(webp).toString('base64')}`)
    expect(pictureMime(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]))).toBe('image/png')
    expect(pictureMime(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(pictureUrl(Uint8Array.from([1, 2, 3]))).toBeNull()
  })
})
