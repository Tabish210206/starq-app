@echo off
cd /d "%~dp0"
start "STARQ Backend" cmd /k "%~dp0start_backend.bat"
start "STARQ App" cmd /k "%~dp0start_app.bat"
