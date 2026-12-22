// ============================================================================
// CONSULTAS SOBRE LA COPIA DE RENTA
// ----------------------------------------------------------------------------
// Las mismas rutas y respuestas que las consultas en vivo de server.js, leyendo
// de la copia diaria. Si se cambia una consulta allá, hay que cambiarla acá:
// herramientas/verificar-copia.js compara las dos y avisa si difieren.
// ============================================================================
'use strict';

const { pool } = require('./db');
const copia = require('./copia-renta');

const texto = (v, largo = 100) => String(v || '').trim().slice(0, largo);
const filas = async (consulta, valores) => (await pool().query(consulta, valores)).rows;

/** Arma "$1, $2..." a medida que se agregan valores. */
function parametros() {
    const valores = [];
    return { valores, poner: (v) => '$' + valores.push(v) };
}

function condicionDeRangos(rangos, columna, poner) {
    return rangos.map((r) => '(' + [
        r.minimo === null ? null : `${columna} ${r.minimoExclusivo ? '>' : '>='} ${poner(r.minimo)}::float8`,
        r.maximo === null ? null : `${columna} ${r.maximoInclusivo ? '<=' : '<'} ${poner(r.maximo)}::float8`
    ].filter(Boolean).join(' AND ') + ')');
}

const enCasos = (condiciones) => `CASE ${condiciones.map((c, i) => `WHEN ${c} THEN ${i + 1}`).join(' ')} END`;

async function ficha(padron, nomenclatura) {
    // Todo en una sola consulta: si justo entra una copia nueva, la ficha no
    // mezcla datos de dos días.
    const [r] = await filas(`
        SELECT (SELECT datos FROM renta_frente WHERE padron_k = $1 ORDER BY orden LIMIT 1) AS frente,
               (SELECT json_agg(datos ORDER BY orden) FROM renta_titular WHERE nomencla_k = $2) AS titulares,
               (SELECT json_agg(datos ORDER BY orden) FROM renta_titular WHERE $3 AND padron_k = $1) AS por_padron,
               (SELECT datos FROM renta_padron WHERE padron_k = $1 ORDER BY orden LIMIT 1) AS padron,
               (SELECT datos FROM renta_cuenta WHERE padron_k = $1 ORDER BY orden LIMIT 1) AS cuenta`,
    [copia.clave(padron), copia.clave(nomenclatura), copia.PH_TITULAR_POR_PADRON]);

    const titulares = r.titulares || r.por_padron || [];
    return {
        ...r.frente, ...titulares[0], ...r.padron, ...r.cuenta,
        TITULARES: titulares,
        CANTIDAD_TITULARES: titulares.length
    };
}

