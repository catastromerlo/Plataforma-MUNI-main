// ============================================================================
// DATOS DEL GIS PÚBLICO
// ----------------------------------------------------------------------------
// Arma los archivos que ve el vecino a partir del MISMO mapa que usa el visor
// de la Muni (web/datos). No hay un segundo plano para mantener: cuando se
// publica uno nuevo desde el panel, estos archivos se rehacen solos (ver
// sincronizar.js).
//
// QUÉ SALE
//   Solo lo que está escrito en armarParcelas(), campo por campo. Nunca se
//   copia una fila entera de la base ni las propiedades del plano: así, una
//   columna nueva en Renta no puede terminar publicada sin que nadie lo decida.
//   El padrón se usa acá para cruzar los datos, pero no se publica.
// ============================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { trazar } = require('./calles');

const RAIZ = path.join(__dirname, '..', '..');
const ORIGEN = path.join(RAIZ, 'web', 'datos');
const DESTINO = path.join(RAIZ, 'web-publica', 'datos');
const RUTA_ZONAS = path.join(RAIZ, 'web-publica', 'zonas.json');
const RUTA_EJES = path.join(__dirname, 'ejes.json');

const FUENTES = {
    parcelas: 'Merlo2026Parcelas-V1.json',
    puntos: 'MerloPuntosNomeclaParcelasV2.json',
    edificado: 'Edificado2026.json',
    barrios: 'MerloBarrios.json',
    arroyos: 'Arroyos.json'
};

// Las coordenadas viajan como enteros, cada una restada de la anterior: el
// plano entero pesa la tercera parte, que es lo que importa en un celular.
const ORIGEN_XY = [-65, -32.3];
const ESCALA = { plano: 1e7, fondo: 1e6 };   // 1 cm y 11 cm

const texto = (v) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim());
const clave = (v) => texto(v).toUpperCase();
const sinAcentos = (v) => clave(v).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const positivo = (v) => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null; };

// Los barrios salen del plano de Catastro. Acá solo se corrige cómo se escriben:
// palabras pegadas y acentos. El que no tiene nombre es 272 Viviendas: así
// figuran en Renta todas las parcelas que quedan adentro.
const NOMBRES_BARRIO = {
    '': '272 Viviendas', LosFresnos: 'Los Fresnos', LosTroncos: 'Los Troncos', SanCarlos: 'San Carlos', 'San Agustin': 'San Agustín',
    'El Piquillin': 'El Piquillín', 'Francisca Hernandez': 'Francisca Hernández', 'Pequeño Pais': 'Pequeño País',
    'Pueblo Comechingon': 'Pueblo Comechingón', 'Rene Favaloro': 'René Favaloro', 'Rincon del Este': 'Rincón del Este'
};
const MINIMO_LOTEO = 30;

const leer = (nombre) => JSON.parse(fs.readFileSync(path.join(ORIGEN, FUENTES[nombre]), 'utf8'));

function codificar(linea, escala) {
    let x = 0, y = 0;
    const salida = [];
    for (const [lng, lat] of linea) {
        const nx = Math.round((lng - ORIGEN_XY[0]) * escala), ny = Math.round((lat - ORIGEN_XY[1]) * escala);
        if (salida.length && nx === x && ny === y) continue;
        salida.push(nx - x, ny - y);
        x = nx; y = ny;
    }
    return salida;
}

function poligonosDe(g) {
    if (!g) return [];
    return g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
}

function adentro([x, y], anillo) {
    let si = false;
    for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
        const [xi, yi] = anillo[i], [xj, yj] = anillo[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) si = !si;
    }
    return si;
}

function areaDibujada(poligonos) {
    const kx = 111320 * Math.cos(32.35 * Math.PI / 180), ky = 110900;
    let total = 0;
    for (const anillos of poligonos) {
        anillos.forEach((anillo, i) => {
            const [ox, oy] = anillo[0];
            let a = 0;
            for (let k = 0; k < anillo.length; k++) {
                const p = anillo[k], q = anillo[(k + 1) % anillo.length];
                a += (p[0] - ox) * (q[1] - oy) - (q[0] - ox) * (p[1] - oy);
            }
            total += (i ? -1 : 1) * Math.abs(a / 2) * kx * ky;
        });
    }
    return Math.round(total);
}

