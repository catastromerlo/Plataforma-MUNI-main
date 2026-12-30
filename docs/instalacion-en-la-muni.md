# Instalar el visor catastral en una computadora de la Municipalidad

Guía para poner el visor a funcionar en un equipo de la Municipalidad. No hace
falta saber programar: son tres pasos, y el último además deja el visor
arrancando solo con la computadora, sin tener que abrir nada todos los días.

**Requisito:** la computadora tiene que estar en la red de la Municipalidad,
la misma desde donde se accede al sistema de catastro. Sin eso el mapa se ve,
pero las fichas de las parcelas salen sin datos.

---

## 1. Descargar el programa

El repositorio es privado. Hay que entrar a GitHub con una cuenta que tenga
acceso y abrir <https://github.com/catastromerlo/Plataforma-MUNI-main>

Botón verde **Code** → **Download ZIP**.

Se baja un archivo ZIP.

## 2. Descomprimir

Clic derecho sobre el ZIP → **Extraer todo**.

Conviene dejar la carpeta en un lugar fijo y fácil de encontrar, por ejemplo
`C:\VisorCatastral`. **No dejarla en Descargas**: si alguien vacía esa carpeta,
se borra el programa.

## 3. Instalar (una sola vez)

Entrar a la carpeta y hacer doble clic en `INSTALAR.bat`. Como el último paso
instala el visor como servicio de Windows, se necesitan permisos de
administrador. Si no se abrió como administrador, el instalador pregunta si
debe reiniciarse con esos permisos y Windows muestra el aviso de Control de
cuentas de usuario. Para continuar, hay que aceptar ese aviso.

Se abre una ventana negra que va contando los pasos. Va a:

1. Verificar que Node.js esté instalado
   - Si falta, preguntar si se desea descargar e instalar la versión LTS oficial
     desde `nodejs.org`, comprobar su firma digital y pedir confirmación antes de
     continuar
2. Descargar los componentes que el visor necesita
3. Pedir los datos de conexión a la base
4. Probar que la conexión funcione
5. Pedir el nombre del primer usuario (ver más abajo)
6. Dejar instalados como servicios de Windows, arrancando solos con la
   computadora:
   - el visor, en `http://localhost:8002`
   - el GIS público, en `http://localhost:8010`

Cuando llegue el paso 3 se abre una ventana con cuatro campos:

- **Nombre del servidor** — el equipo donde está la base, o su IP
- **Nombre de la base (opcional)** — ver más abajo
- **Nombre de usuario**
- **Contraseña** — se escribe oculta

> **Sobre el nombre de la base:** si en SQL Server Management Studio te conectás
> dejando ese campo en `<predeterminado>`, acá **dejalo vacío**. `<predeterminado>`
> no es un nombre de base: significa "usá la que corresponde a este usuario".
>
> Si se escribe un nombre de base que no existe, SQL Server responde
> **`Login failed for user`** — el mismo error que da una contraseña equivocada.
> Es de los errores más confusos que hay, porque parece un problema de
> credenciales cuando en realidad es el nombre de la base.

El botón **Probar conexión** verifica los datos antes de guardar y dice qué
falla si algo falla. Después, **Guardar**.

Si no tenés esos datos, apretá Cancelar y pedíselos a quien administre el
sistema de catastro. Se cargan una sola vez y quedan guardados.

### El primer usuario

Al visor se entra con usuario y contraseña. **Si no hay ninguno cargado no puede
entrar nadie**, así que la instalación pide crear el primero, que es el de quien
administra el visor. Muestra una contraseña temporal **una sola vez**: anotarla.
Vence a las 72 horas y al entrar el visor pide cambiarla.

Para los demás, abrir una consola en la carpeta del visor (escribir `cmd` en la
barra de direcciones del Explorador y Enter):

```
node herramientas\usuarios.js alta nombre.apellido
node herramientas\usuarios.js clave nombre.apellido
node herramientas\usuarios.js listar
```

`alta` crea uno, `clave` le da una contraseña nueva si la olvidó.

### El panel de administración

Sirve para cargar un plano nuevo desde el navegador. Se abre tocando el nombre de
usuario en el visor. Necesita dos cosas:

1. **Permiso.** El primer usuario ya lo tiene. Para darle permiso a otro:
   `node herramientas\usuarios.js panel nombre.apellido si`
2. **La base del plano**, que es PostgreSQL con PostGIS y va en esta misma
   computadora. Se instala una sola vez, siguiendo
   **[base-del-plano.md](base-del-plano.md)**. Sin ella el panel abre, pero no
   puede cargar planos. El resto del visor funciona igual.

### Si dice que falta Node.js

El instalador pregunta si se desea instalar Node.js LTS desde el sitio oficial
<https://nodejs.org>. Si se acepta, descarga el MSI para la arquitectura del
equipo, comprueba que su firma digital sea válida y que corresponda a OpenJS
Foundation, y luego lo instala. Si Windows solicita permisos, hay que revisar
el editor indicado y aceptar para continuar. Si se rechaza la instalación, se
puede volver a ejecutar `INSTALAR.bat` más tarde.

