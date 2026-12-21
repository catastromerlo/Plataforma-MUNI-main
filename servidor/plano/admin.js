// ============================================================================
// PANEL DE ADMINISTRACIÓN DEL PLANO
// ----------------------------------------------------------------------------
// Monta /admin (la página) y /api/admin/* (las acciones) sobre el mismo visor.
// Está detrás del login de usuario (como todo el sitio) y además pide una
// CLAVE DE ADMINISTRACIÓN propia (PLANO_ADMIN_CLAVE en .env). Sin esa clave no
// se entra, aunque se tenga sesión de usuario.
//
// Simple a propósito: una sola clave compartida para Catastro, guardada en
// memoria como token con vencimiento, igual que el login de usuarios. No hay
// roles por usuario todavía.
// ============================================================================
'use strict';

const path = require('path');
const crypto = require('crypto');

const { pool, configurada } = require('./db');
const imp = require('./importador');

const NOMBRE_COOKIE = 'visor_admin';
const HORAS = Number(process.env.PLANO_ADMIN_HORAS) > 0 ? Number(process.env.PLANO_ADMIN_HORAS) : 8;
const DURACION_MS = HORAS * 60 * 60 * 1000;
const DIR_WEB = path.join(__dirname, '..', '..', 'web');

const tokens = new Map(); // token -> vence
setInterval(() => {
    const ahora = Date.now();
    for (const [t, vence] of tokens) if (vence <= ahora) tokens.delete(t);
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
    const t = leerCookie(req, NOMBRE_COOKIE);
    if (!t) return null;
    const vence = tokens.get(t);
    if (!vence || vence <= Date.now()) { tokens.delete(t); return null; }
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
    return res.status(401).json({ error: 'Falta la clave de administración.', necesitaClave: true });
}

// Corre una acción con un cliente de la base, o 503 si no está configurada.
async function conBase(res, fn) {
    if (!configurada()) {
        return res.status(503).json({ error: 'La base del plano no está configurada en el servidor (.env).' });
    }
    const cli = await pool().connect();
    try {
        return await fn(cli);
    } catch (err) {
        console.error('Error en el panel del plano:', err.message);
        return res.status(500).json({ error: 'Error en la base del plano: ' + err.message });
    } finally {
        cli.release();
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
        res.json({ admin: Boolean(adminDe(req)), configurada: configurada(), claveConfigurada: claveConfigurada() });
    });

    app.post('/api/admin/login', express.json({ limit: '2kb' }), (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        if (!claveConfigurada()) {
            return res.status(503).json({ error: 'No hay clave de administración configurada en el servidor (PLANO_ADMIN_CLAVE).' });
        }
        if (fallosRecientes() >= 5) {
            return res.status(429).json({ error: 'Demasiados intentos. Esperá 15 minutos.' });
        }
        const clave = (req.body && req.body.clave) || '';
        if (!claveOk(clave)) {
            fallos.push(Date.now());
            return res.status(401).json({ error: 'Clave incorrecta.' });
        }
        fallos = [];
        const token = crypto.randomBytes(24).toString('hex');
        tokens.set(token, Date.now() + DURACION_MS);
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

    // De acá para abajo, todo pide la clave de administración.
    app.use('/api/admin', requiereAdmin);

    // Simular: recibe el GeoJSON como cuerpo JSON. Carga staging, registra el
    // lote y devuelve el delta, SIN aplicar. Devuelve el loteId para aplicar.
    app.post('/api/admin/plano/simular', express.json({ limit: '60mb' }), (req, res) => conBase(res, async (cli) => {
        const archivo = String(req.query.archivo || 'plano.json').slice(0, 200);
        const geojson = req.body;
        if (!geojson || !Array.isArray(geojson.features)) {
            return res.status(400).json({ error: 'El archivo no es un GeoJSON con features.' });
        }
        const carga = await imp.cargarStaging(cli, geojson);
        const loteId = await imp.registrarLote(cli, {
            archivo, contenido: JSON.stringify(geojson), total: carga.total
        });
        const delta = await imp.simular(cli, loteId);
        res.json({ loteId, carga, delta });
    }));

    app.post('/api/admin/plano/aplicar', express.json({ limit: '2kb' }), (req, res) => conBase(res, async (cli) => {
        const loteId = Number(req.body && req.body.loteId);
        if (!loteId) return res.status(400).json({ error: 'Falta el loteId.' });
        const { rows } = await cli.query('SELECT aplicado FROM lote_import WHERE id = $1', [loteId]);
        if (rows.length === 0) return res.status(404).json({ error: 'Ese lote no existe (¿se reinició el servidor?). Volvé a simular.' });
        if (rows[0].aplicado) return res.status(409).json({ error: 'Ese lote ya se aplicó.' });
        const resultado = await imp.aplicar(cli, loteId);
        res.json({ ok: true, loteId, resultado });
    }));

    app.post('/api/admin/plano/descartar', express.json({ limit: '2kb' }), (req, res) => conBase(res, async (cli) => {
        const loteId = Number(req.body && req.body.loteId);
        if (loteId) await imp.descartarLote(cli, loteId);
        res.json({ ok: true });
    }));

    app.get('/api/admin/plano/lotes', (req, res) => conBase(res, async (cli) => {
        res.json({ lotes: await imp.historialLotes(cli) });
    }));

    app.get('/api/admin/plano/revisar', (req, res) => conBase(res, async (cli) => {
        res.json({ revisar: await imp.paraRevisar(cli) });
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
