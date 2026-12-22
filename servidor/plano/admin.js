// ============================================================================
// PANEL DE ADMINISTRACIÓN DEL PLANO
// ----------------------------------------------------------------------------
// Monta /admin (la página) y /api/admin/* (las acciones) sobre el mismo visor.
// Está detrás del login de usuario, como todo el sitio, y además pide permiso:
//
//   - Lo normal: entra quien tiene el permiso "panel" en su usuario. Se da con
//     node herramientas/usuarios.js panel <nombre.apellido> si
//     Al entrar se le vuelve a pedir su contraseña, así una sesión del visor
//     que quedó abierta no alcanza para cambiar el plano.
//   - Mientras ningún usuario tenga ese permiso, sigue valiendo la clave
//     compartida PLANO_ADMIN_CLAVE del .env. Con el primer permiso que se da,
//     la clave compartida deja de funcionar.
// ============================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { pool, configurada } = require('./db');
const imp = require('./importador');
const subida = require('./subida');
const auth = require('../auth');

const NOMBRE_COOKIE = 'visor_admin';
const HORAS = Number(process.env.PLANO_ADMIN_HORAS) > 0 ? Number(process.env.PLANO_ADMIN_HORAS) : 8;
const DURACION_MS = HORAS * 60 * 60 * 1000;
const DIR_WEB = path.join(__dirname, '..', '..', 'web');

// Los dos archivos que lee el visor (ver PLANO en web/js/app.js).
const PUBLICADOS = {
    parcelas: path.join(DIR_WEB, 'datos', 'Merlo2026Parcelas-V1.json'),
    puntos: path.join(DIR_WEB, 'datos', 'MerloPuntosNomeclaParcelasV2.json')
};

// token -> { vence, sesion, propia }. Vale solo dentro de la sesión del visor con
// la que se entró: al cerrarla, el panel también se cierra. "propia" indica si se
// entró con la contraseña del usuario o con la clave compartida.
const tokens = new Map();
setInterval(() => {
    const ahora = Date.now();
    for (const [t, d] of tokens) if (d.vence <= ahora) tokens.delete(t);
}, 10 * 60 * 1000).unref();

// Intentos fallidos de la clave de administración: 5 en 15 min la bloquean.
let fallos = [];
function fallosRecientes() {
    const ahora = Date.now();
    fallos = fallos.filter((t) => ahora - t < 15 * 60 * 1000);
    return fallos.length;
}

function claveConfigurada() {
    return Boolean(process.env.PLANO_ADMIN_CLAVE);
}

function claveOk(clave) {
    const esperada = String(process.env.PLANO_ADMIN_CLAVE || '');
    const a = Buffer.from(String(clave));
    const b = Buffer.from(esperada);
    // timingSafeEqual exige largos iguales; se comparan hashes para no filtrar
    // el largo de la clave.
    const ha = crypto.createHash('sha256').update(a).digest();
    const hb = crypto.createHash('sha256').update(b).digest();
    return esperada.length > 0 && crypto.timingSafeEqual(ha, hb);
}

function leerCookie(req, nombre) {
    const cabecera = String(req.headers.cookie || '');
    for (const parte of cabecera.split(';')) {
        const i = parte.indexOf('=');
        if (i > 0 && parte.slice(0, i).trim() === nombre) return decodeURIComponent(parte.slice(i + 1).trim());
    }
    return '';
}

function adminDe(req) {
    const porUsuario = auth.hayUsuariosDePanel();
    if (porUsuario && !auth.puedeUsarPanel(req.usuario)) return null;
    const t = leerCookie(req, NOMBRE_COOKIE);
    const d = t && tokens.get(t);
    if (!d || d.sesion !== req.sesion.token || d.propia !== porUsuario) return null;
    if (d.vence <= Date.now()) { tokens.delete(t); return null; }
    return t;
}

