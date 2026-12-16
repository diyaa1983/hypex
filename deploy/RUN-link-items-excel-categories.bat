@echo off
chcp 65001 >nul
cd /d C:\xampp\htdocs\Hypex
echo ========================================
echo  Link items to Excel categories
echo ========================================
echo.

if not exist "C:\xampp\php\php.exe" (
  echo ERROR: C:\xampp\php\php.exe not found
  echo Searching...
  dir /s /b C:\xampp\php.exe 2>nul
  where php 2>nul
  echo.
  pause
  exit /b 1
)

if not exist "deploy\link-items-excel-categories.php" (
  echo ERROR: deploy\link-items-excel-categories.php not found
  pause
  exit /b 1
)

echo PHP: C:\xampp\php\php.exe
echo Script: deploy\link-items-excel-categories.php
echo.
echo ----- OUTPUT START -----
C:\xampp\php\php.exe -d display_errors=1 -d error_reporting=E_ALL deploy\link-items-excel-categories.php
set ERR=%ERRORLEVEL%
echo ----- OUTPUT END -----
echo.
echo Exit code: %ERR%
echo.
if %ERR% NEQ 0 echo There was an error. Copy ALL text above and send it.
pause