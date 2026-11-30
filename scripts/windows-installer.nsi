Unicode true
RequestExecutionLevel user
Name "Lily"
OutFile "${LILY_SETUP}"
InstallDir "$LOCALAPPDATA\Programs\Lily"
SetCompressor /SOLID lzma
VIProductVersion "${LILY_VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "Lily"
VIAddVersionKey /LANG=2052 "FileDescription" "Lily Windows Setup"
VIAddVersionKey /LANG=2052 "FileVersion" "${LILY_VERSION}"
VIAddVersionKey /LANG=2052 "ProductVersion" "${LILY_VERSION}"
VIAddVersionKey /LANG=2052 "LegalCopyright" "Lily"

!include "LogicLib.nsh"
!include "MUI2.nsh"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Lily"
!define MUI_ICON "${LILY_ICON}"
!define MUI_UNICON "${LILY_ICON}"
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchLily
!define MUI_FINISHPAGE_RUN_TEXT "打开 Lily"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Var AppDir
Var Stage

!macro SetupContext
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Lily"
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\LilySetup") p .r0 ?e'
  Pop $1
  ${If} $0 == 0
  ${OrIf} $1 == 183
    MessageBox MB_OK|MB_ICONEXCLAMATION "Lily 的安装程序正在运行，请稍后再试。" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
!macroend

Function .onInit
  !insertmacro SetupContext
  StrCpy $AppDir "$INSTDIR\app-${LILY_VERSION}"
FunctionEnd

Section "Lily"
  IfFileExists "$INSTDIR\.lily-install" root_ready
  IfFileExists "$INSTDIR\*.*" install_failed
  ClearErrors
  CreateDirectory "$INSTDIR"
  FileOpen $1 "$INSTDIR\.lily-install" w
  IfErrors install_failed
  FileWrite $1 "Lily"
  FileClose $1
  IfErrors install_failed

root_ready:
  IfFileExists "$AppDir\.lily-version" register_app
  IfFileExists "$AppDir\*.*" install_failed
  ClearErrors
  GetTempFileName $Stage "$INSTDIR"
  IfErrors install_failed
  Delete "$Stage"
  SetOutPath "$Stage"
  File /r "${LILY_BUNDLE}\*"
  IfErrors install_failed
  FileOpen $1 "$Stage\.lily-version" w
  IfErrors install_failed
  FileWrite $1 "${LILY_VERSION}"
  FileClose $1
  IfErrors install_failed
  SetOutPath "$INSTDIR"
  Rename "$Stage" "$AppDir"
  IfErrors install_failed
  StrCpy $Stage ""

register_app:
  IfFileExists "$AppDir\Lily.exe" 0 install_failed
  IfFileExists "$AppDir\resources\app.asar" 0 install_failed
  ClearErrors
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Lily.lnk" "$AppDir\Lily.exe" "" "$AppDir\Lily.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Lily"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${LILY_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "Lily"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$AppDir\Lily.exe,0"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  IfErrors install_failed
  Goto done

install_failed:
  SetOutPath "$TEMP"
  ${If} $Stage != ""
    RMDir /r "$Stage"
  ${EndIf}
  MessageBox MB_OK|MB_ICONEXCLAMATION "无法安装 Lily。请检查安装目录及可用磁盘空间后重试。" /SD IDOK
  SetErrorLevel 2
  Abort
done:
SectionEnd

Function LaunchLily
  Exec '"$AppDir\Lily.exe"'
FunctionEnd

Function un.onInit
  !insertmacro SetupContext
FunctionEnd

Section "Uninstall"
  IfFileExists "$INSTDIR\.lily-install" 0 uninstall_failed
  SetOutPath "$TEMP"
  ClearErrors
  GetTempFileName $Stage "$LOCALAPPDATA\Programs"
  IfErrors uninstall_failed
  Delete "$Stage"
  Rename "$INSTDIR" "$Stage"
  IfErrors uninstall_failed
  Delete "$SMPROGRAMS\Lily.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  RMDir /r /REBOOTOK "$Stage"
  Goto done

uninstall_failed:
  MessageBox MB_OK|MB_ICONEXCLAMATION "请退出 Lily 后再卸载。" /SD IDOK
  SetErrorLevel 2
  Abort
done:
SectionEnd
