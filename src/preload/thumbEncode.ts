// Makes the stored pictures of one image (v13.2 T2), in a thumbnail worker window: decoded once by Chromium (the
// orientation the image itself carries applied, the first frame of an animation), scaled down to each size asked (never
// up), encoded as WebP. The biggest is made from the decoded image, each smaller one from the one before.
import type { Picture } from '../shared/thumbContract'

/** The size of a picture whose long side is at most `max` (never bigger than the source; at least 1 px). */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number } {
  const long = Math.max(width, height)
  if (!(long > max)) return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) }
  const f = max / long
  return { width: Math.max(1, Math.round(width * f)), height: Math.max(1, Math.round(height * f)) }
}

/**
 * The pictures of `blob` at `sizes` (long sides). Rejects when it can not be decoded or encoded, or (review S6) when it
 * decodes to more than `maxPixels`: such a bitmap is dropped at once instead of being scaled and encoded.
 */
export async function encodePictures(blob: Blob, sizes: readonly number[], quality: number, maxPixels = Infinity): Promise<Picture[]> {
  const full = await createImageBitmap(blob, { imageOrientation: 'from-image' })
  const made: ImageBitmap[] = []
  try {
    if (full.width * full.height > maxPixels) throw new Error('picture too big')
    let source: ImageBitmap = full
    const out: Picture[] = []
    for (const px of [...new Set(sizes)].sort((a, b) => b - a)) {
      const fit = fitWithin(full.width, full.height, px)
      let scaled = source
      if (fit.width !== source.width || fit.height !== source.height) {
        scaled = await createImageBitmap(source, { resizeWidth: fit.width, resizeHeight: fit.height, resizeQuality: 'high' })
        made.push(scaled)
      }
      const canvas = new OffscreenCanvas(fit.width, fit.height)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('no 2d context')
      ctx.drawImage(scaled, 0, 0)
      const encoded = await canvas.convertToBlob({ type: 'image/webp', quality })
      out.push({ px, width: fit.width, height: fit.height, type: encoded.type, data: new Uint8Array(await encoded.arrayBuffer()) })
      source = scaled
    }
    return out
  } finally {
    full.close()
    for (const b of made) b.close()
  }
}
