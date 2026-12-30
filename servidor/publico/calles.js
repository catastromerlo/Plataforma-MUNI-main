// ============================================================================
// RECORRIDO DE CADA CALLE
// ----------------------------------------------------------------------------
// El plano de Catastro no trae las calles: solo los lotes. El dibujo de cada
// una sale de OpenStreetMap (ejes.json) y el nombre lo pone siempre Renta.
//
//   1. Si OpenStreetMap y Renta le dicen igual, y hay lotes de esa calle al
//      lado, se toma ese recorrido.
//   2. Si no, cuadra por cuadra manda la dirección de los lotes que le dan el
//      frente. Si no hay una mayoría clara, esa cuadra queda sin nombre.
//
// Una calle puede quedar sin recorrido. La página igual marca sus lotes.
// ============================================================================
'use strict';

const KX = 111320 * Math.cos(32.34 * Math.PI / 180), KY = 110900;   // metros por grado
const CELDA = 40, ALCANCE = 25, PASO = 8;

const palabras = (v) => String(v || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim();
const SOBRAN = new Set(('AV AVDA AVENIDA BV BLVD BOULEVARD CALLE PJE PASAJE CNEL CORONEL GRAL GENERAL PTE PRESIDENTE DR DOCTOR SGTO SARGENTO PBRO ' +
    'PRESBITERO PADRE NRO N PROVINCIAL PROV NACIONAL DE DEL LA LAS LOS EL Y POETA CAP CAPITAN ING INGENIERO TTE TENIENTE DON FRAY GOB GOBERNADOR SEN SENADOR PROF').split(' '));
const importantes = (v) => palabras(v).split(' ').filter((w) => w && !SOBRAN.has(w) && !/^[A-Z]$/.test(w));

// "Calle pública" son muchas calles distintas, y con barra son dos.
const esGenerica = (v) => /PUBLICA|SIN NOMBRE|NO ABIERTA|ESPACIO VERDE|PROYECTADA|\//.test(String(v || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')) || !palabras(v);

function unaLetra(a, b) {
    if (a === b) return true;
    if (Math.min(a.length, b.length) < 5 || /\d/.test(a + b) || Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (a[i] === b[i]) i++;
    return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}
// 2: mismo nombre. 1: uno es la forma corta del otro. 0: distintos.
function parecido(a, b) {
    if (palabras(a) === palabras(b)) return 2;
    const p = importantes(a), q = importantes(b);
    if (!p.length || !q.length) return 0;
    if (p.length === q.length) return p.every((w, i) => unaLetra(w, q[i])) ? 2 : 0;
    const [corta, larga] = p.length < q.length ? [p, q] : [q, p];
    return corta.every((w) => larga.includes(w)) && corta.some((w) => w.length > 4) ? 1 : 0;
}

const distancia = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// Lados de un lote: junta los tramos que siguen casi derecho.
function lados(anillo) {
    const n = anillo.length, rumbo = (i) => Math.atan2(anillo[(i + 1) % n][1] - anillo[i][1], anillo[(i + 1) % n][0] - anillo[i][0]);
    const esquinas = [];
    for (let i = 0; i < n; i++) {
        const g = Math.abs(rumbo(i) - rumbo((i - 1 + n) % n));
        if (Math.min(g, 2 * Math.PI - g) > .3) esquinas.push(i);
    }
    const largo = new Array(n).fill(0);
    if (!esquinas.length) return largo;
    esquinas.forEach((desde, k) => {
        const hasta = esquinas[(k + 1) % esquinas.length], tramos = [];
        let i = desde, l = 0;
        do { l += distancia(anillo[i], anillo[(i + 1) % n]); tramos.push(i); i = (i + 1) % n; } while (i !== hasta);
        for (const t of tramos) largo[t] = l;
    });
    return largo;
}

function grillaDeLotes(lotes) {
    const celdas = new Map();
    lotes.forEach((lote, numero) => {
        for (const anillo of lote.anillos) {
            const a = anillo.slice();
            if (a.length > 1 && distancia(a[0], a[a.length - 1]) < .05) a.pop();
            if (a.length < 3) continue;
            const largo = lados(a);
            // En una esquina, la dirección es la del lado que mide lo que dice
            // Renta de frente: el otro da a una calle con otro nombre.
            const mide = (i) => lote.frente && Math.abs(largo[i] - lote.frente) <= Math.max(.6, lote.frente * .08);
            const hayFrente = a.some((_, i) => mide(i));
            a.forEach((p, i) => {
                const q = a[(i + 1) % a.length];
                const peso = hayFrente ? (mide(i) ? 1 : 0) : lote.esquina ? .25 : 1;
                const n = Math.max(1, Math.ceil(distancia(p, q) / (CELDA / 2)));
                const vistas = new Set();
                for (let t = 0; t <= n; t++) {
                    const k = Math.floor((p[0] + (q[0] - p[0]) * t / n) / CELDA) + ',' + Math.floor((p[1] + (q[1] - p[1]) * t / n) / CELDA);
                    if (vistas.has(k)) continue;
                    vistas.add(k);
                    if (!celdas.has(k)) celdas.set(k, []);
                    celdas.get(k).push({ p, q, numero, peso });
                }
            });
        }
    });
    return celdas;
}

function primerLote(celdas, o, d) {
    let cerca = ALCANCE, hallado = null;
    const vistas = new Set();
    for (let s = 0; s <= ALCANCE; s += CELDA / 4) {
        const cx = Math.floor((o[0] + d[0] * s) / CELDA), cy = Math.floor((o[1] + d[1] * s) / CELDA);
        for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) {
            const k = (cx + i) + ',' + (cy + j);
            if (vistas.has(k)) continue;
            vistas.add(k);
            for (const b of celdas.get(k) || []) {
                const ex = b.q[0] - b.p[0], ey = b.q[1] - b.p[1], det = d[0] * ey - d[1] * ex;
                if (Math.abs(det) < 1e-9) continue;
                const wx = b.p[0] - o[0], wy = b.p[1] - o[1];
                const t = (wx * ey - wy * ex) / det, u = (wx * d[1] - wy * d[0]) / det;
                if (t >= 0 && t < cerca && u >= 0 && u <= 1) { cerca = t; hallado = b; }
            }
        }
    }
    return hallado;
}

function votar(cuadra, celdas, lotes) {
    cuadra.votos = new Map();
    cuadra.cerca = new Set();
    const { puntos } = cuadra;
    for (let i = 1; i < puntos.length; i++) {
        const a = puntos[i - 1], b = puntos[i], l = distancia(a, b);
        if (!l) continue;
        for (let s = 0; s <= l; s += CELDA) {
            const cx = Math.floor((a[0] + (b[0] - a[0]) * s / l) / CELDA), cy = Math.floor((a[1] + (b[1] - a[1]) * s / l) / CELDA);
            for (let x = -1; x < 2; x++) for (let y = -1; y < 2; y++) for (const o of celdas.get((cx + x) + ',' + (cy + y)) || []) cuadra.cerca.add(lotes[o.numero].calle);
        }
        const u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], n = Math.max(1, Math.round(l / PASO));
        for (let k = 0; k < n; k++) for (const z of [1, -1]) {
            const t = l * (k + .5) / n;
            const b2 = primerLote(celdas, [a[0] + u[0] * t, a[1] + u[1] * t], [-u[1] * z, u[0] * z]);
            const calle = b2 ? lotes[b2.numero].calle : -1;
            if (calle >= 0 && b2.peso) cuadra.votos.set(calle, (cuadra.votos.get(calle) || 0) + b2.peso);
        }
    }
}

