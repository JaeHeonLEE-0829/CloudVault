// Windows Hello (PIN, fingerprint, face): asks who is at the PC before the hidden files are shown.
// Electron has no call for it, so Windows PowerShell asks the Windows Runtime with our window as the owner (without an
// owner the prompt opens behind the app). Only one word comes back; nothing secret passes through here.
import { execFile } from 'node:child_process'
import { psExecutableOf } from './update/install'

export type HelloResult = 'ok' | 'cancelled' | 'failed' | 'busy' | 'not-set-up' | 'blocked'

/** The prompt of Windows closes itself long before this; it only ends a helper that hangs. */
const HELLO_TIMEOUT_MS = 180_000

/** What UserConsentVerifier answers (availability or result) as ours; anything else is a failure. */
export function helloResultOf(word: string): HelloResult {
  switch (word.trim()) {
    case 'Verified':
      return 'ok'
    case 'Canceled':
      return 'cancelled'
    case 'DeviceBusy':
      return 'busy'
    case 'DeviceNotPresent':
    case 'NotConfiguredForUser':
      return 'not-set-up'
    case 'DisabledByPolicy':
      return 'blocked'
    default:
      return 'failed'
  }
}

const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$ui = 'Windows.Security.Credentials.UI'
$verifier = [Type]"$ui.UserConsentVerifier,$ui,ContentType=WindowsRuntime"
$availability = [Type]"$ui.UserConsentVerifierAvailability,$ui,ContentType=WindowsRuntime"
$answer = [Type]"$ui.UserConsentVerificationResult,$ui,ContentType=WindowsRuntime"
$asTask = [WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*1'
} | Select-Object -First 1
function Wait-Answer($operation, $type) { $asTask.MakeGenericMethod($type).Invoke($null, @($operation)).GetAwaiter().GetResult() }
$ready = Wait-Answer $verifier::CheckAvailabilityAsync() $availability
if ("$ready" -ne 'Available') { "$ready"; exit }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("39E050C3-4E74-441A-8DC0-B81104DF949C"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
public interface IHelloInterop {
  [return: MarshalAs(UnmanagedType.IInspectable)]
  object RequestVerificationForWindowAsync(IntPtr window, [MarshalAs(UnmanagedType.HString)] string message, [In] ref Guid id);
}
public static class Hello {
  public static object Ask(object factory, long window, string message, Guid id) {
    return ((IHelloInterop)factory).RequestVerificationForWindowAsync(new IntPtr(window), message, ref id);
  }
}
'@
$factory = [Runtime.InteropServices.WindowsRuntime.WindowsRuntimeMarshal]::GetActivationFactory($verifier)
$message = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:CV_HELLO_MESSAGE))
# IAsyncOperation<UserConsentVerificationResult>
$id = [Guid]'fd596ffd-2318-558f-9dbe-d21df43764a5'
$asked = Wait-Answer ([Hello]::Ask($factory, [long]$env:CV_HELLO_WINDOW, $message, $id)) $answer
"$asked"
`

/** Shows the Windows Hello prompt over `hwnd` (BrowserWindow.getNativeWindowHandle()). Never rejects. */
export function verifyWithHello(hwnd: Buffer, message: string): Promise<HelloResult> {
  const window = hwnd.length >= 8 ? hwnd.readBigInt64LE(0) : BigInt(hwnd.readInt32LE(0))
  return new Promise((resolve) => {
    // The script goes in through stdin: on a command line it held the start up for 5 to 9 s (measured; 0.5 to 1.5 s so).
    const helper = execFile(
      psExecutableOf(),
      ['-NoProfile', '-NonInteractive', '-MTA', '-Command', '& ([ScriptBlock]::Create([Console]::In.ReadToEnd()))'],
      {
        windowsHide: true,
        timeout: HELLO_TIMEOUT_MS,
        env: { ...process.env, CV_HELLO_WINDOW: String(window), CV_HELLO_MESSAGE: Buffer.from(message, 'utf8').toString('base64') }
      },
      (error, stdout) => resolve(error ? 'failed' : helloResultOf(stdout))
    )
    helper.stdin?.on('error', () => undefined)
    helper.stdin?.end(SCRIPT)
  })
}
