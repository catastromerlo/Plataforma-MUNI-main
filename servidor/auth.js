// ============================================================================
// LOGIN DEL VISOR
// ----------------------------------------------------------------------------
// Un solo nivel de acceso: quien tiene usuario y contraseña entra, quien no,
// no ve nada (ni la página, ni la API, ni los GeoJSON). El único permiso
// aparte es el del panel del plano ("panel": true en usuarios.json).
//
// USUARIOS
//   Viven en servidor/usuarios.json, que NO se versiona. Se administran con
//   herramientas/usuarios.js (alta, clave, baja, listar). El archivo se vuelve
//   a leer en cada intento de login: dar de alta o de baja a alguien no
//   requiere reiniciar el servicio.
//
//   Las contraseñas se guardan hasheadas con scrypt (viene con Node, sin
//   dependencias). Nunca en texto plano.
//
// CONTRASEÑA TEMPORAL
//   El alta y el blanqueo generan una contraseña temporal al azar que vence a
//   las 72 horas. Con ella solo se puede entrar a /cambiar-clave: hasta que
//   la persona elige la suya, no ve el visor. Así nadie más que ella conoce
//   la contraseña definitiva.
//
// SESIONES
//   En memoria. Una cookie HttpOnly con un token al azar; el servidor guarda
//   a quién corresponde. Si se reinicia el servicio, todos vuelven a entrar.
//   Para unos 20 usuarios no justifica una base de sesiones.
//
// INTENTOS FALLIDOS
//   5 fallos seguidos para un mismo usuario lo bloquean 15 minutos. Se cuenta
//   por usuario y no por IP: detrás del túnel de Cloudflare todas las
//   conexiones llegan desde 127.0.0.1.
//
// REGISTRO
//   Cada intento (bueno o malo) y cada salida queda en
//   servidor/logs/accesos.log, una línea JSON por evento.
// ============================================================================

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ARCHIVO_USUARIOS = path.join(__dirname, 'usuarios.json');
const ARCHIVO_ACCESOS = path.join(__dirname, 'logs', 'accesos.log');
const DIR_WEB = path.join(__dirname, '..', 'web');

const NOMBRE_COOKIE = 'visor_sesion';
const HORAS_SESION = Number(process.env.SESION_HORAS) > 0 ? Number(process.env.SESION_HORAS) : 8;
const DURACION_SESION_MS = HORAS_SESION * 60 * 60 * 1000;

const MAX_FALLOS = 5;
const VENTANA_FALLOS_MS = 15 * 60 * 1000;

const LARGO_MINIMO_CLAVE = 10;
const HORAS_TEMPORAL = 72;

// Sin letras ni números que se confundan al dictarlos o leerlos (0/O, 1/l/I).
const ALFABETO_TEMPORAL = 'abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRSTUVWXYZ23456789';

function generarClaveTemporal(largo = 12) {
    let clave = '';
    for (let i = 0; i < largo; i++) clave += ALFABETO_TEMPORAL[crypto.randomInt(ALFABETO_TEMPORAL.length)];
    return clave;
}

// Lo que se guarda en usuarios.json para una contraseña temporal nueva.
function registroTemporal(clave) {
    return {
        ...hashearClave(clave),
        temporal: true,
        temporalVence: new Date(Date.now() + HORAS_TEMPORAL * 60 * 60 * 1000).toISOString()
    };
}

// Rutas que se pueden pedir sin haber entrado: la pantalla de login, lo que
// esa pantalla usa, y /health y /version, que usan el monitoreo y
// SERVICIO-REINICIAR.bat. Ninguna de ellas devuelve datos del padrón.
const RUTAS_PUBLICAS = new Set([
    '/login', '/logout', '/health', '/version',
    '/img/escudoMerlo.jpg', '/img/escudoMerlo.png', '/img/fondo-login.jpg',
    '/vendor/inter/inter.css', '/vendor/inter/inter-latin-wght-normal.woff2'
]);

// Lo único que puede usar quien entró con una contraseña temporal.
const RUTAS_CAMBIO_CLAVE = new Set(['/cambiar-clave', '/api/sesion']);

// ----------------------------------------------------------------------------
// Contraseñas
// ----------------------------------------------------------------------------
function hashearClave(clave, sal = crypto.randomBytes(16).toString('hex')) {
    const hash = crypto.scryptSync(String(clave), sal, 64).toString('hex');
    return { sal, hash };
}

