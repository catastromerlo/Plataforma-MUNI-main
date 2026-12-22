// ============================================================================
// COPIA DIARIA DE RENTA  (opcional, apagada por defecto)
// ----------------------------------------------------------------------------
// Con PLANO_COPIA_RENTA=true el visor deja de consultar a Renta en cada ficha.
// Una vez por día lee las cinco vistas y las guarda en la base del plano; las
// pantallas leen de ahí (ver consultas-copia.js). A Renta solo se le hacen
// SELECT, igual que siempre.
//
//   - Entra todo o nada, en una sola transacción. Mientras se copia, el visor
//     sigue leyendo la copia anterior; si algo falla, esa es la que queda.
//   - Una vista vacía, o con mucho menos que la vez anterior, frena la copia.
//   - Se guarda una sola copia, sin historia de titulares, y solo las columnas
//     que el visor ya muestra.
//
// Ver docs/copia-de-renta.md
// ============================================================================
'use strict';

const sql = require('mssql');
const { pool, configurada } = require('./db');
const renta = require('./conexion-renta');

const HORA = /^([01]?\d|2[0-3]):([0-5]\d)$/.test(String(process.env.PLANO_COPIA_HORA || '').trim())
    ? process.env.PLANO_COPIA_HORA.trim() : '05:00';
const PH_TITULAR_POR_PADRON = process.env.PH_TITULAR_POR_PADRON === 'true';

const MINIMO = 0.8;               // por debajo de esta parte de lo anterior, no se acepta
const REVISAR_CADA = 60 * 1000;
const REINTENTAR_A_LOS = 15 * 60 * 1000;
const ATRASADA_A_LAS = 36 * 60 * 60 * 1000;
const CANDADO = 7214058;          // número propio para que dos visores no copien a la vez
const POR_TANDA = 2000;

// "orden" es el orden en que SQL Server entregó cada fila. Se guarda para
// respetar su forma de ordenar (acentos, guiones) y no la de PostgreSQL.
// Las columnas _k son las claves de búsqueda: sin espacios y en mayúsculas,
// que es como compara Renta. "datos" es la fila tal cual llegó.
const ESQUEMA = `
CREATE TABLE IF NOT EXISTS renta_copia (
    id      bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    inicio  timestamptz NOT NULL,
    fin     timestamptz NOT NULL DEFAULT now(),
    ok      boolean     NOT NULL,
    prueba  boolean     NOT NULL DEFAULT false,
    filas   json,
    error   text
);
CREATE TABLE IF NOT EXISTS renta_padron (
    orden integer PRIMARY KEY, padron text, padron_k text, nomencla text, activo boolean NOT NULL,
    sup_ter float8, met_frente float8, bal_edif text, bal_edif_k text, barrio text, barrio_k text, datos json NOT NULL
);
CREATE TABLE IF NOT EXISTS renta_titular  (orden integer PRIMARY KEY, nomencla_k text, padron_k text, datos json NOT NULL);
CREATE TABLE IF NOT EXISTS renta_frente   (orden integer PRIMARY KEY, padron_k text, zona text, zona_k text, datos json NOT NULL);
CREATE TABLE IF NOT EXISTS renta_cuenta   (orden integer PRIMARY KEY, padron_k text, datos json NOT NULL);
CREATE TABLE IF NOT EXISTS renta_comercio (orden integer PRIMARY KEY, nomencla text, rubro text, rubro_k text, datos json NOT NULL);
CREATE INDEX IF NOT EXISTS ix_renta_padron     ON renta_padron   (padron_k);
CREATE INDEX IF NOT EXISTS ix_renta_titular    ON renta_titular  (nomencla_k);
CREATE INDEX IF NOT EXISTS ix_renta_titular_p  ON renta_titular  (padron_k) WHERE padron_k IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_renta_frente     ON renta_frente   (padron_k);
CREATE INDEX IF NOT EXISTS ix_renta_cuenta     ON renta_cuenta   (padron_k);
CREATE INDEX IF NOT EXISTS ix_renta_comercio   ON renta_comercio (rubro_k);
REVOKE ALL ON renta_copia, renta_padron, renta_titular, renta_frente, renta_cuenta, renta_comercio FROM PUBLIC;
`;

const TABLAS = ['renta_padron', 'renta_titular', 'renta_frente', 'renta_cuenta', 'renta_comercio'];

