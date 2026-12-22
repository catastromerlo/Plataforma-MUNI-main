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

// Errores que la persona puede resolver. El panel los devuelve con su código
// HTTP y el texto tal cual; el resto son fallas de la base.
class ErrorDeCarga extends Error {
    constructor(mensaje, codigo, datos) {
        super(mensaje);
        this.codigo = codigo;
        this.datos = datos;
    }
}

// Corre fn en una transacción que nadie más puede intercalar. Dos personas
// simulando o aplicando a la vez hacen cola en vez de pisarse el borrador.
async function enExclusiva(cli, fn) {
    await cli.query('BEGIN');
    try {
        await cli.query('LOCK TABLE staging IN ACCESS EXCLUSIVE MODE');
        const r = await fn();
        await cli.query('COMMIT');
        return r;
    } catch (err) {
        await cli.query('ROLLBACK');
        throw err;
    }
}

// Carga el GeoJSON (ya parseado) en la tabla staging. Devuelve el conteo.
async function cargarStaging(cli, geojson, loteId) {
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
            filas.push(`($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4}, ${geomSql}, huella_geom(${geomSql}), $${n + 5}, ${Number(loteId)})`);
            valores.push(JSON.stringify(f.geometry), i + j, nro, nro, nom, JSON.stringify(props));
            n += 6;
            cargados++;
        }
        if (filas.length === 0) continue;
        await cli.query(
            'INSERT INTO staging (fid, clave_norm, nro_renta, nomencla, geom, hash_geom, props, lote) VALUES ' + filas.join(', '),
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

// Un plano semanal toca unas pocas parcelas. Por encima de estos números lo más
// probable es que el archivo esté incompleto o le falten los bloques con datos.
const LIMITE_MINIMO = 20;
const LIMITE_PORCENTAJE = 1;

async function revisarDelta(cli, tabla) {
    const { rows: [n] } = await cli.query(
        `SELECT count(*) FILTER (WHERE d.vid IS NOT NULL)::int AS vigentes,
                count(*) FILTER (WHERE d.estado = 'baja')::int AS bajas,
                count(*) FILTER (WHERE d.sfid IS NOT NULL AND s.nro_renta IS NULL AND v.nro_renta IS NOT NULL)::int AS pierden
           FROM ${tabla} d
           LEFT JOIN staging s ON s.fid = d.sfid
           LEFT JOIN parcela_version v ON v.id = d.vid`
    );
    const limite = Math.max(LIMITE_MINIMO, Math.floor(n.vigentes * LIMITE_PORCENTAJE / 100));
    const alertas = [];
    if (n.bajas > limite) {
        alertas.push({ tipo: 'bajas', n: n.bajas, texto: `Se darían de baja ${n.bajas} de ${n.vigentes} parcelas. Lo más probable es que el plano esté incompleto.` });
    }
    if (n.pierden > limite) {
        alertas.push({ tipo: 'sin_padron', n: n.pierden, texto: `${n.pierden} parcelas perderían su padrón. Lo más probable es que al plano le falten los bloques con los datos.` });
    }
    return alertas;
}

// Lo que hay que escribir para aplicar un plano con alertas: el número que se
// está aceptando perder. Así no alcanza con apretar "sí" sin leer.
function numeroAConfirmar(alertas) {
    return alertas.length ? Math.max(...alertas.map((a) => a.n)) : null;
}

// Simula: qué cambiaría si se aplicara este lote. No modifica nada.
async function simular(cli, loteId) {
    await cli.query('DROP TABLE IF EXISTS _sim');
    await cli.query(`CREATE TEMP TABLE _sim ON COMMIT DROP AS SELECT * FROM calcular_delta(${Number(loteId)})`);
    const { rows } = await cli.query(
        'SELECT estado, count(*)::int AS n, count(*) FILTER (WHERE revisar)::int AS rev FROM _sim GROUP BY estado'
    );
    const por = Object.fromEntries(rows.map((r) => [r.estado, r.n]));
    const alertas = await revisarDelta(cli, '_sim');
    return {
        altas: por.alta || 0,
        cambios_forma: por.cambio_forma || 0,
        cambios_datos: por.cambio_datos || 0,
        sin_cambio: por.sin_cambio || 0,
        bajas: por.baja || 0,
        para_revisar: rows.reduce((a, r) => a + r.rev, 0),
        alertas,
        confirmar: numeroAConfirmar(alertas)
    };
}

// Paso completo de simular: registra el lote, carga el borrador y calcula el
// delta. Los lotes simulados antes y nunca aplicados se borran: su borrador
// se acaba de reemplazar, así que ya no se pueden aplicar.
async function prepararLote(cli, { archivo, contenido, geojson }) {
    return enExclusiva(cli, async () => {
        await cli.query('DELETE FROM lote_import WHERE aplicado = false');
        const total = Array.isArray(geojson.features) ? geojson.features.length : 0;
        const loteId = await registrarLote(cli, { archivo, contenido, total });
        const carga = await cargarStaging(cli, geojson, loteId);
        if (!carga.cargados) throw new ErrorDeCarga('El archivo no trae ninguna parcela.', 400);
        return { loteId, carga, delta: await simular(cli, loteId) };
    });
}

// Aplica el lote: o entra todo o nada. Si el plano tiene alertas, exige que
// `confirmar` sea el número que se mostró al simular.
async function aplicar(cli, loteId, { confirmar } = {}) {
    return enExclusiva(cli, async () => {
        const { rows: [lote] } = await cli.query('SELECT aplicado FROM lote_import WHERE id = $1', [loteId]);
        if (!lote) throw new ErrorDeCarga('Después de simular este plano se cargó otro. Volvé a simularlo para aplicarlo.', 409);
        if (lote.aplicado) throw new ErrorDeCarga('Este plano ya se aplicó.', 409);
        const { rows: [c] } = await cli.query('SELECT * FROM aplicar_delta($1)', [loteId]);
        // El control va sobre lo que se está por guardar, no sobre lo que se
        // simuló: si no se confirmó, el error deshace todo.
        const alertas = await revisarDelta(cli, '_delta');
        const necesario = numeroAConfirmar(alertas);
        if (necesario !== null && Number(confirmar) !== necesario) {
            throw new ErrorDeCarga(alertas.map((a) => a.texto).join(' '), 422, { alertas, confirmar: necesario });
        }
        return {
            altas: c.altas, bajas: c.bajas, cambios_forma: c.cambios_forma, cambios_datos: c.cambios_datos,
            sin_cambio: c.sin_cambio, para_revisar: c.para_revisar
        };
    }).catch((err) => {
        if (err.code === 'PL001') throw new ErrorDeCarga('Después de simular este plano se cargó otro. Volvé a simularlo para aplicarlo.', 409);
        throw err;
    });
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

// Una ocupa más de la mitad de la otra. Los vecinos que apenas se pisan no
// cuentan.
const SE_REEMPLAZAN = `ST_Area(ST_Intersection(o.geom, p.geom)) > 0.5 * LEAST(ST_Area(o.geom), ST_Area(p.geom))`;

// Historia completa de una parcela por padrón o nomenclatura. "viene_de" son
// las parcelas que se cerraron en la misma carga y ocupaban ese lugar: el
// origen de una subdivisión o de una unificación. "paso_a", lo contrario.
async function historiaParcela(cli, q) {
    const { rows } = await cli.query(
        `SELECT p.id, p.clave_norm, p.nro_renta, p.nomencla, p.lote_alta, p.lote_baja,
                p.vigente_hasta IS NULL AS vigente, p.vigente_desde, p.vigente_hasta,
                round(ST_Area(p.geom::geography)::numeric, 1) AS area_m2,
                (SELECT array_agg(DISTINCT coalesce(o.nro_renta, 'sin padrón')) FROM parcela_version o
                  WHERE o.lote_baja = p.lote_alta AND o.geom && p.geom
                    AND o.nro_renta IS DISTINCT FROM p.nro_renta
                    AND ${SE_REEMPLAZAN}) AS viene_de,
                (SELECT array_agg(DISTINCT coalesce(o.nro_renta, 'sin padrón')) FROM parcela_version o
                  WHERE o.lote_alta = p.lote_baja AND o.geom && p.geom
                    AND o.nro_renta IS DISTINCT FROM p.nro_renta
                    AND ${SE_REEMPLAZAN}) AS paso_a
           FROM parcela_version p
          WHERE p.nro_renta = $1 OR p.nomencla = $1
          ORDER BY p.id`,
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
    ErrorDeCarga, normalizarClave, prepararLote, aplicar, descartarLote,
    exportarVigentes, historialLotes, paraRevisar, historiaParcela, estado
};
