#!/usr/bin/env node
/* eslint-disable no-console */
// ============================================================================
// IMPORTADOR DEL PLANO A LA BASE PostGIS  (línea de comandos)
// ----------------------------------------------------------------------------
// La misma lógica que usa el panel de administración del visor, desde la
// terminal. Por defecto SOLO simula: muestra qué cambiaría, no toca nada.
//
//   node herramientas/importar-plano.js --init                    crea el esquema
//   node herramientas/importar-plano.js --crear-usuario           le da al visor un usuario
//                                       propio en la base, sin permisos de administrador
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
const crypto = require('crypto');

const { pool, configurada } = require('../servidor/plano/db');
const imp = require('../servidor/plano/importador');

const ESQUEMA = path.join(__dirname, '..', 'servidor', 'plano', 'esquema.sql');

const USUARIO = 'visor_plano';
const ENV = path.join(__dirname, '..', 'servidor', '.env');

// Crea (o le cambia la contraseña a) un usuario que solo puede usar la base del
// plano, le pasa las tablas y lo deja en servidor/.env. Se corre una vez, con
// el usuario postgres todavía puesto en el .env.
async function crearUsuario(cli) {
    const { rows: [yo] } = await cli.query('SELECT rolsuper, current_user AS nombre, current_database() AS base FROM pg_roles WHERE rolname = current_user');
    if (!yo.rolsuper) {
        throw new Error(`Hace falta el usuario postgres y el .env tiene "${yo.nombre}".` +
            (yo.nombre === USUARIO ? ' El visor ya usa su propio usuario, no hay nada que hacer.' : ''));
    }
    const clave = crypto.randomBytes(24).toString('hex');
    await cli.query('BEGIN');
    try {
        await cli.query(fs.readFileSync(ESQUEMA, 'utf8'));
        const { rowCount } = await cli.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [USUARIO]);
        await cli.query(`${rowCount ? 'ALTER' : 'CREATE'} ROLE ${USUARIO} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${clave}'`);
        await cli.query(`GRANT CONNECT, TEMPORARY ON DATABASE "${yo.base.replace(/"/g, '""')}" TO ${USUARIO}`);
        await cli.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${USUARIO}`);
        for (const t of ['lote_import', 'parcela_version', 'staging', 'revision']) await cli.query(`ALTER TABLE ${t} OWNER TO ${USUARIO}`);
        // Las de la copia de Renta, si se usa (ver servidor/plano/copia-renta.js).
        const { rows: copia } = await cli.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'renta\\_%'");
        for (const { tablename } of copia) await cli.query(`ALTER TABLE ${tablename} OWNER TO ${USUARIO}`);
        await cli.query(`ALTER VIEW parcela_vigente OWNER TO ${USUARIO}`);
        for (const f of ['huella_geom(geometry)', 'emparejar()', 'calcular_delta(bigint)', 'aplicar_delta(bigint)']) await cli.query(`ALTER FUNCTION ${f} OWNER TO ${USUARIO}`);
        await cli.query('COMMIT');
    } catch (err) {
        await cli.query('ROLLBACK');
        throw err;
    }

    // Se prueba que entre y que pueda trabajar antes de tocar el .env.
    const { Pool } = require(require.resolve('pg', { paths: [path.join(__dirname, '..', 'servidor')] }));
    const prueba = new Pool({ ...pool().options, user: USUARIO, password: clave });
    try { await prueba.query(fs.readFileSync(ESQUEMA, 'utf8')); } finally { await prueba.end(); }

    let env = fs.readFileSync(ENV, 'utf8');
    for (const [k, v] of [['PLANO_DB_USER', USUARIO], ['PLANO_DB_PASSWORD', clave]]) {
        const linea = new RegExp(`^[ \\t]*${k}[ \\t]*=.*$`, 'm');
        env = linea.test(env) ? env.replace(linea, `${k}=${v}`) : env.replace(/\s*$/, `\n${k}=${v}\n`);
    }
    fs.writeFileSync(ENV + '.tmp', env, { mode: 0o600 });
    fs.renameSync(ENV + '.tmp', ENV);
    console.log(`\n  Listo: el visor ahora entra a la base con el usuario ${USUARIO}.`);
    console.log('  La contraseña se generó sola y quedó en servidor/.env. Reiniciá el visor para que la tome.');
    console.log('  La de postgres ya no está en ese archivo: guardala aparte, hace falta para administrar PostgreSQL.\n');
}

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
            await cli.query(fs.readFileSync(ESQUEMA, 'utf8'));
            console.log('\n  Esquema creado/actualizado en la base del plano.\n');
            return;
        }

        if (args.includes('--crear-usuario')) return await crearUsuario(cli);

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

        const ap = await imp.aplicar(cli, loteId, {
            confirmar: args.includes('--confirmar') ? args[args.indexOf('--confirmar') + 1] : null,
            usuario: 'línea de comandos'
        });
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
