Unicode true
!include "MUI2.nsh"
Name "Brainboard Browser"
OutFile "Brainboard-Browser-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\Brainboard Browser"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "browser.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\Brainboard Browser.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Connect to Brainboard"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
Section
  SetOutPath "$INSTDIR"
  File "Brainboard Browser.exe"
  File "browser.ico"
  File "Notices.txt"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Brainboard Browser.lnk" "$INSTDIR\Brainboard Browser.exe" "" "$INSTDIR\browser.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BrainboardBrowser" "DisplayName" "Brainboard Browser"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BrainboardBrowser" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BrainboardBrowser" "DisplayIcon" "$INSTDIR\browser.ico"
SectionEnd
Section "Uninstall"
  Delete "$SMPROGRAMS\Brainboard Browser.lnk"
  Delete "$INSTDIR\Brainboard Browser.exe"
  Delete "$INSTDIR\browser.ico"
  Delete "$INSTDIR\Notices.txt"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BrainboardBrowser"
SectionEnd
