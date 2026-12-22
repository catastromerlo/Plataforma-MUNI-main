// ============================================================================
// LEER EL DXF DE CATASTRO Y PASARLO A GeoJSON
// ----------------------------------------------------------------------------
// El plano llega como DXF exportado del AutoCAD de Catastro. Adentro, la forma
// de la parcela y sus claves son DOS COSAS SEPARADAS:
//
//   - el polígono (LWPOLYLINE) está en una capa "SECCION ..."
//   - el padrón y la nomenclatura están en un BLOQUE aparte, con su propio
//     punto, que cae adentro del polígono
//
// Por eso cada polígono se cruza con el bloque que tiene ADENTRO (punto en
// polígono), que es la misma regla que usa el visor al hacer clic.
//
// Las coordenadas del DXF están en POSGAR 98 / Argentina faja 3 (EPSG:22173),
// medidas en metros. El visor necesita WGS84 (EPSG:4326), así que se
// reproyectan acá.
//
// Lo usa la herramienta de línea de comandos (herramientas/dxf-a-geojson.js) y
// más adelante el panel, para aceptar el DXF tal como lo manda Catastro.
// ============================================================================

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const proj4 = require('proj4');

// POSGAR 98 / Argentina faja 3. proj4 no la trae de fábrica.
proj4.defs(
    'EPSG:22173',
    '+proj=tmerc +lat_0=-90 +lon_0=-66 +k=1 +x_0=3500000 +y_0=0 ' +
    '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs'
);
const aWGS84 = proj4('EPSG:22173', 'EPSG:4326');

// El visor redondea a 6 decimales (~11 cm). Más que eso es peso de más.
const DECIMALES = 6;
const r6 = (n) => Math.round(n * 1e6) / 1e6;

// Capas que traen polígonos de parcela. El resto (manzanas, rótulos, ejes) no.
const ES_CAPA_PARCELA = (capa) => /^SECCION/i.test(capa);

// Nombres de bloque que traen las claves de una parcela. "parcela-merlo" es la
// parcela común; "parcela-merlo-VARIOS" es la propiedad horizontal, con una
// unidad por padrón. "manzana-merlo" queda afuera a propósito.
const ES_BLOQUE_PARCELA = (nombre) => /^parcela-merlo/i.test(nombre);

// ---------------------------------------------------------------------------
// Sistema de coordenadas del objeto (OCS). AutoCAD guarda cada LWPOLYLINE e
// INSERT en los ejes propios del objeto, definidos por su vector normal
// (códigos 210/220/230). Si la normal es (0,0,1) coinciden con los del plano.
// En el dibujo de Catastro hay cientos de objetos con la normal apenas
// inclinada, y ahí las coordenadas crudas caen lejos de donde se ven.
// Es el "algoritmo del eje arbitrario" de la referencia de DXF.
// ---------------------------------------------------------------------------
const EJE_NORMAL = { 210: 0, 220: 1, 230: 2 };

function aCoordenadasDelPlano(x, y, z, normal) {
    const [nx0, ny0, nz0] = normal;
    if (nx0 === 0 && ny0 === 0 && nz0 > 0) return [x, y];
    const unit = (v) => { const m = Math.hypot(...v); return v.map((c) => c / m); };
    const cruz = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const n = unit([nx0, ny0, nz0]);
    const cercaDeZ = Math.abs(n[0]) < 1 / 64 && Math.abs(n[1]) < 1 / 64;
    const ax = unit(cruz(cercaDeZ ? [0, 1, 0] : [0, 0, 1], n));
    const ay = unit(cruz(n, ax));
    return [x * ax[0] + y * ay[0] + z * n[0], x * ax[1] + y * ay[1] + z * n[1]];
}

// ---------------------------------------------------------------------------
// Lados curvos. El DXF no guarda los puntos de una curva: guarda los dos
// extremos y su "bulge" (código 42, la tangente de un cuarto del ángulo del
// arco; positivo si gira en sentido antihorario). GeoJSON no tiene arcos, así
// que cada uno se reemplaza por tramos rectos que se apartan a lo sumo
// DESVIO_CURVA metros de la curva real.
//
// Un círculo viene como una polilínea de DOS vértices con bulge: sin este paso
// no tiene área y desaparece del plano.
// ---------------------------------------------------------------------------
const DESVIO_CURVA = 0.03;

