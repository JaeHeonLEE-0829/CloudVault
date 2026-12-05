// A size as the screens and app.log show it (the main process and the windows use the same text).

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

/** 1536 -> '1.50 KB'. Unknown or negative sizes (rclone reports -1 for folders) -> '-'. */
export function formatBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n < 0) return '-'
  let value = n
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit++
  }
  const digits = (v: number): number => (unit === 0 || v >= 100 ? 0 : v >= 10 ? 1 : 2)
  // 1023.99 would otherwise print as '1024 KB'.
  if (Number(value.toFixed(digits(value))) >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(digits(value))} ${UNITS[unit]}`
}