function claveCorrecta(clave, registro) {
    const calculado = Buffer.from(hashearClave(clave, registro.sal).hash, 'hex');
    const guardado = Buffer.from(registro.hash, 'hex');
    return calculado.length === guardado.length && crypto.timingSafeEqual(calculado, guardado);
}

// Para que un usuario inexistente tarde lo mismo que uno con clave mala, y
// no se pueda averiguar qué nombres existen midiendo el tiempo de respuesta.
const REGISTRO_FICTICIO = hashearClave(crypto.randomBytes(16).toString('hex'));

// ----------------------------------------------------------------------------
// Archivo de usuarios
// ----------------------------------------------------------------------------
function normalizarNombre(nombre) {
    return String(nombre || '').trim().toLowerCase();
}

function leerUsuarios() {
    try {
        const datos = JSON.parse(fs.readFileSync(ARCHIVO_USUARIOS, 'utf8'));
        return datos && typeof datos.usuarios === 'object' && datos.usuarios ? datos : { usuarios: {} };
    } catch (err) {
        if (err.code !== 'ENOENT') console.error('No se pudo leer usuarios.json:', err.message);
        return { usuarios: {} };
    }
}

function guardarUsuarios(datos) {
    const temporal = ARCHIVO_USUARIOS + '.tmp';
    fs.writeFileSync(temporal, JSON.stringify(datos, null, 2), 'utf8');
    fs.renameSync(temporal, ARCHIVO_USUARIOS);
}

// ----------------------------------------------------------------------------
// Registro de accesos
// ----------------------------------------------------------------------------
function ipDe(req) {
    // cloudflared agrega CF-Connecting-IP con la IP real de quien se conecta.
    return String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '');
}

function registrar(evento, usuario, req) {
    const linea = JSON.stringify({
        fecha: new Date().toISOString(),
        evento,
        usuario,
        ip: ipDe(req)
    });
    try {
        fs.mkdirSync(path.dirname(ARCHIVO_ACCESOS), { recursive: true });
        fs.appendFileSync(ARCHIVO_ACCESOS, linea + '\n', 'utf8');
    } catch (err) {
        console.error('No se pudo escribir el registro de accesos:', err.message);
    }
}

// ----------------------------------------------------------------------------
// Sesiones e intentos fallidos
// ----------------------------------------------------------------------------
const sesiones = new Map(); // token -> { usuario, vence, hash, debeCambiar }
const fallos = new Map();   // usuario -> [marcas de tiempo]

function fallosRecientes(usuario) {
    const ahora = Date.now();
    const lista = (fallos.get(usuario) || []).filter((t) => ahora - t < VENTANA_FALLOS_MS);
    fallos.set(usuario, lista);
    return lista;
}

setInterval(() => {
    const ahora = Date.now();
    for (const [token, s] of sesiones) if (s.vence <= ahora) sesiones.delete(token);
    for (const usuario of fallos.keys()) if (fallosRecientes(usuario).length === 0) fallos.delete(usuario);
}, 10 * 60 * 1000).unref();

function leerCookie(req, nombre) {
    const cabecera = String(req.headers.cookie || '');
    for (const parte of cabecera.split(';')) {
        const i = parte.indexOf('=');
        if (i > 0 && parte.slice(0, i).trim() === nombre) return decodeURIComponent(parte.slice(i + 1).trim());
    }
    return '';
}

function sesionDe(req) {
    const token = leerCookie(req, NOMBRE_COOKIE);
    if (!token) return null;
    const s = sesiones.get(token);
    if (!s) return null;
    if (s.vence <= Date.now()) {
        sesiones.delete(token);
        return null;
    }
    // Si dieron de baja al usuario o le blanquearon la contraseña, la sesión
    // deja de valer en el acto.
    const registro = leerUsuarios().usuarios[s.usuario];
    if (!registro || registro.hash !== s.hash) {
        sesiones.delete(token);
        return null;
    }
    return { token, ...s };
}

