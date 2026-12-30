<#
============================================================================
 VISOR CATASTRAL - VILLA DE MERLO
 Instala el visor como Servicio de Windows (via NSSM), para que arranque
 solo al prender la computadora, sin depender de dejar una ventana abierta.

 Que hace:
   1. Busca NSSM en herramientas\nssm\. Si no esta, lo descarga (una sola
      vez; necesita internet solo esa primera vez, igual que INSTALAR.bat
      con npm install).
   2. Crea (o actualiza, si ya existe) el servicio "VisorCatastralMerlo".
   3. Lo deja escuchando SIEMPRE en el puerto indicado (8002 por defecto),
      sin importar lo que diga servidor\.env. El .env sigue usandose para
      todo lo demas (conexion a la base, limites, etc.).
   4. Lo configura para reiniciarse solo si Node se cae, y para arrancar
      con la computadora (inicio automatico retrasado, asi le da tiempo a
      la red antes de intentar conectarse a la base).
   5. Guarda los logs del servicio en servidor\logs\.

 Se puede volver a ejecutar cuando haga falta: si el servicio ya existe,
 lo reconfigura en vez de duplicarlo.

 Con -Publico hace lo mismo con el GIS publico: servicio "GisPublicoMerlo",
 puerto 8010. Es otro programa: no lee servidor\.env ni usa la base.

 Requiere permisos de administrador.
============================================================================
#>

param(
    [int]$Puerto = 8002,
    [string]$NombreServicio = "VisorCatastralMerlo",
    [switch]$Publico
)

$programa    = "server.js"
$nombreLog   = "servicio"
$titulo      = "Visor Catastral - Villa de Merlo"
$descripcion = "Sirve el Visor Catastral (mapa + fichas de parcelas)"
$variable    = "PORT"
if ($Publico) {
    if (-not $PSBoundParameters.ContainsKey("Puerto"))         { $Puerto = 8010 }
    if (-not $PSBoundParameters.ContainsKey("NombreServicio")) { $NombreServicio = "GisPublicoMerlo" }
    $programa    = "publico.js"
    $nombreLog   = "publico"
    $titulo      = "GIS Publico - Villa de Merlo"
    $descripcion = "Sirve el GIS publico (solo datos publicos, sin base)"
    $variable    = "PUERTO_PUBLICO"
}

# No se usa $ErrorActionPreference = "Stop": con eso, cualquier texto que un
# programa nativo (como nssm.exe) escriba en su salida de error se convierte
# en una excepcion que corta el script. "nssm status" devuelve un codigo de
# salida distinto de cero, y a veces tambien un mensaje por stderr ("Can't
# open service!"), cuando el servicio TODAVIA no existe: es el resultado
# normal la primera vez que se instala, no una falla real. El script decide
# que hacer mirando $LASTEXITCODE a mano (mas abajo), no dejando que
# PowerShell lo convierta en excepcion.
$ErrorActionPreference = "Continue"
$PSNativeCommandUseErrorActionPreference = $false

$raiz        = Split-Path -Parent $PSScriptRoot
$dirServidor = Join-Path $raiz "servidor"
$dirNssm     = Join-Path $PSScriptRoot "nssm"
$dirLogs     = Join-Path $dirServidor "logs"

function Salir-Error($mensaje) {
    Write-Host ""
    Write-Host "ERROR: $mensaje" -ForegroundColor Red
    Write-Host ""
    exit 1
}

# --- Permisos de administrador ----------------------------------------------
$esAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $esAdmin) {
    Salir-Error "Este paso necesita permisos de administrador. Cerrar esta ventana, click derecho sobre INSTALAR.bat y elegir 'Ejecutar como administrador'."
}

# --- Verificaciones previas: que INSTALAR.bat ya se haya corrido -----------
if (-not (Test-Path (Join-Path $dirServidor $programa))) {
    Salir-Error "No se encuentra servidor\$programa. Ejecutar este script desde la carpeta del programa."
}
if (-not (Test-Path (Join-Path $dirServidor "node_modules"))) {
    Salir-Error "Faltan los componentes del servidor. Ejecutar primero INSTALAR.bat."
}
if (-not $Publico -and -not (Test-Path (Join-Path $dirServidor ".env"))) {
    Salir-Error "Falta la configuracion de la base de datos. Ejecutar primero INSTALAR.bat o CONFIGURAR.bat."
}

$nodePath = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $nodePath) {
    Salir-Error "No se encuentra Node.js. Ejecutar primero INSTALAR.bat."
}

