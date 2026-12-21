# Convertir el DXF de Catastro a GeoJSON

Catastro entrega el plano como un archivo de AutoCAD. El visor dibuja desde un
GeoJSON. Esta herramienta hace ese pasaje, sin pasar por QGIS.

```bash
node herramientas/dxf-a-geojson.js "C:\ruta\Plano.dxf" -o web/datos/PlanoNuevo.json
```

Tarda unos segundos. Un DXF de 240 MB da un GeoJSON de unos 5 MB.

---

## Qué tiene que ser el archivo

**Un DXF, no un DWG.** El DWG es binario y no hay forma confiable de leerlo
fuera de AutoCAD. El DXF es texto y se lee sin problema, **de cualquier
versión**: el de 2018 funciona igual que el de 2013.

Si lo que llega es un DWG, se convierte en la misma PC con el
`accoreconsole.exe` que viene adentro de la carpeta de AutoCAD, que exporta DXF
sin abrir la ventana del programa.

---

## Qué busca adentro del DXF

Esto es lo importante de entender, porque explica un error viejo del visor.

La forma de la parcela y sus claves **son dos cosas separadas**:

| Qué | Dónde está |
|---|---|
| El polígono de la parcela | Una `LWPOLYLINE` en una capa que empieza con `SECCION` |
| El padrón y la nomenclatura | Un bloque aparte (`parcela-merlo`), con su propio punto, parado adentro del polígono |

Entonces, para saber qué padrón le toca a cada polígono, hay que cruzarlos.

**La herramienta cruza por "el punto que cae adentro del polígono".** El método
viejo cruzaba por "el punto más cercano", y el más cercano no siempre es el de
adentro: en parcelas chicas o alargadas el punto del vecino queda más cerca que
el propio. Eso dejaba parcelas con la nomenclatura equivocada, a veces
intercambiada entre dos vecinas.

### Propiedad horizontal

Un edificio de departamentos es **un solo polígono** con varias unidades
adentro. Esos vienen en un bloque llamado `parcela-merlo-VARIOS`, que en lugar
de un padrón trae `PADRON-1`, `PADRON-2`, y así, con su nomenclatura cada uno.

La herramienta le pone al polígono la nomenclatura de la parcela madre (la que
termina en seis ceros) y guarda la lista de unidades en la propiedad
`UNIDADES`, para que no se pierda ninguna.

---

## El informe

Al terminar imprime qué encontró. Conviene leerlo antes de cargar el resultado.

```
--- CRUCE POLÍGONO <-> CLAVE ---
  con una sola clave : 17073
  sin ninguna clave  : 544
  con varias claves  : 71
```

- **Sin ninguna clave**: el polígono está dibujado pero no tiene ningún bloque
  adentro con padrón. Se dibuja igual, pero al hacerle clic no trae nada. Salen
  listadas en el panel, en "Para revisar".
- **Con varias claves**: hay más de un bloque adentro del mismo polígono. Se usa
  el primero y queda anotado en `CLAVES_EXTRA`.

```
--- CALIDAD ---
  sin cerrar (se cierran solos)        : 29
  con lados curvos (se aproximan rectos): 249
  descartados por caer fuera de Merlo  : 14
```

- **Sin cerrar**: polígonos que en el DXF no cierran. Se cierran solos uniendo
  el último punto con el primero.
- **Lados curvos**: el DXF puede traer lados con curvatura. Se aproximan como
  rectos, que es lo que ya hacía el plano anterior.
- **Fuera de Merlo**: coordenadas imposibles, por ejemplo con el signo cambiado.
  Se descartan para que no aparezca una parcela en medio del océano.

---

## Las coordenadas

El DXF viene en **POSGAR 98 / Argentina faja 3 (EPSG:22173)**, medido en
metros. El visor necesita **WGS84 (EPSG:4326)**, en grados. La herramienta
reproyecta sola, no hay que configurar nada.

Para control: el centro de Merlo tiene que caer cerca de **-32,346 / -65,010**.
Si el resultado da coordenadas de seis o siete cifras, algo quedó sin
reproyectar.

---

## Después de convertir

El GeoJSON que sale se carga en la base del plano desde el panel (`/admin`) o
por terminal:

```bash
node herramientas/importar-plano.js "web/datos/PlanoNuevo.json"
```

Eso primero simula y muestra qué cambiaría. Ver
[base-del-plano.md](base-del-plano.md).
