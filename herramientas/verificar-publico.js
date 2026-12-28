#!/usr/bin/env node
/**
 * Verifica el GIS público (docs/gis-publico.md):
 *   - que en los archivos publicados no haya padrones, titulares ni columnas de más
 *   - que se rehagan solos cuando cambia el mapa del visor
 *   - que un problema con la base no borre lo publicado
 *   - que el servidor público no entregue nada del visor interno
 *
 * Trabaja sobre una copia temporal: no toca los datos reales ni usa la base.
 *
 *   node herramientas/verificar-publico.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const RAIZ = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gis-publico-'));
const PUERTO = 18010;

for (const c of ['servidor/publico', 'servidor/publico.js', 'web/datos', 'web/vendor', 'web/img', 'web-publica']) {
    fs.cpSync(path.join(RAIZ, c), path.join(TMP, c), { recursive: true });
}
fs.rmSync(path.join(TMP, 'web-publica', 'datos'), { recursive: true, force: true });
fs.rmSync(path.join(TMP, 'web-publica', '.estado.json'), { force: true });
fs.symlinkSync(path.join(RAIZ, 'servidor', 'node_modules'), path.join(TMP, 'servidor', 'node_modules'), 'junction');
fs.writeFileSync(path.join(TMP, 'servidor', '.env'), 'DB_PASSWORD=TRAMPA');

const { crear, leerRenta } = require(path.join(TMP, 'servidor/publico/sincronizar'));
const { traductorDeZonas } = require(path.join(TMP, 'servidor/publico/generar'));
const PUBLICADO = path.join(TMP, 'web-publica', 'datos');
const PLANO = path.join(TMP, 'web/datos/Merlo2026Parcelas-V1.json');
const PUNTOS = path.join(TMP, 'web/datos/MerloPuntosNomeclaParcelasV2.json');
const leer = (r) => JSON.parse(fs.readFileSync(r, 'utf8'));
const { zonas } = leer(path.join(TMP, 'web-publica/zonas.json'));

const padrones = [...new Set(leer(PUNTOS).features.flatMap((f) => Object.entries(f.properties)
    .filter(([c, v]) => /^PADRON(_\d+)?$/.test(c) && String(v || '').trim()).map(([, v]) => String(v).trim().toUpperCase())))];

// Base de mentira que devuelve de más, como si alguien agregara columnas a la
// vista: nada de eso tiene que llegar a los archivos.
const consultas = [];
const base = (cantidad = padrones.length) => ({
    request: () => ({
        query: async (sql) => {
            consultas.push(sql);
            const lista = padrones.slice(0, cantidad);
            return {
                recordset: /VI_CPAR_FRENTES/.test(sql)
                    ? lista.map((k, i) => ({ PADRON: k, ZONA: i % 5 ? 'RESIDENCIAL R1' : 'ZONA INVENTADA' }))
                    : lista.map((k, i) => ({
                        NRO_RENTA: k, SUP_TER: 400 + i % 900, MET_FRENTE: 12, CALLE: 'AV. DEL SOL', NRO: String(i), BARRIO: 'CENTRO',
                        ESQ_MED: 'MEDIAL', BAL_EDIF: 'BALDIO', PROPIETARIO: 'TRAMPA TITULAR', CUENTA: 'TRAMPA CUENTA', DNI: 'TRAMPA DNI'
                    }))
            };
        }
    })
});

const mudo = { log() {}, warn() {}, error() {} };
const correr = (obtener) => crear(obtener, { registrar: mudo })();
const conBase = (n) => () => leerRenta(base(n));
const textoPublicado = () => fs.readdirSync(PUBLICADO).map((f) => fs.readFileSync(path.join(PUBLICADO, f), 'utf8')).join('\n');

const pruebas = {
    'publica los datos permitidos': async () => {
        assert.strictEqual(await correr(conBase()), true);
        const d = leer(path.join(PUBLICADO, 'parcelas.json'));
        assert.strictEqual(d.p.length, leer(PLANO).features.length);
        assert(d.p.some((p) => p[2] >= 400 && p[4] === 12 && d.calles[p[5]] === 'AV. DEL SOL'));
        assert.strictEqual(d.demo, false);
    },
    'no publica titulares, cuentas ni padrones': async () => {
        const t = textoPublicado();
        assert(!t.includes('TRAMPA'), 'salió una columna que no corresponde');
        const cadenas = new Set(t.match(/"[^"]*"/g).map((c) => c.slice(1, -1).trim().toUpperCase()));
        const filtrados = padrones.filter((k) => /\D/.test(k) && cadenas.has(k));
        assert.deepStrictEqual(filtrados.slice(0, 5), []);
        assert(!/\b13-\d+/.test(t), 'hay un padrón');
    },
    'cada parcela tiene solo los campos acordados': async () => {
        const d = leer(path.join(PUBLICADO, 'parcelas.json'));
        assert.deepStrictEqual(Object.keys(d).sort(), ['barrios', 'calles', 'demo', 'fecha', 'p', 'zonas']);
        for (const p of d.p) {
            assert.strictEqual(p.length, 12);
            assert(/^([A-Z0-9-]{20,28})?$/.test(p[0]), `nomenclatura rara: ${p[0]}`);
            assert([null, 'B', 'E'].includes(p[9]) && [null, 'E', 'M'].includes(p[10]));
        }
    },
    'a la base no le pide datos sensibles y solo lee': async () => {
        const sql = consultas.join(' ');
        assert(!/PROPIET|TITULAR|DNI|CUIT|DEUDA|CUENTA|SELECT \*/i.test(sql));
        assert(!/INSERT|UPDATE|DELETE|MERGE|DROP|ALTER/i.test(sql));
    },
    'si nada cambió, no trabaja de más': async () => assert.strictEqual(await correr(conBase()), false),
    'si cambia el mapa del visor, se actualiza solo': async () => {
        const plano = leer(PLANO), antes = plano.features.length;
        plano.features.splice(0, 10);
        fs.writeFileSync(PLANO, JSON.stringify(plano));
        assert.strictEqual(await correr(conBase()), true);
        assert.strictEqual(leer(path.join(PUBLICADO, 'parcelas.json')).p.length, antes - 10);
    },
    'si la base falla o viene incompleta, conserva lo publicado': async () => {
        const antes = textoPublicado();
        for (const obtener of [async () => null, async () => { throw new Error('caída'); }, conBase(0), conBase(1000)]) {
            fs.utimesSync(PLANO, new Date(), new Date(Date.now() + 5000));
            assert.strictEqual(await correr(obtener), false);
            assert(textoPublicado() === antes, 'se tocó lo publicado');
        }
    },
    'reconoce las zonas y no adivina': async () => {
        const t = traductorDeZonas(zonas);
        for (const [dice, espera] of [['RESIDENCIAL R1', 'R1'], ['R 2', 'R2'], ['Zona Residencial R3-A', 'R3'], ['COMERCIAL C10', 'C10'],
            ['ZONA CENTRAL', 'CENTRAL'], ['Casco Histórico', 'CASCO'], ['r7b', 'R7B'], ['TURÍSTICA T2', 'T2'],
            ['RESIDENCIAL', null], ['R6', null], ['C11', null], ['', null]]) assert.strictEqual(t(dice), espera, `"${dice}"`);
        assert.strictEqual(new Set(zonas.map((z) => z.codigo)).size, zonas.length);
    },
    'los espacios verdes salen solo si están confirmados y calzan con el plano': async () => {
        const verdes = leer(path.join(PUBLICADO, 'verdes.json'));
        const { espacios } = leer(path.join(TMP, 'web-publica/espacios-verdes.json'));
        assert.deepStrictEqual(verdes.map((v) => v.id), espacios.filter((e) => e.publicar).map((e) => e.id));
        for (const v of verdes) assert.deepStrictEqual(Object.keys(v).sort(), ['barrio', 'contorno', 'id', 'nombre', 'punto', 'superficie', 'tipo']);
        assert.strictEqual(verdes.find((v) => v.id === 'parque-recreativo').superficie, 68023);   // el del lote, no el de OpenStreetMap
    },
    'el servidor público no entrega nada del visor interno': async () => {
        const s = spawn(process.execPath, ['publico.js'], { cwd: path.join(TMP, 'servidor'), env: { ...process.env, PUERTO_PUBLICO: PUERTO, HOST_PUBLICO: '127.0.0.1' } });
        try {
            await new Promise((ok, mal) => { s.stdout.once('data', ok); s.once('exit', () => mal(new Error('no arrancó'))); });
            const estado = async (u) => (await fetch(`http://127.0.0.1:${PUERTO}${u}`)).status;
            for (const u of ['/', '/zonas.json', '/datos/parcelas.json', '/datos/verdes.json', '/js/app.js', '/vendor/leaflet/leaflet.js', '/img/escudo.png']) assert.strictEqual(await estado(u), 200, u);
            for (const u of ['/.estado.json', '/.env', '/..%2fservidor%2f.env', '/datos/Merlo2026Parcelas-V1.json', '/datos/MerloPuntosNomeclaParcelasV2.json',
                '/vendor/..%2fdatos%2fMerloPuntosNomeclaParcelasV2.json', '/api/catastro', '/admin', '/login.html', '/js/herramientas.js']) assert.strictEqual(await estado(u), 404, u);
        } finally { s.kill(); }
    }
};

(async () => {
    let fallas = 0;
    for (const [nombre, prueba] of Object.entries(pruebas)) {
        try { await prueba(); console.log(`  bien   ${nombre}`); } catch (err) { fallas++; console.log(`  FALLA  ${nombre}\n         ${err.message}`); }
    }
    fs.rmSync(TMP, { recursive: true, force: true });
    console.log(fallas ? `\n${fallas} pruebas fallaron.` : '\nTodo bien.');
    process.exit(fallas ? 1 : 0);
})();
