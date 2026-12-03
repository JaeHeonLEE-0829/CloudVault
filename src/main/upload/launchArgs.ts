// Reading the Explorer right-click request from the way the app was started (first launch argv, or a second
// instance's argv + additionalData).
import { UPLOAD_LIST_SWITCH } from '../../shared/shellContract'

export type LaunchRequest = { uploadList: string }

/** The value after --upload-list (also --upload-list=<v>); the switch is matched without regard to case (Chromium lowercases switches). */
export function uploadListOf(argv: readonly string[]): string | undefined {
  const name = `--${UPLOAD_LIST_SWITCH}`
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.toLowerCase() === name) {
      const next = argv[i + 1]
      if (next !== undefined && next !== '' && !next.startsWith('--')) return next
      continue
    }
    if (a.toLowerCase().startsWith(`${name}=`)) {
      const v = a.slice(name.length + 1)
      if (v !== '') return v
    }
  }
  return undefined
}

/** additionalData { uploadList: string } first, then argv. */
export function launchRequestOf(additionalData: unknown, argv: readonly string[]): LaunchRequest | undefined {
  if (additionalData !== null && typeof additionalData === 'object') {
    const v = (additionalData as { uploadList?: unknown }).uploadList
    if (typeof v === 'string' && v !== '') return { uploadList: v }
  }
  const fromArgv = uploadListOf(argv)
  return fromArgv === undefined ? undefined : { uploadList: fromArgv }
}
