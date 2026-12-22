#!/usr/bin/env node
/* eslint-disable no-console */
// ============================================================================
// IMPORTADOR DEL PLANO A LA BASE PostGIS  (línea de comandos)
// ----------------------------------------------------------------------------
// La misma lógica que usa el panel de administración del visor, desde la
// terminal. Por defecto SOLO simula: muestra qué cambiaría, no toca nada.
//
//   node herramientas/importar-plano.js --init                    crea el esquema
//   node herramientas/importar-plano.js <archivo.json>            simula
//   node herramientas/importar-plano.js <archivo.json> --aplicar  guarda el cambio
//                                       --aplicar --confirmar <n>
//                                       guarda un plano que quita muchas parcelas
//                                       (la simulación dice qué número poner)
//   node herramientas/importar-plano.js --exportar <parcelas.json> <puntos.json>
//                                                                 vuelca el vigente
//
// CÓDIGO DE SALIDA
//   0 = ok   1 = error   2 = archivo inválido   3 = base no configurada
// ============================================================================
'use strict';

const fs = require('fs');
const path = require('path');

const { pool, configurada } = require('../servidor/plano/db');
const imp = require('../servidor/plano/importador');

async function main() {
    const args = process.argv.slice(2);

    if (!configurada()) {
        console.error('\n  La base del plano no está configurada.');
        console.error('  Completá el bloque PLANO_DB_* en servidor/.env (ver .env.example).\n');
        process.exit(3);
    }
    const cli = await pool().connect();
    try {
        if (args.includes('--init')) {
            const sql = fs.readFileSync(path.join(__dirname, '..', 'servidor', 'plano', 'esquema.sql'), 'utf8');
            await cli.query(sql);
            console.log('\n  Esquema creado/actualizado en la base del plano.\n');
            return;
        }

        if (args.includes('--exportar')) {
            const salida = args[args.indexOf('--exportar') + 1];
            if (!salida) { console.error('\n  Falta la ruta de salida.\n'); process.exit(2); }
            const salidaPuntos = args[args.indexOf('--exportar') + 2];
            const { parcelas, puntos } = await imp.exportarVigentes(cli);
            const escribir = (ruta, features) =>
                fs.writeFileSync(path.resolve(ruta), JSON.stringify({ type: 'FeatureCollection', features }));
            escribir(salida, parcelas);
            console.log(`\n  Exportadas ${parcelas.length} parcelas vigentes a ${salida}`);
            if (salidaPuntos) {
                escribir(salidaPuntos, puntos);
                console.log(`  Exportados ${puntos.length} puntos con claves a ${salidaPuntos}`);
            }
            console.log('');
            return;
        }

        const archivo = args.find((a) => !a.startsWith('--'));
        if (!archivo) {
            console.error('\n  Falta el archivo. Uso:');
            console.error('    node herramientas/importar-plano.js <archivo.json> [--aplicar]\n');
            process.exit(2);
        }
        const archivoPath = path.resolve(archivo);
        if (!fs.existsSync(archivoPath)) {
            console.error(`\n  No existe el archivo: ${archivoPath}\n`);
            process.exit(2);
        }
        const aplicar = args.includes('--aplicar');

        console.log(`\n  Leyendo ${path.basename(archivoPath)} ...`);
        const contenido = fs.readFileSync(archivoPath);
        const geojson = JSON.parse(contenido.toString('utf8'));
        const { loteId, carga, delta: d } = await imp.prepararLote(cli, { archivo: path.basename(archivoPath), contenido, geojson });
        console.log(`  ${carga.cargados} polígonos cargados en staging` +
            (carga.descartados ? `  (${carga.descartados} descartados por geometría inválida)` : ''));

        console.log('\n  ── Qué cambiaría ─────────────────────────────');
        console.log(`     Altas (parcelas nuevas):      ${d.altas}`);
        console.log(`     Cambios de forma:             ${d.cambios_forma}`);
        console.log(`     Cambios de datos (padrón...): ${d.cambios_datos}`);
        console.log(`     Sin cambios:                  ${d.sin_cambio}`);
        console.log(`     Bajas (ya no vienen):         ${d.bajas}`);
        console.log(`     Para revisar (a mano):        ${d.para_revisar}`);
        console.log('  ──────────────────────────────────────────────');

        for (const a of d.alertas) console.log('\n  ATENCIÓN: ' + a.texto);

        const extra = d.confirmar === null ? '' : ` --confirmar ${d.confirmar}`;
        if (!aplicar) {
            console.log('\n  SIMULACIÓN: no se guardó nada. Para aplicar:');
            console.log(`    node herramientas/importar-plano.js "${archivo}" --aplicar${extra}\n`);
            await imp.descartarLote(cli, loteId);
            return;
        }

        const ap = await imp.aplicar(cli, loteId, { confirmar: args.includes('--confirmar') ? args[args.indexOf('--confirmar') + 1] : null });
        console.log('\n  ✅ Aplicado.');
        console.log(`     altas ${ap.altas} · bajas ${ap.bajas} · cambios de forma ${ap.cambios_forma} · cambios de datos ${ap.cambios_datos} · ` +
            `sin cambio ${ap.sin_cambio} · para revisar ${ap.para_revisar}\n`);
    } catch (err) {
        console.error('\n  Error:', err.message, '\n');
        process.exitCode = 1;
    } finally {
        cli.release();
        await pool().end();
    }
}

main();
