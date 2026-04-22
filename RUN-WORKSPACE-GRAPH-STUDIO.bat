@echo off
setlocal

cd /d "%~dp0"
title Workspace Graph Studio

echo ============================================
echo   Workspace Graph Studio
echo   Portable Windows launcher
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js chua duoc cai tren may nay.
  echo.
  echo Vui long cai Node.js LTS truoc:
  echo https://nodejs.org/
  echo.
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo [ERROR] npm khong tim thay trong PATH.
  echo.
  echo Vui long cai lai Node.js LTS:
  echo https://nodejs.org/
  echo.
  pause
  exit /b 1
)

set "WGS_WORKSPACE_ROOT=%~dp0"

echo [INFO] Project root: %~dp0
echo [INFO] Default workspace root: %WGS_WORKSPACE_ROOT%
echo.

if not exist "package.json" (
  echo [ERROR] Khong tim thay package.json.
  echo Hay dat file .bat nay trong thu muc root cua project workspace-graph-studio.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [INFO] Dang cai dependencies lan dau...
  call npm install
  if errorlevel 1 (
    echo.
    echo [ERROR] Cai dependencies that bai.
    echo.
    pause
    exit /b 1
  )
) else (
  echo [INFO] Dependencies da ton tai, bo qua buoc cai dat.
)

echo.
echo [INFO] Dang khoi dong server va web app...
echo [INFO] Trinh duyet se mo sau vai giay tai http://127.0.0.1:5173
echo [INFO] Nhan Ctrl + C trong cua so nay de dung ung dung.
echo.

start "Workspace Graph Studio Browser" cmd /c "timeout /t 8 /nobreak >nul && start \"\" http://127.0.0.1:5173"

call npm run dev

echo.
echo [INFO] Workspace Graph Studio da dung.
pause
