@echo off
rem Double-click wrapper: builds NoteRust on GitHub Actions and downloads the exe.
chcp 65001 >nul
setlocal
set PYTHONIOENCODING=utf-8
set PYTHONUTF8=1

cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo Python not found. Install Python 3 from python.org first.
  pause
  exit /b 1
)

python "%~dp0build-release.py" %*
set CODE=%ERRORLEVEL%

echo.
if "%CODE%"=="0" (
  echo Done. Files are in the dist folder.
) else (
  echo Failed with code %CODE%.
)
pause
exit /b %CODE%
