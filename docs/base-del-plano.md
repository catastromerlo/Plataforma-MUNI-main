# La base del plano (PostGIS)

Esta es la base nueva donde se guarda **cada versión semanal del plano** que
llega del AutoCAD de Catastro, y que deja ver qué cambió de una semana a la
otra. Es una base **propia y separada**: no toca la base de Renta ni el visor
actual. Mientras no se configure, todo sigue funcionando como siempre.

> El visor lee el plano de los dos archivos de `web/datos/`. Esta base los genera:
> el panel los reemplaza cada vez que se aplica un plano.

---

## Qué guarda y por qué

El plano no es fijo: Catastro entrega cada semana una versión nueva. Hoy cada
versión reemplaza a la anterior y no queda registro de qué entró, qué salió o
qué cambió de forma. Esta base lleva ese registro.

La idea es simple: **un polígono nunca se borra ni se pisa**. Cuando cambia, se
cierra la versión vigente y se abre una nueva. Lo vigente es siempre lo que no
tiene fecha de cierre. Así queda la historia completa, como un libro de actas.

Las tres tablas (ver `servidor/plano/esquema.sql`):

- **`parcela_version`** — una fila por cada versión de cada polígono, con su
  geometría, su clave (`NRO_RENTA`), su nomenclatura y las fechas en que estuvo
  vigente.
- **`lote_import`** — una fila por cada carga: fecha, archivo y conteo de
  altas, bajas y cambios.
- **`staging`** — borrador de trabajo donde cae el archivo antes de compararlo.

La geometría se guarda en WGS84 (EPSG:4326), igual que la que necesita el
visor, así el GeoJSON de salida es un volcado directo.

---

## Instalar PostgreSQL con PostGIS (una vez)

1. Bajar el instalador de **PostgreSQL** para Windows de
   [enterprisedb.com/downloads](https://www.enterprisedb.com/downloads/postgres-postgresql-downloads).
2. Instalarlo. Anotar la **contraseña del usuario `postgres`** y dejar el
   **puerto 5432**. Al final, abrir **Stack Builder**.
3. En Stack Builder, categoría **Spatial Extensions**, tildar el
   **PostGIS Bundle** e instalarlo.
4. Crear la base y activar PostGIS. En **SQL Shell (psql)**, Enter a todo hasta
   la contraseña, y después:

   ```sql
   CREATE DATABASE plano_merlo;
   \c plano_merlo
   CREATE EXTENSION postgis;
   ```

PostgreSQL queda como un servicio de Windows aparte, escuchando solo en la
propia máquina (`localhost`). No se expone a la red.

---

## Configurar el visor para que la vea

En `servidor/.env`, completar el bloque `PLANO_DB_*` (ver `.env.example`):

```
PLANO_DB_HOST=127.0.0.1
PLANO_DB_PORT=5432
PLANO_DB_NAME=plano_merlo
PLANO_DB_USER=postgres
PLANO_DB_PASSWORD=la-que-elegiste-al-instalar
```

Ese archivo no se sube a git: la contraseña se queda en la PC.

Después, darle al visor un usuario propio en la base y permiso de panel a quien
carga los planos:

```bash
node herramientas/importar-plano.js --crear-usuario
node herramientas/usuarios.js panel nombre.apellido si
```

El primero crea `visor_plano`, que solo puede usar esta base, y lo deja en el
`.env` en lugar de `postgres`. Hay que reiniciar el visor. La contraseña de
`postgres` ya no queda en el archivo: guardarla aparte.

Las tablas se crean y se ponen al día solas cuando el panel usa la base.

---

## Cargar un plano nuevo (cada semana)

En el visor, tocar el nombre de usuario y elegir **Panel de administración**. Pide
de nuevo la contraseña. Ahí, **Cargar plano**:

1. Elegir el DXF tal como sale de AutoCAD. El servidor lo convierte en un
   proceso aparte (el visor sigue respondiendo) y lo compara con el vigente.
2. Mirar las diferencias. Cada renglón (altas, bajas, cambios) se abre y muestra
   qué parcelas son, con un enlace al mapa. Se listan hasta 200 de cada tipo.
3. Tocar **Aplicar y publicar en el mapa**, o **Descartar este plano** si algo no
   cierra. Hasta acá no se guardó nada.

Controles:

- Solo se aplica el plano que se revisó. Si en el medio se sube otro, el
  anterior ya no se puede aplicar.
- Si se dan de baja, o pierden el padrón, más del 1 % de las parcelas (y más de
  20), hay que escribir el número exacto para confirmar.
- Entra todo o nada. Si falla solo la publicación, queda el botón **Publicar en
  el mapa** para repetirla.
- El historial guarda qué usuario aplicó cada carga.

También se puede por comando, con el plano ya convertido:

```bash
node herramientas/dxf-a-geojson.js Plano.dxf -o Plano.json
node herramientas/importar-plano.js Plano.json
node herramientas/importar-plano.js Plano.json --aplicar
```

El primero convierte, el segundo simula y el tercero guarda. Este camino no
publica: después hay que usar el botón del panel.

Para comprobar que la carga sigue siendo segura después de tocar el código:
`node herramientas/verificar-carga.js` (usa una base aparte y la borra).

### Cómo decide qué cambió

- **Sin cambios**: el polígono tiene la misma forma y los mismos datos que uno
  ya vigente. Se compara por una "huella" de la forma ajustada a 1 cm, así volver a
  exportar el mismo dibujo con ruido en los decimales no cuenta como cambio.
- **Cambio de forma**: la misma parcela (misma clave, o más del 90 % de área en
  común, medido en las dos) aparece con otra forma.
- **Cambio de datos**: la forma es la misma, pero cambió el padrón, la
  nomenclatura u otro dato del bloque. Se guarda una versión nueva.
- **Alta**: una forma nueva que no estaba. Una subdivisión queda como baja de la
  original y alta de cada lote, vinculadas en **Buscar parcela**.
- **Baja**: una parcela vigente que ya no viene en el archivo.
- **Conviene mirar**: altas o bajas sin clave, o cambios emparejados solo por
  superposición. Se aplican igual.

### Para revisar

Aparte de los cambios, el panel lista lo que parece raro en todo el plano
vigente: sin padrón, padrones o nomenclaturas repetidos o mal formados, y
parcelas encimadas. Cada caso se marca como **Está bien** o **Corregir**. La marca
se guarda por la forma de la parcela, así que sigue valiendo en el plano
siguiente. No corrige nada: eso se hace en AutoCAD.

---

## Exportar el plano vigente

Para comprobar que la base reproduce el archivo, o como fuente del GeoJSON del
visor:

```bash
node herramientas/importar-plano.js --exportar web/datos/Merlo2026Parcelas-V1.json web/datos/MerloPuntosNomeclaParcelasV2.json
```

Escribe los **dos** archivos que usa el visor: los polígonos y los puntos con
las claves. **Pisa los que haya**: en producción, copiar antes los actuales. Los
puntos solo salen si el plano se convirtió con `dxf-a-geojson.js`.
