/* global L */
// La calle buscada: sus parcelas marcadas y el recorrido, que se pinta de una
// punta a la otra. Se dibuja en pedacitos que aparecen uno detrás del otro, así
// el navegador solo anima la opacidad.

const PEDAZOS = 60;

function partir(linea, largo) {
    const salida = [];
    let tramo = [linea[0]], llevo = 0;
    for (let i = 1; i < linea.length; i++) {
        let a = linea[i - 1];
        const b = linea[i];
        let falta = L.CRS.Earth.distance(a, b);
        while (llevo + falta > largo) {
            const t = (largo - llevo) / falta;
            a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            tramo.push(a);
            salida.push(tramo);
            tramo = [a];
            falta -= largo - llevo;
            llevo = 0;
        }
        llevo += falta;
        tramo.push(b);
    }
    if (tramo.length > 1) salida.push(tramo);
    return salida;
}

export function trazaDeCalle(calle, lineas) {
    const grupo = L.featureGroup([L.polygon(calle.lotes.map((p) => p.anillos), {
        className: 'lotes-calle', stroke: false, fillColor: '#f0a92e', fillOpacity: lineas ? .38 : .6, interactive: false
    })]);
    grupo.caja = grupo.getBounds();
    if (!lineas) return grupo;

    const base = { interactive: false, lineCap: 'round', lineJoin: 'round' };
    grupo.addLayer(L.polyline(lineas, { ...base, className: 'traza-borde', color: '#fff', weight: 12, attribution: '© OpenStreetMap' }));
    grupo.caja = L.polyline(lineas).getBounds();

    // El orden sale de proyectar cada pedazo sobre el eje largo de la calle: las
    // dos manos de una avenida avanzan juntas.
    const total = lineas.reduce((s, l) => s + l.slice(1).reduce((t, p, i) => t + L.CRS.Earth.distance(l[i], p), 0), 0);
    const alto = grupo.caja.getNorth() - grupo.caja.getSouth(), ancho = (grupo.caja.getEast() - grupo.caja.getWest()) * .845;
    const puesto = ([lat, lng]) => (ancho > alto ? lng : -lat);
    const pedazos = lineas.flatMap((l) => partir(l, Math.max(12, total / PEDAZOS)))
        .map((l) => ({ l, en: puesto(l[Math.floor(l.length / 2)]) })).sort((a, b) => a.en - b.en);
    const desde = pedazos[0].en, tramo = pedazos[pedazos.length - 1].en - desde || 1;
    for (const { l, en } of pedazos) {
        const linea = L.polyline(l, { ...base, className: 'traza', color: '#434c52', weight: 7 });
        linea.on('add', () => linea.getElement().style.setProperty('--turno', ((en - desde) / tramo).toFixed(3)));
        grupo.addLayer(linea);
    }
    return grupo;
}
