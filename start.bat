@echo off
chcp 65001 > nul
cd /d "%~dp0"
echo 🀄 雀理（JANRI）麻雀トレーニングを起動しています...
start "" "http://127.0.0.1:3000"
node server.js
pause
