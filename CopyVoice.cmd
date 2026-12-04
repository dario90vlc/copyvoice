@echo off
cd /d "%~dp0"
title COPYVOICE

rem Si el estudio ya esta encendido, solo abrimos la ventana.
curl -s -m 2 -o NUL http://127.0.0.1:8000/estado
if not errorlevel 1 goto abrir

if not exist "qwen\.venv\Scripts\python.exe" (
  echo Falta el entorno de Python en qwen\.venv
  pause
  exit /b 1
)

start "" /min "qwen\.venv\Scripts\python.exe" server.py

rem Esperamos a que el servidor conteste (hasta 60 s).
set /a intentos=0
:esperar
timeout /t 1 /nobreak >nul
curl -s -m 1 -o NUL http://127.0.0.1:8000/estado
if not errorlevel 1 goto abrir
set /a intentos+=1
if %intentos% lss 60 goto esperar

echo El estudio no respondio. Revisa que Python y el modelo esten instalados.
pause
exit /b 1

:abrir
set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if exist "%CHROME%" (
  start "" "%CHROME%" --app=http://127.0.0.1:8000 --window-size=1280,920
) else (
  start "" http://127.0.0.1:8000
)
exit /b 0
