@echo off
setlocal
cd /d "%~dp0"
if not exist tmp mkdir tmp
set "TMP=%CD%\tmp"
set "TEMP=%TMP%"
set "PORT=4317"
node server\index.js
if errorlevel 1 pause
