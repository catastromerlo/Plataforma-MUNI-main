// ============================================================================
// SUBIR UN PLANO DESDE EL PANEL
// ----------------------------------------------------------------------------
// Recibe el DXF (o el .json ya convertido), lo guarda en una carpeta temporal,
// lo convierte y lo compara con el vigente. Tarda uno o dos minutos, así que
// la subida responde enseguida y el panel va preguntando cómo viene.
//
// Se procesa un plano por vez: el borrador de la base es uno solo.
// ============================================================================
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { fork } = require('child_process');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');

const imp = require('./importador');

const MAXIMO = 1024 * 1024 * 1024;
let trabajo = null;

const ocupado = () => Boolean(trabajo && ['subiendo', 'convirtiendo', 'comparando'].includes(trabajo.paso));

function revisarFormato(ruta) {
    const fd = fs.openSync(ruta, 'r');
    const b = Buffer.alloc(64);
    const n = fs.readSync(fd, b, 0, 64, 0);
    fs.closeSync(fd);
    const inicio = b.toString('latin1', 0, n);
    if (/^AC10\d\d/.test(inicio)) throw new imp.ErrorDeCarga('Este archivo es un DWG. En AutoCAD, usá Guardar como y elegí DXF.', 400);
    if (inicio.startsWith('AutoCAD Binary DXF')) throw new imp.ErrorDeCarga('Este DXF es binario. En AutoCAD, guardalo como DXF en formato ASCII.', 400);
    return /^\s*(\uFEFF|ï»¿)?\s*\{/.test(inicio) ? 'json' : 'dxf';
}

function convertir(entrada, salida) {
    return new Promise((bien, mal) => {
        const hijo = fork(path.join(__dirname, 'convertir-proceso.js'), [entrada, salida], { execArgv: ['--max-old-space-size=4096'] });
        let r = null;
        hijo.on('message', (m) => { r = m; });
        hijo.on('error', mal);
        hijo.on('exit', () => {
            if (r && r.informe) return bien(r.informe);
            mal(new imp.ErrorDeCarga('No se pudo leer el DXF. ' + ((r && r.error) || 'El archivo puede estar incompleto.'), 400));
        });
    });
}

async function procesar(t, dir, entrada, conCliente) {
    let json = entrada, informe = null;
    if (revisarFormato(entrada) === 'dxf') {
        t.paso = 'convirtiendo';
        json = path.join(dir, 'plano.json');
        informe = await convertir(entrada, json);
        if (!informe.features) throw new imp.ErrorDeCarga('El DXF no trae parcelas. Las busca en las capas que empiezan con SECCION.', 400);
    }
    t.paso = 'comparando';
    const contenido = await fs.promises.readFile(json);
    let geojson;
    try { geojson = JSON.parse(contenido.toString('utf8')); } catch (_) { geojson = null; }
    if (!geojson || !Array.isArray(geojson.features)) throw new imp.ErrorDeCarga('El archivo no es un DXF ni un plano convertido.', 400);
    const r = await conCliente((cli) => imp.prepararLote(cli, { archivo: t.archivo, contenido, geojson }));
    Object.assign(t, { paso: 'listo', informe, ...r });
}

// Recibe el cuerpo de la petición tal cual viene, sin cargarlo en memoria.
async function recibir(req, { archivo, usuario, conCliente }) {
    if (ocupado()) throw new imp.ErrorDeCarga(`Ya se está procesando ${trabajo.archivo}. Esperá a que termine.`, 409);
    const t = trabajo = { id: Date.now(), archivo, usuario, paso: 'subiendo' };
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'plano-'));
    const limpiar = () => fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    const fallar = (err) => {
        const conocido = err instanceof imp.ErrorDeCarga;
        if (!conocido) console.error('Error al procesar el plano:', err.message);
        Object.assign(t, { paso: 'error', error: conocido ? err.message : 'No se pudo procesar el plano: ' + err.message });
    };
    const entrada = path.join(dir, 'entrada');
    try {
        let total = 0;
        await pipeline(req, new Transform({
            transform(trozo, _, sigue) {
                total += trozo.length;
                sigue(total > MAXIMO ? new imp.ErrorDeCarga('El archivo pesa más de 1 GB.', 413) : null, trozo);
            }
        }), fs.createWriteStream(entrada));
        if (!total) throw new imp.ErrorDeCarga('El archivo está vacío.', 400);
    } catch (err) {
        fallar(err);
        await limpiar();
        throw err;
    }
    procesar(t, dir, entrada, conCliente).catch(fallar).finally(limpiar);
    return { id: t.id };
}

// Una vez aplicado o descartado, el panel ya no tiene que retomarlo.
function olvidar(loteId) {
    if (trabajo && Number(trabajo.loteId) === Number(loteId)) trabajo = null;
}

module.exports = { recibir, olvidar, estado: () => trabajo };