function cookieSegura(req) {
    return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

function escribirCookie(res, req, valor, maxAgeSeg) {
    const partes = [
        `${NOMBRE_COOKIE}=${encodeURIComponent(valor)}`,
        'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSeg}`
    ];
    if (cookieSegura(req)) partes.push('Secure');
    res.append('Set-Cookie', partes.join('; '));
}

function requiereAdmin(req, res, next) {
    res.setHeader('Cache-Control', 'no-store');
    if (adminDe(req)) return next();
    if (auth.hayUsuariosDePanel() && !auth.puedeUsarPanel(req.usuario)) {
        return res.status(403).json({ error: 'Tu usuario no tiene permiso para administrar el plano.' });
    }
    return res.status(401).json({ error: 'La sesión del panel venció. Recargá la página y volvé a poner la contraseña.' });
}

// Pone el esquema al día la primera vez que se usa la base. Así, después de
// actualizar el programa no hace falta correr ningún comando.
let esquemaListo = null;
function ponerAlDia() {
    if (!esquemaListo) {
        esquemaListo = pool().query(fs.readFileSync(path.join(__dirname, 'esquema.sql'), 'utf8'))
            .catch((err) => { esquemaListo = null; throw err; });
    }
    return esquemaListo;
}

async function conCliente(fn) {
    await ponerAlDia();
    const cli = await pool().connect();
    try { return await fn(cli); } finally { cli.release(); }
}

// Corre una acción con un cliente de la base, o 503 si no está configurada.
async function conBase(res, fn) {
    if (!configurada()) {
        return res.status(503).json({ error: 'La base del plano no está configurada en el servidor (.env).' });
    }
    try {
        return await conCliente(fn);
    } catch (err) {
        if (err instanceof imp.ErrorDeCarga) return res.status(err.codigo).json({ error: err.message, ...err.datos });
        console.error('Error en el panel del plano:', err.message);
        return res.status(500).json({ error: 'Error en la base del plano: ' + err.message });
    }
}

function montar(app, express) {
    // La página del panel. El login de usuario ya la protege; adentro, la
    // propia página pide la clave de administración si falta.
    app.get('/admin', (req, res) => {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(path.join(DIR_WEB, 'admin.html'));
    });

    app.get('/api/admin/sesion', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const porUsuario = auth.hayUsuariosDePanel();
        res.json({ admin: Boolean(adminDe(req)), usuario: req.usuario, porUsuario, permiso: auth.puedeUsarPanel(req.usuario), claveConfigurada: !porUsuario && claveConfigurada() });
    });

    app.post('/api/admin/login', express.json({ limit: '2kb' }), (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const clave = String((req.body && req.body.clave) || '');
        const propia = auth.hayUsuariosDePanel();
        if (propia) {
            if (!auth.puedeUsarPanel(req.usuario)) {
                return res.status(403).json({ error: 'Tu usuario no tiene permiso para administrar el plano.' });
            }
            const mal = auth.confirmarClave(req, clave);
            if (mal) return res.status(mal.codigo).json({ error: mal.error });
        } else if (!claveConfigurada()) {
            return res.status(503).json({ error: 'No hay clave de administración configurada en el servidor (PLANO_ADMIN_CLAVE).' });
        } else if (fallosRecientes() >= 5) {
            return res.status(429).json({ error: 'Demasiados intentos. Esperá 15 minutos.' });
        } else if (!claveOk(clave)) {
            fallos.push(Date.now());
            return res.status(401).json({ error: 'Clave incorrecta.' });
        } else {
            fallos = [];
        }
        const token = crypto.randomBytes(24).toString('hex');
        tokens.set(token, { vence: Date.now() + DURACION_MS, sesion: req.sesion.token, propia });
        auth.registrar('panel', req.usuario, req);
        escribirCookie(res, req, token, Math.floor(DURACION_MS / 1000));
        res.json({ ok: true });
    });

    app.post('/api/admin/logout', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const t = leerCookie(req, NOMBRE_COOKIE);
        if (t) tokens.delete(t);
        escribirCookie(res, req, '', 0);
        res.json({ ok: true });
    });

    // Lo que cambió en cada carga, para la capa del visor. La ve cualquiera que
    // haya entrado, no hace falta el panel. Sin base configurada no hay capa.
    app.get('/api/plano/cambios', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        if (!configurada()) return res.json({ lotes: [], lote: null, features: [], publicado: null });
        return conBase(res, async (cli) => {
            const { ultima_publicacion: publicado } = await imp.estado(cli);
            res.json({ ...await imp.cambiosDelPlano(cli, req.query.lote), publicado });
        });
    });

    // La lista para revisar también se ve como capa del visor. Es solo lectura, así
    // que a quien tiene el permiso no se le pide otra vez la contraseña.
    const verRevisar = (req, res) => conBase(res, async (cli) => {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ revisar: await imp.paraRevisar(cli) });
    });
    app.get('/api/admin/plano/revisar', (req, res, next) => (auth.puedeUsarPanel(req.usuario) ? verRevisar(req, res) : next()));

    // De acá para abajo, todo pide permiso de administración.
    app.use('/api/admin', requiereAdmin);

    // Subir un plano: el DXF tal cual, o el .json ya convertido. Responde apenas
    // termina de recibirlo; el resto se sigue con /trabajo.
    app.post('/api/admin/plano/subir', async (req, res) => {
        if (!configurada()) return res.status(503).json({ error: 'La base del plano no está configurada en el servidor (.env).' });
        try {
            const archivo = path.basename(String(req.query.archivo || 'plano')).slice(0, 200);
            return res.status(202).json(await subida.recibir(req, { archivo, usuario: req.usuario, conCliente }));
        } catch (err) {
            const codigo = err instanceof imp.ErrorDeCarga ? err.codigo : 500;
            if (codigo === 500) console.error('Error al recibir el plano:', err.message);
            return res.headersSent || req.destroyed ? undefined : res.status(codigo).set('Connection', 'close').json({ error: err.message });
        }
    });

    app.get('/api/admin/plano/trabajo', (req, res) => res.json({ trabajo: subida.estado() }));

    // Aplica lo simulado y, si salió bien, lo deja en el mapa. Si falla solo la
    // publicación, los cambios quedan guardados y se puede volver a publicar.
    app.post('/api/admin/plano/aplicar', express.json({ limit: '2kb' }), (req, res) => conBase(res, async (cli) => {
        const loteId = Number(req.body && req.body.loteId);
        if (!loteId) return res.status(400).json({ error: 'Falta el loteId.' });
        const resultado = await imp.aplicar(cli, loteId, { confirmar: req.body.confirmar, usuario: req.usuario });
        subida.olvidar(loteId);
        auth.registrar('plano_aplicado', req.usuario, req);
        let publicado = null, errorPublicar = null;
        try { publicado = await imp.publicar(cli, PUBLICADOS); } catch (err) {
            console.error('Se aplicó el plano pero no se pudo publicar:', err.message);
            errorPublicar = err.message;
        }
        res.json({ ok: true, loteId, resultado, publicado, errorPublicar });
    }));

    app.post('/api/admin/plano/publicar', (req, res) => conBase(res, async (cli) => {
        const publicado = await imp.publicar(cli, PUBLICADOS);
        auth.registrar('plano_publicado', req.usuario, req);
        res.json({ ok: true, publicado });
    }));

    app.post('/api/admin/plano/descartar', express.json({ limit: '2kb' }), (req, res) => conBase(res, async (cli) => {
        const loteId = Number(req.body && req.body.loteId);
        if (loteId) await imp.descartarLote(cli, loteId);
        subida.olvidar(loteId);
        res.json({ ok: true });
    }));

    app.get('/api/admin/plano/lotes', (req, res) => conBase(res, async (cli) => {
        res.json({ lotes: await imp.historialLotes(cli) });
    }));

    app.get('/api/admin/plano/revisar', verRevisar);

    app.post('/api/admin/plano/revisar', express.json({ limit: '4kb' }), (req, res) => conBase(res, async (cli) => {
        const { huella, tipo, estado, nota } = req.body || {};
        if (!/^[0-9a-f]{32}$/.test(huella) || !/^[a-z_]{3,40}$/.test(tipo) || !['', 'bien', 'corregir'].includes(estado)) {
            return res.status(400).json({ error: 'Faltan datos para guardar la revisión.' });
        }
        await imp.guardarRevision(cli, { huella, tipo, estado, nota: String(nota || '').trim().slice(0, 500), usuario: req.usuario });
        res.json({ ok: true });
    }));

    app.get('/api/admin/plano/parcela', (req, res) => conBase(res, async (cli) => {
        const q = String(req.query.q || '').trim();
        if (!q) return res.status(400).json({ error: 'Falta el padrón o la nomenclatura.' });
        res.json({ q, historia: await imp.historiaParcela(cli, q) });
    }));

    app.get('/api/admin/estado', (req, res) => conBase(res, async (cli) => {
        res.json(await imp.estado(cli));
    }));
}

module.exports = { montar };
