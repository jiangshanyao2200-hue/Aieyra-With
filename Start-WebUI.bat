@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
if exist "resources\app.asar" goto installed
if not exist "tools\start.cjs" goto failed
where node.exe >nul 2>nul || goto failed
if exist "node_modules\electron\package.json" goto prepare
where npm.cmd >nul 2>nul || goto failed
echo [Aieyra With] 首次启动，正在安装锁定的依赖...
call npm.cmd ci --include=dev --no-fund --no-audit
if errorlevel 1 goto failed
:prepare
node.exe "tools\start.cjs" web
if errorlevel 1 goto failed
set "PROGRAM=%~dp0build\win32-x64\with-host.exe"
goto run
:installed
set "PROGRAM=%~dp0resources\with-host.exe"
:run
if not exist "%PROGRAM%" goto failed
if /i "%~1"=="--check" exit /b 0
if /i "%~1"=="--no-open" goto headless
start "Aieyra With WebUI" "%PROGRAM%" --web
exit /b %errorlevel%
:headless
"%PROGRAM%" --no-open
exit /b %errorlevel%
:failed
echo [Aieyra With] 启动失败。请检查安装目录。源码启动需要 Node.js 24、npm 和 Go 1.26.12。
if "%~1"=="" pause
exit /b 1
