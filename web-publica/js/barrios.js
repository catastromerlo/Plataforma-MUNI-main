/* global L */
// Barrios del plano de Catastro, más los loteos que en Renta figuran aparte
// (Calaguala, Despertar del Valle). Los primeros tienen contorno; de los otros
// se marcan sus parcelas.
import { adentro } from './datos.js';
import { sinAcentos, titulo } from './texto.js';

// Alguna parcela suelta figura en Renta con el loteo equivocado, a kilómetros.
function sinSueltas(lotes) {
    const rango = (k) => {
        const v = lotes.map((p) => p.centro[k]).sort((a, b) => a - b), en = (f) => v[Math.floor((v.length - 1) * f)];
        const ancho = en(.95) - en(.05) + .002;
        return [en(.05) - ancho, en(.95) + ancho];
    };
    const limites = [rango(0), rango(1)];
    return lotes.filter((p) => limites.every(([desde, hasta], k) => p.centro[k] >= desde && p.centro[k] <= hasta));
}

export function crearBarrios({ barrios, loteos }, parcelas) {
    const porNombre = new Map();
    for (const { nombre, contorno } of barrios) {
        const b = porNombre.get(nombre) || { nombre, contornos: [] };
        b.contornos.push(contorno);
        porNombre.set(nombre, b);
    }
    for (const enRenta of loteos) {
        const nombre = titulo(enRenta).replace('Urbanizacion', 'Urbanización');
        if (!porNombre.has(nombre)) porNombre.set(nombre, { nombre, enRenta, contornos: null });
    }
    const lista = [...porNombre.values()].sort((a, b) => sinAcentos(a.nombre).localeCompare(sinAcentos(b.nombre), 'es', { numeric: true }));
    for (const b of lista) {
        const planos = b.contornos && b.contornos.map((c) => c.flatMap(([lat, lng]) => [lng, lat]));
        b.lotes = planos ? parcelas.filter((p) => planos.some((c) => adentro(p.centro[1], p.centro[0], [c]))) : sinSueltas(parcelas.filter((p) => p.barrio === b.enRenta));
    }
    return lista.filter((b) => b.lotes.length);
}

export function dibujoDeBarrio(barrio) {
    const comun = { color: '#0b5d43', interactive: false, fillColor: '#f0a92e' };
    const capa = barrio.contornos
        ? L.polygon(barrio.contornos.map((c) => [c]), { ...comun, className: 'barrio-elegido', weight: 3.5, fillOpacity: .24 })
        : L.polygon(barrio.lotes.map((p) => p.anillos), { ...comun, className: 'barrio-elegido', stroke: false, fillOpacity: .6 });
    capa.caja = capa.getBounds();
    return capa;
}
