# =============================================================================
#  VISOR CATASTRAL - VILLA DE MERLO
#  Actualizador: aplica el ZIP de una version sobre esta instalacion
# -----------------------------------------------------------------------------
#  POR QUE EXISTE
#    Actualizar bajando el ZIP y descomprimiendo a mano falla de maneras que no
#    se notan: se descomprime en otra carpeta y se sigue ejecutando la vieja, o
#    Windows pregunta si reemplazar y alguien elige omitir, o quedan mezclados
#    archivos de dos versiones. El visor abre igual y parece actualizado, pero
#    se comporta como antes.
#
#    Este script toma el ZIP descargado de GitHub, reemplaza los archivos del
#    programa y CONSERVA lo que es de esta computadora: la configuracion de la
#    base (.env), los usuarios y los componentes instalados (node_modules).
#
#    El repositorio es privado: el ZIP lo descarga una persona con acceso. Asi
#    no queda ninguna clave de GitHub guardada en esta computadora.
#
#    Antes de tocar nada guarda la version actual en "respaldos", con el mismo
#    formato. Volver atras es aplicar ese ZIP.
#
#  CODIGOS DE SALIDA
#    0 = actualizado
#    1 = fallo (el motivo queda escrito en pantalla)
# =============================================================================

param([string]$Zip = "")

$ErrorActionPreference = "Stop"

$carpeta = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$raiz    = Split-Path -Parent $carpeta

# -----------------------------------------------------------------------------
# SERVICIOS DE WINDOWS (si estan instalados con INSTALAR.bat)
# -----------------------------------------------------------------------------
#   Se detecta aca, antes de tocar nada, para saber si mas abajo hay que
#   pararlo antes de tocar archivos y volver a levantarlo despues.
#
#   Sin esto, la actualizacion reemplaza server.js en disco pero el proceso
#   que ya esta corriendo se queda con el codigo viejo en memoria hasta que
#   alguien reinicie el servicio a mano: el deploy "termina bien" pero el
#   cambio real nunca se aplica, y nadie lo nota a simple vista.
#
#   Si esta computadora sigue con INICIAR.bat (sin servicio), la lista queda
#   vacia y todo lo demas se salta solo, sin tocar nada.
# -----------------------------------------------------------------------------
$arqVisor     = if ([Environment]::Is64BitOperatingSystem) { "win64" } else { "win32" }
$nssmExeVisor = Join-Path $carpeta "nssm\$arqVisor\nssm.exe"
$servicios          = @()
$serviciosDetenidos = @()

# nssm.exe devuelve un codigo distinto de cero, y a veces texto por su salida de
# error, cuando el servicio no existe. Con "Stop" eso cortaria el script, asi que
# la preferencia se acota a estas llamadas.
function Usar-Nssm([string]$accion, [string]$servicio) {
    $ErrorActionPreference = "Continue"
    $PSNativeCommandUseErrorActionPreference = $false
    & $nssmExeVisor $accion $servicio *> $null
    return ($LASTEXITCODE -eq 0)
}

if (Test-Path $nssmExeVisor) {
    $servicios = @(@("VisorCatastralMerlo", "GisPublicoMerlo") | Where-Object { Usar-Nssm "status" $_ })
}

Write-Host ""
Write-Host "  ============================================================"
Write-Host "   ACTUALIZAR EL VISOR CATASTRAL"
Write-Host "  ============================================================"
Write-Host ""

# Version actual, para poder comparar al terminar
$rutaVersion = Join-Path $raiz "VERSION.txt"
$versionAntes = if (Test-Path $rutaVersion) { (Get-Content $rutaVersion -Raw).Trim() } else { "desconocida" }
Write-Host "  Version instalada: $versionAntes"
Write-Host ""

$temporal = Join-Path $env:TEMP ("visor-actualizacion-" + [Guid]::NewGuid().ToString("N").Substring(0,8))

# Donde empieza el programa adentro de un ZIP: GitHub lo mete en una carpeta.
function Buscar-Programa([string]$donde) {
    foreach ($d in @($donde) + @(Get-ChildItem -Path $donde -Directory | ForEach-Object { $_.FullName })) {
        if ((Test-Path (Join-Path $d "servidor\server.js")) -and (Test-Path (Join-Path $d "VERSION.txt"))) { return $d }
    }
    return $null
}

# Los servicios solo se pueden parar y arrancar como administrador.
if ($servicios.Count -gt 0) {
    $yo = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    if (-not $yo.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Write-Host "  El visor corre como servicio de Windows." -ForegroundColor Yellow
        Write-Host "  Cerrar esta ventana y abrir ACTUALIZAR.bat con clic derecho,"
        Write-Host "  Ejecutar como administrador. No se cambio nada."
        exit 1
    }
}

