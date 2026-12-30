// Sugerencias mientras se escribe. Perdona acentos, abreviaturas y errores de
// tipeo: "indpendencia" encuentra Independencia y "avenida" encuentra "AV.".
import { sinAcentos } from './texto.js';

const LARGAS = {
    AV: ['AVENIDA', 'AVDA'], BV: ['BOULEVARD', 'BULEVAR'], PJE: ['PASAJE'], GRAL: ['GENERAL'], CNEL: ['CORONEL'], PTE: ['PRESIDENTE'],
    DR: ['DOCTOR'], SGTO: ['SARGENTO'], PBRO: ['PRESBITERO'], GOB: ['GOBERNADOR'], SEN: ['SENADOR'], PROF: ['PROFESOR'],
    SECC: ['SECCION'], NRO: ['NUMERO']
};
const RELLENO = new Set(['CALLE', 'DE', 'DEL', 'LA', 'LAS', 'LOS', 'EL', 'Y', 'NRO', 'N']);
const partir = (v) => sinAcentos(v).replace(/[^A-Z0-9Ñ]+/g, ' ').trim().split(' ').filter(Boolean);

// Letras de diferencia (cambiada, de más, de menos o dos dadas vuelta).
function diferencia(a, b) {
    let previa = [], fila = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const nueva = [i];
        for (let j = 1; j <= b.length; j++) {
            nueva[j] = Math.min(fila[j] + 1, nueva[j - 1] + 1, fila[j - 1] + (a[i - 1] !== b[j - 1]));
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) nueva[j] = Math.min(nueva[j], previa[j - 2] + 1);
        }
        previa = fila; fila = nueva;
    }
    return fila[b.length];
}

// 0 palabra igual, 1 empieza así, 3 o más con errores, Infinity no es.
function parecido(escrita, palabra) {
    if (escrita === palabra) return 0;
    if (/\d/.test(escrita)) return Infinity;
    if (palabra.startsWith(escrita)) return 1;
    const tolera = escrita.length >= 7 ? 2 : escrita.length >= 4 ? 1 : 0;
    if (!tolera) return Infinity;
    let menor = Infinity;
    for (let l = escrita.length - 1; l <= escrita.length + 1; l++) menor = Math.min(menor, diferencia(escrita, palabra.slice(0, l)));
    return menor <= tolera ? 2 + menor : Infinity;
}

export function crearBuscador(parcelas, nombres, esGenerica, barrios = []) {
    const calles = nombres.map((nombre, indice) => ({
        indice, nombre, generica: esGenerica(nombre), lotes: [],
        palabras: partir(nombre).map((w) => [w, ...(LARGAS[w] || [])])
    }));
    for (const p of parcelas) if (calles[p.calleIndice]) calles[p.calleIndice].lotes.push(p);

    const deBarrios = barrios.map((barrio) => ({ barrio, lotes: barrio.lotes, palabras: partir(barrio.nombre).map((w) => [w]) }));

    function buscarCalles(escritas, lista = calles) {
        const pesan = escritas.filter((w) => !RELLENO.has(w));
        const usar = pesan.length ? pesan : escritas;
        const halladas = [];
        for (const calle of lista) {
            if (!calle.lotes.length) continue;
            let total = 0;
            const marcadas = new Map();
            for (const w of usar) {
                let mejor = Infinity, donde = -1;
                calle.palabras.forEach((formas, i) => {
                    const v = Math.min(...formas.map((f) => parecido(w, f)));
                    if (v < mejor) { mejor = v; donde = i; }
                });
                total += mejor;
                if (total === Infinity) break;
                marcadas.set(donde, mejor <= 1 && calle.palabras[donde][0].startsWith(w) ? w.length : calle.palabras[donde][0].length);
            }
            if (total < Infinity) halladas.push({ calle, puntos: total + (calle.palabras.length - marcadas.size) * .1, marcadas });
        }
        halladas.sort((a, b) => a.puntos - b.puntos || b.calle.lotes.length - a.calle.lotes.length);
        // Si alguna coincide bien, las que solo se parecen estorban.
        const exactas = halladas.filter((h) => h.puntos < usar.length * 2);
        return exactas.length ? exactas : halladas;
    }

    // Devuelve [{ calle, marcadas }], [{ barrio, marcadas }] y [{ parcela }], en el orden en que se muestran.
    function buscar(texto) {
        const junto = texto.toUpperCase().replace(/[\s.-]/g, '');
        if (/\d{8,}/.test(junto)) return parcelas.filter((p) => p.nomenclatura.replace(/-/g, '').startsWith(junto)).slice(0, 8).map((parcela) => ({ parcela }));
        const escritas = partir(texto);
        if (escritas.join('').length < 2) return [];

        // Un barrio exacto va primero; si solo se parece, después de las calles.
        const barriosHallados = buscarCalles(escritas, deBarrios).slice(0, 3).map((h) => ({ barrio: h.calle.barrio, marcadas: h.marcadas, bien: h.puntos < 1 }));
        const conBarrios = (lista) => [...barriosHallados.filter((b) => b.bien), ...lista, ...barriosHallados.filter((b) => !b.bien)];

        const conCalle = (lista, maximo) => lista.filter((h) => !h.calle.generica).slice(0, maximo);
        const altura = escritas.length > 1 && /^\d+$/.test(escritas[escritas.length - 1]) ? Number(escritas[escritas.length - 1]) : null;
        // "Ruta 5" es una calle y "Los Almendros 450" una dirección: si el número
        // es parte del nombre, van primero esas calles.
        const enteras = buscarCalles(escritas);
        const lejos = (p) => { const n = parseInt(p.numero, 10); return Number.isFinite(n) ? Math.abs(n - (altura || 0)) : Infinity; };
        const direcciones = (halladas, maximo) => {
            const vistas = new Set();
            return halladas.slice(0, 3).flatMap((h) => h.calle.lotes.map((parcela) => ({ parcela, lejos: lejos(parcela) })))
                .filter(({ parcela, lejos: l }) => {
                    const k = l === Infinity ? `${parcela.calle}|${parcela.barrio}` : l ? `${parcela.calle}|${parcela.numero}` : parcela.indice;
                    return !vistas.has(k) && vistas.add(k);
                }).sort((a, b) => a.lejos - b.lejos).slice(0, maximo);
        };
        if (altura === null) {
            const genericas = enteras.filter((h) => h.calle.generica);
            return conBarrios([...conCalle(enteras, 6), ...(genericas.length ? direcciones(genericas, 3) : [])]);
        }
        if (enteras.length) return conBarrios([...conCalle(enteras, 5), ...direcciones(enteras.filter((h) => h.calle.generica), 3)]);
        const sinNumero = buscarCalles(escritas.slice(0, -1));
        const cercanas = direcciones(sinNumero, 5), calle = conCalle(sinNumero, 1);
        // Si no hay ninguna casa cerca de esa altura, sirve más la calle entera.
        return cercanas.length && cercanas[0].lejos <= 60 ? [...cercanas, ...calle] : [...calle, ...cercanas];
    }
    return { buscar, calles };
}
