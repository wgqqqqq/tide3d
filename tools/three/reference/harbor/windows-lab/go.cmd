@echo off
setlocal
pushd "%~dp0" || exit /b 1
powershell.exe -NoProfile -NonInteractive -File ".\run.ps1" %*
set "result=%errorlevel%"
popd
exit /b %result%
