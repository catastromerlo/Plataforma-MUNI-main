// ============================================================================
// EL GIS PÚBLICO SE ACTUALIZA SOLO
// ----------------------------------------------------------------------------
// Corre dentro del visor de la Muni, que es el que tiene acceso a la base. Cada
// minuto mira si cambió el mapa; si cambió, o si pasó un día, rehace los
// archivos públicos. Nadie tiene que cargar nada dos veces.
//
// Si la base no responde, o devuelve mucho menos que la vez anterior, no se
// toca lo publicado: es preferible un dato de ayer que un mapa vacío.
// ============================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { generar, porQueSinZona, FUENTES, ORIGEN, DESTINO, RUTA_ZONAS, RUTA_EJES, clave } = require('./generar');

const UN_MINUTO = 60 * 1000;
const UN_DIA = 24 * 60 * UN_MINUTO;
const REINTENTAR_A_LOS = 15 * UN_MINUTO;
const MINIMO = 0.8;
const RUTA_ESTADO = path.join(DESTINO, '..', '.estado.json');

// Únicas columnas que se le piden a la base para el sitio público.
const CONSULTA_PADRON = `
    SELECT NRO_RENTA, SUP_TER, MET_FRENTE, CALLE, NRO, BARRIO, ESQ_MED, BAL_EDIF
      FROM PROGRAM.dbo.VI_GIS_CATASTRO_PADRON
     WHERE ACTIVO = 1
     ORDER BY NRO_RENTA, NOMENCLA`;
const CONSULTA_ZONAS = `
    SELECT DISTINCT LTRIM(RTRIM(NRO_RENTAS)) AS PADRON, LTRIM(RTRIM(CONCEPTO)) AS ZONA
      FROM PROGRAM.dbo.VI_CPAR_FRENTES
     WHERE CONCEPTO IS NOT NULL AND LTRIM(RTRIM(CONCEPTO)) <> ''
     ORDER BY PADRON, ZONA`;

function agrupar(filasPadron, filasZona) {
    const padrones = new Map(), zonas = new Map();
    for (const f of filasPadron) {
        const k = clave(f.NRO_RENTA);
        if (!k || padrones.has(k)) continue;
        padrones.set(k, {
            superficie: f.SUP_TER, frente: f.MET_FRENTE, calle: f.CALLE, numero: f.NRO,
            barrio: f.BARRIO, ubicacion: f.ESQ_MED, estado: f.BAL_EDIF
        });
    }
    for (const f of filasZona) {
        const k = clave(f.PADRON);
        if (!zonas.has(k)) zonas.set(k, []);
        zonas.get(k).push(f.ZONA);
    }
    return { padrones, zonas };
}

async function leerRenta(pool) {
    const [padron, zona] = await Promise.all([pool.request().query(CONSULTA_PADRON), pool.request().query(CONSULTA_ZONAS)]);
    return { ...agrupar(padron.recordset, zona.recordset), fecha: new Date().toISOString(), demo: false };
}

// Modo de prueba: los padrones salen del mismo plano y el resto se inventa.
function inventarRenta(atributos) {
    const { features } = JSON.parse(fs.readFileSync(path.join(ORIGEN, FUENTES.puntos), 'utf8'));
    const padrones = new Set(features.flatMap((f) => Object.entries(f.properties)
        .filter(([c, v]) => /^PADRON(_\d+)?$/.test(c) && clave(v)).map(([, v]) => clave(v))));
    const filas = [], zonas = [];
    for (const padron of padrones) {
        const a = atributos(padron), n = parseInt(padron.replace(/\D/g, ''), 10) || 0;
        filas.push({
            NRO_RENTA: padron, SUP_TER: a.SUP_TER, MET_FRENTE: a.MET_FRENTE, BARRIO: a.BARRIO, BAL_EDIF: a.BAL_EDIF,
            CALLE: 'CALLE DE PRUEBA ' + (1 + n % 40), NRO: String(100 + n % 1900), ESQ_MED: n % 4 ? 'MEDIAL' : 'ESQUINA'
        });
        zonas.push({ PADRON: padron, ZONA: a.ZONIFICACION });
    }
    return { ...agrupar(filas, zonas), fecha: new Date().toISOString(), demo: true };
}

function huella() {
    const rutas = Object.values(FUENTES).map((n) => path.join(ORIGEN, n)).concat(RUTA_ZONAS, RUTA_EJES, path.join(__dirname, 'generar.js'), path.join(__dirname, 'calles.js'));
    return rutas.map((r) => { const s = fs.statSync(r); return `${s.size}-${Math.floor(s.mtimeMs)}`; }).join('|');
}

function leerEstado() {
    try { return JSON.parse(fs.readFileSync(RUTA_ESTADO, 'utf8')); } catch (_) { return {}; }
}

// obtenerRenta() devuelve los datos, o null si la base no está disponible.
function crear(obtenerRenta, { registrar = console } = {}) {
    let ocupado = false, esperarHasta = 0, avisadoSinBase = false;

    return async function revisar() {
        if (ocupado || Date.now() < esperarHasta) return false;
        ocupado = true;
        try {
            const estado = leerEstado(), actual = huella();
            const publicado = fs.existsSync(path.join(DESTINO, 'parcelas.json'));
            if (publicado && estado.huella === actual && Date.now() - estado.cuando < UN_DIA) return false;

            const renta = await obtenerRenta();
            if (!renta) {
                if (!avisadoSinBase) registrar.warn('⚠️  GIS público: sin conexión con la base, se conserva lo publicado.');
                avisadoSinBase = true;
                return false;
            }
            avisadoSinBase = false;
            if (!renta.padrones.size || !renta.zonas.size) throw new Error('la base devolvió una lista vacía.');
            if (!renta.demo && !estado.demo && (renta.padrones.size < estado.padrones * MINIMO || renta.zonas.size < estado.zonas * MINIMO)) {
                throw new Error(`la base devolvió muchos menos datos que la vez anterior (${renta.padrones.size} padrones, antes ${estado.padrones}).`);
            }

            const r = generar(renta);
            fs.writeFileSync(RUTA_ESTADO, JSON.stringify({
                huella: actual, cuando: Date.now(), demo: renta.demo, padrones: renta.padrones.size, zonas: renta.zonas.size
            }));
            registrar.log(`🌐 GIS público actualizado: ${r.cuenta.parcelas} parcelas, ${r.cuenta.conDatos} con datos, ${r.cuenta.conZona} con zona. Calles con recorrido: ${r.cuenta.callesConTraza} de ${r.listas.calles.length}.`);
            registrar.log(`   Sin zona: ${porQueSinZona(r.cuenta)}.`);
            if (r.sinReconocer.length) {
                registrar.warn('⚠️  GIS público: zonas de la base que no están en web-publica/zonas.json: ' +
                    r.sinReconocer.slice(0, 20).map(([n, c]) => `${n} (${c})`).join(', '));
            }
            return true;
        } catch (err) {
            esperarHasta = Date.now() + REINTENTAR_A_LOS;
            registrar.error('❌ GIS público: no se actualizó y se conserva lo publicado:', err.message);
            return false;
        } finally {
            ocupado = false;
        }
    };
}

function programar(obtenerRenta) {
    const revisar = crear(obtenerRenta);
    setTimeout(revisar, 3000).unref();
    setInterval(revisar, UN_MINUTO).unref();
}

module.exports = { programar, crear, leerRenta, inventarRenta, RUTA_ESTADO };
