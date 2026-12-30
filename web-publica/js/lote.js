// Dibujo del lote con lo que mide cada lado, sacado del plano.
import { esc } from './texto.js';

const ANCHO = 360, ALTO = 230, MARGEN = 46;
const KY = 110900;
const mostrarMetros = (n) => new Intl.NumberFormat('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);

// Un lado es todo lo que va de una esquina a la otra, aunque en el plano esté
// partido en tramos o sea una curva suave.
function ladosDe(a) {
    const n = a.length;
    const rumbo = (i) => Math.atan2(a[(i + 1) % n][1] - a[i][1], a[(i + 1) % n][0] - a[i][0]);
    const esquinas = [];
    for (let i = 0; i < n; i++) {
        const g = Math.abs(rumbo(i) - rumbo((i - 1 + n) % n));
        if (Math.min(g, 2 * Math.PI - g) > .3) esquinas.push(i);
    }
    return esquinas.length < 3 ? [] : esquinas.map((desde, k) => {
        const hasta = esquinas[(k + 1) % esquinas.length], puntos = [a[desde]];
        for (let i = desde; i !== hasta;) { i = (i + 1) % n; puntos.push(a[i]); }
        return { puntos, largo: puntos.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - puntos[i][0], p[1] - puntos[i][1]), 0) };
    });
}

// Distancia en metros de un punto a la línea más cercana.
function hastaLinea([x, y], lineas) {
    let menor = Infinity;
    for (const l of lineas) for (let i = 1; i < l.length; i++) {
        const [ax, ay] = l[i - 1], dx = l[i][0] - ax, dy = l[i][1] - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        menor = Math.min(menor, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
    return menor;
}

// Un lote medial con varios lados libres suele dar también a un arroyo o a un
// hueco del plano. Queda el lado de su calle: el más cercano al recorrido o, si
// no hay recorrido, el que mide lo que Renta dice de frente.
function ladoDeSuCalle(frentes, frente, lineas) {
    const elegir = (medida, margen) => {
        const [a, b] = frentes.map((l) => ({ l, v: medida(l) })).sort((x, y) => x.v - y.v);
        return b.v - a.v > margen ? [a.l] : null;
    };
    const medio = ({ puntos }) => { const a = puntos[0], b = puntos[puntos.length - 1]; return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; };
    return (lineas && elegir((l) => hastaLinea(medio(l), lineas), 3)) || (frente && elegir((l) => Math.abs(l.largo - frente), 1)) || frentes;
}

// Pasa el lote a metros y averigua qué lados dan a la calle.
function medir(p, dibujo, traza) {
    const [lat0, lng0] = p.centro, kx = 111320 * Math.cos(lat0 * Math.PI / 180);
    const enMetros = (anillo) => {
        const a = anillo.map(([lat, lng]) => [(lng - lng0) * kx, (lat0 - lat) * KY]);
        if (a.length > 1 && Math.hypot(a[0][0] - a[a.length - 1][0], a[0][1] - a[a.length - 1][1]) < .05) a.pop();
        return a;
    };
    const lote = enMetros(p.anillos[0]);
    if (lote.length < 3) return null;
    const sentido = lote.reduce((s, q, i) => { const r = lote[(i + 1) % lote.length]; return s + q[0] * r[1] - r[0] * q[1]; }, 0) > 0 ? 1 : -1;
    const afuera = (a, b) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[1] - a[1]) / l * sentido, -(b[0] - a[0]) / l * sentido]; };
    // Da a la calle el lado que no tiene otra parcela pegada.
    const daALaCalle = ({ puntos, largo }) => {
        let libre = 0;
        for (let i = 1; i < puntos.length; i++) {
            const a = puntos[i - 1], b = puntos[i], n = afuera(a, b);
            const m = [(a[0] + b[0]) / 2 + n[0] * 3, (a[1] + b[1]) / 2 + n[1] * 3];
            if (dibujo.enPunto({ lat: lat0 - m[1] / KY, lng: lng0 + m[0] / kx }) < 0) libre += Math.hypot(b[0] - a[0], b[1] - a[1]);
        }
        return libre > largo * .6;
    };

    const lados = ladosDe(lote);
    let frentes = lados.filter(daALaCalle);
    if (p.ubicacion === 'M' && frentes.length > 1) frentes = ladoDeSuCalle(frentes, p.frente, traza && traza.map((l) => l.map(([lat, lng]) => [(lng - lng0) * kx, (lat0 - lat) * KY])));
    for (const l of frentes) l.calle = true;
    return { lote, lados, frentes, afuera, enMetros, aLugar: ([x, y]) => [lat0 - y / KY, lng0 + x / kx] };
}

