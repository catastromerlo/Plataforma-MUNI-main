// Lee los archivos que arma el visor de la Muni (servidor/publico/generar.js).
// Las coordenadas vienen como enteros y cada una es la diferencia con la anterior.

const ORIGEN = [-65, -32.3];
const CELDAS = 2 ** 16;         // mismo tamaño que un cuadro del mapa en zoom 16

export const sinAcentos = (v) => String(v || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function decodificar(numeros, escala) {
    const puntos = new Array(numeros.length / 2);
    let x = 0, y = 0;
    for (let i = 0; i < numeros.length; i += 2) {
        x += numeros[i]; y += numeros[i + 1];
        puntos[i / 2] = [ORIGEN[1] + y / escala, ORIGEN[0] + x / escala];
    }
    return puntos;
}

// Web Mercator con el mundo entero entre 0 y 1.
function proyectar(puntos) {
    const m = new Float64Array(puntos.length * 2);
    puntos.forEach(([lat, lng], i) => {
        const s = Math.sin(lat * Math.PI / 180);
        m[i * 2] = lng / 360 + .5;
        m[i * 2 + 1] = .5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
    });
    return m;
}

export class Dibujo {
    constructor() { this.formas = []; this.grilla = new Map(); }

    agregar(anillos) {
        const m = anillos.map(proyectar);
        let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
        for (const a of m) for (let i = 0; i < a.length; i += 2) {
            x0 = Math.min(x0, a[i]); x1 = Math.max(x1, a[i]); y0 = Math.min(y0, a[i + 1]); y1 = Math.max(y1, a[i + 1]);
        }
        const n = this.formas.push({ m, x0, y0, x1, y1 }) - 1;
        this.celdas(x0, y0, x1, y1, (k) => { if (!this.grilla.has(k)) this.grilla.set(k, []); this.grilla.get(k).push(n); });
    }

    celdas(x0, y0, x1, y1, hacer) {
        for (let i = Math.floor(x0 * CELDAS); i <= Math.floor(x1 * CELDAS); i++)
            for (let j = Math.floor(y0 * CELDAS); j <= Math.floor(y1 * CELDAS); j++) hacer(i * CELDAS + j);
    }

    enRecuadro(x0, y0, x1, y1) {
        const hallados = new Set();
        this.celdas(x0, y0, x1, y1, (k) => { for (const n of this.grilla.get(k) || []) hallados.add(n); });
        return [...hallados].filter((n) => { const f = this.formas[n]; return f.x1 >= x0 && f.x0 <= x1 && f.y1 >= y0 && f.y0 <= y1; });
    }

    // Si hay dos encimadas, gana la más chica.
    enPunto(latlng) {
        const [x, y] = proyectar([[latlng.lat, latlng.lng]]);
        let mejor = -1, menor = Infinity;
        for (const n of this.enRecuadro(x, y, x, y)) {
            const f = this.formas[n], tamano = (f.x1 - f.x0) * (f.y1 - f.y0);
            if (tamano < menor && adentro(x, y, f.m)) { mejor = n; menor = tamano; }
        }
        return mejor;
    }
}

function adentro(x, y, anillos) {
    let si = false;
    for (const a of anillos) for (let i = 0, j = a.length - 2; i < a.length; j = i, i += 2) {
        if ((a[i + 1] > y) !== (a[j + 1] > y) && x < (a[j] - a[i]) * (y - a[i + 1]) / (a[j + 1] - a[i + 1]) + a[i]) si = !si;
    }
    return si;
}

async function pedir(ruta) {
    const r = await fetch(ruta);
    if (!r.ok) throw new Error(`${ruta}: ${r.status}`);
    return r.json();
}

export async function cargarParcelas() {
    const [d, normativa, verdes] = await Promise.all([pedir('datos/parcelas.json'), pedir('zonas.json'), pedir('datos/verdes.json')]);
    const dibujo = new Dibujo();
    const parcelas = d.p.map(([nomenclatura, g, superficie, segunPlano, frente, calle, numero, barrio, zonas, estado, ubicacion, ph], indice) => {
        const anillos = g.map((a) => decodificar(a, 1e7));
        dibujo.agregar(anillos);
        return {
            indice, nomenclatura, anillos, superficie, segunPlano: Boolean(segunPlano), frente, numero,
            calle: d.calles[calle] || '', barrio: d.barrios[barrio] || '', zonas: zonas.map((z) => d.zonas[z]),
            estado, ubicacion, ph: Boolean(ph)
        };
    });
    // Las reservas van aparte: adentro puede haber lotes, y al tocar gana el lote.
    const dibujoVerde = new Dibujo(), dibujoReserva = new Dibujo();
    const espacios = verdes.map((v) => {
        const contorno = decodificar(v.contorno, 1e7);
        (v.tipo === 'reserva' ? dibujoReserva : dibujoVerde).agregar([contorno]);
        return { ...v, contorno };
    });
    const plazas = espacios.filter((v) => v.tipo !== 'reserva'), reservas = espacios.filter((v) => v.tipo === 'reserva');
    return { parcelas, dibujo, normativa, espacios, plazas, reservas, dibujoVerde, dibujoReserva, fecha: d.fecha, demo: d.demo };
}

export async function cargarEdificado() {
    const dibujo = new Dibujo();
    for (const a of await pedir('datos/edificado.json')) dibujo.agregar([decodificar(a, 1e6)]);
    return dibujo;
}

export async function cargarFondo() {
    const d = await pedir('datos/fondo.json');
    return {
        barrios: d.barrios.map(([nombre, a]) => ({ nombre, contorno: decodificar(a, 1e6) })),
        arroyos: d.arroyos.map((a) => decodificar(a, 1e6))
    };
}
