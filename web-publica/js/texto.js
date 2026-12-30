// Textos que comparten las pantallas.
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const sinAcentos = (v) => String(v || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export const cantidad = (n) => new Intl.NumberFormat('es-AR').format(n);

const MENORES = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e']);
export function titulo(v) {
    return String(v || '').toLowerCase().split(' ')
        .map((p, i) => (i && MENORES.has(p) ? p : p.replace(/^\(?\p{L}/u, (c) => c.toUpperCase()))).join(' ');
}

// "Calle pública" no es el nombre de una calle: son muchas.
export const esGenerica = (nombre) => !nombre || /P[ÚU]BLICA|SIN NOMBRE|NO ABIERTA|ESPACIO VERDE|PROYECTADA|\//i.test(nombre);