// Dónde pararse en la calle para mirar el lote de frente. En una esquina se usa
// el lado que mide lo que Renta dice de frente.
export function miradaDesdeLaCalle(p, dibujo, traza) {
    const m = medir(p, dibujo, traza);
    if (!m || !m.frentes.length) return { lugar: p.centro, rumbo: null };
    const l = [...m.frentes].sort((a, b) => (p.frente ? Math.abs(a.largo - p.frente) - Math.abs(b.largo - p.frente) : b.largo - a.largo))[0];
    const a = l.puntos[0], b = l.puntos[l.puntos.length - 1], n = m.afuera(a, b);
    const calle = [(a[0] + b[0]) / 2 + n[0] * 6, (a[1] + b[1]) / 2 + n[1] * 6];
    return { lugar: m.aLugar(calle), rumbo: Math.round(Math.atan2(-n[0], n[1]) * 180 / Math.PI + 360) % 360 };
}

export function dibujarLote(p, { dibujo, parcelas, calle, traza }) {
    const m = medir(p, dibujo, traza);
    if (!m) return '';
    const { lote, lados, frentes, afuera, enMetros } = m;
    const xs = lote.map((q) => q[0]), ys = lote.map((q) => q[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const escala = Math.min((ANCHO - MARGEN * 2) / (x1 - x0), (ALTO - MARGEN * 2) / (y1 - y0));
    const px = ([x, y]) => [ANCHO / 2 + (x - (x0 + x1) / 2) * escala, ALTO / 2 + (y - (y0 + y1) / 2) * escala];
    const camino = (a, cerrar) => a.map(px).map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('') + (cerrar ? 'Z' : '');

    const conMedida = lados.filter((l) => l.largo * escala >= 30).sort((a, b) => b.largo - a.largo).slice(0, 8);
    const rotulo = (l, separacion, texto, clase) => {
        const a = l.puntos[0], b = l.puntos[l.puntos.length - 1], n = afuera(a, b);
        const medio = px(l.puntos.length > 2 ? l.puntos[Math.floor(l.puntos.length / 2)] : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
        let giro = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
        if (giro > 90) giro -= 180; else if (giro <= -90) giro += 180;
        const x = medio[0] + n[0] * separacion, y = medio[1] + n[1] * separacion;
        return `<text class="${clase}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${giro.toFixed(1)})" dy=".35em">${esc(texto)}</text>`;
    };

    const f = dibujo.formas[p.indice], mx = (f.x1 - f.x0) * 1.2 + 1e-7, my = (f.y1 - f.y0) * 1.2 + 1e-7;
    const vecinos = dibujo.enRecuadro(f.x0 - mx, f.y0 - my, f.x1 + mx, f.y1 + my).filter((n) => n !== p.indice).slice(0, 80)
        .map((n) => camino(enMetros(parcelas[n].anillos[0]), true)).join('');
    const nombreCalle = calle && frentes.length === 1 ? rotulo(frentes[0], 33, calle, 'lote-calle') : '';
    const descripcion = conMedida.map((l) => `${mostrarMetros(l.largo)} metros${l.calle ? ' sobre la calle' : ''}`).join(', ');

    return `<figure class="lote">
        <svg viewBox="0 0 ${ANCHO} ${ALTO}" role="img" aria-label="Dibujo del lote. Lados: ${descripcion || 'sin medidas'}.">
            <path class="lote-vecinos" d="${vecinos}"/>
            <path class="lote-forma" d="${p.anillos.map((a) => camino(enMetros(a), true)).join('')}"/>
            ${frentes.map((l) => `<path class="lote-frente" d="${camino(l.puntos)}"/>`).join('')}
            ${conMedida.map((l) => rotulo(l, 14, `${mostrarMetros(l.largo)} m`, 'lote-medida')).join('')}${nombreCalle}
            <g class="lote-norte" transform="translate(${ANCHO - 20} 24)"><path d="M0-12 5 3 0 0-5 3Z"/><text y="15">N</text></g>
        </svg>
        <figcaption>${frentes.length ? '<i></i>Lado que da a la calle. ' : ''}Medidas aproximadas, tomadas del plano.</figcaption>
    </figure>`;
}
