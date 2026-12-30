// Rehace los datos del GIS público leyendo la base una vez, sin abrir el visor.
// Usa la conexión de servidor/.env y solo hace lecturas.
//   node herramientas/actualizar-publico.js [servidor]
// El servidor se puede indicar por su IP cuando la red no resuelve el nombre.
'use strict';

const path = require('path');
const SERVIDOR = path.join(__dirname, '..', 'servidor');
const traer = (m) => require(require.resolve(m, { paths: [SERVIDOR] }));
traer('dotenv').config({ path: path.join(SERVIDOR, '.env') });
const sql = traer('mssql');
const { generar, porQueSinZona } = require(path.join(SERVIDOR, 'publico', 'generar.js'));
const { leerRenta } = require(path.join(SERVIDOR, 'publico', 'sincronizar.js'));

(async () => {
    const { DB_USER, DB_PASSWORD, DB_SERVER, DB_DATABASE, DB_ENCRYPT, DB_TRUST_CERT } = process.env;
    const base = String(DB_DATABASE || '').trim();
    const pool = await new sql.ConnectionPool({
        user: DB_USER, password: DB_PASSWORD, server: process.argv[2] || DB_SERVER,
        ...(base && !/predeterminado/i.test(base) ? { database: base } : {}),
        requestTimeout: 120000, options: { encrypt: DB_ENCRYPT === 'true', trustServerCertificate: DB_TRUST_CERT !== 'false' }
    }).connect();
    let renta;
    try { renta = await leerRenta(pool); } finally { await pool.close(); }
    if (renta.padrones.size < 10000 || !renta.zonas.size) throw new Error(`la base devolvió ${renta.padrones.size} padrones. Se conservan los datos anteriores.`);
    const { cuenta, sinReconocer, listas } = generar(renta);
    console.log(`Parcelas: ${cuenta.parcelas}. Con datos: ${cuenta.conDatos}. Con zona: ${cuenta.conZona}.`);
    console.log(`Calles con recorrido: ${cuenta.callesConTraza} de ${listas.calles.length}.`);
    console.log(`Sin zona: ${porQueSinZona(cuenta)}.`);
    if (sinReconocer.length) console.log(`Zonas sin ficha: ${sinReconocer.map(([n, c]) => `${n} (${c})`).join(', ')}.`);
})().catch((err) => { console.error(`No se actualizó: ${err.message}`); process.exit(1); });
