!include "StrFunc.nsh"
!ifdef BUILD_UNINSTALLER
  ${UnStrRep}
  !define CielStrRep '${UnStrRep}'
!else
  ${StrRep}
  !define CielStrRep '${StrRep}'
!endif

!macro customAppRunningMessages
  Push $0
  Push $1
  ${If} $IsPowerShellAvailable == 0
    System::Call 'kernel32::SetEnvironmentVariable(t "CIEL_INSTALL_DIR", t "$INSTDIR")'
    nsExec::ExecToStack `"$PowerShellPath" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | Where-Object { $$_.ExecutablePath -and [IO.Path]::GetDirectoryName($$_.ExecutablePath) -eq $$env:CIEL_INSTALL_DIR } | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($$_.ExecutablePath) } | Where-Object { $$_ -in 'Ciel (Beta)', 'Ciel (Preview)', 'Ciel (Nightly)', 'Ciel (Dev)' } | Select-Object -First 1 | ForEach-Object { [Console]::Write($$_) }"`
    Pop $0
    Pop $1
    System::Call 'kernel32::SetEnvironmentVariable(t "CIEL_INSTALL_DIR", p 0)'
    ${If} $0 == 0
      ${If} $1 == "Ciel (Beta)"
      ${OrIf} $1 == "Ciel (Preview)"
      ${OrIf} $1 == "Ciel (Nightly)"
      ${OrIf} $1 == "Ciel (Dev)"
        ${CielStrRep} $appRunningMessage $appRunningMessage "${PRODUCT_NAME}" $1
        ${CielStrRep} $appClosingMessage $appClosingMessage "${PRODUCT_NAME}" $1
        ${CielStrRep} $appCannotBeClosedMessage $appCannotBeClosedMessage "${PRODUCT_NAME}" $1
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro customInstall
  ; electron-builder writes InstallLocation only under its own key, not the uninstall entry.
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" InstallLocation "$INSTDIR"
  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    ${IfNot} ${FileExists} "$newStartMenuLink"
      !insertmacro createMenuDirectory
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${EndIf}
  !endif
!macroend

; An update runs the old uninstaller with --updated; the PATH entry and the downloaded update stay.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    Push $0
    InitPluginsDir
    ; makensis on Windows finds no file behind a "/" separator. On Linux it reads "\" as "/".
    File "/oname=$PLUGINSDIR\uninstall-cli-path.ps1" "${BUILD_RESOURCES_DIR}\uninstall-cli-path.ps1"
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\uninstall-cli-path.ps1"`
    Pop $0
    ; electron-updater's download cache, named after the package as electron-builder names it.
    ExpandEnvStrings $0 "%LOCALAPPDATA%"
    ${if} $0 != "%LOCALAPPDATA%"
    ${andIf} $0 != ""
      RMDir /r "$0\${APP_PACKAGE_NAME}-updater"
    ${endIf}
    Pop $0
  ${endIf}
!macroend