const sumar = (cuadras) => {
    const v = new Map();
    for (const c of cuadras) for (const [k, n] of c.votos) v.set(k, (v.get(k) || 0) + n);
    return v;
};
function mayoria(votos, minimo, generica) {
    let total = 0, mejor = -1, mas = 0;
    for (const [c, n] of votos) { total += n; if (n > mas && !generica[c]) { mas = n; mejor = c; } }
    return mas >= minimo && mas / total >= .6 ? mejor : -1;
}

const punta = (p) => Math.round(p[0] * 10) + ',' + Math.round(p[1] * 10);

function pedazosUnidos(cuadras) {
    const porPunta = new Map(), vistas = new Set(), salida = [];
    const puntas = (c) => [punta(c.puntos[0]), punta(c.puntos[c.puntos.length - 1])];
    for (const c of cuadras) for (const k of puntas(c)) porPunta.set(k, [...(porPunta.get(k) || []), c]);
    for (const inicio of cuadras) {
        if (vistas.has(inicio)) continue;
        const grupo = [], cola = [inicio];
        vistas.add(inicio);
        while (cola.length) {
            const c = cola.pop();
            grupo.push(c);
            for (const k of puntas(c)) for (const o of porPunta.get(k)) if (!vistas.has(o)) { vistas.add(o); cola.push(o); }
        }
        salida.push(grupo);
    }
    return salida;
}