const sinEspacios = (v) => (v === null || v === undefined ? null : String(v).replace(/^ +| +$/g, ''));
const clave = (v) => (v === null || v === undefined ? null : sinEspacios(v).toUpperCase());
const numero = (v) => (v === null || v === undefined || v === '' || isNaN(v) ? null : Number(v));

const COLUMNAS_TITULAR = `NOMENCLATURA, APELLIDO, NOMBRE, TIPO_DOCUMENTO, DOCUMENTO, CALLE, NUMERACION_CALLE AS NUMERACION,
    PISO, DEPARTAMENTO, BARRIO, CODIGO_POSTAL_REAL AS CODIGO_POS, LOCALIDAD, PROVINCIA`;
const ORDEN_TITULAR = 'ORDER BY APELLIDO, NOMBRE, DOCUMENTO';

const VISTAS = [
    {
        tabla: 'renta_padron',
        vista: 'VI_GIS_CATASTRO_PADRON',
        consulta: `SELECT NOMENCLA, ACTIVO, NRO_RENTA, CALLE AS CALLE1, NRO, BARRIO AS BARRIO1, ESQ_MED, SUP_TER, DESIG_OFI,
                          BAL_EDIF, MET_FRENTE, UNIDADES_LOCATIVAS, PORCENTAJE_COPROPIEDAD
                     FROM PROGRAM.dbo.VI_GIS_CATASTRO_PADRON ORDER BY LTRIM(RTRIM(NRO_RENTA))`,
        fila: (f) => ({
            padron: sinEspacios(f.NRO_RENTA), padron_k: clave(f.NRO_RENTA), nomencla: sinEspacios(f.NOMENCLA),
            activo: Number(f.ACTIVO) === 1, sup_ter: numero(f.SUP_TER), met_frente: numero(f.MET_FRENTE),
            bal_edif: sinEspacios(f.BAL_EDIF), bal_edif_k: clave(f.BAL_EDIF),
            barrio: sinEspacios(f.BARRIO1), barrio_k: clave(f.BARRIO1), datos: f
        })
    },
    {
        tabla: 'renta_titular',
        vista: 'VI_CPAR_PROPIETARIOS',
        consulta: `SELECT ${COLUMNAS_TITULAR} FROM PROGRAM.dbo.VI_CPAR_PROPIETARIOS ${ORDEN_TITULAR}`,
        // No está confirmado que la vista tenga NRO_RENTA. Si no la tiene, se
        // copia sin esa columna, igual que hace la consulta en vivo.
        conPadron: `SELECT ${COLUMNAS_TITULAR}, NRO_RENTA AS PADRON_TITULAR FROM PROGRAM.dbo.VI_CPAR_PROPIETARIOS ${ORDEN_TITULAR}`,
        fila: ({ NOMENCLATURA, PADRON_TITULAR, ...datos }) => ({ nomencla_k: clave(NOMENCLATURA), padron_k: clave(PADRON_TITULAR), datos })
    },
    {
        tabla: 'renta_frente',
        vista: 'VI_CPAR_FRENTES',
        consulta: 'SELECT NRO_RENTAS, CONCEPTO FROM PROGRAM.dbo.VI_CPAR_FRENTES',
        fila: ({ NRO_RENTAS, CONCEPTO }) => ({
            padron_k: clave(NRO_RENTAS), zona: sinEspacios(CONCEPTO), zona_k: clave(CONCEPTO), datos: { CONCEPTO, ZONIFICACION: CONCEPTO }
        })
    },
    {
        tabla: 'renta_cuenta',
        vista: 'VI_GIS_ININ_CONTRIBUYENTES',
        consulta: 'SELECT PADRON, CTA AS CUENTA, CONTRIBUYENTE FROM PROGRAM.dbo.VI_GIS_ININ_CONTRIBUYENTES',
        fila: ({ PADRON, ...datos }) => ({ padron_k: clave(PADRON), datos })
    },
    {
        tabla: 'renta_comercio',
        vista: 'VI_GIS_CATASTRO_COMERCIO',
        consulta: `SELECT NOMENCLATURA, CTA_COMERCIO, CODIGO_RUBRO, RUBRO
                     FROM PROGRAM.dbo.VI_GIS_CATASTRO_COMERCIO ORDER BY LTRIM(RTRIM(NOMENCLATURA)), CTA_COMERCIO`,
        fila: (f) => ({
            nomencla: sinEspacios(f.NOMENCLATURA), rubro: sinEspacios(f.RUBRO), rubro_k: clave(f.RUBRO),
            datos: { ...f, NOMENCLATURA: sinEspacios(f.NOMENCLATURA), RUBRO: sinEspacios(f.RUBRO) }
        })
    }
];

