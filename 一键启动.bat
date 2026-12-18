@echo off
REM ============================================================
REM  PromptDesk - local client launcher (no Electron)
REM
REM  Flow:
REM    1. locate Node.js (PATH, WorkBuddy binaries, Program Files)
REM    2. ensure node_modules
REM    3. ensure dist is fresh (scripts\ensure-dist.mjs)
REM    4. start client host (server\local-server.mjs)
REM       - the host opens the browser itself, reuses a running
REM         instance (single instance) and serves page + API +
REM         native bridge on 127.0.0.1:42433 (or next free port)
REM       - first run copies legacy data\db.json to the client
REM         data folder %USERPROFILE%\.promptdesk\data (source kept)
REM
REM  NOTE: keep this file ASCII-only. cmd.exe parses .bat files
REM  with the system code page (GBK on zh-CN); UTF-8 Chinese
REM  comments break parsing and the window closes instantly.
REM  Only the FILE NAME is Chinese - that is a Unicode path, not
REM  file content, so it is safe.
REM ============================================================
setlocal EnableExtensions
cd /d "%~dp0"

set "PORT=42433"
set "NODE_EXE="

echo [1/4] Checking Node.js...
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

echo [2/4] Checking dependencies...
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

echo [3/4] Checking front-end build...
"%NODE_EXE%" "scripts\ensure-dist.mjs"
if errorlevel 1 (
    echo.
    echo       FAILED: front-end build error, see messages above.
    pause
    exit /b 1
)

echo [4/4] Starting PromptDesk client on http://127.0.0.1:%PORT% ...
echo.
echo       The default browser opens automatically.
echo       Keep this window open while using the client; close it or press Ctrl+C to stop.
echo.
"%NODE_EXE%" "server\local-server.mjs"
set "EXIT_CODE=%errorlevel%"
echo.
if not "%EXIT_CODE%"=="0" (
    echo Client host exited with code %EXIT_CODE%. See messages above.
    pause
)
exit /b %EXIT_CODE%

REM --- %1 = node path; errorlevel 0 when it satisfies Vite's requirement ---
:probe
"%~1" -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit((a>22||(a===22&&b>=12)||(a===20&&b>=19))?0:1)" >nul 2>&1
exit /b %errorlevel%
