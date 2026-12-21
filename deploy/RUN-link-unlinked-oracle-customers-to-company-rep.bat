@echo off
chcp 65001 >nul
cd /d C:\xampp\htdocs\Hypex
echo ========================================
echo  Link unlinked Oracle customers to company rep (code 1)
echo ========================================
echo.

if not exist "C:\xampp\php\php.exe" (
  echo ERROR: C:\xampp\php\php.exe not found
  pause
  exit /b 1
)

if not exist "deploy\link-unlinked-oracle-customers-to-company-rep.php" (
  echo ERROR: deploy\link-unlinked-oracle-customers-to-company-rep.php not found
  pause
  exit /b 1
)

echo PHP: C:\xampp\php\php.exe
echo Script: deploy\link-unlinked-oracle-customers-to-company-rep.php
echo.
echo Default = dry-run (preview only).
echo To apply on server: add --apply
echo.
echo ----- OUTPUT START -----
C:\xampp\php\php.exe -d display_errors=1 -d error_reporting=E_ALL deploy\link-unlinked-oracle-customers-to-company-rep.php %*
set ERR=%ERRORLEVEL%
echo ----- OUTPUT END -----
echo.
echo Exit code: %ERR%
echo.
if %ERR% NEQ 0 echo There was an error. Copy ALL text above and send it.
pause