function cookieSegura(req) {
    // Detrás del túnel la conexión a Node es http, pero el navegador habla
    // https con Cloudflare, que lo avisa en X-Forwarded-Proto.
    return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

function escribirCookie(res, req, valor, maxAgeSeg) {
    const partes = [
        `${NOMBRE_COOKIE}=${encodeURIComponent(valor)}`,
        'Path=/',
        'HttpOnly',
        'SameSite=Strict',
        `Max-Age=${maxAgeSeg}`
    ];
    if (cookieSegura(req)) partes.push('Secure');
    res.setHeader('Set-Cookie', partes.join('; '));
}

// ----------------------------------------------------------------------------
// Rutas y middleware
// ----------------------------------------------------------------------------
function pideHtml(req) {
    return req.method === 'GET' && !req.path.startsWith('/api/') && String(req.headers.accept || '').includes('text/html');
}

/**
 * Un enlace a una parcela ("/?ver=...&padron=...") tiene que seguir sirviendo
 * después de pasar por el login. Se arrastran solo esos dos datos y siempre se
 * vuelve a "/": nunca una dirección que venga en el enlace.
 */
function lugarPedido(req) {
    const params = new URLSearchParams();
    for (const clave of ['ver', 'padron']) {
        const valor = req.query[clave];
        if (typeof valor === 'string' && valor && valor.length <= 60) params.set(clave, valor);
    }
    const texto = params.toString();
    return texto ? `?${texto}` : '';
}

function requiereSesion(req, res, next) {
    if (RUTAS_PUBLICAS.has(req.path)) return next();
    const sesion = sesionDe(req);
    if (sesion && sesion.debeCambiar && !RUTAS_CAMBIO_CLAVE.has(req.path)) {
        if (pideHtml(req)) return res.redirect(302, '/cambiar-clave');
        res.setHeader('Cache-Control', 'no-store');
        return res.status(403).json({ error: 'Primero hay que cambiar la contraseña temporal.', debeCambiar: true });
    }
    if (sesion) {
        req.usuario = sesion.usuario;
        req.sesion = sesion;
        return next();
    }
    if (pideHtml(req)) return res.redirect(302, `/login${req.path === '/' ? lugarPedido(req) : ''}`);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(401).json({ error: 'Sesión no iniciada o vencida.' });
}

function montar(app, express) {
    app.get('/login', (req, res) => {
        if (sesionDe(req)) return res.redirect(302, `/${lugarPedido(req)}`);
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(path.join(DIR_WEB, 'login.html'));
    });

    app.post('/login', express.json({ limit: '2kb' }), (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const usuario = normalizarNombre(req.body && req.body.usuario);
        const clave = String((req.body && req.body.clave) || '');

        if (!usuario || !clave || usuario.length > 64 || clave.length > 256) {
            return res.status(400).json({ error: 'Completá usuario y contraseña.' });
        }

        if (fallosRecientes(usuario).length >= MAX_FALLOS) {
            registrar('bloqueado', usuario, req);
            return res.status(429).json({ error: 'Demasiados intentos fallidos. Esperá 15 minutos.' });
        }

        const registro = leerUsuarios().usuarios[usuario];
        const ok = claveCorrecta(clave, registro || REGISTRO_FICTICIO) && Boolean(registro);

        if (!ok) {
            fallosRecientes(usuario).push(Date.now());
            registrar('login_fallido', usuario, req);
            return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
        }

        if (registro.temporal && Date.parse(registro.temporalVence) <= Date.now()) {
            registrar('temporal_vencida', usuario, req);
            return res.status(401).json({ error: 'La contraseña temporal venció. Pedí una nueva a quien administra el visor.' });
        }

        fallos.delete(usuario);
        const debeCambiar = Boolean(registro.temporal);
        const token = crypto.randomBytes(32).toString('hex');
        sesiones.set(token, { usuario, vence: Date.now() + DURACION_SESION_MS, hash: registro.hash, debeCambiar });
        escribirCookie(res, req, token, Math.floor(DURACION_SESION_MS / 1000));
        registrar(debeCambiar ? 'login_temporal' : 'login', usuario, req);
        return res.json({ ok: true, usuario, debeCambiar });
    });

    app.post('/logout', (req, res) => {
        const sesion = sesionDe(req);
        if (sesion) {
            sesiones.delete(sesion.token);
            registrar('logout', sesion.usuario, req);
        }
        escribirCookie(res, req, '', 0);
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ ok: true });
    });

    app.use(requiereSesion);

    app.get('/cambiar-clave', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(path.join(DIR_WEB, 'cambiar-clave.html'));
    });

    app.post('/cambiar-clave', express.json({ limit: '2kb' }), (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const actual = String((req.body && req.body.actual) || '');
        const nueva = String((req.body && req.body.nueva) || '');
        const usuario = req.usuario;

        if (nueva.length < LARGO_MINIMO_CLAVE || nueva.length > 256) {
            return res.status(400).json({ error: `La contraseña nueva tiene que tener al menos ${LARGO_MINIMO_CLAVE} caracteres.` });
        }
        if (nueva === actual) {
            return res.status(400).json({ error: 'La contraseña nueva tiene que ser distinta de la actual.' });
        }
        if (fallosRecientes(usuario).length >= MAX_FALLOS) {
            return res.status(429).json({ error: 'Demasiados intentos fallidos. Esperá 15 minutos.' });
        }

        const datos = leerUsuarios();
        const registro = datos.usuarios[usuario];
        if (!registro || !claveCorrecta(actual, registro)) {
            fallosRecientes(usuario).push(Date.now());
            registrar('cambio_clave_fallido', usuario, req);
            return res.status(401).json({ error: 'La contraseña actual no es correcta.' });
        }

        const { sal, hash } = hashearClave(nueva);
        datos.usuarios[usuario] = { ...registro, sal, hash, claveCambiada: new Date().toISOString() };
        delete datos.usuarios[usuario].temporal;
        delete datos.usuarios[usuario].temporalVence;
        guardarUsuarios(datos);

        // Las demás sesiones de esta persona dejan de valer (cambió el hash);
        // la actual sigue, ya sin la restricción.
        const sesion = sesiones.get(req.sesion.token);
        if (sesion) Object.assign(sesion, { hash, debeCambiar: false });
        registrar('clave_cambiada', usuario, req);
        return res.json({ ok: true });
    });

    app.get('/api/sesion', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ usuario: req.usuario, debeCambiar: Boolean(req.sesion && req.sesion.debeCambiar), panel: ofrecerPanel(req.usuario), administra: puedeUsarPanel(req.usuario) });
    });
}

