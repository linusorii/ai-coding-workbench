@echo off
REM ============================================
REM  Vantage Dashboard - One-click launcher
REM  Starts dev server and opens the browser
REM ============================================

cd /d "%~dp0"

echo [1/2] Checking dependencies...
if not exist "node_modules\" (
    echo     node_modules not found, installing dependencies...
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        echo     npm install FAILED. Please check your network / Node.js setup.
        pause
        exit /b 1
    )
) else (
    echo     Dependencies OK.
)

echo [2/2] Starting dev server at http://localhost:42433/ ...
REM Open browser after a short delay (give the server time to boot)
start "" cmd /c "timeout /t 3 /nobreak >nul & start "" http://localhost:42433/"

call npm run dev

REM If the server exits, keep the window open so the error is visible
echo.
echo Dev server stopped.
pause
