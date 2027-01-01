@echo off
cd /d "%~dp0"
if exist "dist\IdeaFactory Mixing Studio-win32-x64\IdeaFactory Mixing Studio.exe" (
  start "" "dist\IdeaFactory Mixing Studio-win32-x64\IdeaFactory Mixing Studio.exe"
) else (
  start "" npx.cmd electron .
)
