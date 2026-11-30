@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist logs mkdir logs
set "ACC="
if exist "data\current-account.txt" set /p ACC=<"data\current-account.txt"
if defined ACC (set "AARG=--account %ACC%") else (set "AARG=")
echo. >> logs\run.log
echo ===== %date% %time% 开机补跑启动 账号:%ACC% ===== >> logs\run.log
node scripts\upload.js %AARG% %* >> logs\run.log 2>&1
echo ===== %date% %time% 补跑结束 code=%errorlevel% ===== >> logs\run.log
