/**
 * 安装器自定义 NSIS 脚本（electron-builder 自动从 buildResources/installer.nsh 引入）。
 *
 * 2026-12-22：覆盖 electron-builder 默认的 RUNNING 检测。
 * 默认 CHECK_APP_RUNNING 依赖 PowerShell 读取进程 Path 并匹配 $INSTDIR，
 * 在旧安装目录/权限边界下会误判“应用无法关闭”，导致升级安装反复弹 Retry。
 *
 * 这里改为按可执行文件名强制结束所有同名客户端进程（含托盘常驻与渲染/GPU/子进程），
 * 不依赖安装目录识别；结束完成后直接进入安装，不再弹出“请手动关闭后重试”。
 */

!ifdef BUILD_UNINSTALLER
Function un.pdAutoCloseRunningApp
!else
Function pdAutoCloseRunningApp
!endif
  Push $0
  Push $R9
  StrCpy $R9 0
  pd_auto_close_loop:
    IntOp $R9 $R9 + 1
    ; 先检测是否仍有同名进程（无进程时 1 次 PowerShell 即退出，不增加安装等待）
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -C "if ((Get-CimInstance Win32_Process | Where-Object { $$_.Name -eq '${PRODUCT_FILENAME}.exe' }).Count -gt 0) { exit 0 } else { exit 1 }"`
    Pop $0
    StrCmp $0 0 0 pd_auto_close_done
    DetailPrint "正在自动退出运行中的 ${PRODUCT_NAME}…"
    ; 按 Win32_Process.Name 精确匹配并强制结束（覆盖所有安装目录、托盘常驻、Helper 子进程）
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -C "Get-CimInstance Win32_Process | Where-Object { $$_.Name -eq '${PRODUCT_FILENAME}.exe' } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
    Pop $0
    Sleep 300
    ; 兜底：按镜像名结束整棵进程树（部分环境 PowerShell 不可用或进程处在退出中）
    nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${PRODUCT_FILENAME}.exe"`
    Pop $0
    Sleep 300
    IntCmp $R9 6 pd_auto_close_loop pd_auto_close_done pd_auto_close_done
  pd_auto_close_done:
  Pop $R9
  Pop $0
FunctionEnd

!ifndef BUILD_UNINSTALLER
  !macro customInit
    Call pdAutoCloseRunningApp
  !macroend
  !macro customCheckAppRunning
    Call pdAutoCloseRunningApp
  !macroend
!else
  !macro customCheckAppRunning
    Call un.pdAutoCloseRunningApp
  !macroend
!endif
