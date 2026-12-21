; CloudVault Explorer right-click verb and its in-process .NET handler (contract: src/shared/shellContract.ts).
; The DLL lives outside $INSTDIR in a versioned folder, so a running Explorer that has it loaded never blocks
; an update or an uninstall of the app folder. No reboot-time deletes are queued.

!include "${BUILD_RESOURCES_DIR}\shell-out\version.nsh"

!define CV_HANDLER_CLSID "{A845F44F-9CDA-4D69-8B0C-6458DC5C0072}"
!define CV_VERB_KEY "Software\Classes\AllFilesystemObjects\shell\CloudVault.Upload"
!define CV_CLSID_KEY "Software\Classes\CLSID\${CV_HANDLER_CLSID}"
!define CV_SHELL_ROOT "$LOCALAPPDATA\CloudVault\shell"

; Back to the registry view electron-builder's templates use for this installer.
!macro cvRestoreRegView
  !ifdef APP_64
    SetRegView 64
  !else
    !ifdef APP_ARM64
      SetRegView 64
    !else
      SetRegView 32
    !endif
  !endif
!macroend

; Writes the handler's CLSID registration into the registry view that is currently selected.
; $R8 = DLL path, $R9 = DLL path as a file:/// URL.
!macro cvWriteClsid
  WriteRegStr HKCU "${CV_CLSID_KEY}" "" "CloudVault upload handler"
  WriteRegStr HKCU "${CV_CLSID_KEY}" "Exe" "$INSTDIR\CloudVault.exe"
  WriteRegStr HKCU "${CV_CLSID_KEY}" "Inbox" "$APPDATA\cloudvault\inbox"
  WriteRegStr HKCU "${CV_CLSID_KEY}" "Args" ""
  WriteRegStr HKCU "${CV_CLSID_KEY}\InprocServer32" "" "mscoree.dll"
  WriteRegStr HKCU "${CV_CLSID_KEY}\InprocServer32" "ThreadingModel" "Apartment"
  WriteRegStr HKCU "${CV_CLSID_KEY}\InprocServer32" "Class" "CloudVault.Shell.UploadDropTarget"
  WriteRegStr HKCU "${CV_CLSID_KEY}\InprocServer32" "Assembly" "CloudVault.Shell, Version=${SHELL_VERSION}, Culture=neutral, PublicKeyToken=null"
  WriteRegStr HKCU "${CV_CLSID_KEY}\InprocServer32" "RuntimeVersion" "v4.0.30319"
  WriteRegStr HKCU "${CV_CLSID_KEY}\InprocServer32" "CodeBase" "$R9"
!macroend

!ifndef BUILD_UNINSTALLER
; Replaces every backslash of the string on the stack with a slash.
Function CvSlashes
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  StrCpy $R1 ""
  StrCpy $R2 0
  cvLoop:
    StrCpy $R3 $R0 1 $R2
    StrCmp $R3 "" cvDone
    StrCmp $R3 "\" 0 +2
      StrCpy $R3 "/"
    StrCpy $R1 "$R1$R3"
    IntOp $R2 $R2 + 1
    Goto cvLoop
  cvDone:
  StrCpy $R0 $R1
  Pop $R3
  Pop $R2
  Pop $R1
  Exch $R0
FunctionEnd

; Removes the other versions' folders under the shell root. A locked folder stays; the install never fails for it.
Function CvPruneOldVersions
  ClearErrors
  FindFirst $R0 $R1 "${CV_SHELL_ROOT}\*"
  cvPruneLoop:
    StrCmp $R1 "" cvPruneDone
    StrCmp $R1 "." cvPruneNext
    StrCmp $R1 ".." cvPruneNext
    StrCmp $R1 "${SHELL_VERSION}" cvPruneNext
    RMDir /r "${CV_SHELL_ROOT}\$R1"
  cvPruneNext:
    FindNext $R0 $R1
    Goto cvPruneLoop
  cvPruneDone:
  FindClose $R0
  ClearErrors
FunctionEnd

!endif