// Mismo criterio que el visor: primero el punto que cae adentro; si no hay, uno
// que nombre el mismo padrón que el contorno. Nunca el del vecino.
function indicePuntos(features) {
    const CELDA = 0.002, grilla = new Map(), porPadron = new Map();
    for (const f of features) {
        if (!f.geometry || f.geometry.type !== 'Point') continue;
        const [x, y] = f.geometry.coordinates;
        const k = Math.floor(x / CELDA) + ':' + Math.floor(y / CELDA);
        if (!grilla.has(k)) grilla.set(k, []);
        grilla.get(k).push(f);
        for (const [c, v] of Object.entries(f.properties || {})) {
            if (/^(PADRON(_\d+)?|NRO_RENTA)$/.test(c) && clave(v) && !porPadron.has(clave(v))) porPadron.set(clave(v), f);
        }
    }
    return (poligonos, padron) => {
        for (const [anillo] of poligonos) {
            const xs = anillo.map((p) => p[0]), ys = anillo.map((p) => p[1]);
            for (let i = Math.floor(Math.min(...xs) / CELDA); i <= Math.floor(Math.max(...xs) / CELDA); i++) {
                for (let j = Math.floor(Math.min(...ys) / CELDA); j <= Math.floor(Math.max(...ys) / CELDA); j++) {
                    const f = (grilla.get(i + ':' + j) || []).find((p) => adentro(p.geometry.coordinates, anillo));
                    if (f) return f.properties;
                }
            }
        }
        const f = padron && porPadron.get(clave(padron));
        return f ? f.properties : {};
    };
}

function unidadesPH(punto) {
    if (texto(punto.PADRON) || !texto(punto.PADRON_1)) return [];
    const lista = [];
    for (let i = 1; i <= 50; i++) if (texto(punto['PADRON_' + i])) lista.push(clave(punto['PADRON_' + i]));
    return lista;
}

// Traduce lo que dice Renta al código de la ordenanza. El nombre tiene que
// coincidir entero: si no se reconoce, no se publica y queda anotado en el log.
function traductorDeZonas(zonas) {
    const mapa = new Map();
    const limpiar = (v) => sinAcentos(v).replace(/[^A-Z0-9]+/g, ' ').replace(/\b([A-Z]) ?(\d+) ?([AB])?\b/g, '$1$2$3').trim();
    for (const z of zonas) for (const nombre of [z.codigo, z.nombre, ...(z.alias || [])]) mapa.set(limpiar(nombre), z.codigo);
    return (valor) => {
        const v = limpiar(valor);
        return mapa.get(v)
            || mapa.get(v.replace(/^ZONA /, ''))
            || mapa.get(v.replace(/^(ZONA )?(RESIDENCIAL|COMERCIAL|INDUSTRIAL|TURISTICA|ESPARCIMIENTO) (?=[A-Z]\d)/, ''))
            || null;
    };
}

function estadoDe(v) {
    const s = sinAcentos(v);
    return s === 'BALDIO' ? 'B' : s === 'EDIFICADO' ? 'E' : null;
}

function ubicacionDe(v) {
    const s = sinAcentos(v);
    return /^ESQ/.test(s) ? 'E' : /^MED/.test(s) ? 'M' : null;
}

function barriosDelPlano({ features }) {
    return features.flatMap((f) => poligonosDe(f.geometry).map(([anillo]) => {
        const nombre = texto(f.properties.Nombre);
        return { nombre: NOMBRES_BARRIO[nombre] || nombre, anillo };
    }));
}

const raices = (v) => sinAcentos(v).split(/[^A-Z0-9]+/).filter((w) => !/^(EL|LA|LOS|LAS|DE|DEL|DR)?$/.test(w)).map((w) => w.replace(/S$/, ''));
function mismoBarrio(a, b) {
    const [corto, largo] = [raices(a), raices(b)].sort((x, y) => x.length - y.length);
    return corto.length > 0 && corto.every((w) => largo.includes(w));
}

