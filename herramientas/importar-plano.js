#!/usr/bin/env node
/* eslint-disable no-console */
// ============================================================================
// IMPORTADOR DEL PLANO A LA BASE PostGIS
// ----------------------------------------------------------------------------
// Toma el GeoJSON de parcelas (el mismo que se exporta del AutoCAD de Catastro),
// lo carga en la tabla `staging` y compara contra lo que ya está vigente. Por
// defecto SOLO muestra el informe de qué cambiaría: no toca nada.
//
//   node herramientas/importar-plano.js <archivo.json>            simula (no guarda)
//   node herramientas/importar-plano.js <archivo.json> --aplicar  guarda el cambio
//   node herramientas/importar-plano.js --init                    crea el esquema
//
// La clave de emparejamiento sale de NRO_RENTA (atributo de bloque del DWG).
// Cuando un polígono no la trae o la trae repetida, se empareja por geometría
// (ver servidor/plano/esquema.sql).
//
// CÓDIGO DE SALIDA
//   0 = ok   1 = error   2 = archivo inválido   3 = base no configurada
// ============================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// db.js (lado servidor) carga servidor/.env y resuelve pg/dotenv desde
// servidor/node_modules, así este script no depende de dónde esté instalado.
const { pool, configurada } = require('../servidor/plano/db');

// --- Normalización de la clave: misma regla que usa el visor para el padrón.
function normalizarClave(v) {
    const s = String(v == null ? '' : v).trim();
    return s === '' ? null : s;
}

// --- Convierte una geometría GeoJSON (Polygon o MultiPolygon) a texto WKT-ish
//     que PostGIS lee con ST_GeomFromGeoJSON. Se la pasamos tal cual y dejamos
//     que PostGIS la valide y la lleve a MultiPolygon.
function geojsonGeom(geometry) {
    if (!geometry) return null;
    const t = geometry.type;
    if (t !== 'Polygon' && t !== 'MultiPolygon') return null;
    return JSON.stringify(geometry);
}

