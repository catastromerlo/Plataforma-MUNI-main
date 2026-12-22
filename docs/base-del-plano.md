# La base del plano (PostGIS)

Esta es la base nueva donde se guarda **cada versión semanal del plano** que
llega del AutoCAD de Catastro, y que deja ver qué cambió de una semana a la
otra. Es una base **propia y separada**: no toca la base de Renta ni el visor
actual. Mientras no se configure, todo sigue funcionando como siempre.

> Esto está en construcción (Fase 1 del plan). El visor todavía lee el plano
> del archivo GeoJSON; esta base convive al lado.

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

Después, crear el esquema una sola vez:

```bash
node herramientas/importar-plano.js --init
```

Se puede volver a correr sin perder datos, y hay que hacerlo después de
actualizar el programa.

---

## Cargar un plano nuevo (cada semana)

Es el mismo archivo GeoJSON que hoy se copia a `web/datos/`. Primero se **simula**
(no guarda nada) y se mira el informe:

```bash
node herramientas/importar-plano.js "C:\ruta\PlanoNuevo.json"
```

Muestra algo como:

```
  ── Qué cambiaría ─────────────────────────────
     Altas (parcelas nuevas):      12
     Cambios de forma:             5
     Cambios de datos (padrón...): 4
     Sin cambios:                  17610
     Bajas (ya no vienen):         3
     Para revisar (a mano):        2
  ──────────────────────────────────────────────
```

Si el informe tiene sentido, se **aplica** (ahí sí guarda, todo junto o nada):

```bash
node herramientas/importar-plano.js "C:\ruta\PlanoNuevo.json" --aplicar
```

### Cómo decide qué cambió

- **Sin cambios**: el polígono tiene la misma forma y los mismos datos que uno
  ya vigente. Se compara por una "huella" de la forma ajustada a 1 cm, así volver a
  exportar el mismo dibujo con ruido en los decimales no cuenta como cambio.
- **Cambio de forma**: la misma parcela (misma clave, o más del 90% de área en
  común) aparece con otra forma.
- **Cambio de datos**: la forma es la misma, pero cambió el padrón, la
  nomenclatura u otro dato del bloque. Se guarda una versión nueva.
- **Alta**: una forma nueva que no estaba.
- **Baja**: una parcela vigente que ya no viene en el archivo.
- **Para revisar**: altas o bajas sin clave, o cambios emparejados solo por
  superposición. Se aplican igual, pero conviene mirarlas. (En el plano actual
  hay unos 367 polígonos sin clave y 220 con clave repetida; estos son los que
  caen acá.)

---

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
