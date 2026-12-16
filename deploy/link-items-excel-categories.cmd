@echo off
cd /d "%~dp0\.."
echo Linking inv_item.category_id from Excel map (data only, no report changes)...
php deploy\link-items-excel-categories.php
echo.
pause
