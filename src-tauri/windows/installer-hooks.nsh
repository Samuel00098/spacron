; Explorer integration for the installed desktop app.  These keys live under
; HKCU so the current-user installer never needs elevation and never changes
; another Windows account's context menu.
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\Directory\shell\Spacron" "" "Open with Spacron"
  WriteRegStr HKCU "Software\Classes\Directory\shell\Spacron" "Icon" "$INSTDIR\spacron.exe"
  WriteRegStr HKCU "Software\Classes\Directory\shell\Spacron\command" "" '"$INSTDIR\spacron.exe" "%1"'

  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\Spacron" "" "Open with Spacron"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\Spacron" "Icon" "$INSTDIR\spacron.exe"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\Spacron\command" "" '"$INSTDIR\spacron.exe" "%V"'

  WriteRegStr HKCU "Software\Classes\*\shell\Spacron" "" "Open with Spacron"
  WriteRegStr HKCU "Software\Classes\*\shell\Spacron" "Icon" "$INSTDIR\spacron.exe"
  WriteRegStr HKCU "Software\Classes\*\shell\Spacron\command" "" '"$INSTDIR\spacron.exe" "%1"'
  ; Spacron in Windows' "Open with" list. OpenWithProgids only adds a choice;
  ; whatever opens these files by default keeps doing so.
  WriteRegStr HKCU "Software\Classes\Spacron.File" "" "File"
  WriteRegStr HKCU "Software\Classes\Spacron.File\DefaultIcon" "" "$INSTDIR\spacron.exe,0"
  WriteRegStr HKCU "Software\Classes\Spacron.File\shell\open" "FriendlyAppName" "Spacron"
  WriteRegStr HKCU "Software\Classes\Spacron.File\shell\open\command" "" '"$INSTDIR\spacron.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\.md\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.markdown\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.mdx\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.txt\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.log\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.csv\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.json\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.yaml\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.yml\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.toml\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.js\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.jsx\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.ts\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.tsx\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.py\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.rs\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.go\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.html\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.css\OpenWithProgids" "Spacron.File" ""
  WriteRegStr HKCU "Software\Classes\.sh\OpenWithProgids" "Spacron.File" ""
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegKey HKCU "Software\Classes\Directory\shell\Spacron"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\Spacron"
  DeleteRegKey HKCU "Software\Classes\*\shell\Spacron"
  DeleteRegValue HKCU "Software\Classes\.md\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.markdown\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.mdx\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.txt\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.log\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.csv\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.json\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.yaml\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.yml\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.toml\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.js\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.jsx\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.ts\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.tsx\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.py\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.rs\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.go\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.html\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.css\OpenWithProgids" "Spacron.File"
  DeleteRegValue HKCU "Software\Classes\.sh\OpenWithProgids" "Spacron.File"
  DeleteRegKey HKCU "Software\Classes\Spacron.File"
!macroend
