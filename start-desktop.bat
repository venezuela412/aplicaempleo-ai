@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
title AplicaEmpleo AUTOMATICO - App de Escritorio
color 0b

echo =======================================================
echo   APLICAEMPLEO AUTOMATICO - APP DE ESCRITORIO
echo   Ventana nativa + backend local + agente de navegador
echo =======================================================
echo.

:: ---------------------------------------------------------------
:: 1. Detectar Node.js AUNQUE no este en el PATH del sistema.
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

:: PATH de ESTA sesion: lo heredan npm, Electron y el backend.
for %%D in ("%NODE_EXE%") do set "NODE_DIR=%%~dpD"
echo ;%PATH%; | find /i /c ";%NODE_DIR%;" >nul 2>nul || set "PATH=%NODE_DIR%;%PATH%"

echo [OK] Node.js detectado: %NODE_EXE%
echo.

:: 2. Instalar dependencias de la app de escritorio (solo la primera vez)
if not exist "%~dp0desktop\node_modules" (
    echo [INFO] Instalando Electron (solo la primera vez, puede tardar unos minutos)...
    pushd "%~dp0desktop"
    call npm install
    if !errorlevel! neq 0 (
        color 0c
        echo [ERROR] No se pudo instalar Electron. Revisa tu conexion a internet.
        popd
        echo.
        pause
        exit /b 1
    )
    popd
)

:: 3. Instalar dependencias del backend + navegador Chromium (solo la primera vez)
if not exist "%~dp0server\node_modules" (
    echo [INFO] Instalando dependencias del servidor (solo la primera vez, puede tardar unos minutos)...
    pushd "%~dp0server"
    call npm install
    if !errorlevel! neq 0 (
        color 0c
        echo [ERROR] No se pudieron instalar las dependencias del servidor.
        echo Revisa tu conexion a internet y vuelve a intentarlo.
        popd
        echo.
        pause
        exit /b 1
    )
    echo [INFO] Descargando el navegador Chromium del agente (puede tardar)...
    call npx playwright install chromium
    if !errorlevel! neq 0 (
        echo [AVISO] No se pudo descargar Chromium automaticamente.
        echo El agente de navegador lo necesitara; se reintentara mas adelante.
    )
    popd
)

:: 4. Compilar el frontend si no existe build
if not exist "%~dp0client\dist\index.html" (
    echo [INFO] Compilando el frontend (solo la primera vez)...
    pushd "%~dp0client"
    if not exist node_modules call npm install
    call npm run build
    if !errorlevel! neq 0 (
        color 0c
        echo [ERROR] No se pudo compilar el frontend.
        popd
        echo.
        pause
        exit /b 1
    )
    popd
)

echo [INFO] Lanzando la app de escritorio...
echo     [IMPORTANTE] NO cierres esta ventana negra mientras uses la app:
echo     cerrarla detiene la app y el backend. Puedes minimizarla sin problema.
echo.
pushd "%~dp0desktop"
call npm start
set "APP_CODE=!errorlevel!"
popd

if not "!APP_CODE!"=="0" (
    color 0e
    echo.
    echo [AVISO] La app termino con codigo !APP_CODE!.
    echo Copia el mensaje de error de arriba si necesitas ayuda.
)

echo.
echo [INFO] App cerrada. Hasta pronto.
echo.
pause
