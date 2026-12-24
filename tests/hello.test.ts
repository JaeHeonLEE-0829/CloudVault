import { describe, expect, it } from 'vitest'
import { helloResultOf } from '../src/main/hello'

describe('helloResultOf', () => {
  it('knows every answer of UserConsentVerifier', () => {
    expect(helloResultOf('Verified\r\n')).toBe('ok')
    expect(helloResultOf('Canceled')).toBe('cancelled')
    expect(helloResultOf('DeviceBusy')).toBe('busy')
    expect(helloResultOf('DeviceNotPresent')).toBe('not-set-up')
    expect(helloResultOf('NotConfiguredForUser')).toBe('not-set-up')
    expect(helloResultOf('DisabledByPolicy')).toBe('blocked')
    expect(helloResultOf('RetriesExhausted')).toBe('failed')
  })
  it('opens for nothing else', () => {
    for (const word of ['', 'Available', 'verified', 'Verified x', 'True']) expect(helloResultOf(word)).toBe('failed')
  })
})