function conCurvas(puntos, bulges, cerrado) {
    const salida = [];
    puntos.forEach(([x1, y1], i) => {
        salida.push([x1, y1]);
        const esCierre = i === puntos.length - 1;
        const b = bulges[i];
        if (!b || (esCierre && !cerrado)) return;
        const [x2, y2] = puntos[esCierre ? 0 : i + 1];
        const cuerda = Math.hypot(x2 - x1, y2 - y1);
        if (!(cuerda > 0)) return;

        const angulo = 4 * Math.atan(b);
        const radio = (cuerda * (1 + b * b)) / (4 * Math.abs(b));
        const paso = 2 * Math.acos(Math.max(0, 1 - DESVIO_CURVA / radio));
        const tramos = Math.ceil(Math.abs(angulo) / paso);
        const k = (1 - b * b) / (4 * b);
        const cx = (x1 + x2) / 2 - (y2 - y1) * k;
        const cy = (y1 + y2) / 2 + (x2 - x1) * k;
        for (let t = 1; t < tramos; t++) {
            const a = (angulo * t) / tramos;
            const [dx, dy] = [x1 - cx, y1 - cy];
            salida.push([
                cx + dx * Math.cos(a) - dy * Math.sin(a),
                cy + dx * Math.sin(a) + dy * Math.cos(a),
            ]);
        }
    });
    return salida;
}

// ---------------------------------------------------------------------------
// Lectura del DXF. El formato son pares de líneas: código y valor. Se lee en
// streaming porque el archivo ronda los 250 MB.
// ---------------------------------------------------------------------------
async function leerDxf(archivo) {
    const poligonos = [];
    const bloques = [];

    let seccion = null;
    let ent = null;        // entidad en curso
    let capa = null;
    let esperaCodigo = true;
    let codigo = null;

    // Estado de la entidad en curso.
    let pol = null;        // LWPOLYLINE
    let ins = null;        // INSERT
    let attrib = null;     // ATTRIB dentro del INSERT

    const cerrarEntidad = () => {
        if (pol) {
            pol.curvo = pol.bulges.some(Boolean);
            if (pol.curvo) pol.puntos = conCurvas(pol.puntos, pol.bulges, pol.cerrado);
            if (pol.puntos.length >= 3 && ES_CAPA_PARCELA(pol.capa)) {
                pol.puntos = pol.puntos.map(([x, y]) => aCoordenadasDelPlano(x, y, pol.z, pol.normal));
                poligonos.push(pol);
            }
            pol = null;
        }
        if (attrib && ins) {
            if (attrib.tag) ins.attrs[attrib.tag] = attrib.valor;
            attrib = null;
        }
    };

    const cerrarBloque = () => {
        if (!ins) return;
        if (ins.x !== null && ins.y !== null) {
            [ins.x, ins.y] = aCoordenadasDelPlano(ins.x, ins.y, ins.z, ins.normal);
        }
        bloques.push(ins);
        ins = null;
    };

    const rl = readline.createInterface({
        input: fs.createReadStream(archivo, { highWaterMark: 1 << 20 }),
        crlfDelay: Infinity,
    });

    for await (const bruta of rl) {
        const linea = bruta.replace(/\r$/, '');
        if (esperaCodigo) { codigo = linea.trim(); esperaCodigo = false; continue; }
        const valor = linea;
        esperaCodigo = true;

        if (codigo === '0') {
            cerrarEntidad();
            const tipo = valor.trim();
            if (tipo === 'SECTION') seccion = '?';
            else if (tipo === 'ENDSEC') seccion = null;

            if (tipo === 'SEQEND' || (ins && tipo !== 'ATTRIB')) {
                // El INSERT termina cuando aparece algo que no es uno de sus
                // atributos. Recién ahí se guarda, ya con todo adentro.
                cerrarBloque();
            }
            ent = tipo;

            if (seccion === 'ENTITIES') {
                if (tipo === 'LWPOLYLINE') pol = { capa: '', cerrado: false, puntos: [], bulges: [], z: 0, normal: [0, 0, 1] };
                else if (tipo === 'INSERT') ins = { capa: '', nombre: '', x: null, y: null, z: 0, normal: [0, 0, 1], attrs: {} };
                else if (tipo === 'ATTRIB' && ins) attrib = { tag: null, valor: '' };
            }
            continue;
        }

        if (codigo === '2' && ent === 'SECTION') { seccion = valor.trim(); continue; }
        if (seccion !== 'ENTITIES') continue;

        if (ent === 'LWPOLYLINE' && pol) {
            if (codigo === '8') pol.capa = valor.trim();
            else if (codigo === '70') pol.cerrado = (parseInt(valor.trim(), 10) & 1) === 1;
            else if (codigo === '42') pol.bulges[pol.puntos.length - 1] = parseFloat(valor);
            else if (codigo === '38') pol.z = parseFloat(valor);
            else if (EJE_NORMAL[codigo] !== undefined) pol.normal[EJE_NORMAL[codigo]] = parseFloat(valor);
            else if (codigo === '10') pol.puntos.push([parseFloat(valor), NaN]);
            else if (codigo === '20') {
                const ultimo = pol.puntos[pol.puntos.length - 1];
                if (ultimo) ultimo[1] = parseFloat(valor);
            }
        } else if (ent === 'INSERT' && ins) {
            if (codigo === '8') ins.capa = valor.trim();
            else if (codigo === '2') ins.nombre = valor.trim();
            else if (codigo === '10' && ins.x === null) ins.x = parseFloat(valor);
            else if (codigo === '20' && ins.y === null) ins.y = parseFloat(valor);
            else if (codigo === '30') ins.z = parseFloat(valor);
            else if (EJE_NORMAL[codigo] !== undefined) ins.normal[EJE_NORMAL[codigo]] = parseFloat(valor);
        } else if (ent === 'ATTRIB' && attrib) {
            // Ojo al orden: en DXF el valor (1) viene ANTES del tag (2).
            if (codigo === '1') attrib.valor = valor;
            else if (codigo === '2') attrib.tag = valor.trim();
        }
    }
    cerrarEntidad();
    cerrarBloque();

    return { poligonos, bloques };
}

