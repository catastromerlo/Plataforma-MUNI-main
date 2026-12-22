#!/usr/bin/env node
/* eslint-disable no-console */
// ============================================================================
// CONVERTIR EL DXF DE CATASTRO A GeoJSON  (línea de comandos)
// ----------------------------------------------------------------------------
// La misma lógica que va a usar el panel, desde la terminal. Toma el DXF tal
// como lo exporta el AutoCAD de Catastro y escribe el GeoJSON que entiende el
// visor: polígonos en WGS84 con NRO_RENTA y NOMENCLA.
//
//   node herramientas/dxf-a-geojson.js <plano.dxf> [-o salida.json]
//
// Imprime un informe de qué encontró y qué quedó sucio. Conviene leerlo antes
// de cargar el resultado: avisa de parcelas sin padrón, polígonos sin cerrar y
// coordenadas fuera de Merlo.
//
// CÓDIGO DE SALIDA
//   0 = ok   1 = error   2 = archivo inválido
// ============================================================================

const fs = require('fs');
const path = require('path');

// El módulo vive en servidor/ para resolver proj4 desde servidor/node_modules,
// igual que hace db.js con pg.
const { dxfAGeoJSON } = require('../servidor/plano/dxf');

async function main() {
    const args = process.argv.slice(2);
    const entrada = args.find((a) => !a.startsWith('-'));
    const iSalida = args.indexOf('-o');
    const salida = iSalida >= 0 ? args[iSalida + 1] : null;

    if (!entrada) {
        console.error('Uso: node herramientas/dxf-a-geojson.js <plano.dxf> [-o salida.json]');
        process.exit(2);
    }
    if (!fs.existsSync(entrada)) {
        console.error('No existe el archivo: ' + entrada);
        process.exit(2);
    }

    console.log('Leyendo ' + path.basename(entrada) + ' ...');
    const t0 = Date.now();
    const { geojson, informe } = await dxfAGeoJSON(entrada);
    console.log(`  ${((Date.now() - t0) / 1000).toFixed(1)} s`);

    console.log('\n--- QUÉ TRAE EL PLANO ---');
    console.log(`  polígonos de parcela            : ${informe.poligonos}`);
    console.log(`  bloques con padrón o nomenclatura: ${informe.bloquesConClave}  (de ${informe.bloques})`);

    console.log('\n--- CRUCE POLÍGONO <-> CLAVE ---');
    console.log(`  con una sola clave : ${informe.conUnaClave}`);
    console.log(`  sin ninguna clave  : ${informe.sinClave}`);
    console.log(`  con varias claves  : ${informe.conVariasClaves}`);
    console.log(`  encimados con otro (comparten clave)     : ${informe.encimados}`);
    console.log(`  bloques que no cayeron en ningún polígono: ${informe.bloquesHuerfanos}`);

    console.log('\n--- CALIDAD ---');
    console.log(`  sin cerrar (se cierran solos)        : ${informe.abiertos}`);
    console.log(`  con lados curvos                      : ${informe.conLadosCurvos}`);
    console.log(`  descartados por caer fuera de Merlo  : ${informe.fueraDeMerlo}`);
    console.log(`  de propiedad horizontal (varios padrones): ${informe.propiedadHorizontal}`);

    const destino = salida || entrada.replace(/\.dxf$/i, '') + '.json';
    fs.writeFileSync(destino, JSON.stringify(geojson));
    const mb = (fs.statSync(destino).size / 1048576).toFixed(1);
    console.log(`\nEscrito ${destino}`);
    console.log(`  ${informe.features} parcelas, ${mb} MB, WGS84 (EPSG:4326)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
