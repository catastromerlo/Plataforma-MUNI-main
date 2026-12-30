/* global L */
// Dibuja el plano por cuadros, igual que una capa de fotos: al mover el mapa
// solo se pinta lo que entra en pantalla. Con las 17 mil parcelas como objetos
// de Leaflet, un celular común se traba.

// Rayado de 45 grados para "sin dato": se distingue sin depender del color.
let rayado;
function tramaSinDato(c) {
    if (!rayado) {
        rayado = document.createElement('canvas');
        rayado.width = rayado.height = 8;
        const r = rayado.getContext('2d');
        r.fillStyle = 'rgba(255,255,255,.72)';
        r.fillRect(0, 0, 8, 8);
        r.strokeStyle = '#7f8b86';
        r.lineWidth = 1.3;
        r.beginPath();
        for (const x of [-8, 0, 8]) { r.moveTo(x, 8); r.lineTo(x + 8, 0); }
        r.stroke();
    }
    return c.createPattern(rayado, 'repeat');
}
export const SIN_DATO = 'sin-dato';

// opciones.color(n) pinta cada forma con su color; null la deja sin pintar.
export function capaPlano(dibujo, opciones) {
    const Capa = L.GridLayer.extend({
        createTile(coords) {
            const lado = this.getTileSize().x, densidad = Math.min(window.devicePixelRatio || 1, 2);
            const lienzo = L.DomUtil.create('canvas');
            lienzo.width = lienzo.height = lado * densidad;
            const mundo = lado * 2 ** coords.z, margen = 3 / mundo;
            const x0 = coords.x * lado / mundo, y0 = coords.y * lado / mundo, paso = lado / mundo;
            const formas = dibujo.enRecuadro(x0 - margen, y0 - margen, x0 + paso + margen, y0 + paso + margen);
            if (!formas.length) return lienzo;

            const c = lienzo.getContext('2d');
            c.scale(densidad, densidad);
            const trazar = (lista) => {
                c.beginPath();
                for (const n of lista) for (const a of dibujo.formas[n].m) {
                    for (let i = 0; i < a.length; i += 2) {
                        const px = (a[i] - x0) * mundo, py = (a[i + 1] - y0) * mundo;
                        if (i) c.lineTo(px, py); else c.moveTo(px, py);
                    }
                    c.closePath();
                }
            };
            if (opciones.color) {
                const porColor = new Map();
                for (const n of formas) {
                    const color = opciones.color(n);
                    if (!color) continue;
                    if (!porColor.has(color)) porColor.set(color, []);
                    porColor.get(color).push(n);
                }
                for (const [color, lista] of porColor) {
                    trazar(lista);
                    c.fillStyle = color === SIN_DATO ? tramaSinDato(c) : color;
                    c.fill('evenodd');
                }
            }
            if (opciones.relleno || (opciones.borde && coords.z >= 14)) trazar(formas);
            if (opciones.relleno) { c.fillStyle = opciones.relleno; c.fill('evenodd'); }
            if (opciones.borde && coords.z >= 14) {
                c.strokeStyle = opciones.borde; c.lineJoin = 'round';
                c.lineWidth = coords.z >= 18 ? 1.4 : coords.z >= 16 ? 1 : .6;
                c.stroke();
            }
            return lienzo;
        }
    });
    return new Capa({ pane: 'plano', minZoom: opciones.desde || 14, maxZoom: 20, keepBuffer: 1, updateWhenZooming: false, zIndex: opciones.orden });
}
