; Endereço gravador:// para a conta de quem instalou, sem pedir administrador.
!macro customInstall
  DeleteRegKey HKCU "Software\Classes\gravador"
  WriteRegStr HKCU "Software\Classes\gravador" "" "URL:Gravador"
  WriteRegStr HKCU "Software\Classes\gravador" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\gravador\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Classes\gravador\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
!macroend

; Na atualização, o desinstalador antigo também roda: só limpa quando a pessoa remove o app.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\gravador"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Gravador"
  ${endIf}
!macroend
