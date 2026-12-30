# GIS público

El mapa para los vecinos: otra vista del visor de la Muni, pensada para el
celular y sin datos sensibles.

## Cómo se actualiza

No hay que cargar nada. Usa el mismo plano que el visor (`web/datos`).

- Cuando se publica un plano nuevo desde el panel, el público se rehace solo en
  menos de un minuto.
- Una vez por día vuelve a leer la base, para tomar cambios de superficie,
  estado, dirección y zona.
- Si la base no responde, o devuelve menos del 80 % de lo que devolvió la vez
  anterior, se conserva lo publicado y se reintenta a los 15 minutos.

Lo hace el visor de la Muni (`servidor/publico/`), así que tiene que estar
corriendo. Se apaga con `GIS_PUBLICO=false` en `servidor/.env`.

## Qué se publica

Superficie, frente, dirección, barrio, manzana, parcela, nomenclatura, zona,
estado (baldío o construido), esquina o medial, y si es propiedad horizontal.

**No se publica** titular, cuenta, deuda, padrón ni las unidades de una PH. Esos
datos no están ocultos en la pantalla: no están en los archivos. La lista de
campos está escrita uno por uno en `servidor/publico/generar.js`. Si se agrega
una columna a la base, no sale sola.

Cualquiera puede bajar estos archivos enteros. Es lo que significa que sean
públicos, así que antes de agregar un campo hay que pensarlo con ese criterio.

## Verlo

1. Abrir el visor de la Muni y esperar un minuto.
2. Doble clic en `INICIAR-PUBLICO.bat`. Abre <http://localhost:8010>.

`INSTALAR.bat` también lo deja como servicio de Windows (`GisPublicoMerlo`), y ahí
arranca solo con la computadora.

Es un programa aparte del visor: no lee el `.env`, no tiene la contraseña de la
base ni puede consultarla. El puerto se cambia con la variable
`PUERTO_PUBLICO`.

## Entregarlo para la web de Merlo

La página que se sube **no usa base de datos**. La computadora de la Muni lee la
base una vez, saca solo los datos públicos y los deja escritos en archivos. Lo
que sale es esa copia: no tiene contraseña, ni conexión, ni camino de vuelta.

1. En la computadora de la Muni, con el visor configurado, doble clic en
   `ARMAR-GIS-PUBLICO.bat`.
2. Queda `entrega/gis-publico.zip`. Adentro va un `LEEME.txt` con los pasos para
   quien administra el sitio.
3. Se sube la carpeta entera por FTP o por el administrador de archivos del
   hosting. Anda en cualquier subcarpeta. En WordPress no va en la biblioteca de
   medios: se sube al lado y se enlaza desde el menú.

Para actualizarla se repite lo mismo y se reemplaza la carpeta. El paquete no se
actualiza solo: eso lo hace nada más el puerto 8010 de la red interna.

Si la base no responde, trae pocos datos o aparece un padrón en los archivos, no
se arma nada. Con `ARMAR-GIS-PUBLICO.bat --prueba` sale con datos inventados y un
aviso en pantalla: sirve para probar la subida, no para publicar.

Antes de entregar la versión final:

- Que Catastro revise las fichas de las zonas.
- Que el sitio tenga HTTPS. Sin eso, el botón "dónde estoy" no funciona.

## Recorrido de las calles

Al buscar una calle se pinta su recorrido y se marcan sus parcelas. El plano de
Catastro no trae las calles, así que el dibujo sale de OpenStreetMap
(`servidor/publico/ejes.json`, copia fija de diciembre de 2026) y **el nombre lo
pone siempre Renta**. El cruce lo hace `servidor/publico/calles.js` cada vez que
se arman los datos:

1. Si los dos le dicen igual y hay parcelas de esa calle al lado, se usa.
2. Si no, manda la dirección de las parcelas que dan a cada cuadra. Sin una
   mayoría clara, la cuadra queda sin nombre.

Con los datos del 29/12/2026: 559 de 718 calles tienen recorrido, que son el
93 % de las parcelas con calle. En las otras se marcan solo las parcelas y la
ficha lo dice. "Calle pública" y similares no se tratan como una calle.

