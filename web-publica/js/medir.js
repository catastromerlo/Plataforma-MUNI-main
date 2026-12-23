/* global L */
import { metros, metros2, CERRAR } from './fichas.js';

function superficie(puntos) {
    const ky = 110900, kx = 111320 * Math.cos(puntos[0].lat * Math.PI / 180);
    let a = 0;
    puntos.forEach((p, i) => {
        const q = puntos[(i + 1) % puntos.length], o = puntos[0];
        a += (p.lng - o.lng) * (q.lat - o.lat) - (q.lng - o.lng) * (p.lat - o.lat);
    });
    return Math.abs(a / 2) * kx * ky;
}

export function crearMedidor(mapa, contenido) {
    const capa = L.layerGroup();
    let puntos = [], modo = 'distancia', activo = false;

    function pintar() {
        capa.clearLayers();
        const estilo = { color: '#b4123c', weight: 4, interactive: false };
        if (modo === 'superficie' && puntos.length > 2) L.polygon(puntos, { ...estilo, fillOpacity: .15 }).addTo(capa);
        else if (puntos.length > 1) L.polyline(puntos, estilo).addTo(capa);
        for (const p of puntos) L.circleMarker(p, { radius: 6, color: '#b4123c', weight: 3, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(capa);

        const largo = puntos.slice(1).reduce((s, p, i) => s + mapa.distance(puntos[i], p), 0);
        const valor = modo === 'distancia' ? metros(largo) : puntos.length > 2 ? metros2(superficie(puntos)) : '0 m²';
        contenido.innerHTML = `
            <div class="cabeza"><h1>Medir</h1>${CERRAR}</div>
            <div class="acciones">
                <button type="button" class="boton" data-modo="distancia" aria-pressed="${modo === 'distancia'}">Distancia</button>
                <button type="button" class="boton" data-modo="superficie" aria-pressed="${modo === 'superficie'}">Superficie</button>
            </div>
            <p class="medida" aria-live="polite">${valor}</p>
            <p class="suave">Tocá el mapa para marcar cada punto. No reemplaza una mensura.</p>
            <div class="acciones">
                <button type="button" class="boton" data-modo="deshacer">Deshacer</button>
                <button type="button" class="boton" data-modo="borrar">Borrar</button>
            </div>`;
    }

    contenido.addEventListener('click', (e) => {
        const b = e.target.closest('[data-modo]');
        if (!activo || !b) return;
        if (b.dataset.modo === 'deshacer') puntos.pop();
        else if (b.dataset.modo === 'borrar') puntos = [];
        else modo = b.dataset.modo;
        pintar();
    });

    return {
        activo: () => activo,
        abrir() {
            activo = true; puntos = []; mapa.doubleClickZoom.disable();   // dos puntos seguidos no son un acercamiento
             capa.addTo(mapa); mapa.getContainer().classList.add('midiendo'); pintar();
        },
        cerrar() { activo = false; mapa.doubleClickZoom.enable(); capa.remove(); mapa.getContainer().classList.remove('midiendo'); },
        tocar(latlng) { puntos.push(latlng); pintar(); }
    };
}
