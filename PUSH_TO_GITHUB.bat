@echo off
title STARQ - Push to GitHub
cd /d "%~dp0"
echo Pushing to https://github.com/Tabish210206/starq-app.git
call :main > "%~dp0push_log.txt" 2>&1
type "%~dp0push_log.txt"
echo.
echo ---- If a browser asked you to log in, finish it, then run this file again if needed ----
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
git add -A
echo ---- staged secret check ----
git diff --cached --name-only | findstr /I /E ".env .env.neon"
if not errorlevel 1 (
  echo SECRET_FILE_STAGED_ABORT
  exit /b
)
git commit -m "STARQ update: OTP login, partner app, admin dashboard, help & support, Razorpay live, live GPS tracking"
git push -u origin main
echo PUSH_EXIT=%errorlevel%
exit /b