// Une las cuadras que se tocan punta con punta.
function encadenar(lineas) {
    const quedan = lineas.map((l) => l.slice()), salida = [];
    while (quedan.length) {
        let linea = quedan.pop();
        for (let i = 0; i < quedan.length; i++) {
            const o = quedan[i], a = punta(linea[0]), z = punta(linea[linea.length - 1]), oa = punta(o[0]), oz = punta(o[o.length - 1]);
            if (z === oa) linea = linea.concat(o.slice(1));
            else if (z === oz) linea = linea.concat(o.slice(0, -1).reverse());
            else if (a === oz) linea = o.concat(linea.slice(1));
            else if (a === oa) linea = o.slice().reverse().concat(linea.slice(1));
            else continue;
            quedan.splice(i, 1);
            i = -1;
        }
        salida.push(linea);
    }
    return salida;
}

// Suma las cuadras propuestas que siguen derecho desde una punta de su calle.
function alargar(cuadras, propuestas) {
    const extremos = (c) => {
        const p = c.puntos, n = p.length - 1, rumbo = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
        return [{ k: punta(p[0]), sale: rumbo(p[0], p[1]) }, { k: punta(p[n]), sale: rumbo(p[n], p[n - 1]) }];
    };
    const puntas = new Map();
    const anotar = (c) => { for (const e of extremos(c)) { const k = c.calle + '|' + e.k; puntas.set(k, [...(puntas.get(k) || []), e.sale]); } };
    for (const c of cuadras) if (c.calle >= 0) anotar(c);
    for (let cambio = true; cambio;) {
        cambio = false;
        for (const [c, calle] of propuestas) {
            const sigue = extremos(c).some((e) => (puntas.get(calle + '|' + e.k) || []).some((s) => Math.cos(s - e.sale) < -.82));
            if (!sigue) continue;
            c.calle = calle;
            propuestas.delete(c);
            anotar(c);
            cambio = true;
        }
    }
}

