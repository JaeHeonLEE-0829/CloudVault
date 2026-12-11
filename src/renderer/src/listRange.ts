/** The rows in view, without overscan: [first, last) within 0…count. */
export function visibleRange(scrollTop: number, viewHeight: number, rowHeight: number, count: number): [number, number] {
  const first = Math.min(count, Math.max(0, Math.floor(scrollTop / rowHeight)))
  const last = Math.min(count, Math.max(first, Math.ceil((scrollTop + viewHeight) / rowHeight)))
  return [first, last]
}

/** v13.10 B: the top of each row of differing heights, and the bottom of the last one at the end (length count + 1). */
export function offsetsOf(heights: readonly number[]): number[] {
  const out = new Array<number>(heights.length + 1)
  out[0] = 0
  for (let i = 0; i < heights.length; i++) out[i + 1] = out[i] + Math.max(0, heights[i])
  return out
}

/** The first row whose bottom lies below `y` (count when none): a binary search over `offsets` (offsetsOf). */
export function rowAt(offsets: readonly number[], y: number): number {
  const count = offsets.length - 1
  let lo = 0
  let hi = count
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid + 1] <= y) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** visibleRange for rows of differing heights: the rows in view, without overscan, [first, last) within 0…count. */
export function visibleRangeOf(offsets: readonly number[], scrollTop: number, viewHeight: number): [number, number] {
  const count = offsets.length - 1
  if (count <= 0) return [0, 0]
  const first = Math.min(count, rowAt(offsets, Math.max(0, scrollTop)))
  const bottom = scrollTop + viewHeight
  let last = first
  while (last < count && offsets[last] < bottom) last++
  return [first, Math.max(first, last)]
}
