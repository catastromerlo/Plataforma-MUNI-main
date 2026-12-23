// ============================================================================
// SERVIDOR DEL GIS PÚBLICO
// ----------------------------------------------------------------------------
// Programa aparte del visor de la Muni. Solo entrega archivos: no lee el .env,
// no tiene la contraseña de la base ni forma de consultarla. Si alguien lo
// ataca, lo único que hay de este lado es lo que ya es público.
//
//   node publico.js          (puerto 8010, o el de PUERTO_PUBLICO)
//
// Los datos los deja en web-publica/datos el visor de la Muni, que tiene que
// estar corriendo en la misma computadora. Ver docs/gis-publico.md
// ============================================================================
'use strict';

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const compression = require('compression');

const PUERTO = Number(process.env.PUERTO_PUBLICO) || 8010;
const HOST = process.env.HOST_PUBLICO || '0.0.0.0';
const RAIZ = path.join(__dirname, '..');
const SITIO = path.join(RAIZ, 'web-publica');
const MAPAS = ['https://server.arcgisonline.com', 'https://*.basemaps.cartocdn.com'];

const app = express();
app.disable('x-powered-by');
app.use(compression());
app.use(helmet({
    contentSecurityPolicy: {
        useDefaults: false,
        directives: {
            defaultSrc: ["'self'"],
            imgSrc: ["'self'", 'data:', ...MAPAS],
            styleSrc: ["'self'", "'unsafe-inline'"],   // Leaflet ubica todo con estilos en línea
            objectSrc: ["'none'"],
            baseUri: ["'none'"],
            formAction: ["'self'"],
            frameAncestors: ["'self'"]
        }
    },
    // Sin HTTPS todavía. Cuando haya dominio, lo fuerza el túnel.
    strictTransportSecurity: false,
    crossOriginOpenerPolicy: false,
    originAgentCluster: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
}));

const revalidar = { index: 'index.html', dotfiles: 'ignore', setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') };
const fijo = { index: false, dotfiles: 'ignore', maxAge: '30d' };

// Del visor de la Muni se comparten el mapa, la letra y el escudo. Nada más de
// la carpeta web/ se puede pedir desde acá.
app.use('/vendor/leaflet', express.static(path.join(RAIZ, 'web', 'vendor', 'leaflet'), fijo));
app.use('/vendor/inter', express.static(path.join(RAIZ, 'web', 'vendor', 'inter'), fijo));
app.get('/img/escudo.png', (req, res) => res.sendFile(path.join(RAIZ, 'web', 'img', 'escudoMerlo.png'), { maxAge: '30d' }));
app.use(express.static(SITIO, revalidar));
app.use((req, res) => res.status(404).type('text').send('No encontrado'));

const servidor = app.listen(PUERTO, HOST, () => console.log(`GIS público en http://localhost:${PUERTO}`));
servidor.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `El puerto ${PUERTO} ya está en uso.` : err.message);
    process.exit(1);
});
