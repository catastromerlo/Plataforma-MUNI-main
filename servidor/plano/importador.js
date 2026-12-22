// ============================================================================
// LÓGICA DEL IMPORTADOR DEL PLANO  (compartida por el CLI y el panel web)
// ----------------------------------------------------------------------------
// Opera sobre un cliente de pg que recibe por parámetro. No abre ni cierra la
// conexión: eso lo maneja quien llama (herramientas/importar-plano.js o el
// panel de administración).
// ============================================================================
'use strict';

const crypto = require('crypto');

function normalizarClave(v) {
    const s = String(v == null ? '' : v).trim();
    return s === '' ? null : s;
}

function esPoligono(geometry) {
    return geometry && (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon');
}

// Carga el GeoJSON (ya parseado) en la tabla staging. Devuelve el conteo.
async function cargarStaging(cli, geojson) {
    const features = Array.isArray(geojson.features) ? geojson.features : [];
    await cli.query('TRUNCATE staging');

    let cargados = 0, descartados = 0;
    const LOTE = 500;
    for (let i = 0; i < features.length; i += LOTE) {
        const trozo = features.slice(i, i + LOTE);
        const filas = [];
        const valores = [];
        let n = 1;
        for (let j = 0; j < trozo.length; j++) {
            const f = trozo[j];
            if (!esPoligono(f.geometry)) { descartados++; continue; }
            const props = f.properties || {};
            const nro = normalizarClave(props.NRO_RENTA);
            const nom = normalizarClave(props.NOMENCLA);
            // ST_Force2D: el DWG suele traer una Z que no usamos. ST_MakeValid
            // arregla anillos mal cerrados. CollectionExtract(,3)+Multi deja solo
            // los polígonos como MultiPolygon.
            const geomSql = `ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Force2D(ST_GeomFromGeoJSON($${n}))), 3))`;
            filas.push(`($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4}, ${geomSql}, huella_geom(${geomSql}), $${n + 5})`);
            valores.push(JSON.stringify(f.geometry), i + j, nro, nro, nom, JSON.stringify(props));
            n += 6;
            cargados++;
        }
        if (filas.length === 0) continue;
        await cli.query(
            'INSERT INTO staging (fid, clave_norm, nro_renta, nomencla, geom, hash_geom, props) VALUES ' + filas.join(', '),
            valores
        );
    }
    return { total: features.length, cargados, descartados };
}

// Registra un lote (todavía sin aplicar). Devuelve su id.
async function registrarLote(cli, { archivo, contenido, total }) {
    const hash = crypto.createHash('sha256').update(contenido).digest('hex');
    const { rows: [lote] } = await cli.query(
        `INSERT INTO lote_import (archivo, hash_archivo, total_entrada) VALUES ($1, $2, $3) RETURNING id`,
        [archivo, hash, total]
    );
    return lote.id;
}

// Simula: qué cambiaría si se aplicara este lote. No modifica nada.
async function simular(cli, loteId) {
    const { rows } = await cli.query(
        `SELECT estado, count(*)::int AS n, count(*) FILTER (WHERE revisar)::int AS rev
           FROM calcular_delta($1) GROUP BY estado`,
        [loteId]
    );
    const por = Object.fromEntries(rows.map((r) => [r.estado, r.n]));
    return {
        altas: por.alta || 0,
        cambios_forma: por.cambio_forma || 0,
        cambios_datos: por.cambio_datos || 0,
        sin_cambio: por.sin_cambio || 0,
        bajas: por.baja || 0,
        para_revisar: rows.reduce((a, r) => a + r.rev, 0)
    };
}

// Aplica el lote dentro de una transacción. Devuelve los conteos.
async function aplicar(cli, loteId) {
    await cli.query('BEGIN');
    try {
        const { rows: [c] } = await cli.query('SELECT * FROM aplicar_delta($1)', [loteId]);
        await cli.query('COMMIT');
        return {
            altas: c.altas, bajas: c.bajas, cambios_forma: c.cambios_forma, cambios_datos: c.cambios_datos,
            sin_cambio: c.sin_cambio, para_revisar: c.para_revisar
        };
    } catch (err) {
        await cli.query('ROLLBACK');
        throw err;
    }
}

// Borra un lote simulado que no se aplicó (para no dejar basura).
async function descartarLote(cli, loteId) {
    await cli.query('DELETE FROM lote_import WHERE id = $1 AND aplicado = false', [loteId]);
}

// Exporta el plano vigente. El visor usa dos archivos: los polígonos y los
// puntos con las claves. Los dos salen de la misma fila, así nunca quedan de
// semanas distintas. Un plano cargado sin PUNTOS (el formato viejo) devuelve
// la lista de puntos vacía.
async function exportarVigentes(cli) {
    const { rows } = await cli.query(
        `SELECT jsonb_build_object(
                  'type','Feature',
                  'geometry', ST_AsGeoJSON(geom, 7)::jsonb,
                  'properties', (props - 'PUNTOS') || jsonb_build_object('NRO_RENTA', nro_renta, 'NOMENCLA', nomencla)
                ) AS feature,
                CASE WHEN props ? 'ENCIMADO' THEN NULL ELSE props->'PUNTOS' END AS puntos
           FROM parcela_vigente ORDER BY id`
    );
    return {
        parcelas: rows.map((r) => r.feature),
        puntos: rows.flatMap((r) => r.puntos || []).map(({ c, p }) => ({
            type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: p
        }))
    };
}

async function historialLotes(cli) {
    const { rows } = await cli.query(
        `SELECT id, archivo, creado_en, aplicado, aplicado_en,
                total_entrada, altas, bajas, cambios_forma, cambios_datos, sin_cambio, para_revisar
           FROM lote_import WHERE aplicado = true ORDER BY id DESC LIMIT 100`
    );
    return rows;
}

// "Para revisar" estable: parcelas vigentes sin clave (NRO_RENTA). Son las que
// hay que completar o avisarle a Catastro.
async function paraRevisar(cli) {
    const { rows } = await cli.query(
        `SELECT id, nomencla, lote_alta, vigente_desde
           FROM parcela_version
          WHERE vigente_hasta IS NULL AND clave_norm IS NULL
          ORDER BY id LIMIT 500`
    );
    return rows;
}

// Historia completa de una parcela por padrón o nomenclatura.
async function historiaParcela(cli, q) {
    const { rows } = await cli.query(
        `SELECT id, clave_norm, nro_renta, nomencla, lote_alta, lote_baja,
                vigente_hasta IS NULL AS vigente, vigente_desde, vigente_hasta,
                round(ST_Area(geom::geography)::numeric, 1) AS area_m2
           FROM parcela_version
          WHERE nro_renta = $1 OR nomencla = $1
          ORDER BY id`,
        [String(q).trim()]
    );
    return rows;
}

async function estado(cli) {
    const { rows: [r] } = await cli.query(
        `SELECT
            (SELECT count(*) FROM parcela_vigente)::int AS vigentes,
            (SELECT count(*) FROM parcela_version)::int AS versiones,
            (SELECT count(*) FROM lote_import WHERE aplicado)::int AS cargas,
            (SELECT count(*) FROM parcela_vigente WHERE clave_norm IS NULL)::int AS revisar,
            (SELECT to_char(max(aplicado_en), 'DD/MM/YYYY') FROM lote_import WHERE aplicado) AS ultima_carga`
    );
    return r;
}

module.exports = {
    normalizarClave, cargarStaging, registrarLote, simular, aplicar, descartarLote,
    exportarVigentes, historialLotes, paraRevisar, historiaParcela, estado
};
