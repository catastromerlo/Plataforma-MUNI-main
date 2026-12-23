/* global L */
// Dibuja el plano por cuadros, igual que una capa de fotos: al mover el mapa
// solo se pinta lo que entra en pantalla. Con las 17 mil parcelas como objetos
// de Leaflet, un celular común se traba.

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
            c.beginPath();
            for (const n of formas) for (const a of dibujo.formas[n].m) {
                for (let i = 0; i < a.length; i += 2) {
                    const px = (a[i] - x0) * mundo, py = (a[i + 1] - y0) * mundo;
                    if (i) c.lineTo(px, py); else c.moveTo(px, py);
                }
                c.closePath();
            }
            if (opciones.relleno) { c.fillStyle = opciones.relleno; c.fill('evenodd'); }
            if (opciones.borde) {
                c.strokeStyle = opciones.borde; c.lineJoin = 'round';
                c.lineWidth = coords.z >= 18 ? 1.4 : coords.z >= 16 ? 1 : .6;
                c.stroke();
            }
            return lienzo;
        }
    });
    return new Capa({ pane: 'plano', minZoom: 14, maxZoom: 20, keepBuffer: 1, updateWhenZooming: false, zIndex: opciones.orden });
}