// ---------------------------------------------------------------------------
// Punto en polígono (ray casting) + una grilla para no comparar todo contra
// todo. Sin la grilla serían 17.000 x 19.000 pruebas.
// ---------------------------------------------------------------------------
function caja(puntos) {
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (const [x, y] of puntos) {
        if (x < minx) minx = x; if (x > maxx) maxx = x;
        if (y < miny) miny = y; if (y > maxy) maxy = y;
    }
    return { minx, miny, maxx, maxy };
}

function puntoEnPoligono(px, py, puntos) {
    let dentro = false;
    for (let i = 0, j = puntos.length - 1; i < puntos.length; j = i++) {
        const [xi, yi] = puntos[i];
        const [xj, yj] = puntos[j];
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
            dentro = !dentro;
        }
    }
    return dentro;
}

function armarGrilla(poligonos, lado) {
    const celdas = new Map();
    poligonos.forEach((p, i) => {
        p.caja = caja(p.puntos);
        const { minx, miny, maxx, maxy } = p.caja;
        for (let cx = Math.floor(minx / lado); cx <= Math.floor(maxx / lado); cx++) {
            for (let cy = Math.floor(miny / lado); cy <= Math.floor(maxy / lado); cy++) {
                const k = cx + ':' + cy;
                let lista = celdas.get(k);
                if (!lista) { lista = []; celdas.set(k, lista); }
                lista.push(i);
            }
        }
    });
    return celdas;
}

