// Display formatters. Everything returns Korean, ready-to-show text.

import { formatBytes } from '../../shared/formatBytes'

// The size text lives in src/shared: app.log writes sizes the same way (the main process uses it too).
export { formatBytes }

/** Bytes per second -> '3.2 MB/초'. */
export function formatSpeed(bytesPerSecond: number | null | undefined): string {
  if (bytesPerSecond == null || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '-'
  return `${formatBytes(bytesPerSecond)}/초`
}

/** Seconds -> '2일 3시간' / '3시간 12분' / '12분 5초' / '5초'. */
export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '-'
  const s = Math.round(totalSeconds)
  const days = Math.floor(s / 86400)
  const hours = Math.floor((s % 86400) / 3600)
  const minutes = Math.floor((s % 3600) / 60)
  const seconds = s % 60
  if (days > 0) return hours > 0 ? `${days}일 ${hours}시간` : `${days}일`
  if (hours > 0) return minutes > 0 ? `${hours}시간 ${minutes}분` : `${hours}시간`
  if (minutes > 0) return seconds > 0 ? `${minutes}분 ${seconds}초` : `${minutes}분`
  return `${seconds}초`
}

/**
 * Time left in seconds -> a rounded estimate: '1분 이내', '약 3분' (whole minutes under 10 minutes), '약 25분' (5 minutes
 * under an hour), '약 2시간 10분' (10 minutes under a day), '약 1일 3시간' (hours). null while it is still being estimated.
 * With { seconds: true } under a minute is '약 10초' ... '약 50초' (10 s steps, rounded up) and 51 s or more '약 1분'.
 */
export function formatEta(seconds: number | null | undefined, opts?: { seconds?: boolean }): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '계산 중'
  if (seconds < 60) {
    if (!opts?.seconds) return '1분 이내'
    const n = Math.max(10, Math.ceil(seconds / 10) * 10)
    return n < 60 ? `약 ${n}초` : '약 1분'
  }
  const step = seconds < 600 ? 1 : seconds < 3600 ? 5 : seconds < 86400 ? 10 : 60
  const minutes = Math.round(seconds / 60 / step) * step
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const rest = minutes % 60
  if (days > 0) return hours > 0 ? `약 ${days}일 ${hours}시간` : `약 ${days}일`
  if (hours > 0) return rest > 0 ? `약 ${hours}시간 ${rest}분` : `약 ${hours}시간`
  return `약 ${rest}분`
}

/**
 * Time left of a transfer, shown every second (v13 B1): '약 2시간 5분' from an hour, '약 3분 20초' from a minute, else
 * '약 45초' (never less than 1 second while something is left). null while it is still being estimated.
 */
export function formatTimeLeft(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '계산 중'
  const s = Math.max(1, Math.round(seconds))
  if (s >= 3600) return `약 ${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`
  if (s >= 60) return `약 ${Math.floor(s / 60)}분 ${s % 60}초`
  return `약 ${s}초`
}

/** Milliseconds left until a moment -> '59분 12초'. Zero or negative -> '0초'. */
export function formatCountdown(ms: number): string {
  return formatDuration(Math.max(0, Math.ceil(ms / 1000)))
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** Epoch ms or ISO string -> '2026-11-25 16:12'. Missing or placeholder dates -> ''. */
export function formatDateTime(value: number | string | null | undefined): string {
  if (value == null || value === '') return ''
  const d = new Date(value)
  // rclone uses year 1 / 1970 placeholders when a backend has no modification time.
  if (Number.isNaN(d.getTime()) || d.getFullYear() < 1971) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 'YYYY-MM-DD' -> '2026년 11월 28일'. Missing -> ''. Any other text is returned as it is. */
export function formatDay(ymd: string | null | undefined): string {
  if (!ymd) return ''
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) return ymd
  return `${Number(m[1])}년 ${Number(m[2])}월 ${Number(m[3])}일`
}

/** Epoch ms -> '11월 25일'; the year is added when it is not the current one. */
export function formatMonthDay(ms: number | null | undefined): string {
  if (ms == null) return ''
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const text = `${d.getMonth() + 1}월 ${d.getDate()}일`
  return d.getFullYear() === new Date().getFullYear() ? text : `${d.getFullYear()}년 ${text}`
}

/** 1234567 -> '1,234,567'. */
export function formatCount(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '-'
  return n.toLocaleString('ko-KR')
}

/** part/total as 0..100, safe against zero or missing totals. */
export function percent(part: number | null | undefined, total: number | null | undefined): number {
  if (!part || !total || total <= 0) return 0
  return Math.min(100, Math.max(0, (part / total) * 100))
}
