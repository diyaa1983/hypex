@echo off
chcp 65001 >nul
cd /d "%~dp0\.."
echo === Hypex update ===
echo.
set "GIT="
where git >nul 2>&1 && set "GIT=git"
if not defined GIT if exist "C:\Program Files\Git\cmd\git.exe" set "GIT=C:\Program Files\Git\cmd\git.exe"
if not defined GIT if exist "C:\Program Files (x86)\Git\cmd\git.exe" set "GIT=C:\Program Files (x86)\Git\cmd\git.exe"

if not defined GIT (
  echo git ??? ????? ?? PATH
  echo ???? ????? ???: deploy\update-from-github.cmd
  echo ?? ???? Git for Windows ?? ??? ????????.
  pause
  exit /b 1
)

"%GIT%" fetch origin main
if errorlevel 1 ( echo fetch failed & pause & exit /b 1 )
"%GIT%" merge --ff-only origin/main
if errorlevel 1 ( echo merge failed & pause & exit /b 1 )

where pm2 >nul 2>&1
if %errorlevel%==0 (
  pm2 restart hypex-node --update-env
  if errorlevel 1 pm2 restart all
)

findstr /C:"oracle_receivables" "hypex-node\src\accounting\catalog.js" >nul && echo OK catalog || echo WARN catalog missing
echo Done.
pause