class CopiaFrenada extends Error {}

function activada() {
    if (process.env.PLANO_COPIA_RENTA !== 'true') return false;
    if (configurada()) return true;
    console.warn('⚠️  PLANO_COPIA_RENTA está en true pero falta la base del plano (PLANO_DB_*). Se consulta a Renta en vivo.');
    return false;
}

let esquemaListo = null;
function ponerAlDia() {
    if (!esquemaListo) {
        esquemaListo = pool().query(ESQUEMA).catch((err) => { esquemaListo = null; throw err; });
    }
    return esquemaListo;
}

/** La copia que está en uso, o null si todavía no hay ninguna. */
async function ultima(cli = null) {
    await ponerAlDia();
    const { rows: [c] } = await (cli || pool()).query('SELECT fin, prueba, filas FROM renta_copia WHERE ok ORDER BY id DESC LIMIT 1');
    return c ? { fecha: c.fin, prueba: c.prueba, filas: c.filas, atrasada: Date.now() - c.fin.getTime() > ATRASADA_A_LAS } : null;
}

/** Para /health, que se puede ver sin iniciar sesión: solo fechas. */
async function resumen() {
    try {
        const c = await ultima();
        return c ? { fecha: c.fecha, atrasada: c.atrasada, prueba: c.prueba } : { fecha: null };
    } catch (_) {
        return { fecha: null };
    }
}

async function leerDeRenta() {
    if (!renta.configurada()) throw new Error('Faltan los datos de conexión a Renta (DB_*) en servidor/.env.');
    const conexion = new sql.ConnectionPool(renta.dbConfig);
    conexion.on('error', () => {});
    try {
        await conexion.connect();
        const leido = {};
        for (const v of VISTAS) {
            let r = null;
            if (v.conPadron && PH_TITULAR_POR_PADRON) {
                try {
                    r = await conexion.request().query(v.conPadron);
                } catch (err) {
                    console.warn(`⚠️  PH_TITULAR_POR_PADRON está activo pero ${v.vista} no se pudo leer con NRO_RENTA. Se copia sin esa columna. Detalle: ${err.message}`);
                }
            }
            if (!r) r = await conexion.request().query(v.consulta);
            leido[v.tabla] = r.recordset;
        }
        return leido;
    } finally {
        await conexion.close().catch(() => {});
    }
}

function controlar(leido, anterior, forzar) {
    if (forzar) return;
    for (const v of VISTAS) {
        const hay = leido[v.tabla].length;
        const habia = (anterior && !anterior.prueba && anterior.filas && anterior.filas[v.tabla]) || 0;
        if (hay === 0) throw new CopiaFrenada(`${v.vista} vino vacía. Queda la copia anterior.`);
        if (hay < habia * MINIMO) throw new CopiaFrenada(`${v.vista} trajo ${hay} filas y antes tenía ${habia}. Queda la copia anterior.`);
    }
}

// PostgreSQL no admite el carácter nulo dentro de un texto.
const aJson = (filas) => JSON.stringify(filas, (_, v) => (typeof v === 'string' ? v.replaceAll('\0', '') : v));

async function guardar(cli, leido, { inicio, prueba }) {
    const filas = {};
    await cli.query('BEGIN');
    try {
        for (const v of VISTAS) {
            // DELETE y no TRUNCATE: TRUNCATE frenaría las consultas del visor.
            await cli.query(`DELETE FROM ${v.tabla}`);
            const origen = leido[v.tabla];
            for (let i = 0; i < origen.length; i += POR_TANDA) {
                const tanda = origen.slice(i, i + POR_TANDA).map((f, j) => ({ orden: i + j, ...v.fila(f) }));
                await cli.query(`INSERT INTO ${v.tabla} SELECT * FROM json_populate_recordset(NULL::${v.tabla}, $1::json)`, [aJson(tanda)]);
            }
            filas[v.tabla] = origen.length;
        }
        await cli.query('INSERT INTO renta_copia (inicio, fin, ok, prueba, filas) VALUES ($1, clock_timestamp(), true, $2, $3)', [inicio, prueba, filas]);
        await cli.query("DELETE FROM renta_copia WHERE fin < now() - interval '90 days'");
        await cli.query('COMMIT');
    } catch (err) {
        await cli.query('ROLLBACK').catch(() => {});
        throw err;
    }
    // Las filas de la copia anterior tienen datos personales: no se dejan
    // esperando a la limpieza automática. Si falla, la hace PostgreSQL después.
    await cli.query(`VACUUM ANALYZE ${TABLAS.join(', ')}`).catch(() => {});
    return filas;
}

