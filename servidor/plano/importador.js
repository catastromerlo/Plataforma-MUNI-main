// ============================================================================
// LÓGICA DEL IMPORTADOR DEL PLANO  (compartida por el CLI y el panel web)
// ----------------------------------------------------------------------------
// Opera sobre un cliente de pg que recibe por parámetro. No abre ni cierra la
// conexión: eso lo maneja quien llama (herramientas/importar-plano.js o el
// panel de administración).
// ============================================================================
'use strict';

const crypto = require('crypto');
const fs = require('fs');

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
        alertas.push({ tipo: 'bajas', n: n.bajas, texto: `Se darían de baja ${n.bajas.toLocaleString('es-AR')} de ${n.vigentes.toLocaleString('es-AR')} parcelas. Lo más probable es que el plano esté incompleto.` });
    }
    if (n.pierden > limite) {
        alertas.push({ tipo: 'sin_padron', n: n.pierden, texto: `${n.pierden.toLocaleString('es-AR')} parcelas perderían su padrón. Lo más probable es que al plano le falten los bloques con los datos.` });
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

// Qué parcelas son las que cambian, para poder mirarlas antes de aplicar.
// Hasta 200 de cada tipo: más que eso ya no se lee de a una.
const TOPE_DETALLE = 200;
async function detallar(cli) {
    const { rows } = await cli.query(
        `SELECT tipo, padron, nomencla, padron_antes, nomencla_antes, ST_Y(p) AS lat, ST_X(p) AS lng
           FROM (SELECT x.tipo, row_number() OVER (PARTITION BY x.tipo ORDER BY coalesce(s.nomencla, v.nomencla), d.vid, d.sfid) AS orden,
                        CASE WHEN d.sfid IS NULL THEN v.nro_renta ELSE s.nro_renta END AS padron,
                        CASE WHEN d.sfid IS NULL THEN v.nomencla ELSE s.nomencla END AS nomencla,
                        v.nro_renta AS padron_antes, v.nomencla AS nomencla_antes,
                        ST_PointOnSurface(coalesce(s.geom, v.geom)) AS p
                   FROM _sim d
                   LEFT JOIN staging s ON s.fid = d.sfid
                   LEFT JOIN parcela_version v ON v.id = d.vid,
                        LATERAL (SELECT d.estado AS tipo WHERE d.estado <> 'sin_cambio'
                                 UNION ALL SELECT 'revisar' WHERE d.revisar) x) y
          WHERE orden <= ${TOPE_DETALLE}
          ORDER BY tipo, orden`
    );
    const detalle = {};
    for (const { tipo, ...fila } of rows) (detalle[tipo] ||= []).push(fila);
    return detalle;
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
        const delta = await simular(cli, loteId);
        return { loteId, carga, delta, detalle: await detallar(cli) };
    });
}

// Aplica el lote: o entra todo o nada. Si el plano tiene alertas, exige que
// `confirmar` sea el número que se mostró al simular.
async function aplicar(cli, loteId, { confirmar, usuario } = {}) {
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
        await cli.query('UPDATE lote_import SET aplicado_por = $2 WHERE id = $1', [loteId, usuario || null]);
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
        `SELECT id, archivo, creado_en, aplicado, aplicado_en, aplicado_por, publicado_en,
                total_entrada, altas, bajas, cambios_forma, cambios_datos, sin_cambio, para_revisar
           FROM lote_import WHERE aplicado = true ORDER BY id DESC LIMIT 100`
    );
    return rows;
}

// Deja en el visor el plano vigente. Primero escribe los dos archivos al lado
// y recién después los cambia de nombre: nadie llega a leer uno por la mitad.
async function publicar(cli, { parcelas: rutaParcelas, puntos: rutaPuntos }) {
    const { parcelas, puntos } = await exportarVigentes(cli);
    if (!parcelas.length) throw new ErrorDeCarga('La base no tiene ninguna parcela vigente. No se tocó el mapa.', 409);
    if (!puntos.length) throw new ErrorDeCarga('El plano vigente no trae los puntos con las claves. Hay que volver a cargarlo desde el DXF. No se tocó el mapa.', 409);
    const rutas = [[rutaParcelas, parcelas], [rutaPuntos, puntos]].map(([ruta, features]) => {
        fs.writeFileSync(ruta + '.tmp', JSON.stringify({ type: 'FeatureCollection', features }));
        return ruta;
    });
    for (const ruta of rutas) fs.renameSync(ruta + '.tmp', ruta);
    await cli.query(`UPDATE lote_import SET publicado_en = now()
                      WHERE id = (SELECT max(id) FROM lote_import WHERE aplicado)`);
    return { parcelas: parcelas.length, puntos: puntos.length };
}