// ---------------------------------------------------------------------------
// Claves. El bloque trae PADRON y NOMENCLATURA sueltos, y las propiedades
// horizontales traen además PADRON-1..N / NOMENCLATURA-1..N (una unidad cada
// par). Se queda con el principal y guarda el resto aparte.
// ---------------------------------------------------------------------------
function clavesDelBloque(attrs) {
    const limpio = (v) => {
        const s = String(v == null ? '' : v).trim();
        return s === '' ? null : s;
    };

    // Las unidades vienen numeradas: PADRON-1/NOMENCLATURA-1, -2, -3...
    // Se ordenan por ese número, no por el orden en que aparecen en el DXF.
    const unidades = [];
    for (const tag of Object.keys(attrs)) {
        const m = /^PADRON-(\d+)$/.exec(tag);
        if (!m) continue;
        const padron = limpio(attrs[tag]);
        const nomencla = limpio(attrs['NOMENCLATURA-' + m[1]]);
        if (padron || nomencla) unidades.push({ n: parseInt(m[1], 10), padron, nomencla });
    }
    unidades.sort((a, b) => a.n - b.n);

    // Una parcela común trae PADRON y NOMENCLATURA sueltos.
    //
    // Una propiedad horizontal (bloque "parcela-merlo-VARIOS") NO los trae: el
    // polígono es la parcela ORIGINAL y adentro viven las unidades, cada una
    // con su padrón y su nomenclatura. Entonces:
    //   - la nomenclatura del polígono es la de la parcela madre: la de la
    //     primera unidad con las seis cifras de unidad en cero. No se arma con
    //     los atributos MANZANA y PARCELA-MERLO porque en decenas de bloques
    //     están incompletos o no coinciden con la nomenclatura de las unidades;
    //   - el padrón se toma de la primera unidad, porque la parcela madre no
    //     tiene uno propio y sin padrón la parcela quedaría muda al clickearla.
    let nomencla = limpio(attrs.NOMENCLATURA);
    const primera = unidades.find((u) => u.nomencla);
    if (!nomencla && primera && primera.nomencla.length > 6) {
        nomencla = primera.nomencla.slice(0, -6) + '000000';
    }
    const padron = limpio(attrs.PADRON) || (unidades[0] ? unidades[0].padron : null);

    return { padron, nomencla, unidades: unidades.map(({ padron: p, nomencla: n }) => ({ padron: p, nomencla: n })) };
}

// El visor no lee las claves del polígono sino de un segundo archivo de puntos,
// con estos nombres de campo (recortados a 10 caracteres, herencia del
// shapefile). En una propiedad horizontal PADRON y NOMENCLATU no van: así es
// como el visor sabe que tiene que mostrar la lista de unidades.
function propiedadesDelPunto(attrs) {
    const props = {};
    const poner = (campo, tag) => {
        const v = String(attrs[tag] == null ? '' : attrs[tag]).trim();
        if (v) props[campo] = v;
    };
    poner('PARCELA', 'PARCELA');
    poner('PADRON', 'PADRON');
    poner('CIRCUNSCRI', 'CIRCUNSCRIPCION');
    poner('SECCION', 'SECCION');
    poner('MANZANA', 'MANZANA');
    poner('PARCELA_ME', 'PARCELA-MERLO');
    poner('NOMENCLATU', 'NOMENCLATURA');
    poner('T_BIEN', 'T-BIEN');
    poner('T_BIN', 'T-BIN');
    for (const tag of Object.keys(attrs)) {
        const m = /^(PADRON|NOMENCLATURA)-(\d+)$/.exec(tag);
        if (!m) continue;
        if (m[1] === 'PADRON') poner('PADRON_' + m[2], tag);
        else poner(('NOMENCLATURA'.slice(0, 10 - m[2].length)) + m[2], tag);
    }
    return props;
}

function area(puntos) {
    const [ox, oy] = puntos[0];
    let a = 0;
    for (let i = 0, j = puntos.length - 1; i < puntos.length; j = i++) {
        a += (puntos[j][0] - ox) * (puntos[i][1] - oy) - (puntos[i][0] - ox) * (puntos[j][1] - oy);
    }
    return Math.abs(a / 2);
}


