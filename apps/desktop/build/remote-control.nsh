; Windows remote control (LobeHub Cloud's native/remote-control-win): uninstalling LobeHub removes the service it
; installed, its program folder and its data. Not on an update: the new LobeHub keeps using it.
; Removing a service takes an administrator; an uninstaller already elevated is not asked again.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadRegStr $0 HKLM "SYSTEM\CurrentControlSet\Services\LobeHubRemoteControl" "ImagePath"
    ${if} $0 != ""
    ${andIf} ${FileExists} "$INSTDIR\resources\remote-control\lobehub-remote-control.exe"
      ExecShellWait "runas" "$INSTDIR\resources\remote-control\lobehub-remote-control.exe" "--uninstall" SW_HIDE
    ${endIf}
  ${endIf}
!macroend
