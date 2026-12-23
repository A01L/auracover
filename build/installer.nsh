; При обновлении закрываем старую копию без вопросов
!macro customCheckAppRunning
  !ifdef BUILD_UNINSTALLER
    ; Удаление внутри обновления: программу уже закрыл установщик, трогать процессы больше незачем
    ${ifNot} ${isUpdated}
      !insertmacro closeRunningCopies
    ${endif}
  !else
    !insertmacro closeRunningCopies
  !endif
!macroend

!macro closeRunningCopies
  ; Установщик могут переименовать в имя программы: себя не закрываем
  System::Call 'kernel32::GetCurrentProcessId() i .R1'
  nsExec::Exec 'taskkill /F /FI "PID ne $R1" /IM "${APP_EXECUTABLE_FILENAME}"'
  Pop $R0
  ${if} $R0 != 0
  ${andIf} $EXEFILE != "${APP_EXECUTABLE_FILENAME}"
    nsExec::Exec 'taskkill /F /IM "${APP_EXECUTABLE_FILENAME}"'
    Pop $R0
  ${endif}
  ; До версии 2.0 программа называлась Ambient Lamp
  nsExec::Exec 'taskkill /F /IM "Ambient Lamp.exe"'
  Pop $R0
  Sleep 700
!macroend

; При удалении программы убираем и автозапуск. При обновлении он остаётся
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
  ${endif}
!macroend