function armarParcelas({ parcelas, puntos, barrios = [] }, renta, zonas) {
    // Renta escribe los barrios sin acentos: si es el mismo del plano, va como en el plano.
    const comoEnElPlano = new Map(barrios.map((b) => [raices(b.nombre).join(' '), b.nombre]));
    const escrito = (v) => clave(comoEnElPlano.get(raices(v).join(' ')) || v.replace(/^URBANIZACION /, 'URBANIZACIÓN ').replace(/^SAN JOSE$/, 'SAN JOSÉ'));
    const porLoteo = new Map();
    const buscarPunto = indicePuntos(puntos.features);
    const zonaDe = traductorDeZonas(zonas);
    const listas = { calles: [], barrios: [], zonas: [] };
    const indices = { calles: new Map(), barrios: new Map(), zonas: new Map() };
    const numerar = (lista, valor) => {
        if (!valor) return -1;
        if (!indices[lista].has(valor)) { indices[lista].set(valor, listas[lista].length); listas[lista].push(valor); }
        return indices[lista].get(valor);
    };
    const sinReconocer = new Map();
    const cuenta = { parcelas: 0, conDatos: 0, conZona: 0, sinZona: { sinPadron: 0, fueraDeRenta: 0, vacia: 0, sinFicha: 0 } };

    const p = [], lotes = [];
    for (const f of parcelas.features) {
        const poligonos = poligonosDe(f.geometry);
        if (!poligonos.length) continue;
        const props = f.properties || {};
        const punto = buscarPunto(poligonos, props.NRO_RENTA || props.PADRON);
        const ph = unidadesPH(punto);
        const padrones = ph.length ? ph : [clave(punto.PADRON || props.NRO_RENTA || props.PADRON)].filter(Boolean);
        const filas = padrones.map((k) => renta.padrones.get(k)).filter(Boolean);
        const fila = filas[0] || {};

        // En una PH se publica la nomenclatura de la parcela entera.
        let nomenclatura = clave(ph.length ? punto.NOMENCLAT1 || props.NOMENCLA : punto.NOMENCLATU || punto.NOMENCLA || props.NOMENCLA);
        if (ph.length && nomenclatura.length === 22) nomenclatura = nomenclatura.slice(0, 16) + '000000';
        if (!/^[A-Z0-9-]{20,28}$/.test(nomenclatura)) nomenclatura = '';   // ni un padrón cargado en la columna equivocada

        const codigos = new Set();
        for (const k of padrones) for (const nombre of renta.zonas.get(k) || []) {
            const codigo = zonaDe(nombre);
            if (codigo) codigos.add(codigo); else sinReconocer.set(nombre, (sinReconocer.get(nombre) || 0) + 1);
        }

        // El barrio lo dice Renta. Si no lo tiene cargado, es el del plano.
        const [contorno] = poligonos[0];
        const centro = [0, 1].map((k) => contorno.reduce((s, q) => s + q[k], 0) / contorno.length);
        const delPlano = (barrios.find((b) => adentro(centro, b.anillo)) || {}).nombre;
        const deRenta = /SIN DEFINIR/.test(clave(fila.barrio)) ? '' : escrito(clave(fila.barrio));
        if (deRenta) {
            const l = porLoteo.get(deRenta) || { total: 0, propias: 0 };
            l.total++;
            if (delPlano && !mismoBarrio(deRenta, delPlano)) l.propias++;
            porLoteo.set(deRenta, l);
        }

        // La superficie de Renta en una PH es la de la unidad, no la del lote.
        const superficie = ph.length ? null : positivo(fila.superficie);
        const estados = filas.map((x) => estadoDe(x.estado));
        p.push([
            nomenclatura,
            poligonos.flatMap((anillos) => anillos.map((a) => codificar(a, ESCALA.plano))),
            superficie || areaDibujada(poligonos),
            superficie ? 0 : 1,
            ph.length ? null : positivo(fila.frente),
            numerar('calles', clave(fila.calle)),
            /^0*$/.test(texto(fila.numero)) ? '' : texto(fila.numero),
            numerar('barrios', deRenta || clave(delPlano)),
            [...codigos].map((c) => numerar('zonas', c)),
            estados.includes('E') ? 'E' : estados[0] || null,
            ubicacionDe(fila.ubicacion),
            ph.length ? 1 : 0
        ]);
        lotes.push({
            anillos: poligonos.map((anillos) => anillos[0]), calle: p[p.length - 1][5],
            frente: p[p.length - 1][4], esquina: p[p.length - 1][10] === 'E'
        });
        cuenta.parcelas++;
        if (filas.length) cuenta.conDatos++;
        if (codigos.size) cuenta.conZona++;
        else cuenta.sinZona[!padrones.length ? 'sinPadron' : !filas.length ? 'fueraDeRenta' : padrones.some((k) => renta.zonas.has(k)) ? 'sinFicha' : 'vacia']++;
    }
    // Loteos que en Renta son un barrio y en el plano están dentro de otro.
    const loteos = [...porLoteo].filter(([, l]) => l.total >= MINIMO_LOTEO && l.propias > l.total / 2).map(([nombre]) => nombre);
    return { listas, p, lotes, loteos, cuenta, sinReconocer: [...sinReconocer].sort((a, b) => b[1] - a[1]) };
}

