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

Es un programa aparte del visor: no lee el `.env`, no tiene la contraseña de la
base ni puede consultarla. El puerto se cambia con la variable
`PUERTO_PUBLICO`.

## Antes de abrirlo a internet

- Tener el dominio con HTTPS. Sin eso, el botón "dónde estoy" no funciona: los
  navegadores no dan la ubicación en sitios sin candado.
- Apuntar el túnel **solo al puerto 8010**. Nunca al 8002, que es el visor
  interno.
- Que Catastro revise las fichas de las zonas.
- Dejarlo como servicio de Windows. Hoy se abre a mano.

## Fichas de las zonas

Están en `web-publica/zonas.json`. Salen de la Ordenanza 744-HCD-2000 y sus
modificatorias. Mientras diga `"revisado": false`, cada ficha avisa que Catastro
la está revisando. Cuando la aprueben, se cambia a `true`.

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

## Espacios verdes

Están en `web-publica/espacios-verdes.json`. La lista inicial sale de
OpenStreetMap, porque el plano de Catastro no los distingue de los lotes. Cuando
en ese lugar el plano tiene un lote de tamaño parecido, se dibuja con ese
contorno, y se corrige solo si el plano cambia.

Con `"publicar": false` no salen en el sitio. Así están los que falta confirmar:
no se puede mostrar como plaza pública un terreno que quizás es privado.

Los datos de OpenStreetMap obligan a citar la fuente. Ya figura en el mapa.

## Verificar

```
node herramientas/verificar-publico.js
```
