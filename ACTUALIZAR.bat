@echo off
REM ============================================================================
REM  VISOR CATASTRAL - VILLA DE MERLO
REM  Actualizar a la ultima version.
REM
REM  Reemplaza los archivos del programa por los de un ZIP descargado de GitHub
REM  (Code, Download ZIP, con una cuenta que tenga acceso al repositorio). NO
REM  toca la configuracion de la base, los usuarios ni los componentes.
REM
REM  Doble clic: pide elegir el ZIP. Tambien se puede arrastrar el ZIP encima.
REM  Antes de cambiar nada guarda la version actual en la carpeta "respaldos":
REM  para volver atras, abrir este mismo archivo y elegir ese ZIP.
REM ============================================================================

title Actualizar el Visor Catastral - Villa de Merlo
cd /d "%~dp0"

powershell -NoProfile -ExecutionPolicy Bypass -File "herramientas\actualizar.ps1" -Zip "%~1"

echo.
pause
