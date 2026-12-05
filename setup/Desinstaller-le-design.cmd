@echo off
chcp 65001 >nul
title Project Lightning - retour a l'application d'origine
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" -Restore %*
echo.
pause
