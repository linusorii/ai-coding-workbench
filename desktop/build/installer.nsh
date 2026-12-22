/**
 * 安装器自定义 NSIS 脚本（electron-builder 从 buildResources/installer.nsh 引入到脚本头部）。
 *
 * v0.14.18 结构重构：
 *   旧方案把“清除旧版本”委托给旧版安装包的卸载器。旧卸载器在 --updated 升级模式下会先把
 *   旧目录所有文件 Rename 到 %TEMP%\...\old-install 再删除；只要有一个文件被旧客户端进程
 *   占用（或权限不足、时序未释放），Rename 失败即 Abort 返回非 0，新版安装器重试 5 次后弹出
 *   "cannot be closed / Retry"，用户无法关闭也无法继续。
 *
 *   新方案：
 *     1) pdTerminateApp：按可执行文件名用 taskkill /F /T /IM 循环结束所有同名客户端进程，
 *        仅当 taskkill 明确返回 128（无匹配进程）才视为成功；不依赖 PowerShell、安装目录或
 *        当前用户会话（外层低权限杀不掉时由提权内层再次执行）。
 *     2) pdSkipOldUninstaller：用户确认安装（提权内层 UAC_IsInnerInstance / 静默安装）后，
 *        删除旧版卸载注册项，使 installSection 的 uninstallOldVersion 读取不到 UninstallString
 *        而直接跳过旧卸载器；新版安装器沿用旧 InstallLocation 直接覆盖安装，彻底移除旧卸载器
 *        失败 → Retry 弹窗的路径。
 *     3) pdCleanPreviousDirs：安装完成后仅当旧安装目录与新 $INSTDIR 不同时清理旧目录，
 *        避免改目录升级留下孤儿副本；同目录覆盖升级不触碰用户数据。
 *     4) pdEnsureAppStopped：解压写入前的强制校验；无法结束时明确中止并给出可执行提示，
 *        不再进入不可自愈的 Retry 循环。
 *
 * 编译顺序约束：本文件位于 sharedHeader 最前（早于 common.nsh / LogicLib / multiUser.nsh），
 * 函数体只能使用 NSIS 原语与命令行 -D 常量（PRODUCT_FILENAME / PRODUCT_NAME / APP_GUID /
 * UNINSTALL_APP_KEY）；$installMode、${Silent}、${UAC_IsInnerInstance} 等只在 !macro 内使用，
 * 宏在 .onInit / installSection 插入时才展开（此时相关宏与变量已定义）。
 */

/* ---------- 进程终止：唯一实现，安装器与卸载器各自构建一份 ---------- */
!macro pdTerminateAppBody
  Push $0
  Push $R9
  StrCpy $R9 0
  pd_term_loop:
    IntOp $R9 $R9 + 1
    nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${PRODUCT_FILENAME}.exe"`
    Pop $0
    /* taskkill: 0=已结束至少一个匹配进程；128=已无匹配进程；其它=错误（权限等） */
    StrCmp $0 "128" pd_term_done
    Sleep 350
    IntCmp $R9 12 pd_term_failed pd_term_loop pd_term_failed
  pd_term_done:
    Sleep 500
    Pop $R9
    Pop $0
    Push "0"
    Return
  pd_term_failed:
    Pop $R9
    Pop $0
    Push "1"
!macroend

!ifdef BUILD_UNINSTALLER
Function un.pdTerminateApp
  !insertmacro pdTerminateAppBody
FunctionEnd

!macro customCheckAppRunning
  Call un.pdTerminateApp
  Pop $0
!macroend
!else

Var /GLOBAL pdOldInstallDirMachine
Var /GLOBAL pdOldInstallDirUser

Function pdTerminateApp
  !insertmacro pdTerminateAppBody
FunctionEnd

/* 解压/覆盖前的强制校验：仍存在无法结束的客户端进程则中止，避免不可自愈的 Retry 弹窗 */
Function pdEnsureAppStopped
  Call pdTerminateApp
  Pop $0
  StrCmp $0 "0" pd_ensure_ok
    IfSilent pd_ensure_quit
    MessageBox MB_ICONSTOP "无法自动结束运行中的 ${PRODUCT_NAME}。$\r$\n请重新启动电脑后再运行安装程序。"
  pd_ensure_quit:
    SetErrorLevel 3
    Quit
  pd_ensure_ok:
FunctionEnd

/* 参数：安装模式 "all" | "CurrentUser"（由模板变量 $installMode 传入）。
   删除旧版卸载注册项并记录旧安装目录，使 uninstallOldVersion 自动跳过旧版卸载器。 */
Function pdSkipOldUninstaller
  Exch $0
  StrCmp $0 "all" 0 pd_skip_user
    ReadRegStr $pdOldInstallDirMachine HKLM "Software\${APP_GUID}" InstallLocation
    ReadRegStr $pdOldInstallDirUser HKCU "Software\${APP_GUID}" InstallLocation
    DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
    Goto pd_skip_done
  pd_skip_user:
    ReadRegStr $pdOldInstallDirUser HKCU "Software\${APP_GUID}" InstallLocation
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
  pd_skip_done:
  Pop $0
FunctionEnd

/* 安装完成后调用：仅清理与新安装目录不同的旧目录，避免跨目录升级残留旧副本 */
Function pdCleanPreviousDirs
  Exch $0
  StrCmp $0 "all" 0 pd_clean_user
    StrCmp $pdOldInstallDirMachine "" pd_clean_user
    StrCmp $pdOldInstallDirMachine $INSTDIR pd_clean_user
    RMDir /r "$pdOldInstallDirMachine"
  pd_clean_user:
    StrCmp $pdOldInstallDirUser "" pd_clean_done
    StrCmp $pdOldInstallDirUser $INSTDIR pd_clean_done
    RMDir /r "$pdOldInstallDirUser"
  pd_clean_done:
  Pop $0
FunctionEnd

!macro customInit
  ${If} ${UAC_IsInnerInstance}
    Call pdEnsureAppStopped
    Push $installMode
    Call pdSkipOldUninstaller
  ${ElseIf} ${Silent}
    ${If} $installMode == "CurrentUser"
      Call pdEnsureAppStopped
      Push $installMode
      Call pdSkipOldUninstaller
    ${ElseIf} ${UAC_IsAdmin}
      Call pdEnsureAppStopped
      Push $installMode
      Call pdSkipOldUninstaller
    ${Else}
      /* 未提权的全用户静默安装：先尽力结束当前权限可结束的进程，随后由提权子流程严格校验 */
      nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${PRODUCT_FILENAME}.exe"`
      Pop $0
    ${EndIf}
  ${Else}
    /* 外层 GUI（用户尚未确认安装）：只做一次尽力尝试，不阻断进入 UAC 提权 */
    nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${PRODUCT_FILENAME}.exe"`
    Pop $0
  ${EndIf}
!macroend

!macro customCheckAppRunning
  Call pdEnsureAppStopped
!macroend

!macro customInstall
  Push $installMode
  Call pdCleanPreviousDirs
!macroend

!endif
