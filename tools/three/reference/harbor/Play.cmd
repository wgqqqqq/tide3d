@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "TIDE_SAVE_DIR=%LOCALAPPDATA%\Tide3D\Harbor\saves"
"%~dp0tide-view.exe" ".\game.js"
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
