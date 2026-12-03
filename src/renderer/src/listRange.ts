/** The rows in view, without overscan: [first, last) within 0…count. */
export function visibleRange(scrollTop: number, viewHeight: number, rowHeight: number, count: number): [number, number] {
  const first = Math.min(count, Math.max(0, Math.floor(scrollTop / rowHeight)))
  const last = Math.min(count, Math.max(first, Math.ceil((scrollTop + viewHeight) / rowHeight)))
  return [first, last]
}
