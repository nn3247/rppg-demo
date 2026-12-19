@echo off
setlocal EnableExtensions

set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"
set "BACKEND_DIR=%ROOT_DIR%\backend"
set "FRONTEND_DIR=%ROOT_DIR%\frontend"
set "VENV_PYTHON=%BACKEND_DIR%\.venv\Scripts\python.exe"
set "BACKEND_HEALTH_URL=http://localhost:8080/health"
set "FRONTEND_URL=http://localhost:3000"

echo ========================================================
echo  rPPG Heart Rate Real-time Demo Launcher
echo ========================================================
echo.

if not exist "%BACKEND_DIR%\requirements.txt" (
    echo [ERROR] backend\requirements.txt was not found under "%ROOT_DIR%".
    goto :error
)
if not exist "%FRONTEND_DIR%\package.json" (
    echo [ERROR] frontend\package.json was not found under "%ROOT_DIR%".
    goto :error
)

rem --- Detect Python 3 ---
set "PYTHON_CMD="
where py >nul 2>&1
if not errorlevel 1 (
    py -3 --version >nul 2>&1
    if not errorlevel 1 set "PYTHON_CMD=py -3"
)
if not defined PYTHON_CMD (
    where python >nul 2>&1
    if not errorlevel 1 set "PYTHON_CMD=python"
)

rem --- [1/4] Backend virtual environment & dependencies ---
if not exist "%VENV_PYTHON%" (
    if not defined PYTHON_CMD (
        echo [ERROR] Python 3 was not found in PATH.
        echo         Please install Python 3.10+ and re-run this script.
        goto :error
    )
    echo [1/4] Creating Python virtual environment in backend\.venv ...
    %PYTHON_CMD% -m venv "%BACKEND_DIR%\.venv"
    if errorlevel 1 (
        echo [ERROR] Failed to create backend\.venv.
        goto :error
    )
)

"%VENV_PYTHON%" -c "import uvicorn, fastapi, neurokit2" >nul 2>&1
if errorlevel 1 (
    echo [1/4] Installing backend Python dependencies ...
    "%VENV_PYTHON%" -m pip install -r "%BACKEND_DIR%\requirements.txt"
    if errorlevel 1 (
        echo [ERROR] Failed to install backend dependencies.
        goto :error
    )
) else (
    echo [1/4] Backend environment is ready.
)

rem --- [2/4] Frontend npm dependencies ---
where npm >nul 2>&1
if errorlevel 1 (
    echo [ERROR] npm / Node.js was not found in PATH.
    echo         Please install Node.js 20+ and re-run this script.
    goto :error
)

if exist "%FRONTEND_DIR%\node_modules" (
    echo [2/4] Frontend dependencies are ready.
    goto :start_servers
)

echo [2/4] Installing frontend npm dependencies ...
pushd "%FRONTEND_DIR%"
call npm install
if errorlevel 1 (
    popd
    echo [ERROR] Failed to install frontend dependencies.
    goto :error
)
popd

:start_servers
rem --- [3/4] Start Backend and Frontend in separate windows ---
echo [3/4] Starting Backend on port 8080 and Frontend on port 3000 ...

set "BACKEND_ALREADY_UP=0"
where curl.exe >nul 2>&1
if not errorlevel 1 (
    curl.exe -fsS --max-time 1 "%BACKEND_HEALTH_URL%" >nul 2>&1
    if not errorlevel 1 set "BACKEND_ALREADY_UP=1"
)
if "%BACKEND_ALREADY_UP%"=="1" echo        Backend is already running at %BACKEND_HEALTH_URL%.
if "%BACKEND_ALREADY_UP%"=="0" start "rPPG Backend 8080" /D "%BACKEND_DIR%" cmd /k ""%VENV_PYTHON%" -m uvicorn app.main:app --host 0.0.0.0 --port 8080 --reload"

set "FRONTEND_ALREADY_UP=0"
where curl.exe >nul 2>&1
if not errorlevel 1 (
    curl.exe -fsS --max-time 1 "%FRONTEND_URL%" >nul 2>&1
    if not errorlevel 1 set "FRONTEND_ALREADY_UP=1"
)
if "%FRONTEND_ALREADY_UP%"=="1" echo        Frontend is already running at %FRONTEND_URL%.
if "%FRONTEND_ALREADY_UP%"=="0" start "rPPG Frontend 3000" /D "%FRONTEND_DIR%" cmd /k "npm run dev"

echo        Waiting for Backend to respond ...
call :wait_url "%BACKEND_HEALTH_URL%" 30 "Backend 8080"

echo        Waiting for Frontend to respond ...
call :wait_url "%FRONTEND_URL%" 45 "Frontend 3000"

rem --- [4/4] Open browser ---
echo [4/4] Opening %FRONTEND_URL% in your default browser ...
start "" "%FRONTEND_URL%"
echo.
echo Demo launched. Close the Backend and Frontend windows to stop the servers.
timeout /t 3 /nobreak >nul
exit /b 0

:wait_url
set "TARGET_URL=%~1"
set "MAX_SEC=%~2"
set "LABEL=%~3"
where curl.exe >nul 2>&1
if errorlevel 1 (
    echo        curl.exe not found; waiting 5 seconds for %LABEL% ...
    timeout /t 5 /nobreak >nul
    exit /b 0
)
set /a "ELAPSED=0"
:wait_loop
curl.exe -fsS --max-time 2 "%TARGET_URL%" >nul 2>&1
if not errorlevel 1 (
    echo        %LABEL% is ready.
    exit /b 0
)
if %ELAPSED% GEQ %MAX_SEC% (
    echo [WARN] Timed out waiting for %LABEL% at %TARGET_URL%. Check its terminal window.
    exit /b 1
)
timeout /t 1 /nobreak >nul
set /a "ELAPSED+=1"
goto :wait_loop

:error
echo.
echo Launch aborted due to an error above.
pause
exit /b 1
