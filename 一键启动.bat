@echo off
REM ============================================================
REM  PromptDesk - one-click launcher (local single-machine edition)
REM
REM  Starts the local server on http://127.0.0.1:42433 and opens
REM  BOTH entries:
REM     tenant workspace : http://127.0.0.1:42433/
REM     admin console    : http://127.0.0.1:42433/admin
REM  Data file: data\db.json  (just copy it to back up)
REM
REM  NOTE: keep this file ASCII-only. cmd.exe parses .bat files
REM  with the system code page (GBK on zh-CN); UTF-8 Chinese
REM  comments break parsing and the window closes instantly.
REM  Only the FILE NAME is Chinese - that is a Unicode path, not
REM  file content, so it is safe.
REM ============================================================
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

set "PORT=42433"
set "NODE_EXE="

REM --- the entry points this product exposes; add new ones here only ---
set "BASE=http://127.0.0.1:%PORT%"
set "ENTRY_TENANT=%BASE%/"
set "ENTRY_ADMIN=%BASE%/admin"

echo [1/4] Checking dependencies...
if not exist "node_modules\vite\bin\vite.js" (
    echo       node_modules missing, running npm install...
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        echo.
        echo       FAILED: dependency install error.
        pause
        exit /b 1
    )
) else (
    echo       OK.
)

echo [2/4] Checking Node.js...
call :probe node
if not errorlevel 1 set "NODE_EXE=node"

if not defined NODE_EXE (
    for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
        if not defined NODE_EXE (
            if exist "%%~fD\node.exe" (
                call :probe "%%~fD\node.exe"
                if not errorlevel 1 set "NODE_EXE=%%~fD\node.exe"
            )
        )
    )
)

if not defined NODE_EXE (
    if exist "C:\Program Files\nodejs\node.exe" (
        call :probe "C:\Program Files\nodejs\node.exe"
        if not errorlevel 1 set "NODE_EXE=C:\Program Files\nodejs\node.exe"
    )
)

if not defined NODE_EXE (
    echo.
    echo       FAILED: Node.js 20.19+ / 22.12+ not found.
    node -v 2>nul
    echo       Install Node 22 LTS from https://nodejs.org/
    pause
    exit /b 1
)

for %%D in ("%NODE_EXE%") do set "PATH=%%~dpD;%PATH%"
for /f "delims=" %%V in ('"%NODE_EXE%" -v') do echo       OK, Node %%V

echo [3/4] Checking port %PORT%...
set "PORT_BUSY="
for /f "tokens=*" %%L in ('netstat -ano ^| findstr /r /c:"TCP.*:%PORT% .*LISTENING"') do set "PORT_BUSY=1"
if defined PORT_BUSY (
    echo       Port %PORT% is already listening - opening both entries.
    echo       ^(If that listener is not this app, close it and run again.^)
    call :open_entries now
    exit /b 0
)
echo       OK.

if not exist "dist\index.html" (
    echo [build] First run, bundling front-end...
    call npm run build
    if errorlevel 1 (
        echo.
        echo       FAILED: build error, see messages above.
        pause
        exit /b 1
    )
)

echo [4/4] Starting %BASE% ...
echo.
call :open_entries wait
"%NODE_EXE%" "server\local-server.mjs"

echo.
echo Server stopped. Data file: data\db.json
pause
goto :eof

REM ------------------------------------------------------------
REM  %1 = now  : the port already listens, open both entries at once
REM  %1 = wait : the server is about to start, so let a hidden
REM              helper poll the port and open both entries the
REM              moment it accepts connections (no fixed sleep,
REM              no "connection refused" tab)
REM ------------------------------------------------------------
:open_entries
if /i "%~1"=="now" goto :open_now
REM The helper reads PORT / ENTRY_TENANT / ENTRY_ADMIN from this process
REM environment (set above), waits for the port, then opens both entries.
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0scripts\open-entries.ps1"
exit /b 0

:open_now
start "" "%ENTRY_TENANT%"
start "" "%ENTRY_ADMIN%"
exit /b 0

REM --- %1 = node path; errorlevel 0 when it satisfies Vite's requirement ---
:probe
"%~1" -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit((a>22||(a===22&&b>=12)||(a===20&&b>=19))?0:1)" >nul 2>&1
exit /b %errorlevel%
