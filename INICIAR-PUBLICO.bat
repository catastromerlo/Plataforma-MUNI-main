@echo off
REM ============================================================================
REM  GIS PUBLICO - VILLA DE MERLO
REM  El mapa para los vecinos. Muestra solo datos publicos.
REM
REM  Los datos los actualiza el visor de la Muni, que tiene que estar corriendo
REM  en esta misma computadora. Si esta instalado como servicio, solo abre el
REM  navegador. Si no, esta ventana tiene que quedar abierta.
REM  Mas informacion: docs\gis-publico.md
REM ============================================================================
title GIS Publico - Villa de Merlo
cd /d "%~dp0"

sc query "GisPublicoMerlo" 2>nul | findstr /i "RUNNING" >nul 2>nul
if not errorlevel 1 (
    echo  El GIS publico corre como servicio de Windows. Abriendo el navegador...
    start "" http://localhost:8010
    exit /b 0
)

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
if not exist "web-publica\datos\parcelas.json" (
    echo  Todavia no hay datos publicos. Abri el visor de la Muni con INICIAR.bat,
    echo  espera un minuto y volve a probar.
    pause
    exit /b 1
)

start "" http://localhost:8010
cd servidor
node publico.js
pause