// lotes = [{ anillos: [[[lng, lat], ...]], calle (número en nombres, o -1), frente, esquina }]
// Devuelve, para cada calle de la lista, sus líneas en [lng, lat].
function trazar({ nombres: deOSM, ejes }, nombres, lotes) {
    const aMetros = ([lng, lat]) => [(lng + 65) * KX, (lat + 32.3) * KY];
    const enMetros = lotes.map((l) => ({ ...l, anillos: l.anillos.map((a) => a.map(aMetros)) }));
    const celdas = grillaDeLotes(enMetros);
    const generica = nombres.map(esGenerica);
    const cuadras = ejes.map(([nombre, d]) => {
        const puntos = [];
        let x = 0, y = 0;
        for (let i = 0; i < d.length; i += 2) { x += d[i]; y += d[i + 1]; puntos.push([x / 1e6 * KX, y / 1e6 * KY]); }
        return { nombre, puntos, calle: -1 };
    });
    for (const c of cuadras) votar(c, celdas, enMetros);

    const porNombre = new Map();
    for (const c of cuadras) if (c.nombre >= 0) porNombre.set(c.nombre, [...(porNombre.get(c.nombre) || []), c]);
    const conMismoNombre = new Set();
    let exactas = new Set();
    for (const nivel of [2, 1]) for (const [n, suyas] of porNombre) {
        if (nivel === 1 && !exactas.size) exactas = new Set(conMismoNombre);
        if (suyas.some((c) => c.calle >= 0)) continue;
        const candidatas = nombres.map((_, i) => i).filter((i) => !generica[i] && parecido(nombres[i], deOSM[n]) === nivel && (nivel === 2 || !exactas.has(i)));
        if (!candidatas.length) continue;
        const votos = sumar(suyas);
        const exacta = (i) => (palabras(nombres[i]) === palabras(deOSM[n]) ? .5 : 0);
        const calle = candidatas.sort((a, b) => (votos.get(b) || 0) + exacta(b) - (votos.get(a) || 0) - exacta(a))[0];
        // Dos calles pueden llamarse igual: vale solo donde hay lotes de esta.
        for (const pedazo of pedazosUnidos(suyas)) {
            if (!pedazo.some((c) => c.cerca.has(calle))) continue;
            for (const c of pedazo) c.calle = calle;
            conMismoNombre.add(calle);
        }
    }
    // Lo que sale de la dirección de los lotes. Si la calle ya tiene recorrido
    // propio, solo puede alargarlo derecho: hay barrios enteros que en Renta
    // figuran con la calle de la entrada.
    const propuestas = new Map();
    const proponer = (c, calle) => {
        if (calle < 0) return;
        if (conMismoNombre.has(calle)) propuestas.set(c, calle); else c.calle = calle;
    };
    for (const suyas of porNombre.values()) {
        if (suyas.some((c) => c.calle >= 0)) continue;
        for (const pedazo of pedazosUnidos(suyas)) {
            const calle = mayoria(sumar(pedazo), 6, generica);
            for (const c of pedazo) proponer(c, calle);
        }
    }
    for (const c of cuadras) if (c.calle < 0 && !propuestas.has(c)) proponer(c, mayoria(c.votos, 3, generica));
    alargar(cuadras, propuestas);
    // También vale otro tramo suelto, si es derecho y tiene lotes de sobra.
    const porCalle = new Map();
    for (const [c, calle] of propuestas) porCalle.set(calle, [...(porCalle.get(calle) || []), c]);
    for (const [calle, suyas] of porCalle) for (const pedazo of pedazosUnidos(suyas)) {
        const linea = encadenar(pedazo.map((c) => c.puntos));
        if (linea.length > 1 || (sumar(pedazo).get(calle) || 0) < 8) continue;
        const l = linea[0], largo = l.slice(1).reduce((t, q, i) => t + distancia(l[i], q), 0);
        if (distancia(l[0], l[l.length - 1]) > largo * .85) for (const c of pedazo) c.calle = calle;
    }

    // Las rutas siguen mucho más allá de la Villa: se corta donde no hay lotes.
    const hayLotes = (c) => c.puntos.some(([x, y]) => {
        for (let i = -8; i <= 8; i++) for (let j = -8; j <= 8; j++) if (celdas.has((Math.floor(x / CELDA) + i) + ',' + (Math.floor(y / CELDA) + j))) return true;
        return false;
    });
    for (const c of cuadras) if (c.calle >= 0 && !hayLotes(c)) c.calle = -1;

    return nombres.map((_, i) => encadenar(cuadras.filter((c) => c.calle === i).map((c) => c.puntos))
        .map((l) => l.map(([x, y]) => [x / KX - 65, y / KY - 32.3])));
}

module.exports = { trazar, esGenerica, parecido };