Si la descarga o la comprobación de la firma falla, no se ejecuta el archivo.
También se puede instalar Node.js LTS manualmente desde <https://nodejs.org> y
volver a ejecutar `INSTALAR.bat`.

### Si dice que no pudo instalar los componentes

Casi siempre es que la computadora no tiene salida a internet. Esos componentes
se bajan **una sola vez**; después el visor funciona sin internet, solamente con
la red interna.

Si el equipo no va a tener internet nunca, hay que copiar la carpeta
`servidor\node_modules` desde otra computadora donde sí se haya podido
instalar.

## 4. Usar el visor

Si el paso anterior instaló el servicio, no hay nada más que hacer: el visor
ya está corriendo y va a seguir arrancando solo cada vez que se prenda la
computadora, en:

```
http://localhost:8002
```

Para abrirlo, entrar a esa dirección en el navegador, o hacer doble clic en
`INICIAR.bat`: lo detecta solo y abre el navegador ahí, sin dejar ninguna
ventana que haya que mantener abierta.

> **Si el servicio no llegó a instalarse** (por ejemplo, porque `INSTALAR.bat`
> no se corrió como administrador), `INICIAR.bat` sigue sirviendo como
> respaldo manual: deja el servidor corriendo en una ventana negra que hay
> que mantener abierta mientras se usa el visor. Para instalar el servicio
> después: volver a correr `INSTALAR.bat`, esta vez como administrador.

### Acceso directo en el escritorio

Para no tener que buscar la carpeta cada vez: clic derecho sobre `INICIAR.bat`
→ **Enviar a** → **Escritorio (crear acceso directo)**. Funciona igual corra
el visor como servicio o en modo manual.

## 5. El GIS público

Es otra página, para los vecinos, sin titulares, deudas ni padrones. Queda en
`http://localhost:8010`. Toma los datos del visor: la primera vez tarda un minuto
en tenerlos.

**Esa dirección es para verlo adentro de la Municipalidad.** Para publicarlo en
la web se arma un paquete aparte con `ARMAR-GIS-PUBLICO.bat` y no hace falta
abrir esta computadora a internet. Está explicado en `docs\gis-publico.md`.

---

## Si ya hay un visor funcionando

Conviene probar la versión nueva al lado de la actual antes de reemplazarla:

1. Descomprimirla en **otra carpeta**, por ejemplo `C:\VisorNuevo`. **No** correr
   `INSTALAR.bat` ahí: cambiaría el servicio que se está usando.
2. En esa carpeta, abrir una consola y preparar la prueba:
   ```
   cd servidor
   npm install --omit=dev
   cd ..
   CONFIGURAR.bat
   node herramientas\usuarios.js primero
   ```
3. Abrirla en otro puerto y solo para esa computadora:
   ```
   cd servidor
   set PORT=8003
   set HOST=127.0.0.1
   node server.js
   ```
   Entrar a <http://localhost:8003>.
4. Comparar unas 20 parcelas con el visor actual: titular, superficie, cuenta,
   dirección y zona tienen que coincidir.
5. Si está todo bien, fuera del horario de atención, cerrar esa ventana y correr
   `INSTALAR.bat` como administrador en la carpeta nueva. El servicio pasa a usar
   esa carpeta. **No borrar la carpeta anterior.**

**Para volver al visor anterior**, correr `INSTALAR.bat` como administrador en la
carpeta vieja. El servicio vuelve a usar esa.

---

## Cómo saber si está funcionando bien

Buscar un padrón conocido y abrir su ficha:

- **Trae titular, superficie y número de cuenta** → funciona correctamente
- **Los campos dicen "sin dato"** → el mapa anda pero no llega a la base
- **Aparece un cartel amarillo "DATOS DE PRUEBA"** → está mostrando datos
  inventados; ver más abajo

Otra forma: entrar a <http://localhost:8002/health>. Tiene que decir
`"database": "connected"`.

---

## Problemas frecuentes

### "Los campos de la ficha salen vacíos"

El visor no está llegando a la base. Doble clic en **`CONFIGURAR.bat`**: se
abre la misma ventana de los datos de conexión, con lo que está cargado hoy, y
el botón **Probar conexión** dice exactamente qué falla. Los dos motivos más
comunes:

- la computadora no está en la red de la Municipalidad
- el usuario o la contraseña quedaron mal cargados

### "Aparece un cartel amarillo de datos de prueba"

El archivo `servidor\.env` tiene `MODO_DEMO=true`. Eso hace que el visor
invente datos cuando no puede conectarse, y sirve solo para pruebas.

En una computadora de la Municipalidad tiene que decir:

```
MODO_DEMO=false
```

Se corrige abriendo `servidor\.env` con el Bloc de notas. Si la configuración
se guardó desde `CONFIGURAR.bat`, ya queda en `false`.

