@echo off
title STARQ - Push to GitHub
cd /d "%~dp0"
set MSG=%~1
if "%MSG%"=="" set /p MSG=Describe what you changed (then Enter): 
if "%MSG%"=="" set MSG=Update STARQ app
call :main > "%~dp0push_log.txt" 2>&1
type "%~dp0push_log.txt"
pause
exit /b

:main
where git
if errorlevel 1 (
  echo GIT_NOT_INSTALLED
  exit /b
)
if not exist ".git" git init
git branch -M main
git config user.name "Shaikh Ayaz Hood"
git config user.email "shaikhhood18@gmail.com"
git remote remove origin 2>nul
git remote add origin https://github.com/Tabish210206/starq-app.git
git rm --cached -q --ignore-unmatch push_log.txt
git add -A
git diff --cached --name-only | findstr /I /E ".env .env.neon"
if not errorlevel 1 (
  echo SECRET_FILE_STAGED_ABORT
  exit /b
)
git commit -m "%MSG%"
git push -u origin main
echo PUSH_EXIT=%errorlevel%
exit /b
