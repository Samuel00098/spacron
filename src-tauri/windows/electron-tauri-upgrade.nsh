; Let Electron Builder remove the old NSIS install before extracting Electron.
; Its normal upgrade path runs the old uninstaller without deleting app data.
!ifndef BUILD_UNINSTALLER
  !include WinMessages.nsh
  !define UNINSTALL_REGISTRY_KEY_2 "Software\Microsoft\Windows\CurrentVersion\Uninstall\Spacron"

  !define MUI_CUSTOMFUNCTION_GUIINIT SpacronSetupIcon

  !macro customInstall
    ; Upgrades can preserve a stale Start Menu shortcut. Launch the installed app directly.
    StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  !macroend

  Function SpacronSetupIcon
    ReadRegDWORD $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Themes\Personalize" "AppsUseLightTheme"
    IfErrors done
    StrCmp $0 0 0 done
    InitPluginsDir
    File /oname=$PLUGINSDIR\spacron-setup-white.ico "${__FILEDIR__}\..\..\static\icon.ico"
    System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\spacron-setup-white.ico", i 1, i 0, i 0, i 0x50) p .r0'
    StrCmp $0 0 done
    SendMessage $HWNDPARENT ${WM_SETICON} 0 $0
    SendMessage $HWNDPARENT ${WM_SETICON} 1 $0
    done:
  FunctionEnd
!endif
