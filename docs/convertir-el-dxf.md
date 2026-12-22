# Convertir el DXF de Catastro a GeoJSON

Catastro entrega el plano como un archivo de AutoCAD. El visor dibuja desde un
GeoJSON. Esta herramienta hace ese pasaje, sin pasar por QGIS.

```bash
node herramientas/dxf-a-geojson.js "C:\ruta\Plano.dxf" -o PlanoNuevo.json
```

Tarda unos segundos. Un DXF de 240 MB da un GeoJSON de unos 9 MB.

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

La forma de la parcela y sus claves **son dos cosas separadas**:

| Qué | Dónde está |
|---|---|
| El polígono de la parcela | Una `LWPOLYLINE` en una capa que empieza con `SECCION` |
| El padrón y la nomenclatura | Un bloque aparte (`parcela-merlo`), con su propio punto, parado adentro del polígono |

Entonces, para saber qué padrón le toca a cada polígono, hay que cruzarlos.

**La herramienta cruza por "el punto que cae adentro del polígono"**, la misma
regla que usa el visor al hacer clic. Si hay dos polígonos encimados, la clave
va al más chico; el otro, si no tiene una propia, la comparte y queda marcado
con `ENCIMADO`.

Un detalle del formato: cientos de objetos del dibujo están guardados en un
plano apenas inclinado, y sus coordenadas crudas no son las que se ven en
pantalla. La herramienta las corrige (en DXF se llama OCS). Sin eso, unas 350
parcelas pierden su clave.

### Propiedad horizontal

Un edificio de departamentos es **un solo polígono** con varias unidades
adentro. Esos vienen en un bloque llamado `parcela-merlo-VARIOS`, que en lugar
de un padrón trae `PADRON-1`, `PADRON-2`, y así, con su nomenclatura cada uno.

La herramienta le pone al polígono la nomenclatura de la parcela madre (la de
la primera unidad, terminada en seis ceros) y guarda la lista de unidades en la propiedad
`UNIDADES`, para que no se pierda ninguna.

---

## El informe

Al terminar imprime qué encontró. Conviene leerlo antes de cargar el resultado.

```
--- CRUCE POLÍGONO <-> CLAVE ---
  con una sola clave : 17527
  sin ninguna clave  : 162
  con varias claves  : 6
```

- **Sin ninguna clave**: el polígono está dibujado pero no tiene ningún bloque
  adentro con padrón. Se dibuja igual, pero no tiene datos propios. Salen
  listadas en el panel, en "Para revisar".
- **Con varias claves**: hay más de un bloque adentro del mismo polígono. Se usa
  el primero y queda anotado en `CLAVES_EXTRA`.

```
--- CALIDAD ---
  sin cerrar (se cierran solos)        : 29
  con lados curvos                      : 256
  descartados por caer fuera de Merlo  : 0
```

- **Sin cerrar**: polígonos que en el DXF no cierran. Se cierran solos uniendo
  el último punto con el primero.
- **Lados curvos**: el DXF puede traer lados con curvatura. GeoJSON no tiene
  arcos, así que cada curva se dibuja con tramos rectos cortos que se apartan
  a lo sumo 3 cm de la original. Los círculos (rotondas) también entran.
- **Fuera de Merlo**: coordenadas imposibles.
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
node herramientas/importar-plano.js "PlanoNuevo.json"
```

Eso primero simula y muestra qué cambiaría. Ver
[base-del-plano.md](base-del-plano.md).