// ---------------------------------------------------------------------------
// Cruza cada polígono con el bloque que cae adentro y devuelve el GeoJSON ya
// reproyectado, más el informe de lo que se encontró.
// ---------------------------------------------------------------------------
function convertir(poligonos, bloques) {
    const conClave = bloques.filter((b) => {
        // Solo los bloques de parcela. Los de manzana ("manzana-merlo") marcan
        // la manzana entera y no deben pegarse a una parcela.
        if (!ES_BLOQUE_PARCELA(b.nombre)) return false;
        if (b.x === null || b.y === null || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return false;
        b.claves = clavesDelBloque(b.attrs);
        return b.claves.padron || b.claves.nomencla;
    });

    const LADO = 200; // metros
    const celdas = armarGrilla(poligonos, LADO);
    const asignados = poligonos.map(() => []);
    const contenedores = [];
    let bloquesHuerfanos = 0;

    for (const b of conClave) {
        const candidatos = celdas.get(Math.floor(b.x / LADO) + ':' + Math.floor(b.y / LADO)) || [];
        const adentro = candidatos.filter((i) => {
            const c = poligonos[i].caja;
            return b.x >= c.minx && b.x <= c.maxx && b.y >= c.miny && b.y <= c.maxy &&
                puntoEnPoligono(b.x, b.y, poligonos[i].puntos);
        });
        if (!adentro.length) { bloquesHuerfanos++; continue; }
        // Si hay polígonos encimados, la clave es del más chico.
        adentro.sort((i, j) => area(poligonos[i].puntos) - area(poligonos[j].puntos));
        asignados[adentro[0]].push(b);
        contenedores.push([b, adentro]);
    }

    // Un polígono encimado que quedó sin clave propia toma la que tiene adentro,
    // que es lo que resuelve el visor al hacerle clic. Queda marcado.
    const compartidos = new Set();
    for (const [b, adentro] of contenedores) {
        for (const i of adentro.slice(1)) {
            if (asignados[i].length) continue;
            asignados[i].push(b);
            compartidos.add(i);
        }
    }

    const features = [];
    const informe = {
        poligonos: poligonos.length,
        bloques: bloques.length,
        bloquesConClave: conClave.length,
        bloquesHuerfanos,
        encimados: compartidos.size,
        conUnaClave: 0, sinClave: 0, conVariasClaves: 0,
        abiertos: 0, conLadosCurvos: 0, fueraDeMerlo: 0, propiedadHorizontal: 0,
    };

    poligonos.forEach((p, i) => {
        const bs = asignados[i];
        if (bs.length === 1) informe.conUnaClave++;
        else if (bs.length === 0) informe.sinClave++;
        else informe.conVariasClaves++;

        if (!p.cerrado) informe.abiertos++;
        if (p.curvo) informe.conLadosCurvos++;

        const anillo = [];
        let valido = true;
        for (const [x, y] of p.puntos) {
            if (!Number.isFinite(x) || !Number.isFinite(y) ||
                x < 3000000 || x > 4200000 || y < 6000000 || y > 7000000) { valido = false; break; }
            const [lon, lat] = aWGS84.forward([x, y]);
            const punto = [r6(lon), r6(lat)];
            const previo = anillo[anillo.length - 1];
            if (p.curvo && previo && previo[0] === punto[0] && previo[1] === punto[1]) continue;
            anillo.push(punto);
        }
        if (!valido) { informe.fueraDeMerlo++; return; }

        const pri = anillo[0], ult = anillo[anillo.length - 1];
        if (pri[0] !== ult[0] || pri[1] !== ult[1]) anillo.push([pri[0], pri[1]]);
        if (anillo.length < 4) return;

        const props = { NRO_RENTA: null, NOMENCLA: null };
        if (bs.length >= 1) {
            const c = bs[0].claves;
            props.NRO_RENTA = c.padron;
            props.NOMENCLA = c.nomencla;
            props.PUNTOS = bs.map((b) => ({
                c: aWGS84.forward([b.x, b.y]).map(r6), p: propiedadesDelPunto(b.attrs),
            }));
            if (c.unidades.length) { informe.propiedadHorizontal++; props.UNIDADES = c.unidades; }
        }
        if (bs.length > 1) props.CLAVES_EXTRA = bs.length - 1;
        if (compartidos.has(i)) props.ENCIMADO = true;

        features.push({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [anillo] } });
    });

    informe.features = features.length;
    return { geojson: { type: 'FeatureCollection', features }, informe };
}

// Lee el DXF y lo convierte, en un solo paso.
async function dxfAGeoJSON(archivo) {
    const { poligonos, bloques } = await leerDxf(archivo);
    return convertir(poligonos, bloques);
}

module.exports = { leerDxf, conCurvas, convertir, dxfAGeoJSON, ES_CAPA_PARCELA, ES_BLOQUE_PARCELA };
