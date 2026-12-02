; Let Electron Builder remove the old NSIS install before extracting Electron.
; Its normal upgrade path runs the old uninstaller without deleting app data.
!ifndef BUILD_UNINSTALLER
  !define UNINSTALL_REGISTRY_KEY_2 "Software\Microsoft\Windows\CurrentVersion\Uninstall\Spacron"
!endif
