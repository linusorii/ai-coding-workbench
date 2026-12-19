# 检查 Windows 安装向导「Choose Installation Options」页的默认选中项（不改动系统）。
#
# 用法（仓库根目录）：
#   pwsh -NoProfile -File docs/tools/check-installer-default.ps1 -Installer "release/AI创作工作栈-Setup-0.7.0-x64.exe"
#   pwsh -NoProfile -File docs/tools/check-installer-default.ps1 -Installer "..." -Shot "docs/验收/安装向导-默认全用户.png"
#
# 原理：启动安装程序（辅助安装器，不点任何按钮）→ 按类名 #32770 + 标题定位向导窗口 →
# 递归枚举子控件，用 BM_GETCHECK 读两个安装模式单选按钮的真实选中状态（语义判据）→
# 置顶窗口后按窗口矩形截屏（人可复核的位图证据）→ WM_CLOSE 关闭向导。
# 退出码：0 = 默认选中 all users；2 = 默认选中 only for me；1 = 未能判定。
#
# 实现注意：委托（scriptblock → EnumProc）里的变量捕获只在**脚本主体**可靠；
# 放进函数会让收集到的数据静默丢失，所以下面的枚举逻辑全部平铺在主体里。
param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [string]$Shot = '',
  [string]$TitlePattern = 'Setup',
  [int]$TimeoutSeconds = 60
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class PdCheck {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr hWnd, EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

$BM_GETCHECK = 0x00F0
$BST_CHECKED = 1
$WM_CLOSE = 0x0010
$HWND_TOPMOST = [IntPtr](-1)
$HWND_NOTOPMOST = [IntPtr](-2)
$SWP_NOMOVE = 0x0002
$SWP_NOSIZE = 0x0001
$SWP_SHOWWINDOW = 0x0040

if (-not (Test-Path -LiteralPath $Installer)) {
  Write-Output "ERROR: 找不到安装包 $Installer"
  exit 1
}

$proc = Start-Process -FilePath (Resolve-Path -LiteralPath $Installer).Path -PassThru
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)

# 1. 定位向导窗口（NSIS 使用 #32770 对话框类）
$wizard = [IntPtr]::Zero
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 500
  $wcb = [PdCheck+EnumProc] {
    param($h, $l)
    $cls = New-Object System.Text.StringBuilder 256
    [void][PdCheck]::GetClassNameW($h, $cls, 256)
    if ($cls.ToString() -ne '#32770') { return $true }
    $t = New-Object System.Text.StringBuilder 512
    [void][PdCheck]::GetWindowTextW($h, $t, 512)
    if ($t.ToString() -like "*$TitlePattern*") { $global:PdWizard = $h; return $false }
    return $true
  }
  $global:PdWizard = [IntPtr]::Zero
  [void][PdCheck]::EnumWindows($wcb, [IntPtr]::Zero)
  $wizard = $global:PdWizard
  if ($wizard -ne [IntPtr]::Zero) { break }
}

if ($wizard -eq [IntPtr]::Zero) {
  Write-Output "ERROR: 未找到标题含「$TitlePattern」的安装向导窗口（超时 ${TimeoutSeconds}s）"
  try { if (-not $proc.HasExited) { $proc.Kill() } } catch { }
  exit 1
}

# 2. 等页面绘制完成后读取两个单选按钮（BM_GETCHECK）
$radios = @()
$title = ''
for ($attempt = 0; $attempt -lt 8; $attempt++) {
  Start-Sleep -Milliseconds 900
  $global:PdButtons = New-Object System.Collections.ArrayList
  $ccb = [PdCheck+EnumProc] {
    param($h, $l)
    $cls = New-Object System.Text.StringBuilder 256
    [void][PdCheck]::GetClassNameW($h, $cls, 256)
    $t = New-Object System.Text.StringBuilder 512
    [void][PdCheck]::GetWindowTextW($h, $t, 512)
    $label = $t.ToString()
    if ($cls.ToString() -eq 'Button' -and $label -match 'who uses this computer|all users|only for') {
      $chk = [PdCheck]::SendMessageW($h, $BM_GETCHECK, [IntPtr]::Zero, [IntPtr]::Zero)
      [void]$global:PdButtons.Add([pscustomobject]@{ label = $label; checked = ([int]$chk -eq $BST_CHECKED) })
    }
    return $true
  }
  [void][PdCheck]::EnumChildWindows($wizard, $ccb, [IntPtr]::Zero)
  $radios = @($global:PdButtons)
  if ($radios.Count -ge 2) { break }
}

if ($radios.Count -lt 2) {
  Write-Output "ERROR: 未读到两个安装模式单选按钮（读到 $($radios.Count) 个）"
  [void][PdCheck]::SendMessageW($wizard, $WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 600
  try { if (-not $proc.HasExited) { $proc.Kill() } } catch { }
  exit 1
}

# 3. 置顶后按窗口矩形截图（CopyFromScreen 比 PrintWindow 对 NSIS 更可靠）
[void][PdCheck]::ShowWindow($wizard, 5)
[void][PdCheck]::SetWindowPos($wizard, $HWND_TOPMOST, 0, 0, 0, 0, $SWP_NOMOVE -bor $SWP_NOSIZE -bor $SWP_SHOWWINDOW)
[void][PdCheck]::SetForegroundWindow($wizard)
Start-Sleep -Milliseconds 900

if ($Shot -ne '') {
  $dir = Split-Path -Parent $Shot
  if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $rect = New-Object PdCheck+RECT
  [void][PdCheck]::GetWindowRect($wizard, [ref]$rect)
  $w = $rect.Right - $rect.Left
  $h = $rect.Bottom - $rect.Top
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size $w, $h))
  $g.Dispose()
  $bmp.Save($Shot, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Output "SHOT: $Shot (${w}x${h})"
}
[void][PdCheck]::SetWindowPos($wizard, $HWND_NOTOPMOST, 0, 0, 0, 0, $SWP_NOMOVE -bor $SWP_NOSIZE)

foreach ($r in $radios) {
  Write-Output ("RADIO: checked={0} label={1}" -f $r.checked, $r.label)
}

# 4. 关闭向导，不改动系统
[void][PdCheck]::SendMessageW($wizard, $WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
Start-Sleep -Milliseconds 800
try { if (-not $proc.HasExited) { $proc.Kill() } } catch { }

$allUsers = $radios | Where-Object { $_.label -match 'who uses this computer|all users' }
if ($null -eq $allUsers) {
  Write-Output "RESULT: FAIL 未找到 all users 选项"
  exit 1
}
if ($allUsers.checked) {
  Write-Output "RESULT: PASS 默认选中 all users"
  exit 0
}
Write-Output "RESULT: FAIL 默认选中 only for me"
exit 2
