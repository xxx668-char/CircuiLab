@echo off
setlocal
cd /d "%~dp0"
if not exist dist\active.txt goto missing
set /p "BUILD=" < dist\active.txt
if not exist "dist\%BUILD%\CircuiLab.exe" goto missing
set "XG_FW_ROOT=%CD%\engines\xunguang\.local\fw"
if exist "engines\xunguang\.local\cad\venv\Scripts\python.exe" set "XG_CAD_PYTHON=%CD%\engines\xunguang\.local\cad\venv\Scripts\python.exe"
set "OMP_NUM_THREADS=1"
set "OPENBLAS_NUM_THREADS=1"
set "PYTHONDONTWRITEBYTECODE=1"
if not exist tmp mkdir tmp
set "TMP=%CD%\tmp"
set "TEMP=%CD%\tmp"
start "" "%CD%\dist\%BUILD%\CircuiLab.exe" --vehicle
exit /b 0
:missing
echo Please run npm run desktop:pack first.
exit /b 1