// Lo que cambió en una carga, como GeoJSON para pintarlo en el mapa. La primera
// carga no cuenta como cambio: ahí todo es alta.
async function cambiosDelPlano(cli, loteId) {
    const { rows: lotes } = await cli.query(
        `SELECT id, aplicado_en AS fecha, altas, bajas, cambios_forma, cambios_datos
           FROM lote_import
          WHERE aplicado AND id > (SELECT min(id) FROM lote_import WHERE aplicado)
            AND altas + bajas + cambios_forma + cambios_datos > 0
          ORDER BY id DESC LIMIT 20`
    );
    const lote = lotes.find((l) => Number(l.id) === Number(loteId)) || lotes[0];
    if (!lote) return { lotes: [], lote: null, features: [] };
    const { rows } = await cli.query(
        `SELECT jsonb_build_object('type', 'Feature',
                    'geometry', ST_AsGeoJSON(geom, 6)::jsonb,
                    'properties', jsonb_build_object('tipo', tipo, 'padron', nro_renta, 'nomencla', nomencla)) AS f
           FROM (SELECT geom, nro_renta, nomencla, motivo_alta AS tipo FROM parcela_version WHERE lote_alta = $1
                 UNION ALL
                 SELECT geom, nro_renta, nomencla, 'baja' FROM parcela_version WHERE lote_baja = $1 AND motivo_baja = 'baja') x
          ORDER BY tipo = 'baja' DESC, ST_Area(geom) DESC`,
        [lote.id]
    );
    return { lotes, lote: lote.id, features: rows.map((r) => r.f) };
}

// ----------------------------------------------------------------------------
// Para revisar: lo que parece raro en el plano vigente. No todo es un error (un
// cantero no lleva padrón), por eso cada caso se puede marcar como que está bien.
// Las propiedades horizontales reconocidas (UNIDADES) no cuentan como problema.
// ----------------------------------------------------------------------------
const SQL_PROBLEMAS = `
WITH v AS (
    SELECT id, nro_renta, nomencla, geom, hash_geom, props, ST_Area(geom::geography) AS area
      FROM parcela_version WHERE vigente_hasta IS NULL
),
con_numero AS (
    SELECT * FROM v WHERE nro_renta ~ '-.*[0-9]' AND NOT props ? 'ENCIMADO'
),
casos AS (
    SELECT id, CASE WHEN 4 * pi() * area / GREATEST(ST_Perimeter(geom::geography) ^ 2, 0.01) < 0.3
                    THEN 'franja' ELSE 'sin_padron' END AS tipo, '' AS detalle
      FROM v WHERE nro_renta IS NULL
    UNION ALL
    SELECT id, 'padron_incompleto', 'Dice "' || nro_renta || '"'
      FROM v WHERE nro_renta IS NOT NULL AND (nro_renta !~ '-.*[0-9]' OR nro_renta ~ '[[:space:]]')
    UNION ALL
    SELECT c.id, 'padron_repetido', 'También está en ' || (n - 1) || CASE WHEN n = 2 THEN ' parcela más' ELSE ' parcelas más' END
      FROM con_numero c JOIN (SELECT nro_renta, count(*) AS n FROM con_numero GROUP BY 1 HAVING count(*) > 1) r USING (nro_renta)
    UNION ALL
    SELECT c.id, 'nomenclatura_repetida', 'También la tiene ' || (SELECT string_agg(DISTINCT o.nro_renta, ', ') FROM v o
                WHERE o.nomencla = c.nomencla AND o.nro_renta <> c.nro_renta AND NOT o.props ? 'ENCIMADO')
      FROM v c JOIN (SELECT nomencla FROM v WHERE nomencla IS NOT NULL AND NOT props ? 'ENCIMADO'
                      GROUP BY 1 HAVING count(DISTINCT nro_renta) > 1) r USING (nomencla)
     WHERE c.nro_renta IS NOT NULL AND NOT c.props ? 'ENCIMADO'
    UNION ALL
    SELECT id, 'nomenclatura_rara', CASE WHEN nomencla IS NULL THEN 'Le falta la nomenclatura'
                ELSE 'Tiene ' || length(nomencla) || ' caracteres, van 22' END
      FROM v WHERE nro_renta IS NOT NULL AND length(coalesce(nomencla, '')) <> 22
    UNION ALL
    SELECT id, 'varias_claves', 'Hay ' || ((props->>'CLAVES_EXTRA')::int + 1) || ' bloques con datos en un solo contorno'
      FROM v WHERE props ? 'CLAVES_EXTRA'
    UNION ALL
    SELECT id, 'encimada', 'Queda encima de ' || string_agg(otra, ', ')
      FROM (SELECT a.id, coalesce(b.nro_renta, 'un contorno sin padrón') AS otra
              -- Va contra la tabla, y no contra v, para aprovechar su índice espacial.
              FROM parcela_version a JOIN parcela_version b
                ON a.geom && b.geom AND a.id <> b.id
               AND (ST_Area(a.geom), b.id) < (ST_Area(b.geom), a.id)
             WHERE a.vigente_hasta IS NULL AND b.vigente_hasta IS NULL
               AND ST_Area(ST_Intersection(a.geom, b.geom)::geography) > GREATEST(10, 0.05 * ST_Area(a.geom::geography))) e
     GROUP BY id
)
SELECT c.tipo, c.detalle, v.nro_renta, v.nomencla, v.hash_geom AS huella, round(v.area::numeric)::int AS area_m2,
       ST_Y(p) AS lat, ST_X(p) AS lng
  FROM casos c JOIN v USING (id), LATERAL ST_PointOnSurface(v.geom) p
 ORDER BY v.nomencla NULLS LAST, v.nro_renta, v.id`;

