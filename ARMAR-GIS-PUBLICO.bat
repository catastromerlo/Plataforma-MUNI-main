@echo off
REM ============================================================================
REM  ARMA EL GIS PUBLICO PARA SUBIRLO A LA WEB
REM  Lee la base una vez, saca solo los datos publicos y deja en la carpeta
REM  "entrega" la pagina lista, y un zip para mandar.
REM  Mas informacion: docs\gis-publico.md
REM ============================================================================
title Armar el GIS publico
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo  ERROR: Node.js no esta instalado. Ejecuta primero INSTALAR.bat
    pause
    exit /b 1
)
if not exist "servidor\node_modules" (
    echo  Falta instalar el visor. Ejecuta primero INSTALAR.bat
    pause
    exit /b 1
)

chcp 65001 >nul
if exist "entrega\gis-publico.zip" del "entrega\gis-publico.zip"
node servidor\publico\empaquetar.js %*
if errorlevel 1 (
    pause
    exit /b 1
)
powershell -NoProfile -Command "Compress-Archive -Path 'entrega\gis-publico','entrega\LEEME.txt' -DestinationPath 'entrega\gis-publico.zip' -Force"
if errorlevel 1 (
    echo  No se pudo hacer el zip. La carpeta entrega\gis-publico esta lista igual.
    pause
    exit /b 1
)
start "" entrega
pause