// Quién puede administrar el plano (/admin).
function puedeUsarPanel(usuario) {
    const registro = leerUsuarios().usuarios[usuario];
    return Boolean(registro && registro.panel === true);
}

function hayUsuariosDePanel() {
    return Object.values(leerUsuarios().usuarios).some((r) => r.panel === true);
}

// Si el menú del visor muestra la entrada al panel. Es solo para no ofrecer algo
// que no va a abrir: el control está en plano/admin.js.
function ofrecerPanel(usuario) {
    return hayUsuariosDePanel() ? puedeUsarPanel(usuario) : Boolean(process.env.PLANO_ADMIN_CLAVE);
}

// Vuelve a pedirle su contraseña a quien ya entró. Los intentos fallidos cuentan
// junto con los del ingreso. Devuelve null si está bien, o { codigo, error }.
function confirmarClave(req, clave) {
    const usuario = req.usuario;
    if (fallosRecientes(usuario).length >= MAX_FALLOS) {
        registrar('bloqueado', usuario, req);
        return { codigo: 429, error: 'Demasiados intentos fallidos. Esperá 15 minutos.' };
    }
    const registro = leerUsuarios().usuarios[usuario];
    if (!registro || clave.length > 256 || !claveCorrecta(clave, registro)) {
        fallosRecientes(usuario).push(Date.now());
        registrar('panel_fallido', usuario, req);
        return { codigo: 401, error: 'La contraseña no es correcta.' };
    }
    fallos.delete(usuario);
    return null;
}

function cantidadDeUsuarios() {
    return Object.keys(leerUsuarios().usuarios).length;
}

module.exports = {
    montar,
    cantidadDeUsuarios,
    puedeUsarPanel,
    hayUsuariosDePanel,
    confirmarClave,
    registrar,
    // Para herramientas/usuarios.js
    hashearClave,
    generarClaveTemporal,
    registroTemporal,
    HORAS_TEMPORAL,
    leerUsuarios,
    guardarUsuarios,
    normalizarNombre,
    LARGO_MINIMO_CLAVE,
    ARCHIVO_USUARIOS
};