if (-not $Zip) {
    Write-Host "  Elegir el ZIP descargado de GitHub..."
    Add-Type -AssemblyName System.Windows.Forms
    $dialogo = New-Object System.Windows.Forms.OpenFileDialog
    $dialogo.Title  = "Elegir el ZIP de la version nueva"
    $dialogo.Filter = "Archivo ZIP|*.zip"
    $descargas = Join-Path $env:USERPROFILE "Downloads"
    if (Test-Path $descargas) { $dialogo.InitialDirectory = $descargas }
    if ($dialogo.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) {
        Write-Host "  No se eligio ningun archivo. No se cambio nada."
        exit 1
    }
    $Zip = $dialogo.FileName
}
$tocado = $false

try {
    New-Item -ItemType Directory -Path $temporal -Force | Out-Null

    Write-Host "  [1/4] Abriendo $(Split-Path -Leaf $Zip)..."
    if (-not (Test-Path -LiteralPath $Zip)) { throw "No se encuentra el archivo: $Zip" }
    Expand-Archive -LiteralPath $Zip -DestinationPath $temporal -Force
    $origen = Buscar-Programa $temporal
    if (-not $origen) { throw "Ese ZIP no es del visor: no tiene servidor\server.js y VERSION.txt." }
    if (-not (Test-Path (Join-Path $origen "servidor\auth.js"))) {
        Write-Host "        AVISO: esta version es anterior al login. Cualquiera que" -ForegroundColor Yellow
        Write-Host "        abra el visor en la red va a entrar sin usuario." -ForegroundColor Yellow
    }
    Write-Host "        Version $((Get-Content (Join-Path $origen 'VERSION.txt') -Raw).Trim())."

    # Se reemplaza SOLO lo que es el programa. Todo lo que pertenece a esta
    # computadora se deja como esta:
    #   servidor\.env           configuracion de la base
    #   servidor\usuarios.json  quienes pueden entrar
    #   servidor\node_modules   componentes instalados
    #   web\datos               los GeoJSON, si fueran distintos a los publicados
    $aReemplazar = @(
        "web\index.html",
        "web\certificado-aprobacion.html",
        "web\plantillas",
        "web\login.html",
        "web\cambiar-clave.html",
        "web\admin.html",
        "web\css",
        "web\js",
        "web\img",
        "web\vendor",
        "servidor\server.js",
        "servidor\auth.js",
        "servidor\plano",
        "servidor\publico.js",
        "servidor\publico",
        "web-publica",
        "servidor\package.json",
        "servidor\package-lock.json",
        "servidor\.env.example",
        "herramientas",
        "docs",
        "INICIAR.bat",
        "INICIAR-PUBLICO.bat",
        "ARMAR-GIS-PUBLICO.bat",
        "INSTALAR.bat",
        "CONFIGURAR.bat",
        "ACTUALIZAR.bat",
        "SERVICIO-DETENER.bat",
        "SERVICIO-REINICIAR.bat",
        "SERVICIO-DESINSTALAR.bat",
        "VERSION.txt",
        "README.md"
    )

    Write-Host "  [2/4] Guardando la version actual..."
    $copia = Join-Path $temporal "copia"
    foreach ($item in $aReemplazar) {
        $desde = Join-Path $raiz $item
        if (-not (Test-Path $desde)) { continue }
        $hasta = Join-Path $copia $item
        New-Item -ItemType Directory -Path (Split-Path -Parent $hasta) -Force | Out-Null
        Copy-Item -Path $desde -Destination $hasta -Recurse -Force
    }
    $respaldos = Join-Path $raiz "respaldos"
    New-Item -ItemType Directory -Path $respaldos -Force | Out-Null
    $respaldo = Join-Path $respaldos ("visor-$versionAntes-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".zip")
    Compress-Archive -Path (Join-Path $copia "*") -DestinationPath $respaldo
    Write-Host "        $respaldo"

    Write-Host "  [3/4] Aplicando la actualizacion..."
    foreach ($nombre in $servicios) {
        Write-Host "        Deteniendo $nombre..."
        $serviciosDetenidos += $nombre
        Usar-Nssm "stop" $nombre | Out-Null
    }
    $tocado = $true

    # Huella de las dependencias antes de copiar: si la version nueva trae
    # otras, hay que instalarlas despues (ver mas abajo).
    $rutaLock = Join-Path $raiz "servidor\package-lock.json"
    $lockAntes = if (Test-Path $rutaLock) { (Get-FileHash $rutaLock).Hash } else { "" }

    foreach ($item in $aReemplazar) {
        $desde = Join-Path $origen $item
        $hasta = Join-Path $raiz $item
        if (-not (Test-Path $desde)) { continue }

        $padre = Split-Path -Parent $hasta
        if ($padre -and -not (Test-Path $padre)) {
            New-Item -ItemType Directory -Path $padre -Force | Out-Null
        }

        if (Test-Path $desde -PathType Container) {
            # Copia el contenido de la carpeta, sin borrar lo que no viene en
            # la actualizacion (por ejemplo, node_modules dentro de servidor).
            # La carpeta de destino tiene que existir: si no, Windows PowerShell
            # toma ese nombre como un archivo y se corta con la segunda copia.
            New-Item -ItemType Directory -Path $hasta -Force | Out-Null
            Copy-Item -Path (Join-Path $desde "*") -Destination $hasta -Recurse -Force
        } else {
            Copy-Item -Path $desde -Destination $hasta -Force
        }
    }

    # Los GeoJSON solo se copian si esta computadora no los tiene. Si ya estan,
    # se dejan: pueden ser una carga mas nueva que la publicada.
    $datosLocales = Join-Path $raiz "web\datos"
    $datosNuevos  = Join-Path $origen "web\datos"
    if ((Test-Path $datosNuevos) -and (-not (Test-Path $datosLocales) -or
        ((Get-ChildItem $datosLocales -Filter *.json -EA SilentlyContinue).Count -eq 0))) {
        New-Item -ItemType Directory -Path $datosLocales -Force | Out-Null
        Copy-Item -Path (Join-Path $datosNuevos "*") -Destination $datosLocales -Recurse -Force
        Write-Host "        Se copiaron tambien los archivos del mapa."
    }

    # Si cambiaron las dependencias (por ejemplo, una correccion de
    # seguridad), se instalan. npm install y no npm ci: si falla a mitad de
    # camino (sin internet), node_modules queda como estaba y el visor sigue
    # andando con las anteriores.
    $lockDespues = if (Test-Path $rutaLock) { (Get-FileHash $rutaLock).Hash } else { "" }
    if ($lockDespues -and $lockDespues -ne $lockAntes) {
        Write-Host "        Actualizando componentes (npm install)..."
        Push-Location (Join-Path $raiz "servidor")
        try {
            $prefAnterior = $ErrorActionPreference
            $ErrorActionPreference = "Continue"
            & npm install --omit=dev --no-audit --no-fund 2>&1 | Out-Null
            $codigoNpm = $LASTEXITCODE
            $ErrorActionPreference = $prefAnterior
            if ($codigoNpm -ne 0) {
                Write-Host "        AVISO: no se pudieron actualizar los componentes." -ForegroundColor Yellow
                Write-Host "        El visor sigue con los anteriores. Reintentar con ACTUALIZAR.bat." -ForegroundColor Yellow
            }
        } finally {
            Pop-Location
        }
    }

    Write-Host "        Aplicada."

    # Sin ningun usuario cargado no puede entrar nadie: se crea ahora, antes de
    # volver a arrancar. Una version anterior al login no trae esta herramienta.
    if (Test-Path (Join-Path $raiz "servidor\auth.js")) {
        $prefAnterior = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        & node (Join-Path $raiz "herramientas\usuarios.js") primero
        $ErrorActionPreference = $prefAnterior
    }

    Write-Host "  [4/4] Verificando..."
    $versionDespues = if (Test-Path $rutaVersion) { (Get-Content $rutaVersion -Raw).Trim() } else { "desconocida" }

    Write-Host ""
    Write-Host "  ============================================================"
    if ($versionDespues -ne $versionAntes) {
        Write-Host "   ACTUALIZADO"
        Write-Host ""
        Write-Host "   Antes:  $versionAntes"
        Write-Host "   Ahora:  $versionDespues"
    } else {
        Write-Host "   APLICADA. El numero de version es el mismo: $versionDespues"
    }
    Write-Host ""
    Write-Host "   La configuracion de la base y los usuarios NO se tocaron."
    Write-Host "   Para volver atras: abrir ACTUALIZAR.bat y elegir el archivo"
    Write-Host "   $respaldo"
    if ($servicios.Count -gt 0) {
        Write-Host "   El visor corre como servicio: se reinicia solo con la version nueva."
    } else {
        Write-Host "   Para usar el visor: doble clic en INICIAR.bat"
    }
    Write-Host "  ============================================================"
    Write-Host ""
    exit 0

} catch {
    Write-Host ""
    Write-Host "  ============================================================"
    Write-Host "   NO SE PUDO ACTUALIZAR"
    Write-Host "  ============================================================"
    Write-Host ""
    Write-Host "   $($_.Exception.Message)"
    Write-Host ""
    if ($tocado) {
        Write-Host "   Se corto a mitad de camino. Para dejar la version anterior,"
        Write-Host "   abrir ACTUALIZAR.bat y elegir el archivo:"
        Write-Host "   $respaldo"
    } else {
        Write-Host "   La instalacion actual quedo intacta."
    }
    Write-Host ""
    exit 1

} finally {
    if (Test-Path $temporal) { Remove-Item $temporal -Recurse -Force -EA SilentlyContinue }

    # Se reinicia siempre que se haya parado, haya salido bien o mal la
    # actualizacion: si se lo paro, es responsabilidad de este script
    # dejarlo como lo encontro. Si la actualizacion fallo a mitad de camino,
    # arranca igual (con lo que haya quedado en disco) y el motivo del fallo
    # ya se avisa arriba, en pantalla y en servidor\logs\servicio-error.log
    # si hiciera falta revisarlo despues.
    foreach ($nombre in $serviciosDetenidos) {
        Write-Host "  Arrancando $nombre..."
        Usar-Nssm "start" $nombre | Out-Null
    }
}
