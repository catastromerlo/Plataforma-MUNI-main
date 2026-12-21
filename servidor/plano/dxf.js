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
// polígono), no con el más cercano. El "más cercano" es lo que venía dejando
// parcelas con la nomenclatura del vecino.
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
            if (pol.puntos.length >= 3 && ES_CAPA_PARCELA(pol.capa)) poligonos.push(pol);
            pol = null;
        }
        if (attrib && ins) {
            if (attrib.tag) ins.attrs[attrib.tag] = attrib.valor;
            attrib = null;
        }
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
                if (ins) { bloques.push(ins); ins = null; }
            }
            ent = tipo;

            if (seccion === 'ENTITIES') {
                if (tipo === 'LWPOLYLINE') pol = { capa: '', cerrado: false, bulge: false, puntos: [] };
                else if (tipo === 'INSERT') ins = { capa: '', nombre: '', x: null, y: null, attrs: {} };
                else if (tipo === 'ATTRIB' && ins) attrib = { tag: null, valor: '' };
            }
            continue;
        }

        if (codigo === '2' && ent === 'SECTION') { seccion = valor.trim(); continue; }
        if (seccion !== 'ENTITIES') continue;

        if (ent === 'LWPOLYLINE' && pol) {
            if (codigo === '8') pol.capa = valor.trim();
            else if (codigo === '70') pol.cerrado = (parseInt(valor.trim(), 10) & 1) === 1;
            else if (codigo === '42') pol.bulge = true;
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
        } else if (ent === 'ATTRIB' && attrib) {
            // Ojo al orden: en DXF el valor (1) viene ANTES del tag (2).
            if (codigo === '1') attrib.valor = valor;
            else if (codigo === '2') attrib.tag = valor.trim();
        }
    }
    cerrarEntidad();
    if (ins) bloques.push(ins);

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
    //   - la nomenclatura del polígono se arma como la de la parcela madre,
    //     con las seis cifras de unidad en cero (circ + secc + mza + parcela);
    //   - el padrón se toma de la primera unidad, porque la parcela madre no
    //     tiene uno propio y sin padrón la parcela quedaría muda al clickearla.
    let nomencla = limpio(attrs.NOMENCLATURA);
    if (!nomencla && unidades.length) {
        const circ = limpio(attrs.CIRCUNSCRIPCION);
        const secc = limpio(attrs.SECCION);
        const mza = limpio(attrs.MANZANA);
        const parc = limpio(attrs['PARCELA-MERLO']);
        if (circ && secc && mza && parc) nomencla = circ + secc + mza + parc + '000000';
        else if (unidades[0].nomencla && unidades[0].nomencla.length === 22) {
            nomencla = unidades[0].nomencla.slice(0, 16) + '000000';
        }
    }
    const padron = limpio(attrs.PADRON) || (unidades[0] ? unidades[0].padron : null);

    return { padron, nomencla, unidades: unidades.map(({ padron: p, nomencla: n }) => ({ padron: p, nomencla: n })) };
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
    let bloquesHuerfanos = 0;

    for (const b of conClave) {
        const candidatos = celdas.get(Math.floor(b.x / LADO) + ':' + Math.floor(b.y / LADO));
        if (!candidatos) { bloquesHuerfanos++; continue; }
        let encontrado = false;
        for (const i of candidatos) {
            const p = poligonos[i];
            const c = p.caja;
            if (b.x < c.minx || b.x > c.maxx || b.y < c.miny || b.y > c.maxy) continue;
            if (puntoEnPoligono(b.x, b.y, p.puntos)) { asignados[i].push(b); encontrado = true; break; }
        }
        if (!encontrado) bloquesHuerfanos++;
    }

    const features = [];
    const informe = {
        poligonos: poligonos.length,
        bloques: bloques.length,
        bloquesConClave: conClave.length,
        bloquesHuerfanos,
        conUnaClave: 0, sinClave: 0, conVariasClaves: 0,
        abiertos: 0, conLadosCurvos: 0, fueraDeMerlo: 0, propiedadHorizontal: 0,
    };

    poligonos.forEach((p, i) => {
        const bs = asignados[i];
        if (bs.length === 1) informe.conUnaClave++;
        else if (bs.length === 0) informe.sinClave++;
        else informe.conVariasClaves++;

        if (!p.cerrado) informe.abiertos++;
        if (p.bulge) informe.conLadosCurvos++;

        const anillo = [];
        let valido = true;
        for (const [x, y] of p.puntos) {
            if (!Number.isFinite(x) || !Number.isFinite(y) ||
                x < 3000000 || x > 4200000 || y < 6000000 || y > 7000000) { valido = false; break; }
            const [lon, lat] = aWGS84.forward([x, y]);
            anillo.push([r6(lon), r6(lat)]);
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
            if (c.unidades.length) { informe.propiedadHorizontal++; props.UNIDADES = c.unidades; }
        }
        if (bs.length > 1) props.CLAVES_EXTRA = bs.length - 1;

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

module.exports = { leerDxf, convertir, dxfAGeoJSON, ES_CAPA_PARCELA, ES_BLOQUE_PARCELA };