La licencia de OpenStreetMap (ODbL) pide mostrar "© OpenStreetMap", que aparece
en el mapa junto con el recorrido. No sacarlo.

## Barrios

La lista y el buscador ofrecen 50: los 45 del plano de Catastro, con su contorno,
y 5 loteos que en Renta son un barrio aparte (Calaguala, Despertar del Valle,
Costa del Molino, San Cayetano y Social 32 Viviendas), de los que se pintan las
parcelas. La cantidad de parcelas de cada barrio sale de ubicarlas en el plano.

En la ficha de cada parcela va el barrio que dice Renta. Con los datos del
29/12/2026 hay 1.447 sin barrio cargado: 1.442 toman el del plano y 5 quedan sin
barrio. Los nombres pegados o sin acento se corrigen en `NOMBRES_BARRIO`, en
`servidor/publico/generar.js`. Si aparece uno nuevo, se agrega ahí.

## Mapa por zonas

Es una capa que arranca apagada y se prende desde el botón de capas. Se pinta el grupo de la zona: centrales, comerciales, residenciales, turísticas
y otras. Los colores están en `web-publica/js/grupos.js`. Las parcelas sin zona
van rayadas, como "Sin dato", nunca con un color. Si una parcela tiene dos zonas
de grupos distintos (son 23) se pinta con la primera y la ficha muestra las dos.

`ARMAR-GIS-PUBLICO.bat` y la ventana del visor dicen cuántas parcelas quedaron
sin zona y por qué: sin cargar en Renta, con un nombre sin ficha, con un padrón
que no está activo o sin padrón en el plano.

## Dibujo del lote

Las medidas de los lados se calculan del plano: son aproximadas y la ficha lo
aclara. La superficie y el frente siguen saliendo de Renta. En naranja va el lado
que no tiene otra parcela pegada.

Si un lote medial tiene más de un lado libre (dan también a un arroyo o a un hueco
del plano), se marca el que está más cerca del recorrido de su calle o, sin
recorrido, el que mide lo que Renta dice de frente. Con los datos del 29/12/2026,
de 1.513 lotes así quedan 359 sin poder distinguir.

## Fichas de las zonas

Están en `web-publica/zonas.json`. Salen de la Ordenanza 744-HCD-2000 y sus
modificatorias. Catastro no las revisó: por eso el archivo dice `"revisado": false`.
Desde el 30/12/2026 se publican así por decisión de la Muni, sin aviso en cada
ficha. El pie de cada una enlaza la ordenanza y aclara que es un resumen.

Para revisar con la ordenanza en la mano:

- **Retiro de fondo en R1 a R5:** la norma muestra 6 m y también el valor de la
  988/2006.
- **Frente mínimo en R7a y R7b:** dice "20 m (treinta metros)".
- **Central Comercial Cerro de Oro, polígono 2:** no tiene valores propios. Se
  tomaron los de C8, que es la ficha que sigue.
- **Lotes más chicos que el mínimo en R6 a R9:** la norma remite a una tabla que
  no está publicada para esas zonas. La ficha manda a consultar.

La zona de cada parcela es la que figura en Renta. Si el nombre no coincide con
ninguna ficha, no se publica y queda anotado en el registro del visor. Los
nombres equivalentes se agregan en `alias`.

El 30/12/2026 Renta usaba 49 nombres. 36 tienen ficha y "SIN DEFINIR" sale sin
zona, como corresponde. Los otros 12 no figuran en la ordenanza publicada:

- `R1A`, `R3C`, `R4B`, `R5B`, `R9B`, `R10`, `R11`, `C11`, `C12`, `INDUSTRIAL AII` e
  `INDUSTRIAL AIR` están con `"pendiente": true`: se muestra el nombre y el color
  del grupo, y la ficha dice que todavía no tiene condiciones cargadas.
- `R T1` queda como "sin dato": no está claro si es residencial o turística.

## Verificar

```
node herramientas/verificar-publico.js
```
