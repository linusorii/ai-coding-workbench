<#
    open-entries.ps1

    Role: wait until the local server accepts TCP connections on $env:PORT,
    then open every entry point declared by the launcher.

    Why a separate script:
      * The .bat stays the single place that declares entry points
        (ENTRY_TENANT / ENTRY_ADMIN). This file never hard-codes a URL,
        it only reads the inherited environment.
      * Launching a long inline -Command string through `start` puts a
        second layer of quoting on top of cmd.exe's own parsing. A file
        path argument is one quoted token and cannot be mangled.
      * The waiting logic becomes testable on its own (`-DryRun`).

    Usage (normally called by the .bat, env vars already set):
        powershell -NoProfile -ExecutionPolicy Bypass -File open-entries.ps1

    -DryRun prints what would be opened and exits without touching a browser.
#>

param(
    [int]$TimeoutSeconds = 60,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$port = 42433
$rawPort = [Environment]::GetEnvironmentVariable('PORT')
if ($rawPort) { $port = [int]$rawPort }

# The launcher owns the entry list; anything it exports here is opened, in order.
$urls = @()
foreach ($name in @('ENTRY_TENANT', 'ENTRY_ADMIN')) {
    $value = [Environment]::GetEnvironmentVariable($name)
    if ($value) { $urls += $value }
}

if ($urls.Count -eq 0) {
    Write-Error 'No entry points: ENTRY_TENANT / ENTRY_ADMIN are empty. Run the .bat, not this script directly.'
    exit 1
}

$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
$ready = $false
while ((Get-Date) -lt $deadline) {
    $client = $null
    try {
        $client = [Net.Sockets.TcpClient]::new()
        $client.Connect('127.0.0.1', $port)
        $ready = $true
        break
    } catch {
        Start-Sleep -Milliseconds 200
    } finally {
        if ($client) { $client.Close() }
    }
}

if ($DryRun) {
    Write-Output "port=$port"
    Write-Output "ready=$ready"
    foreach ($url in $urls) { Write-Output "url=$url" }
    exit 0
}

# Open both entries even when the port never answered: a visible failed tab is
# honest feedback, a silent no-op looks like the launcher did nothing at all.
foreach ($url in $urls) {
    Start-Process $url
}