Así, si algo falla, se nota, en lugar de quedar tapado por datos falsos.

### "El visor no arranca: dice que el puerto 8002 ya está en uso"

El visor usa siempre el puerto 8002. Si aparece este aviso es porque algo más
ya lo está usando — lo más común es que el servicio ya esté corriendo y
alguien además haya abierto `INICIAR.bat` a mano. Comprobar en `services.msc`
si **Visor Catastral - Villa de Merlo** figura en marcha: si es así, no hace
falta abrir nada más, el visor ya está disponible en
<http://localhost:8002>.

### "Se abre en Firefox y lo quiero en Chrome"

Ya abre en Chrome. `INICIAR.bat` lo busca en los lugares donde se instala
habitualmente y, si no lo encuentra ahí, en el registro de Windows. Al arrancar
avisa cuál va a usar, en el renglón `Navegador:`.

Si esa computadora no tiene Chrome instalado, abre con el navegador
predeterminado de Windows, como antes. El visor funciona igual en Firefox y en
Edge: esto es una preferencia, no un requisito.

### "El navegador no se abre solo"

Abrirlo a mano y entrar a <http://localhost:8002>. Es siempre ese número,
corra el visor como servicio o en modo manual.

### "El mapa se ve gris, no aparecen las calles"

Las parcelas se dibujan bien pero el fondo con las calles queda vacío, y arriba
del mapa aparece un cartel amarillo avisándolo.

**No falta ninguna clave ni ninguna licencia.** Los mapas de calles que usa el
visor son gratuitos y no piden cuenta de nada. Lo que pasa es que la red de la
Municipalidad no está dejando salir a los servidores que entregan esas
imágenes.

El visor prueba tres proveedores distintos al arrancar y se queda con el
primero que conteste, así que si el cartel aparece es porque ninguno de los
tres responde. Hay que pedirle a sistemas que permitan el acceso a:

```
server.arcgisonline.com
```

Con ese alcanza. Si además se puede habilitar `basemaps.cartocdn.com`, queda un
segundo proveedor de respaldo, pero no es imprescindible.

Mientras tanto el visor **se sigue pudiendo usar**: las parcelas, las
búsquedas, los filtros y las planchetas no dependen de internet, salen de
archivos que están en la propia computadora.

---

## Actualizar a una versión nueva

1. Entrar a GitHub con una cuenta que tenga acceso y bajar el ZIP desde
   <https://github.com/catastromerlo/Plataforma-MUNI-main> (**Code** →
   **Download ZIP**). Se puede bajar en otra computadora y traerlo en un pendrive.
2. Clic derecho en `ACTUALIZAR.bat` → **Ejecutar como administrador**.
3. Elegir el ZIP. No hace falta descomprimirlo.

**No toca la configuración de la base, los usuarios ni el mapa cargado.** Detiene
los servicios mientras reemplaza los archivos y los vuelve a arrancar solo. Al
final muestra qué versión había antes y cuál quedó.

Si el GIS público todavía no está como servicio, después de actualizar correr una
vez `INSTALAR.bat` como administrador.

**La primera vez, si la versión instalada es la 2026.10.29.1 o anterior:** el
`ACTUALIZAR.bat` que ya está ahí no sabe aplicar un ZIP. Antes del paso 2, sacar
del ZIP nuevo `ACTUALIZAR.bat` y `herramientas\actualizar.ps1`, y copiarlos sobre
los de la instalación. Desde esa vez en adelante ya no hace falta.

### Volver a la versión anterior

Antes de cambiar nada, `ACTUALIZAR.bat` guarda la versión que había en la carpeta
`respaldos`. Para volver, abrirlo de nuevo como administrador y elegir ese ZIP.

> **Ojo:** la 2026.10.29.1 y las anteriores no tienen login. Si se vuelve a una de
> esas, cualquiera que abra el visor en la red entra sin usuario.

Para reiniciar el servicio manualmente —por ejemplo, después de aplicar
cambios locales—, hacer clic derecho en `SERVICIO-REINICIAR.bat` y elegir
**Ejecutar como administrador**. Al terminar muestra la versión que está
respondiendo en el puerto 8002.

### Cómo saber qué versión está corriendo

La versión aparece **abajo a la derecha del mapa**, junto al sistema de
coordenadas. También al arrancar, en la ventana negra.

Esto importa: si algo que ya se corrigió sigue fallando, casi siempre es que la
computadora está ejecutando una instalación vieja. Antes de buscar el problema
en otro lado, mirá ese número.

---

## Qué NO hace este visor

Conviene que quede claro para no esperar de él algo que no hace:

- **No modifica nada.** Solo lee. No puede cambiar, borrar ni cargar datos en
  el sistema de catastro.
- **No funciona fuera de la red municipal.** El mapa se ve, los datos no.
- **No reemplaza al sistema de catastro.** Es una forma de consultarlo sobre el
  mapa.
