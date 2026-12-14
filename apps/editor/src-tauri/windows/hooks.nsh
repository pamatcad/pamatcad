; Keep the install directory out of the command text. Edit the raw registry
; value in PowerShell so a long PATH is never truncated by NSIS.
!define PAMATCAD_PATH_KEY "Software\org.pamatcad.editor"
!define PAMATCAD_PATH_COMMAND `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command \
  $$ErrorActionPreference = 'Stop'; \
  $$dir = $$env:PAMATCAD_INSTALL_DIR; \
  $$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $$true); \
  $$path = $$key.GetValue('Path', $$null, 'DoNotExpandEnvironmentNames'); \
  $$kind = if ($$null -eq $$path) { 'ExpandString' } else { $$key.GetValueKind('Path') };`

!macro NSIS_HOOK_POSTINSTALL
  Push $0
  Push $1
  StrCpy $0 "$INSTDIR"
  System::Call 'kernel32::SetEnvironmentVariable(t "PAMATCAD_INSTALL_DIR", t r0)'
  nsExec::ExecToStack `${PAMATCAD_PATH_COMMAND} \
    if ([Environment]::ExpandEnvironmentVariables([string]$$path).Split(';').TrimEnd('\') -contains $$dir) { exit 2 }; \
    $$next = if ($$path) { $$path + ';' + $$dir } else { $$dir }; \
    $$key.SetValue('Path', $$next, $$kind)`
  Pop $0
  Pop $1
  ${If} $0 == 0
    WriteRegStr HKCU "${PAMATCAD_PATH_KEY}" "AddedToPath" "$INSTDIR"
    SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
  ${ElseIf} $0 != 2
    DetailPrint "Could not add PamatCAD to PATH: $1"
    Abort "Could not add PamatCAD to the user PATH."
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Push $0
  Push $1
  ReadRegStr $0 HKCU "${PAMATCAD_PATH_KEY}" "AddedToPath"
  ${If} $0 == "$INSTDIR"
    System::Call 'kernel32::SetEnvironmentVariable(t "PAMATCAD_INSTALL_DIR", t r0)'
    nsExec::ExecToStack `${PAMATCAD_PATH_COMMAND} \
      $$parts = [Collections.Generic.List[string]]::new([string[]]($$path -split ';')); \
      if ($$parts.Remove($$dir)) { \
        if ($$parts.Count) { $$key.SetValue('Path', ($$parts -join ';'), $$kind) } \
        else { $$key.DeleteValue('Path') } \
      }`
    Pop $0
    Pop $1
    ${If} $0 != 0
      DetailPrint "Could not remove PamatCAD from PATH: $1"
      Abort "Could not remove PamatCAD from the user PATH."
    ${EndIf}
    DeleteRegValue HKCU "${PAMATCAD_PATH_KEY}" "AddedToPath"
    DeleteRegKey /ifempty HKCU "${PAMATCAD_PATH_KEY}"
    SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
  ${EndIf}
  Pop $1
  Pop $0
!macroend
