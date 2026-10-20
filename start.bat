@echo off
REM ============================================================
REM  Vantage Dashboard - One-click launcher
REM  Resolves a Vite-compatible Node.js, then starts the dev
REM  server and opens the browser.
REM  Vite 7 requires Node >= 20.19 or >= 22.12.
REM ============================================================
setlocal EnableDelayedExpansion
cd /d "%~dp0"

set "PORT=42433"
set "NODE_EXE="

echo [1/3] Checking dependencies...
if not exist "node_modules\vite\bin\vite.js" (
    echo     node_modules not found, installing dependencies...
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        echo.
        echo     npm install FAILED. Check your network / Node.js setup.
        pause
        exit /b 1
    )
) else (
    echo     Dependencies OK.
)

echo [2/3] Checking Node.js version...
REM 1) Node on PATH
call :probe node
if not errorlevel 1 set "NODE_EXE=node"

REM 2) Agent-managed runtimes under %USERPROFILE%\.workbuddy\binaries\node\versions.
REM    Plain FOR does not expand a wildcard in an intermediate path segment, so
REM    iterate the version directories with /d and probe each node.exe.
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

REM 3) Default Windows install location
if not defined NODE_EXE (
    for %%V in ("C:\Program Files\nodejs\node.exe") do (
        if not defined NODE_EXE (
            call :probe "%%~fV"
            if not errorlevel 1 set "NODE_EXE=%%~fV"
        )
    )
)

if not defined NODE_EXE (
    echo.
    echo     No Vite-compatible Node.js found.
    echo     Vite 7 needs Node 20.19+ or 22.12+. Current "node -v" output:
    node -v 2>nul
    echo.
    echo     Install Node 22 LTS from https://nodejs.org/ and run this again.
    pause
    exit /b 1
)

REM Put the chosen runtime first so npm / npx / vite all agree on it.
for %%D in ("%NODE_EXE%") do set "PATH=%%~dpD;%PATH%"
for /f "delims=" %%V in ('"%NODE_EXE%" -v') do echo     Using Node %%V

echo [3/3] Starting dev server at http://localhost:%PORT%/ ...
REM Open the browser after the server has had time to boot
start "" cmd /c "timeout /t 3 /nobreak >nul & start "" http://localhost:%PORT%/"

REM Run Vite's JS entry with the validated binary directly. Going through
REM npm.cmd would re-resolve node from PATH and could pick the old one again.
"%NODE_EXE%" "node_modules\vite\bin\vite.js"

REM Keep the window open so any startup error stays readable
echo.
echo Dev server stopped.
pause
goto :eof

REM --- %1 = node binary path; errorlevel 0 when it satisfies Vite's requirement ---
:probe
"%~1" -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit((a>22||(a===22&&b>=12)||(a===20&&b>=19))?0:1)" >nul 2>&1
exit /b %errorlevel%