# --- Paso 1: conseguir NSSM -------------------------------------------------
$arq     = if ([Environment]::Is64BitOperatingSystem) { "win64" } else { "win32" }
$nssmExe = Join-Path $dirNssm "$arq\nssm.exe"

if (-not (Test-Path $nssmExe)) {
    Write-Host "  Descargando NSSM (una sola vez)..."
    New-Item -ItemType Directory -Force -Path $dirNssm | Out-Null
    $zip = Join-Path $env:TEMP "nssm.zip"
    try {
        Invoke-WebRequest -Uri "https://nssm.cc/release/nssm-2.24.zip" -OutFile $zip -UseBasicParsing -ErrorAction Stop
        Expand-Archive -Path $zip -DestinationPath $dirNssm -Force -ErrorAction Stop
        New-Item -ItemType Directory -Force -Path (Join-Path $dirNssm "win64") -ErrorAction Stop | Out-Null
        New-Item -ItemType Directory -Force -Path (Join-Path $dirNssm "win32") -ErrorAction Stop | Out-Null
        Copy-Item (Join-Path $dirNssm "nssm-2.24\win64\nssm.exe") (Join-Path $dirNssm "win64\nssm.exe") -Force -ErrorAction Stop
        Copy-Item (Join-Path $dirNssm "nssm-2.24\win32\nssm.exe") (Join-Path $dirNssm "win32\nssm.exe") -Force -ErrorAction Stop
        Remove-Item (Join-Path $dirNssm "nssm-2.24") -Recurse -Force -ErrorAction Stop
        Remove-Item $zip -Force -ErrorAction Stop
    } catch {
        Salir-Error "No se pudo descargar NSSM. Verificar la conexion a internet, o copiar nssm.exe a mano en herramientas\nssm\$arq\nssm.exe (se consigue en nssm.cc)."
    }
}

if (-not (Test-Path $nssmExe)) {
    Salir-Error "NSSM no quedo disponible en $nssmExe"
}

New-Item -ItemType Directory -Force -Path $dirLogs | Out-Null

# --- Paso 2: crear o actualizar el servicio ---------------------------------
& $nssmExe status $NombreServicio *> $null
$yaExiste = ($LASTEXITCODE -eq 0)

if ($yaExiste) {
    Write-Host "  El servicio ya existe. Actualizando configuracion..."
    & $nssmExe stop $NombreServicio | Out-Null
} else {
    Write-Host "  Creando el servicio..."
    & $nssmExe install $NombreServicio $nodePath $programa
}

& $nssmExe set $NombreServicio AppDirectory $dirServidor
& $nssmExe set $NombreServicio AppParameters $programa
& $nssmExe set $NombreServicio DisplayName $titulo
& $nssmExe set $NombreServicio Description "$descripcion en http://localhost:$Puerto/. Instalado con NSSM."
& $nssmExe set $NombreServicio Start SERVICE_DELAYED_AUTO_START
& $nssmExe set $NombreServicio AppEnvironmentExtra "$variable=$Puerto"
& $nssmExe set $NombreServicio AppStdout (Join-Path $dirLogs "$nombreLog.log")
& $nssmExe set $NombreServicio AppStderr (Join-Path $dirLogs "$nombreLog-error.log")
& $nssmExe set $NombreServicio AppRotateFiles 1
& $nssmExe set $NombreServicio AppRotateOnline 1
& $nssmExe set $NombreServicio AppRotateBytes 10485760
& $nssmExe set $NombreServicio AppExit Default Restart
& $nssmExe set $NombreServicio AppRestartDelay 5000

& $nssmExe start $NombreServicio | Out-Null
Start-Sleep -Seconds 2
# NSSM responde en UTF-16: sin sacar los nulos, Windows PowerShell no reconoce el estado.
$estado = "$(& $nssmExe status $NombreServicio)" -replace "`0", ""

Write-Host ""
if ($estado -match "SERVICE_RUNNING") {
    Write-Host "  Listo. El servicio quedo instalado y esta corriendo." -ForegroundColor Green
    Write-Host "  A partir de ahora arranca solo, con la computadora, en:"
    Write-Host "      http://localhost:$Puerto/"
    Write-Host ""
    Write-Host "  Ya no hace falta dejar ninguna ventana abierta."
    Write-Host ""
    exit 0
} else {
    Write-Host "  El servicio quedo instalado pero no arranco. Estado: $estado" -ForegroundColor Yellow
    Write-Host "  Revisar servidor\logs\$nombreLog-error.log para el detalle."
    Write-Host ""
    exit 1
}