async function cargarStaging(cli, archivoPath) {
    const crudo = fs.readFileSync(archivoPath);
    const hashArchivo = crypto.createHash('sha256').update(crudo).digest('hex');
    const datos = JSON.parse(crudo.toString('utf8'));
    const features = Array.isArray(datos.features) ? datos.features : [];

    await cli.query('TRUNCATE staging');

    let cargados = 0, descartados = 0;
    // Inserta de a lotes para no armar una query gigante.
    const LOTE = 500;
    for (let i = 0; i < features.length; i += LOTE) {
        const trozo = features.slice(i, i + LOTE);
        const valores = [];
        const filas = [];
        let n = 1;
        for (let j = 0; j < trozo.length; j++) {
            const f = trozo[j];
            const geo = geojsonGeom(f.geometry);
            if (!geo) { descartados++; continue; }
            const props = f.properties || {};
            const nro = normalizarClave(props.NRO_RENTA);
            const nom = normalizarClave(props.NOMENCLA);
            // ST_Force2D: el DWG suele traer una coordenada Z (altura) que no
            // usamos y que no entra en una columna 2D. ST_MakeValid arregla
            // anillos mal cerrados o cruzados. ST_CollectionExtract(...,3) + Multi
            // se queda solo con los polígonos y los deja como MultiPolygon.
            const geomSql = `ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Force2D(ST_GeomFromGeoJSON($${n}))), 3))`;
            filas.push(
                `($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4}, ${geomSql}, huella_geom(${geomSql}), $${n + 5})`
            );
            valores.push(geo, i + j, nro, nro, nom, JSON.stringify(props));
            n += 6;
            cargados++;
        }
        if (filas.length === 0) continue;
        await cli.query(
            'INSERT INTO staging (fid, clave_norm, nro_renta, nomencla, geom, hash_geom, props) VALUES ' +
            filas.join(', '),
            valores
        );
    }
    return { hashArchivo, total: features.length, cargados, descartados };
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
        // Exporta el plano vigente a un GeoJSON con la misma forma que el que
        // consume el visor (NRO_RENTA + NOMENCLA + el resto de props). Sirve
        // para comprobar que la base reproduce el archivo, y como fuente para
        // que el servidor arme el GeoJSON desde PostGIS.
        if (args.includes('--exportar')) {
            const salida = args[args.indexOf('--exportar') + 1];
            if (!salida) { console.error('\n  Falta la ruta de salida.\n'); process.exit(2); }
            const { rows } = await cli.query(
                `SELECT jsonb_build_object(
                          'type', 'Feature',
                          'geometry', ST_AsGeoJSON(geom, 7)::jsonb,
                          'properties', props || jsonb_build_object('NRO_RENTA', nro_renta, 'NOMENCLA', nomencla)
                        ) AS feature
                   FROM parcela_vigente`
            );
            const fc = { type: 'FeatureCollection', features: rows.map((r) => r.feature) };
            fs.writeFileSync(path.resolve(salida), JSON.stringify(fc));
            console.log(`\n  Exportadas ${rows.length} parcelas vigentes a ${salida}\n`);
            return;
        }

        if (args.includes('--init')) {
            const sql = fs.readFileSync(path.join(__dirname, '..', 'servidor', 'plano', 'esquema.sql'), 'utf8');
            await cli.query(sql);
            console.log('\n  Esquema creado/actualizado en la base del plano.\n');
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
        const info = await cargarStaging(cli, archivoPath);
        console.log(`  ${info.cargados} polígonos cargados en staging` +
            (info.descartados ? `  (${info.descartados} descartados por geometría inválida)` : ''));

        // Registra el lote (todavía no aplicado).
        const { rows: [lote] } = await cli.query(
            `INSERT INTO lote_import (archivo, hash_archivo, total_entrada)
             VALUES ($1, $2, $3) RETURNING id`,
            [path.basename(archivoPath), info.hashArchivo, info.total]
        );

        // Simulación: siempre se calcula y se muestra. Se vuelca a una tabla
        // temporal para no recalcular el emparejamiento en cada conteo.
        await cli.query('CREATE TEMP TABLE _sim AS SELECT * FROM calcular_delta($1)', [lote.id]);
        const { rows: resumen } = await cli.query(
            `SELECT estado, count(*)::int AS n, count(*) FILTER (WHERE revisar)::int AS rev
               FROM _sim GROUP BY estado`
        );
        const por = Object.fromEntries(resumen.map((r) => [r.estado, r.n]));
        const revisar = resumen.reduce((a, r) => a + r.rev, 0);
        console.log('\n  ── Qué cambiaría ─────────────────────────────');
        console.log(`     Altas (parcelas nuevas):      ${por.alta || 0}`);
        console.log(`     Cambios de forma:             ${por.cambio_forma || 0}`);
        console.log(`     Sin cambios:                  ${por.sin_cambio || 0}`);
        console.log(`     Bajas (ya no vienen):         ${por.baja || 0}`);
        console.log(`     Para revisar (a mano):        ${revisar}`);
        console.log('  ──────────────────────────────────────────────');
        await cli.query('DROP TABLE _sim');

        if (!aplicar) {
            console.log('\n  SIMULACIÓN: no se guardó nada. Para aplicar:');
            console.log(`    node herramientas/importar-plano.js "${archivo}" --aplicar\n`);
            // El lote simulado no sirve: se borra para no dejar basura.
            await cli.query('DELETE FROM lote_import WHERE id = $1', [lote.id]);
            return;
        }

        await cli.query('BEGIN');
        const { rows: [ap] } = await cli.query('SELECT * FROM aplicar_delta($1)', [lote.id]);
        await cli.query('COMMIT');
        console.log('\n  ✅ Aplicado.');
        console.log(`     altas ${ap.altas} · bajas ${ap.bajas} · cambios ${ap.cambios_forma} · ` +
            `sin cambio ${ap.sin_cambio} · para revisar ${ap.para_revisar}\n`);
    } catch (err) {
        try { await cli.query('ROLLBACK'); } catch (_) { /* no había transacción */ }
        console.error('\n  Error:', err.message, '\n');
        process.exitCode = 1;
    } finally {
        cli.release();
        await pool().end();
    }
}

main();