; Per-user installs only: the inbox contract ($APPDATA\cloudvault\inbox) needs the user profile, not ProgramData.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; ---------------------------------------------------------------------------
; v13.23: in-app silent updates (/S, nothing on screen). electron-builder 26.18.0's NSIS templates leave two ways for such an
; update to end without installing anything, and an older helper's restart was missing too — all three are closed here.
;
; 1. The running-app check (FIND_PROCESS) counts matches with `(... | ? {...}).Count -gt 0`. In Windows PowerShell 5.1 a
;    single match is one CimInstance (not an array), whose .Count is empty — so with exactly ONE CloudVault.exe left it
;    answers "not running" and skips the kill (electron-builder #10454). The old uninstaller then cannot move the locked
;    files, puts them back, and ends with code 2 — the update never lands. customCheckAppRunning replaces the check:
;    the pipeline is wrapped in @(...) (right for 0, 1 and 2 matches), the processes are stopped and waited for (up to 15 s).
;
; 2. Any non-zero code from the old uninstaller was fatal (handleUninstallResult). An assisted installer (oneClick: false)
;    does not normalize that code (quitSuccess is ONE_CLICK only), so a benign trailing error leaks out as code 2 even when
;    the old version is fully removed (electron-builder #9593). And the failure MessageBox had no /SD, so in a silent run it
;    still appeared on screen and held the installer — and its single-installer mutex — until someone clicked it. While that
;    dialog waits, every later update attempt is aborted at once by ALLOW_ONLY_ONE_INSTALLER_INSTANCE (the app closes and
;    nothing happens). customUnInstallCheck continues when the old CloudVault.exe is already gone despite the code; if files
;    remain it force-stops what still runs from $INSTDIR and retries the old uninstaller once, and in a silent run it ends
;    with code 2 without any window.
;
; 3. The v13.22 and older helpers ran this installer with /S only (no --updated) and could not read its exit code, so they
;    never restarted the app. customInit remembers whether an older CloudVault was installed; customInstall starts the app
;    itself only for that one case — a silent install replacing an existing install that did not pass --updated. The v13.23
;    helper passes --updated and restarts the app itself (with retries), and an interactive install uses the finish page.
; ---------------------------------------------------------------------------

; Remembers, in .onInit and before the old version is removed, whether $INSTDIR already held a CloudVault.
!macro customInit
  Var /GLOBAL CvHadOldInstall
  StrCpy $CvHadOldInstall "0"
  IfFileExists "$INSTDIR\CloudVault.exe" 0 +2
    StrCpy $CvHadOldInstall "1"
!macroend

; Replacement for electron-builder's CHECK_APP_RUNNING (both the installer and the uninstaller pass). $PowerShellPath and
; $SYSDIR come from the CHECK_APP_RUNNING macro that inserts this one. Only a missing or stuck app stops the install.
!macro customCheckAppRunning
  Var /GLOBAL cvRunLeft
  Var /GLOBAL cvRunTry
  StrCpy $cvRunTry 0
  cvRunCheck:
    nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "if (@(Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR', 'CurrentCultureIgnoreCase')}).Count -gt 0) { exit 0 } else { exit 1 }"`
    Pop $cvRunLeft
    ${if} $cvRunLeft != 0
      Goto cvRunDone
    ${endif}
    ${ifNot} ${Silent}
    ${andIf} $cvRunTry == 0
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "CloudVault가 실행 중입니다. 설치를 계속하려면 닫아야 합니다." /SD IDOK IDOK +2
      Quit
    ${endif}
    IntOp $cvRunTry $cvRunTry + 1
    nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "@(Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR', 'CurrentCultureIgnoreCase')}) | % { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
    Pop $cvRunLeft
    Sleep 500
    ${if} $cvRunTry < 15
      Goto cvRunCheck
    ${endif}
    DetailPrint "CloudVault가 실행 중이라 설치를 계속할 수 없습니다."
    SetErrorLevel 2
    Quit
  cvRunDone:
!macroend

; What to do when the old uninstaller's exit code ($R0) is non-zero. $INSTDIR still holds the old installation here.
!macro cvOldUninstallCheck
  ${if} ${Errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
    Return
  ${endif}
  ${if} $R0 == 0
    Return
  ${endif}
  ${ifNot} ${FileExists} "$INSTDIR\CloudVault.exe"
    DetailPrint `Old uninstaller exited with $R0 but the previous installation is already removed; continuing.`
    Return
  ${endif}
  DetailPrint `Old uninstaller exited with $R0; closing leftover app processes and retrying once.`
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "@(Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR', 'CurrentCultureIgnoreCase')}) | % { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
  Pop $R1
  Sleep 1000
  ClearErrors
  ExecWait '"$PLUGINSDIR\old-uninstaller.exe" /S /KEEP_APP_DATA $0 _?=$INSTDIR' $R0
  ${if} $R0 == 0
    Return
  ${endif}
  ${ifNot} ${FileExists} "$INSTDIR\CloudVault.exe"
    DetailPrint `Old uninstaller exited with $R0 on the retry, but the previous installation is gone; continuing.`
    Return
  ${endif}
  DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
  SetErrorLevel 2
  ${if} ${Silent}
    Quit
  ${endif}
  MessageBox MB_OK|MB_ICONEXCLAMATION "이전 판 파일을 지우지 못했습니다. CloudVault를 닫고 설치 파일을 다시 실행해 주세요. (코드 $R0)"
  Quit
!macroend

!macro customUnInstallCheck
  !insertmacro cvOldUninstallCheck
!macroend

!macro customUnInstallCheckCurrentUser
  ${if} $R0 == 0
    Return
  ${endif}
  DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
  SetErrorLevel 2
  ${if} ${Silent}
    Quit
  ${endif}
  MessageBox MB_OK|MB_ICONEXCLAMATION "이전 판 파일을 지우지 못했습니다. CloudVault를 닫고 설치 파일을 다시 실행해 주세요. (코드 $R0)"
  Quit
!macroend

!macro customInstall
  ; 1. The handler DLL, in a folder named after its version.
  CreateDirectory "${CV_SHELL_ROOT}\${SHELL_VERSION}"
  ClearErrors
  CopyFiles /SILENT "$INSTDIR\resources\shell\CloudVault.Shell.dll" "${CV_SHELL_ROOT}\${SHELL_VERSION}\CloudVault.Shell.dll"
  StrCpy $R8 "${CV_SHELL_ROOT}\${SHELL_VERSION}\CloudVault.Shell.dll"
  Push $R8
  Call CvSlashes
  Pop $R9
  StrCpy $R9 "file:///$R9"

  ; 2. The CLSID in both registry views (a 32-bit host reads WOW6432Node, the handler itself reads the 64-bit view).
  SetRegView 64
  !insertmacro cvWriteClsid
  SetRegView 32
  !insertmacro cvWriteClsid
  !insertmacro cvRestoreRegView

  ; 3. The Explorer verb.
  WriteRegStr HKCU "${CV_VERB_KEY}" "MUIVerb" "CloudVault로 구글 드라이브에 업로드"
  WriteRegStr HKCU "${CV_VERB_KEY}" "Icon" "$INSTDIR\CloudVault.exe,0"
  WriteRegStr HKCU "${CV_VERB_KEY}" "Position" "Top"
  WriteRegStr HKCU "Software\Classes\AllFilesystemObjects\shell\CloudVault.Upload\DropTarget" "Clsid" "${CV_HANDLER_CLSID}"

  ; 4. Older versions' folders.
  Call CvPruneOldVersions

  ; 5. v13.23: a silent install that replaced an existing CloudVault and did not carry --updated was started by a v13.22
  ;    or older helper, which could not read the exit code and never restarted the app: start it here. With --updated
  ;    (the v13.23 helper, which restarts the app itself) and in an interactive install this stays quiet.
  ${if} ${Silent}
  ${andIfNot} ${isUpdated}
  ${andIf} $CvHadOldInstall == "1"
    ExecShell "open" "$INSTDIR\CloudVault.exe" SW_SHOWNORMAL
  ${endIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "${CV_VERB_KEY}"
    SetRegView 64
    DeleteRegKey HKCU "${CV_CLSID_KEY}"
    SetRegView 32
    DeleteRegKey HKCU "${CV_CLSID_KEY}"
    !insertmacro cvRestoreRegView
    RMDir /r "${CV_SHELL_ROOT}"
  ${endIf}
!macroend
