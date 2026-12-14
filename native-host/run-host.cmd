@echo off
cd /d "%~dp0"
if not exist "%~dp0..\config.json" exit /b 2
for /f "usebackq delims=" %%N in (`powershell -NoProfile -Command "(Get-Content -Raw '%~dp0..\config.json' | ConvertFrom-Json).nodePath"`) do set NODE_EXE=%%N
if not defined NODE_EXE set NODE_EXE=node.exe
"%NODE_EXE%" "%~dp0host.js"
