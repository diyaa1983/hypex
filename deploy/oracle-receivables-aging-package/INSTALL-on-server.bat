@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "HYPEX_ROOT=C:\xampp\htdocs\Hypex"
xcopy /E /Y /I "includes" "%HYPEX_ROOT%\includes\" >nul
xcopy /E /Y /I "modules" "%HYPEX_ROOT%\modules\" >nul
xcopy /E /Y /I "database" "%HYPEX_ROOT%\database\" >nul
xcopy /E /Y /I "config" "%HYPEX_ROOT%\config\" >nul
xcopy /E /Y /I "assets" "%HYPEX_ROOT%\assets\" >nul
xcopy /E /Y /I "hypex-node" "%HYPEX_ROOT%\hypex-node\" >nul
xcopy /E /Y /I "deploy" "%HYPEX_ROOT%\deploy\" >nul
if exist "index.php" copy /Y "index.php" "%HYPEX_ROOT%\index.php" >nul
if exist "C:\xampp\php\php.exe" if exist "%HYPEX_ROOT%\deploy\_register_oracle_aging.php" C:\xampp\php\php.exe "%HYPEX_ROOT%\deploy\_register_oracle_aging.php"
where pm2 >nul 2>&1 && pm2 restart hypex-node
echo Done.
pause
