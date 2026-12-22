# La copia diaria de Renta (opcional)

Viene **apagada**. Mientras no se active, el visor consulta a Renta en vivo como
siempre y no se guarda ninguna copia.

Activada, el visor lee Renta **una vez por día**, guarda los datos en la base del
plano y responde desde ahí. Si Renta se cae o está lenta, las fichas, los
filtros, los comercios y los informes siguen andando.

| | En vivo (hoy) | Con la copia |
|---|---|---|
| Qué tan nuevos son los datos | del momento | hasta un día de atraso |
| Si Renta no responde | no hay fichas ni filtros | sigue todo, con la última copia |
| Consultas a Renta | una tanda por cada ficha | cinco por día |
| Datos personales | solo en Renta | también en la PC del visor |

---

## Activarla

Hace falta la base del plano funcionando (ver [base-del-plano.md](base-del-plano.md))
y los datos de conexión a Renta (`DB_*`). En `servidor/.env`:

```
PLANO_COPIA_RENTA=true
PLANO_COPIA_HORA=05:00
```

Reiniciar el visor. La primera copia se hace en ese momento. Después, todos los
días a esa hora, o apenas arranque el visor si la PC estaba apagada.

Para volver a consultar en vivo, borrar esas líneas y reiniciar. La copia queda
guardada; para borrarla: `node herramientas/copia-renta.js borrar --confirmar`.

## Probarla sin Renta

En una PC sin acceso a Renta se puede llenar con datos inventados:

```bash
node herramientas/copia-renta.js simular
```

Las fichas y los documentos salen marcados como prueba. Esto nunca pisa una copia
real, y la primera copia real lo reemplaza.

## Manejarla

```bash
node herramientas/copia-renta.js            # últimas copias y si fallaron
node herramientas/copia-renta.js copiar     # copiar ahora
```

La ficha dice de cuándo son los datos. Si pasaron más de 36 horas, el aviso se
pone amarillo y pide confirmar en Renta antes de emitir un documento.

## Si algo sale mal

- Entra todo o nada: si la copia falla, queda la anterior y se reintenta cada 15
  minutos.
- Si una vista viene vacía, o con menos del 80 % de las filas de la vez anterior,
  la copia se frena. Si la baja es real: `copia-renta.js copiar --forzar`.

---

## Datos personales

La copia incluye nombre, documento y domicilio de los titulares. Por eso:

- Se copian solo las columnas que el visor ya muestra.
- Se guarda una sola copia. No queda historia de titulares anteriores.
- Las tablas (`renta_*`) solo las puede leer el usuario del visor y el
  administrador de PostgreSQL. Desde el visor hace falta iniciar sesión.
- **Un respaldo de la base del plano ahora incluye esos datos.** Para sacar uno sin
  ellos: `pg_dump --exclude-table-data="renta_*" plano_merlo`.
- Los archivos de PostgreSQL no están cifrados: quien se lleve el disco los puede
  leer. Si la PC no tiene BitLocker, conviene activarlo antes de usar la copia.

---

## Comprobarla contra la Renta real

Está probada contra un SQL Server de prueba con datos inventados, **no contra la
Renta real**. Antes de usarla en la oficina, levantar dos visores, uno en vivo y
otro con la copia, y compararlos (en PowerShell):

```powershell
$env:VERIFICAR_USUARIO="nombre.apellido"; $env:VERIFICAR_CLAVE="..."
node herramientas/verificar-copia.js http://localhost:8002 http://localhost:8003
```

Hace las mismas consultas a los dos y avisa qué campo difiere, sin mostrar datos
de titulares.

Si se cambia una consulta en `servidor/server.js`, hay que hacer el mismo cambio
en `servidor/plano/consultas-copia.js`. Este comando también sirve para detectar
si alguna se olvidó.