function montar(app, express, { MAX_ROWS, validarRangos }) {
    const ruta = (metodo, direccion, ...resto) => {
        const atender = resto.pop();
        app[metodo](direccion, ...resto, async (req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            try {
                const actual = await copia.ultima();
                if (!actual) return res.status(503).json({ error: 'Todavía no hay una copia de los datos de Renta.' });
                if (actual.prueba) res.setHeader('X-Datos-De-Prueba', 'true');
                await atender(req, res, actual);
            } catch (err) {
                console.error(`❌ Error al leer la copia de Renta (${direccion}):`, err.message);
                res.status(503).json({ error: 'La copia de los datos de Renta no está disponible en este momento.' });
            }
        });
    };

    const responderLista = (res, lista) => {
        if (lista.length >= MAX_ROWS) res.setHeader('X-Resultado-Recortado', String(MAX_ROWS));
        res.json(lista);
    };

    ruta('get', '/api/superficie', async (req, res) => {
        let min = parseFloat(req.query.min) || 0;
        let max = parseFloat(req.query.max) || 999999999;
        if (min > max) [min, max] = [max, min];
        res.json(await filas(`
            SELECT padron AS "PADRON", nomencla AS "NOMENCLA", sup_ter AS "SUP_TER"
              FROM renta_padron WHERE activo AND sup_ter >= $1 AND sup_ter <= $2
             GROUP BY 1, 2, 3 ORDER BY min(orden) LIMIT $3`, [min, max, MAX_ROWS]));
    });

    ruta('get', '/api/edificacion', async (req, res) => {
        const tipo = texto(req.query.tipo);
        if (!tipo) return res.status(400).json({ error: 'El parámetro tipo es requerido.' });
        res.json(await filas(`
            SELECT padron AS "PADRON", nomencla AS "NOMENCLA", datos->>'BAL_EDIF' AS "BAL_EDIF"
              FROM renta_padron WHERE activo AND strpos(bal_edif_k, $1) > 0
             GROUP BY 1, 2, 3 ORDER BY min(orden) LIMIT $2`, [copia.clave(tipo), MAX_ROWS]));
    });

    ruta('get', '/api/catastro', async (req, res, actual) => {
        const padron = texto(req.query.padron);
        if (!padron) return res.status(400).json({ error: 'El padrón (NRO_RENTA) es requerido.' });
        res.json({
            ...await ficha(padron, texto(req.query.nomenclatura)),
            ...(actual.prueba ? { _DEMO: true } : {}),
            _COPIA: { fecha: actual.fecha, atrasada: actual.atrasada }
        });
    });

    ruta('get', '/api/filtrar', async (req, res) => {
        const { valores, poner } = parametros();
        const condiciones = ['p.activo'];
        for (const [nombre, comparacion] of [['supMin', 'p.sup_ter >='], ['supMax', 'p.sup_ter <='], ['frenteMin', 'p.met_frente >='], ['frenteMax', 'p.met_frente <=']]) {
            const valor = parseFloat(req.query[nombre]);
            if (!isNaN(valor)) condiciones.push(`${comparacion} ${poner(valor)}::float8`);
        }
        const edificacion = texto(req.query.edificacion, 60);
        const barrio = texto(req.query.barrio, 80);
        const zona = texto(req.query.zonificacion, 80);
        if (edificacion) condiciones.push(`p.bal_edif_k = ${poner(copia.clave(edificacion))}`);
        if (barrio) condiciones.push(`p.barrio_k = ${poner(copia.clave(barrio))}`);
        if (zona) condiciones.push(`EXISTS (SELECT 1 FROM renta_frente z WHERE z.padron_k = p.padron_k AND z.zona_k = ${poner(copia.clave(zona))})`);

        responderLista(res, await filas(`
            SELECT s.padron AS "PADRON", s.nomencla AS "NOMENCLA", s.sup_ter AS "SUP_TER", s.met_frente AS "MET_FRENTE",
                   s.bal_edif AS "BAL_EDIF", s.barrio AS "BARRIO",
                   (SELECT zona FROM renta_frente f WHERE f.padron_k = s.padron_k ORDER BY f.orden LIMIT 1) AS "ZONIFICACION"
              FROM (SELECT p.padron, p.padron_k, p.nomencla, p.sup_ter, p.met_frente, p.bal_edif, p.barrio, min(p.orden) AS orden
                      FROM renta_padron p WHERE ${condiciones.join(' AND ')}
                     GROUP BY 1, 2, 3, 4, 5, 6, 7 ORDER BY min(p.orden) LIMIT ${poner(MAX_ROWS)}) s
             ORDER BY s.orden`, valores));
    });

    const enOrden = (lista) => lista.map((f) => f.valor).sort((a, b) => a.localeCompare(b, 'es'));

    ruta('get', '/api/opciones', async (req, res) => {
        const [zonas, barrios] = await Promise.all([
            filas("SELECT min(zona) AS valor FROM renta_frente WHERE zona <> '' GROUP BY zona_k"),
            filas("SELECT min(barrio) AS valor FROM renta_padron WHERE activo AND barrio <> '' GROUP BY barrio_k")
        ]);
        res.json({ zonificaciones: enOrden(zonas), barrios: enOrden(barrios) });
    });

    ruta('get', '/api/comercios/opciones', async (req, res) => {
        res.json({ rubros: enOrden(await filas("SELECT min(rubro) AS valor FROM renta_comercio WHERE rubro <> '' GROUP BY rubro_k")) });
    });

    ruta('get', '/api/comercios', async (req, res) => {
        const rubro = texto(req.query.rubro, 4000);
        if (!rubro) return res.status(400).json({ error: 'Debe seleccionar un rubro comercial.' });
        const lista = await filas("SELECT datos FROM renta_comercio WHERE rubro_k = $1 AND nomencla <> '' ORDER BY orden LIMIT $2", [copia.clave(rubro), MAX_ROWS]);
        responderLista(res, lista.map((f) => f.datos));
    });

    ruta('post', '/api/informe/superficies', express.json({ limit: '32kb' }), async (req, res) => {
        const padrones = req.body && req.body.padrones;
        if (!Array.isArray(padrones) || padrones.length === 0 || padrones.length > 200 ||
            padrones.some((p) => typeof p !== 'string' || !p.trim() || p.trim().length > 40)) {
            return res.status(400).json({ error: 'La lista de padrones del informe es inválida.' });
        }
        res.json(await filas(`
            SELECT DISTINCT padron AS "PADRON", nomencla AS "NOMENCLA", sup_ter AS "SUP_TER"
              FROM renta_padron WHERE padron_k = ANY($1)`, [padrones.map((p) => copia.clave(p.trim()))]));
    });

    ruta('post', '/api/informe/distribucion-zonas', express.json({ limit: '8kb' }), async (req, res) => {
        const { error, rangos } = validarRangos(req.body && req.body.rangos);
        if (error) return res.status(400).json({ error });
        const { valores, poner } = parametros();
        res.json(await filas(`
            WITH clasificadas AS (
                SELECT zona_k, zona, superficie, ${enCasos(condicionDeRangos(rangos, 'superficie', poner))} AS grupo
                  FROM (SELECT f.zona_k, min(f.zona) AS zona, p.sup_ter AS superficie
                          FROM renta_padron p JOIN renta_frente f ON f.padron_k = p.padron_k
                         WHERE p.padron_k <> '' AND f.zona_k <> '' AND p.sup_ter > 0
                         GROUP BY f.zona_k, p.padron_k, p.sup_ter) x
            ), validas AS (SELECT * FROM clasificadas WHERE grupo IS NOT NULL),
            zonas AS (
                SELECT zona_k, min(zona) AS zona, trunc(avg(superficie::numeric), 4)::float8 AS media,
                       mode() WITHIN GROUP (ORDER BY superficie) AS moda
                  FROM validas GROUP BY zona_k
            )
            SELECT z.zona AS "ZONIFICACION", v.grupo AS "GRUPO", count(*)::int AS "CANTIDAD", z.media AS "MEDIA", z.moda AS "MODA"
              FROM validas v JOIN zonas z USING (zona_k)
             GROUP BY z.zona, v.grupo, z.media, z.moda ORDER BY z.zona, v.grupo`, valores));
    });

    ruta('post', '/api/informe/mapa-superficies', express.json({ limit: '8kb' }), async (req, res) => {
        const { error, rangos } = validarRangos(req.body && req.body.rangos, 'plano');
        if (error) return res.status(400).json({ error });
        const { valores, poner } = parametros();
        res.json(await filas(`
            SELECT * FROM (
                SELECT DISTINCT padron AS "PADRON", sup_ter AS "SUP_TER", ${enCasos(condicionDeRangos(rangos, 'sup_ter', poner))} AS "GRUPO"
                  FROM renta_padron WHERE padron <> '' AND sup_ter IS NOT NULL) x
             WHERE "GRUPO" IS NOT NULL`, valores));
    });

    ruta('get', '/api/informe/estados-edificacion', async (req, res) => {
        res.json(await filas(`
            SELECT DISTINCT padron AS "PADRON", bal_edif AS "BAL_EDIF"
              FROM renta_padron WHERE activo AND padron <> '' AND bal_edif <> ''`));
    });
}

module.exports = { montar };