const porQueSinZona = ({ sinZona: z }) => `${z.vacia} no la tienen cargada en Renta, ${z.sinFicha} tienen un nombre sin ficha, ` +
    `${z.fueraDeRenta} tienen un padrón que no está activo en Renta y ${z.sinPadron} no tienen padrón en el plano`;

function escribir(destino, nombre, contenido) {
    fs.mkdirSync(destino, { recursive: true });
    const ruta = path.join(destino, nombre);
    fs.writeFileSync(ruta + '.tmp', JSON.stringify(contenido));
    fs.renameSync(ruta + '.tmp', ruta);
}

// renta = { padrones: Map(padrón -> { superficie, frente, calle, numero, barrio,
//           ubicacion, estado }), zonas: Map(padrón -> [nombres]), fecha, demo }
function generar(renta, destino = DESTINO) {
    const { zonas } = JSON.parse(fs.readFileSync(RUTA_ZONAS, 'utf8'));
    const barrios = barriosDelPlano(leer('barrios'));
    const r = armarParcelas({ parcelas: leer('parcelas'), puntos: leer('puntos'), barrios }, renta, zonas);
    if (!r.p.length) throw new Error('El plano no tiene parcelas. Se conservan los datos públicos anteriores.');

    escribir(destino, 'edificado.json', leer('edificado').features.flatMap((f) => poligonosDe(f.geometry).map((a) => codificar(a[0], ESCALA.fondo))));
    escribir(destino, 'fondo.json', {
        barrios: barrios.map((b) => [b.nombre, codificar(b.anillo, ESCALA.fondo)]),
        loteos: r.loteos,
        arroyos: (leer('arroyos').geometries || []).flatMap((g) => (g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [])
            .map((l) => codificar(l, ESCALA.fondo)))
    });
    // El número de cada calle es su lugar en la lista de parcelas.json. La fecha
    // va en los dos para que la página no mezcle archivos de días distintos.
    const ejes = JSON.parse(fs.readFileSync(RUTA_EJES, 'utf8'));
    const trazas = trazar(ejes, r.listas.calles, r.lotes)
        .flatMap((lineas, i) => (lineas.length ? [[i, ...lineas.map((l) => codificar(l, ESCALA.fondo))]] : []));
    r.cuenta.callesConTraza = trazas.length;
    escribir(destino, 'calles.json', { fecha: renta.fecha, fuente: ejes.fuente, trazas });
    escribir(destino, 'parcelas.json', { fecha: renta.fecha, demo: Boolean(renta.demo), ...r.listas, p: r.p });
    return r;
}

module.exports = { generar, porQueSinZona, armarParcelas, barriosDelPlano, traductorDeZonas, FUENTES, ORIGEN, DESTINO, RUTA_ZONAS, RUTA_EJES, clave, texto };
