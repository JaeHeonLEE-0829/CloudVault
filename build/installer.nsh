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
