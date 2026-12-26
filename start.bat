@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
title AplicaEmpleo AUTOMATICO - Consola de Arranque
color 0b

echo =======================================================
echo   APLICAEMPLEO AUTOMATICO - SISTEMA AUTONOMO 24/7
echo   Cierre limpio: al cerrar, NO quedan procesos activos
echo =======================================================
echo.

:: ---------------------------------------------------------------
:: 1. Detectar Node.js AUNQUE no este en el PATH del sistema.
::    Se busca en PATH y en las rutas de instalacion habituales.
:: ---------------------------------------------------------------
set "NODE_EXE="
where node >nul 2>nul
if %errorlevel%==0 (
    for /f "delims=" %%i in ('where node') do if not defined NODE_EXE set "NODE_EXE=%%i"
)
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"

if not defined NODE_EXE (
    color 0c
    echo [ERROR] No se encontro Node.js en este equipo.
    echo.
    echo Descarga la version LTS desde https://nodejs.org, instalala
    echo y vuelve a hacer doble clic en este archivo.
    echo.
    pause
    exit /b 1
)

:: Poner la carpeta de Node (node.exe + npm.cmd) en el PATH de ESTA sesion.
:: Todos los procesos hijo (PowerShell, run.js, npm, vite) la heredan.
for %%D in ("%NODE_EXE%") do set "NODE_DIR=%%~dpD"
echo ;%PATH%; | find /i /c ";%NODE_DIR%;" >nul 2>nul || set "PATH=%NODE_DIR%;%PATH%"

echo [OK] Node.js detectado: %NODE_EXE%
echo [OK] PATH de sesion preparado. Arrancando lanzador seguro (Job Object)...
echo.

:: 2. Lanzar mediante PowerShell con Job Object (asegura cierre total de procesos)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1"
set "LAUNCH_CODE=%errorlevel%"

if not "%LAUNCH_CODE%"=="0" (
    color 0e
    echo.
    echo [AVISO] El lanzador termino con codigo %LAUNCH_CODE%.
    echo Copia el mensaje de error de arriba si necesitas ayuda.
)

echo.
echo [INFO] Todos los procesos del sistema se han cerrado. Hasta pronto.
echo.
pause
