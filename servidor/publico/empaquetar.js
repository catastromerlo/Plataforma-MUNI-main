// ============================================================================
// ARMA EL GIS PÚBLICO PARA ENTREGARLO
// ----------------------------------------------------------------------------
// Deja en entrega/ una carpeta con la página completa: solo archivos, sin base
// de datos, sin servidor y sin claves. Se sube tal cual a cualquier sitio web.
//
// La base se lee UNA vez, acá, en la computadora de la Muni. Lo que se entrega
// es la foto de ese momento, ya filtrada por generar.js.
//
//   node servidor/publico/empaquetar.js            (o ARMAR-GIS-PUBLICO.bat)
//   node servidor/publico/empaquetar.js --prueba   datos inventados, sin base
// ============================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { generar, porQueSinZona, FUENTES, ORIGEN, RUTA_ZONAS, clave } = require('./generar');
const { leerRenta, inventarRenta } = require('./sincronizar');

const RAIZ = path.join(__dirname, '..', '..');
const ENTREGA = path.join(RAIZ, 'entrega');
const SITIO = path.join(ENTREGA, 'gis-publico');
const DATOS = path.join(SITIO, 'datos');
const PRUEBA = process.argv.includes('--prueba');
const MINIMO_CON_DATOS = 0.7;

async function leerBase() {
    require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
    const sql = require('mssql');
    const { DB_USER, DB_PASSWORD, DB_SERVER, DB_DATABASE = '', DB_ENCRYPT, DB_TRUST_CERT } = process.env;
    if (!DB_SERVER || !DB_USER) throw new Error('faltan los datos de conexión. Cargarlos con CONFIGURAR.bat');
    const base = DB_DATABASE.trim().replace(/^<?predeterminado>?$/i, '');
    const pool = new sql.ConnectionPool({
        user: DB_USER, password: DB_PASSWORD, server: DB_SERVER, ...(base ? { database: base } : {}),
        requestTimeout: 120000, options: { encrypt: DB_ENCRYPT === 'true', trustServerCertificate: DB_TRUST_CERT !== 'false' }
    });
    try {
        await pool.connect();
        return await leerRenta(pool);
    } finally {
        await pool.close();
    }
}

function inventar() {
    const zonas = ['RESIDENCIAL R1', 'RESIDENCIAL R2', 'COMERCIAL C1', 'ZONA CENTRAL', 'RURAL'];
    return inventarRenta((padron) => {
        const n = parseInt(padron.replace(/\D/g, '').slice(-6), 10) || 0;
        return { SUP_TER: 200 + n % 1800, MET_FRENTE: 8 + n % 22, BAL_EDIF: n % 3 ? 'EDIFICADO' : 'BALDIO', ZONIFICACION: zonas[n % 5], BARRIO: 'BARRIO DEMO' };
    });
}

// Última barrera: si algún padrón terminó en los archivos, no hay entrega.
function buscarPadrones() {
    const { features } = JSON.parse(fs.readFileSync(path.join(ORIGEN, FUENTES.puntos), 'utf8'));
    const padrones = new Set(features.flatMap((f) => Object.entries(f.properties)
        .filter(([c, v]) => /^PADRON(_\d+)?$/.test(c) && /\D/.test(clave(v))).map(([, v]) => clave(v))));
    const publicado = fs.readdirSync(DATOS).map((f) => fs.readFileSync(path.join(DATOS, f), 'utf8')).join('\n');
    return (publicado.match(/"[^"]*"/g) || []).filter((c) => padrones.has(clave(c.slice(1, -1))));
}

function copiarSitio() {
    for (const c of ['index.html', 'zonas.json', 'css', 'js']) fs.cpSync(path.join(RAIZ, 'web-publica', c), path.join(SITIO, c), { recursive: true });
    for (const c of ['leaflet', 'inter']) fs.cpSync(path.join(RAIZ, 'web', 'vendor', c), path.join(SITIO, 'vendor', c), { recursive: true });
    fs.mkdirSync(path.join(SITIO, 'img'), { recursive: true });
    fs.copyFileSync(path.join(RAIZ, 'web', 'img', 'escudoMerlo.png'), path.join(SITIO, 'img', 'escudo.png'));
}

const leeme = (fecha) => `MAPA DE PARCELAS DE LA VILLA DE MERLO
Datos del ${fecha}

Es una pagina web completa, hecha solo de archivos. No usa base de datos, PHP ni
ningun programa en el servidor, y no se conecta con los sistemas de la
Municipalidad.

COMO SUBIRLA
1. Copiar la carpeta "gis-publico" entera al sitio, por FTP o por el
   administrador de archivos del hosting. No va en la biblioteca de medios de
   WordPress.
2. Abrir https://DIRECCION-DEL-SITIO/gis-publico/
3. Enlazarla desde el menu o desde un boton. Es lo recomendado: en el celular
   conviene que ocupe toda la pantalla.

Si se prefiere mostrarla dentro de otra pagina:
   <iframe src="/gis-publico/" title="Mapa de parcelas" allow="geolocation; clipboard-write; web-share"
           style="width:100%;height:80vh;border:0"></iframe>

COMO ACTUALIZARLA
Reemplazar la carpeta "gis-publico" por la de la entrega nueva.

QUE NECESITA
- El sitio con https. Sin eso no funciona el boton "donde estoy".
- Si el sitio tiene una politica de seguridad de contenido (CSP), permitir
  imagenes de https://server.arcgisonline.com, que es el fondo del mapa.
- No quitar los creditos del mapa (Esri y OpenStreetMap): los pide su licencia.
`;

(async () => {
    console.log(PRUEBA ? '\n  Armando con datos INVENTADOS...' : '\n  Leyendo la base (solo lectura)...');
    const renta = PRUEBA ? inventar() : await leerBase();
    fs.rmSync(SITIO, { recursive: true, force: true });
    const { cuenta, sinReconocer } = generar(renta, DATOS);
    if (cuenta.conDatos < cuenta.parcelas * MINIMO_CON_DATOS) throw new Error(`la base devolvió datos de ${cuenta.conDatos} de ${cuenta.parcelas} parcelas. Son muy pocas para entregar.`);
    if (buscarPadrones().length) throw new Error('hay padrones en los archivos. No se arma la entrega.');
    copiarSitio();
    const fecha = new Date(renta.fecha).toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' });
    fs.writeFileSync(path.join(ENTREGA, 'LEEME.txt'), leeme(fecha).replace(/\n/g, '\r\n'));

    console.log(`\n  Listo: ${cuenta.parcelas} parcelas, ${cuenta.conDatos} con datos y ${cuenta.conZona} con zona.`);
    console.log(`  Calles con recorrido dibujado: ${cuenta.callesConTraza}.`);
    console.log(`  Sin zona: ${porQueSinZona(cuenta)}.`);
    if (sinReconocer.length) {
        console.log('\n  Zonas de la base sin ficha (esas parcelas salen sin zona):');
        for (const [nombre, n] of sinReconocer) console.log(`    ${nombre}: ${n} parcelas`);
    }
    if (!JSON.parse(fs.readFileSync(RUTA_ZONAS, 'utf8')).revisado) console.log('\n  Las fichas de zonas todavía avisan que Catastro las está revisando.');
    if (PRUEBA) console.log('\n  ES UNA PRUEBA: no subir esta versión.');
    console.log(`\n  Carpeta: ${ENTREGA}\n`);
})().catch((err) => {
    fs.rmSync(SITIO, { recursive: true, force: true });
    console.error(`\n  No se pudo armar: ${err.message}\n`);
    process.exit(1);
});
