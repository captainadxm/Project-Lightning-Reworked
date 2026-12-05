@echo off
chcp 65001 >nul
title Project Lightning - installation des modifications
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
echo.
pause