// El cálculo tarda un par de segundos y solo cambia cuando entra un plano.
let problemasEnMemoria = { lote: null, casos: null };


// "Para revisar" estable: parcelas vigentes sin clave (NRO_RENTA). Son las que
// hay que completar o avisarle a Catastro.
async function paraRevisar(cli) {
    const { rows: [{ lote }] } = await cli.query('SELECT max(id) AS lote FROM lote_import WHERE aplicado');
    if (!problemasEnMemoria.casos || problemasEnMemoria.lote !== lote) {
        problemasEnMemoria = { lote, casos: (await cli.query(SQL_PROBLEMAS)).rows };
    }
    const { rows } = await cli.query('SELECT huella, tipo, estado, nota, usuario FROM revision');
    const hechas = new Map(rows.map((r) => [r.huella + r.tipo, r]));
    return problemasEnMemoria.casos.map((c) => {
        const r = hechas.get(c.huella + c.tipo);
        return r ? { ...c, estado: r.estado, nota: r.nota, usuario: r.usuario } : c;
    });
}

// Marca un caso como revisado. Sin estado, lo vuelve a dejar pendiente.
async function guardarRevision(cli, { huella, tipo, estado: est, nota, usuario }) {
    if (!est) {
        await cli.query('DELETE FROM revision WHERE huella = $1 AND tipo = $2', [huella, tipo]);
        return;
    }
    await cli.query(
        `INSERT INTO revision (huella, tipo, estado, nota, usuario) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (huella, tipo) DO UPDATE SET estado = $3, nota = $4, usuario = $5, fecha = now()`,
        [huella, tipo, est, nota || null, usuario || null]
    );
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
                ST_Y(ST_PointOnSurface(p.geom)) AS lat, ST_X(ST_PointOnSurface(p.geom)) AS lng,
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
            (SELECT to_char(max(aplicado_en), 'DD/MM/YYYY') FROM lote_import WHERE aplicado) AS ultima_carga,
            (SELECT to_char(max(publicado_en), 'DD/MM/YYYY') FROM lote_import) AS ultima_publicacion,
            EXISTS (SELECT 1 FROM lote_import WHERE aplicado AND altas + bajas + cambios_forma + cambios_datos > 0
                       AND id > coalesce((SELECT max(id) FROM lote_import WHERE publicado_en IS NOT NULL), 0)) AS falta_publicar`
    );
    return r;
}

module.exports = {
    ErrorDeCarga, normalizarClave, prepararLote, aplicar, descartarLote,
    exportarVigentes, publicar, historialLotes, cambiosDelPlano, paraRevisar, guardarRevision, historiaParcela, estado
};
