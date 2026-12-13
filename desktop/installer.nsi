; installer.nsi - O-yuan desktop installer (NSIS 3)
; Build: makensis /INPUTCHARSET UTF8 installer.nsi
;
; 安全约束：只打包 config/config.default.json，绝不打包 config.json / auth.json /
; credentials.json —— 那些是用户数据（可能含 API Key），由程序首次启动时自行生成。

Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"

!define APP_NAME "O-yuan 启原"
!define APP_VERSION "3.2.4"
!define APP_EXE "oyuan-desktop.exe"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\O-yuan"

Name "${APP_NAME}"
OutFile "..\dist\O-yuan-Setup-${APP_VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\O-yuan"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show

!define MUI_ABORTWARNING
!define MUI_ICON "oyuan.ico"
!define MUI_UNICON "oyuan.ico"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Section "Install"
  SetOutPath "$INSTDIR"

  ; --- 桌面壳与 WebView2 运行时依赖 ---
  File "oyuan-desktop.exe"
  File "WebView2Loader.dll"
  File "Microsoft.Web.WebView2.Core.dll"
  File "Microsoft.Web.WebView2.WinForms.dll"

  ; --- 服务端 ---
  File "..\package.json"
  File "..\start.js"

  SetOutPath "$INSTDIR\bin"
  File "..\bin\oyuan.js"

  SetOutPath "$INSTDIR\config"
  ; 只放默认模板；用户配置由程序首次启动生成
  File "..\config\config.default.json"

  SetOutPath "$INSTDIR\src"
  File /r "..\src\*.*"

  SetOutPath "$INSTDIR\public"
  File /r "..\public\*.*"

  SetOutPath "$INSTDIR\prebuilds"
  File /r "..\prebuilds\*.*"

  SetOutPath "$INSTDIR\node_modules"
  File /r "..\node_modules\*.*"

  ; --- 快捷方式 ---
  SetOutPath "$INSTDIR"
  CreateShortcut "$DESKTOP\O-yuan.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateDirectory "$SMPROGRAMS\O-yuan"
  CreateShortcut "$SMPROGRAMS\O-yuan\O-yuan.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$SMPROGRAMS\O-yuan\卸载 O-yuan.lnk" "$INSTDIR\uninstall.exe"

  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; --- 控制面板卸载项 ---
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "ZnFr60"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" "$INSTDIR\uninstall.exe"
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" "$0"
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\O-yuan.lnk"
  Delete "$SMPROGRAMS\O-yuan\O-yuan.lnk"
  Delete "$SMPROGRAMS\O-yuan\卸载 O-yuan.lnk"
  RMDir "$SMPROGRAMS\O-yuan"

  RMDir /r "$INSTDIR\src"
  RMDir /r "$INSTDIR\public"
  RMDir /r "$INSTDIR\prebuilds"
  RMDir /r "$INSTDIR\node_modules"
  RMDir /r "$INSTDIR\bin"
  Delete "$INSTDIR\config\config.default.json"
  RMDir "$INSTDIR\config"          ; 用户配置若存在则保留（RMDir 只能删空目录）

  Delete "$INSTDIR\oyuan-desktop.exe"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\Microsoft.Web.WebView2.Core.dll"
  Delete "$INSTDIR\Microsoft.Web.WebView2.WinForms.dll"
  Delete "$INSTDIR\package.json"
  Delete "$INSTDIR\start.js"
  Delete "$INSTDIR\uninstall.exe"

  DeleteRegKey HKCU "${UNINST_KEY}"
SectionEnd