/** Corre fn con el candado tomado. Devuelve null si otro ya está copiando. */
async function conCandado(fn) {
    await ponerAlDia();
    const cli = await pool().connect();
    let tomado = false;
    try {
        tomado = (await cli.query('SELECT pg_try_advisory_lock($1) AS si', [CANDADO])).rows[0].si;
        return tomado ? await fn(cli) : null;
    } finally {
        if (tomado) await cli.query('SELECT pg_advisory_unlock($1)', [CANDADO]).catch(() => {});
        cli.release();
    }
}

/**
 * Copia Renta entera. Devuelve { filas, segundos }, o null si otro proceso ya
 * estaba copiando o si "haceFalta" dice que no.
 */
function copiar({ forzar = false, haceFalta = null, leer = leerDeRenta } = {}) {
    return conCandado(async (cli) => {
        const anterior = await ultima(cli);
        if (haceFalta && !haceFalta(anterior)) return null;
        const inicio = new Date();
        try {
            const leido = await leer();
            controlar(leido, anterior, forzar);
            const filas = await guardar(cli, leido, { inicio, prueba: false });
            return { filas, segundos: Math.round((Date.now() - inicio) / 100) / 10 };
        } catch (err) {
            await cli.query('INSERT INTO renta_copia (inicio, ok, error) VALUES ($1, false, $2)', [inicio, String(err.message).slice(0, 500)]).catch(() => {});
            throw err;
        }
    });
}

/** Llena la copia con datos inventados. Nunca pisa una copia real. */
function simular(leido) {
    return conCandado(async (cli) => {
        const anterior = await ultima(cli);
        if (anterior && !anterior.prueba) throw new Error('Ya hay una copia real de Renta. Para probar con datos inventados, primero borrala.');
        return { filas: await guardar(cli, leido, { inicio: new Date(), prueba: true }) };
    });
}

async function borrar() {
    await ponerAlDia();
    await pool().query(`TRUNCATE ${TABLAS.join(', ')}, renta_copia`);
}

async function historial(cuantas = 10) {
    await ponerAlDia();
    return (await pool().query('SELECT inicio, fin, ok, prueba, filas, error FROM renta_copia ORDER BY id DESC LIMIT $1', [cuantas])).rows;
}

/** La última vez que tocaba copiar: hoy a la hora fijada, o ayer si no llegó. */
function ultimoTurno(ahora = new Date()) {
    const [h, m] = HORA.split(':').map(Number);
    const turno = new Date(ahora);
    turno.setHours(h, m, 0, 0);
    if (turno > ahora) turno.setDate(turno.getDate() - 1);
    return turno;
}

const tocaCopiar = (c) => !c || c.prueba || c.fecha < ultimoTurno();

let copiando = false;
let esperarHasta = 0;
async function revisar() {
    if (copiando || Date.now() < esperarHasta) return;
    copiando = true;
    try {
        if (!tocaCopiar(await ultima())) return;
        const r = await copiar({ haceFalta: tocaCopiar });
        if (r) console.log(`✅ Copia de Renta lista en ${r.segundos} s: ${Object.values(r.filas).reduce((a, b) => a + b, 0)} filas.`);
    } catch (err) {
        esperarHasta = Date.now() + REINTENTAR_A_LOS;
        console.error(`❌ No se pudo copiar Renta: ${String(err.message).replace(/\.$/, '')}. Se reintenta en 15 minutos.`);
    } finally {
        copiando = false;
    }
}

/**
 * Copia una vez por día a PLANO_COPIA_HORA. Si a esa hora la PC estaba apagada,
 * copia apenas arranca el visor.
 */
function programar() {
    if (!renta.configurada()) {
        console.warn('⚠️  Copia de Renta activada, pero faltan los datos de conexión (DB_*). Se usa la copia que haya, sin actualizarla.');
        return;
    }
    console.log(`🗂️  Copia de Renta activada: se actualiza todos los días a las ${HORA}.`);
    revisar();
    setInterval(revisar, REVISAR_CADA).unref();
}

module.exports = {
    activada, programar, copiar, simular, borrar, ultima, resumen, historial, ultimoTurno, clave, HORA, TABLAS, PH_TITULAR_POR_PADRON
};
