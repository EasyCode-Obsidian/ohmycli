@echo off
setlocal
if not "%~1"=="" if exist "%~1\" goto folder
"%~dp0runtime\node.exe" "%~dp0package\dist\cli.js" %*
exit /b %errorlevel%

:folder
"%~dp0runtime\node.exe" "%~dp0package\dist\cli.js" -C "%~f1"
