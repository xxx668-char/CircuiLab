@echo off
setlocal
cd /d "%~dp0"
if not exist dist\active.txt goto source
set /p active=<dist\active.txt
if not exist "dist\%active%\CircuiLab.exe" goto source
start "" "dist\%active%\CircuiLab.exe"
exit /b
:source
set "TEMP=%CD%\tmp"
set "TMP=%TEMP%"
set "npm_config_cache=%TEMP%\npm"
call npm.cmd run desktop:start
