/* global L */
import { cargarParcelas, cargarEdificado, cargarFondo, sinAcentos } from './datos.js';
import { capaPlano } from './plano.js';
import { esc, CERRAR, direccion, partes, titulo, fichaParcela, fichaZona, fichaVerde, listaDeVerdes, listaDeZonas } from './fichas.js';
import { crearMedidor } from './medir.js';

const $ = (id) => document.getElementById(id);
const hoja = $('hoja'), contenido = $('contenido');
const esCelular = () => window.matchMedia('(max-width: 759px) and (min-height: 481px)').matches;

const mapa = L.map('mapa', { zoomControl: false, minZoom: 12, maxZoom: 20, attributionControl: false }).setView([-32.3436, -65.0137], 16);
L.control.attribution({ position: 'topright', prefix: false }).addTo(mapa);
if (!L.Browser.mobile) L.control.zoom({ position: 'topright', zoomInTitle: 'Acercar', zoomOutTitle: 'Alejar' }).addTo(mapa);
mapa.createPane('plano').style.zIndex = 350;
mapa.createPane('reservas').style.zIndex = 340;

// ---------------------------------------------------------------- mapas base
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const fondo = (servicio, zoomPropio) => L.tileLayer(`${ESRI}/${servicio}/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 20, maxNativeZoom: zoomPropio, attribution: '© Esri, espacios verdes © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' });
const calles = fondo('World_Street_Map', 18).addTo(mapa);
const satelite = fondo('World_Imagery', 18);

// -------------------------------------------------------------------- estado
let datos = null, zonas = new Map(), elegida = null, contorno = null, tocada = -1;
const capas = {};
const visibles = { verdes: true, edificado: true, barrios: true, arroyos: true };
const medidor = crearMedidor(mapa, contenido);

// ---------------------------------------------------------------------- hoja
const ASOMA = 116;
let abierta = true;

function acomodar() {
    const alto = hoja.offsetHeight, corrida = abierta || !esCelular() ? 0 : Math.max(0, alto - ASOMA);
    hoja.style.transform = corrida ? `translateY(${corrida}px)` : '';
    document.body.style.setProperty('--alto-hoja', `${alto - corrida}px`);
    document.body.classList.toggle('hoja-alta', esCelular() && alto - corrida > window.innerHeight * .55);
}
function mostrar(html) {
    abierta = true;
    contenido.innerHTML = html;
    contenido.scrollTop = 0;
    acomodar();
}
new ResizeObserver(acomodar).observe(hoja);
window.addEventListener('resize', acomodar);

let arrastre = null;
$('asa').addEventListener('pointerdown', (e) => {
    if (!esCelular()) return;
    arrastre = { y: e.clientY, desde: abierta ? 0 : Math.max(0, hoja.offsetHeight - ASOMA), movio: false };
    $('asa').setPointerCapture(e.pointerId);
    hoja.classList.add('arrastrando');
});
$('asa').addEventListener('pointermove', (e) => {
    if (!arrastre) return;
    const d = e.clientY - arrastre.y;
    if (Math.abs(d) > 6) arrastre.movio = true;
    hoja.style.transform = `translateY(${Math.min(Math.max(0, arrastre.desde + d), Math.max(0, hoja.offsetHeight - ASOMA))}px)`;
});
const soltar = (e) => {
    if (!arrastre) return;
    const d = e.clientY - arrastre.y;
    hoja.classList.remove('arrastrando');
    if (arrastre.movio) abierta = abierta ? d < 60 : d < -40;
    arrastre = { ...arrastre, listo: true };
    acomodar();
};
$('asa').addEventListener('pointerup', soltar);
$('asa').addEventListener('pointercancel', soltar);
$('asa').addEventListener('click', () => {
    if (!(arrastre && arrastre.movio)) { abierta = !abierta; acomodar(); }
    arrastre = null;
});

let relojAviso;
function avisar(texto) {
    $('aviso').textContent = texto;
    $('aviso').hidden = false;
    clearTimeout(relojAviso);
    relojAviso = setTimeout(() => { $('aviso').hidden = true; }, 4500);
}

// ----------------------------------------------------------------- pantallas
// La dirección de la página dice qué se está viendo. Así funciona el botón de
// volver del celular y se puede compartir una parcela o una zona.
//   #parcela/<nomenclatura>[/zona/<código>]   #zonas[/<código>]
const ir = (ruta) => {
    if (medidor.activo()) medidor.cerrar();
    $('b-medir').setAttribute('aria-pressed', 'false');
    if (location.hash.slice(1) === ruta) return pantalla();
    if (ruta) location.hash = ruta; else { history.pushState(null, '', location.pathname); pantalla(); }
};
const rutaDe = (p) => (p.nomenclatura ? `parcela/${encodeURIComponent(p.nomenclatura)}` : `lugar/${p.centro.map((n) => n.toFixed(6)).join(',')}`);

function elegir(p) {
    if (elegida === p) return;
    elegida = p;
    if (contorno) contorno.remove();
    contorno = p && L.polygon(p.anillos || p.contorno, { color: '#0b5d43', weight: 4, fillColor: p.anillos ? '#f0a92e' : '#5dbb4e', fillOpacity: p.tipo === 'reserva' ? .15 : .45, interactive: false }).addTo(mapa);
}
function encuadrar() {
    const caja = L.polygon(elegida.anillos || elegida.contorno).getBounds();
    const celular = esCelular();
    mapa.fitBounds(caja.pad(.6), {
        maxZoom: Math.max(18, Math.min(mapa.getZoom(), 19)), animate: false,
        paddingTopLeft: celular ? [20, 80] : [470, 20], paddingBottomRight: celular ? [20, Math.min(hoja.offsetHeight, window.innerHeight * .78) + 10] : [80, 20]
    });
}

function buscarParcela(tipo, valor) {
    if (tocada >= 0 && rutaDe(datos.parcelas[tocada]) === `${tipo}/${encodeURIComponent(valor)}`.replace('%2C', ',')) return datos.parcelas[tocada];
    if (tipo === 'parcela') return elegida && elegida.nomenclatura === valor ? elegida : datos.porNomenclatura.get(valor);
    const [lat, lng] = valor.split(',').map(Number);
    const n = Number.isFinite(lat) && Number.isFinite(lng) ? datos.dibujo.enPunto({ lat, lng }) : -1;
    return n >= 0 ? datos.parcelas[n] : null;
}

function inicio() {
    elegir(null);
    const fecha = new Date(datos.fecha).toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' });
    mostrar(`<h1>Tocá una parcela</h1>
        <p class="suave">Vas a ver su tamaño, su dirección y qué se puede construir en la zona.</p>
        <button type="button" class="boton entero" data-ir="zonas">Ver las zonas de la Villa</button>
        <button type="button" class="boton entero hoja-verde" data-ir="verdes">Ver los espacios verdes</button>
        <p class="suave" style="font-size:13px;margin-top:12px">Datos actualizados el ${fecha}</p>`);
}

function pantalla() {
    if (!datos) return;
    let trozos;
    try { trozos = location.hash.slice(1).split('/').map(decodeURIComponent); } catch { trozos = ['']; }
    const [que, valor, sub, codigo] = trozos;

    if (que === 'zonas') {
        elegir(null);
        const z = zonas.get(valor);
        return mostrar(z ? fichaZona(z, datos.normativa, { volver: 'zonas', textoVolver: 'Todas las zonas' }) : listaDeZonas(datos.normativa));
    }
    if (que === 'verdes') { elegir(null); return mostrar(listaDeVerdes(datos.espacios)); }
    if (que === 'verde') {
        const v = datos.espacios.find((e) => e.id === valor);
        if (!v) return inicio();
        const nuevo = v !== elegida;
        elegir(v);
        mostrar(fichaVerde(v));
        if (nuevo) encuadrar();
        return undefined;
    }
    if ((que === 'parcela' || que === 'lugar') && valor) {
        const p = buscarParcela(que, valor);
        if (!p) { avisar('No encontramos esa parcela en el plano actual.'); return inicio(); }
        const nueva = p !== elegida;
        elegir(p);
        const z = sub === 'zona' && zonas.get(codigo);
        mostrar(z ? fichaZona(z, datos.normativa, { parcela: p, volver: rutaDe(p), textoVolver: 'Volver a la parcela' }) : fichaParcela(p, zonas, rutaDe(p), verdeDe(p)));
        if (nueva) encuadrar();
        return undefined;
    }
    return inicio();
}
window.addEventListener('hashchange', pantalla);
window.addEventListener('popstate', () => { if (!location.hash) pantalla(); });

function verdeDe(p) {
    const punto = { lat: p.centro[0], lng: p.centro[1] };
    let cercano = null, distancia = Infinity;
    for (const v of datos.plazas) {
        const d = Math.min(...v.contorno.map((c) => mapa.distance(p.centro, c)));
        if (d < distancia) { cercano = v; distancia = d; }
    }
    return { reserva: datos.reservas[datos.dibujoReserva.enPunto(punto)], cercano: distancia < 5000 ? cercano : null, distancia };
}

async function compartir() {
    const enlace = location.href;
    if (navigator.share) { try { await navigator.share({ title: document.title, text: elegida.nombre || (elegida.anillos ? direccion(elegida) : 'Espacio verde'), url: enlace }); } catch { /* canceló */ } return; }
    try {
        await navigator.clipboard.writeText(enlace);
    } catch {
        const t = document.createElement('textarea');
        t.value = enlace; document.body.append(t); t.select();
        const copio = document.execCommand('copy');
        t.remove();
        if (!copio) return avisar('No se pudo copiar. Copiá la dirección desde el navegador.');
    }
    return avisar('Enlace copiado');
}

contenido.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ir], [data-hacer]');
    if (!b) return;
    if (b.dataset.hacer === 'compartir') compartir(); else ir(b.dataset.ir);
});

mapa.on('click', (e) => {
    cerrarResultados();
    if (medidor.activo()) return medidor.tocar(e.latlng);
    if (!datos) return undefined;
    const plaza = visibles.verdes && datos.plazas[datos.dibujoVerde.enPunto(e.latlng)];
    if (plaza) return ir(`verde/${plaza.id}`);
    if (mapa.getZoom() < 15) return mapa.setView(e.latlng, 17);
    tocada = datos.dibujo.enPunto(e.latlng);
    if (tocada >= 0) return ir(rutaDe(datos.parcelas[tocada]));
    const reserva = visibles.verdes && datos.reservas[datos.dibujoReserva.enPunto(e.latlng)];
    return ir(reserva ? `verde/${reserva.id}` : '');
});

// ------------------------------------------------------------------ buscador
const campo = $('texto'), resultados = $('resultados');
const cerrarResultados = () => { resultados.hidden = true; };

function buscar(texto) {
    const q = sinAcentos(texto).replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
    if (q.length < 3) return [];
    const junto = q.replace(/[\s-]/g, '');
    if (/\d{8,}/.test(junto)) return datos.parcelas.filter((p) => p.nomenclatura.startsWith(junto)).slice(0, 8);
    const conPalabras = (frase) => datos.parcelas.filter((p) => p.calle && frase.split(' ').every((w) => p.buscable.includes(' ' + w)));
    const altura = (q.match(/ (\d+)$/) || [])[1];
    const numeroDe = (p) => parseInt(p.numero, 10) || 1e6;
    // "Ruta 5" es una calle y "Los Almendros 450" una dirección: si el número es
    // parte del nombre de una calle, van primero esas.
    let hay = conPalabras(q).sort((a, b) => numeroDe(a) - numeroDe(b));
    if (altura) {
        const cerca = (p) => Math.abs(numeroDe(p) - Number(altura));
        hay = hay.concat(conPalabras(q.slice(0, -altura.length).trim()).sort((a, b) => cerca(a) - cerca(b)));
    }
    const vistas = new Set();
    return hay.filter((p) => {
        const d = p.numero === altura ? p.indice : `${direccion(p)}|${p.barrio}`;
        return !vistas.has(d) && vistas.add(d);
    }).slice(0, 8);
}
function sugerir() {
    if (!datos || campo.value.trim().length < 3) return cerrarResultados();
    const lista = buscar(campo.value);
    const palabras = sinAcentos(campo.value).split(/\s+/).filter(Boolean);
    const verdes = datos.espacios.filter((v) => palabras.every((w) => ` ${sinAcentos(v.nombre)}`.includes(` ${w}`))).slice(0, 4);
    resultados.innerHTML = verdes.map((v) => `<li><button type="button" data-verde="${esc(v.id)}">${esc(v.nombre)}<small>Espacio verde${v.barrio ? ` · ${esc(v.barrio)}` : ''}</small></button></li>`).join('') + lista.map((p) => {
        const { manzana, parcela } = partes(p.nomenclatura);
        return `<li><button type="button" data-indice="${p.indice}">${esc(direccion(p) || p.nomenclatura)}<small>${esc([titulo(p.barrio), manzana && `Manzana ${manzana}, parcela ${parcela}`].filter(Boolean).join(' · '))}</small></button></li>`;
    }).join('');
    if (!resultados.innerHTML) resultados.innerHTML = '<li><p>No encontramos esa dirección. Probá solo con el nombre de la calle.</p></li>';
    resultados.hidden = false;
    return undefined;
}
function abrirResultado(b) {
    cerrarResultados();
    campo.blur();
    if (b.dataset.verde) return ir(`verde/${b.dataset.verde}`);
    tocada = Number(b.dataset.indice);
    return ir(rutaDe(datos.parcelas[tocada]));
}
let espera;
campo.addEventListener('input', () => { clearTimeout(espera); espera = setTimeout(sugerir, 150); });
campo.addEventListener('focus', sugerir);
campo.addEventListener('keydown', (e) => { if (e.key === 'Escape') cerrarResultados(); });
$('busca').addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(espera);
    sugerir();
    const lista = resultados.querySelectorAll('button');
    if (lista.length === 1) abrirResultado(lista[0]); else if (lista.length) lista[0].focus();
});
resultados.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) abrirResultado(b); });

// -------------------------------------------------------------- herramientas
$('b-medir').addEventListener('click', () => {
    if (medidor.activo()) return ir('');
    elegir(null);
    history.pushState(null, '', location.pathname);
    medidor.abrir();
    abierta = true;
    acomodar();
    return $('b-medir').setAttribute('aria-pressed', 'true');
});

function panelCapas() {
    if (medidor.activo()) { medidor.cerrar(); $('b-medir').setAttribute('aria-pressed', 'false'); }
    const conSatelite = mapa.hasLayer(satelite);
    const opcion = (id, nombre) => `<label class="capa">${nombre}<input type="checkbox" data-capa="${id}" ${visibles[id] ? 'checked' : ''}></label>`;
    mostrar(`<div class="cabeza"><h1>Capas</h1>${CERRAR}</div>
        <div class="acciones" style="margin-bottom:14px">
            <button type="button" class="boton" data-base="calles" aria-pressed="${!conSatelite}">Calles</button>
            <button type="button" class="boton" data-base="satelite" aria-pressed="${conSatelite}">Satélite</button>
        </div>
        ${opcion('verdes', 'Espacios verdes')}${opcion('edificado', 'Construcciones')}${opcion('barrios', 'Nombres de barrios')}${opcion('arroyos', 'Arroyos')}`);
}
$('b-capas').addEventListener('click', panelCapas);
contenido.addEventListener('click', (e) => {
    const b = e.target.closest('[data-base]');
    if (!b) return;
    const nueva = b.dataset.base === 'satelite' ? satelite : calles;
    for (const c of [satelite, calles]) if (c !== nueva) c.remove();
    nueva.addTo(mapa);
    panelCapas();
});
contenido.addEventListener('change', (e) => {
    if (!e.target.dataset.capa) return;
    visibles[e.target.dataset.capa] = e.target.checked;
    actualizarCapas();
});

// Los nombres de barrio se ven de lejos; de cerca taparían los lotes.
function actualizarCapas() {
    mapa.getContainer().classList.toggle('lejos', mapa.getZoom() < 16);
    for (const [id, capa] of Object.entries(capas)) {
        const z = mapa.getZoom();
        const va = visibles[id] && (id !== 'barrios' || (z >= 14 && z <= 16));
        if (va !== mapa.hasLayer(capa)) { if (va) capa.addTo(mapa); else capa.remove(); }
    }
}
mapa.on('zoomend', actualizarCapas);

let yo;
$('b-yo').addEventListener('click', () => {
    if (!window.isSecureContext) return avisar('La ubicación va a funcionar cuando el sitio tenga su dirección segura (https).');
    avisar('Buscando tu ubicación…');
    return mapa.locate({ enableHighAccuracy: true, timeout: 12000 });
});
mapa.on('locationfound', (e) => {
    $('aviso').hidden = true;
    if (yo) yo.remove();
    yo = L.circleMarker(e.latlng, { radius: 9, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1, interactive: false }).addTo(mapa);
    mapa.setView(e.latlng, 18);
});
mapa.on('locationerror', () => avisar('No pudimos saber dónde estás. Revisá el permiso de ubicación del navegador.'));

// ------------------------------------------------------------------ arranque
async function arrancar() {
    try {
        datos = await cargarParcelas();
    } catch (err) {
        console.error(err);
        mostrar('<h1>No se pudo cargar el mapa</h1><p class="suave">Revisá la conexión y probá de nuevo.</p><button type="button" class="boton entero" id="otra-vez">Reintentar</button>');
        $('otra-vez').addEventListener('click', () => location.reload());
        return;
    }
    zonas = new Map(datos.normativa.zonas.map((z) => [z.codigo, z]));
    datos.porNomenclatura = new Map();
    for (const p of datos.parcelas) {
        p.zonas = p.zonas.filter((c) => zonas.has(c));
        p.buscable = ' ' + sinAcentos(p.calle).replace(/[.,]/g, ' ');
        const a = p.anillos[0];
        const lats = a.map((q) => q[0]), lngs = a.map((q) => q[1]);
        p.centro = [(Math.min(...lats) + Math.max(...lats)) / 2, (Math.min(...lngs) + Math.max(...lngs)) / 2];
        if (!p.nomenclatura && datos.dibujo.enPunto({ lat: p.centro[0], lng: p.centro[1] }) !== p.indice) p.centro = puntoInterior(p);
        if (p.nomenclatura && !datos.porNomenclatura.has(p.nomenclatura)) datos.porNomenclatura.set(p.nomenclatura, p);
    }
    $('prueba').hidden = !datos.demo;
    const planoCalles = capaPlano(datos.dibujo, { relleno: 'rgba(255,255,255,.3)', borde: '#3f8a70', orden: 2 }).addTo(mapa);
    const planoSatelite = capaPlano(datos.dibujo, { borde: '#fff', orden: 2 });
    satelite.on('add', () => { planoCalles.remove(); planoSatelite.addTo(mapa); });
    satelite.on('remove', () => { planoSatelite.remove(); planoCalles.addTo(mapa); });
    capas.verdes = L.layerGroup([
        ...datos.reservas.map((v) => L.polygon(v.contorno, { pane: 'reservas', stroke: false, fillColor: '#6fbf5a', fillOpacity: .28, interactive: false })),
        ...datos.plazas.map((v) => L.polygon(v.contorno, { color: '#2f8a2b', weight: 2.5, fillColor: '#5dbb4e', fillOpacity: .75, interactive: false })),
        ...datos.espacios.map((v) => L.marker(v.punto, { interactive: false, keyboard: false, zIndexOffset: 1000, icon: L.divIcon({ className: 'arbol', html: `<span><i></i><b>${esc(v.nombre)}</b></span>` }) }))
    ]);
    actualizarCapas();
    pantalla();

    const [edificado, fondo] = await Promise.allSettled([cargarEdificado(), cargarFondo()]);
    if (edificado.value) capas.edificado = capaPlano(edificado.value, { relleno: 'rgba(108,132,121,.45)', orden: 1 });
    if (fondo.value) {
        capas.arroyos = L.polyline(fondo.value.arroyos, { color: '#2f8fd0', weight: 2.5, opacity: .8, interactive: false });
        capas.barrios = L.layerGroup(fondo.value.barrios.map(({ nombre, contorno: c }) =>
            L.marker(L.latLngBounds(c).getCenter(), { interactive: false, keyboard: false, icon: L.divIcon({ className: 'barrio', html: `<span>${esc(nombre)}</span>` }) })));
    }
    actualizarCapas();
}

// Para enlazar un lote sin nomenclatura hace falta un punto que caiga adentro.
function puntoInterior(p) {
    const a = p.anillos[0];
    for (let i = 0; i + 2 < a.length; i++) {
        const q = [0, 1].map((k) => (a[i][k] + a[i + 1][k] + a[i + 2][k]) / 3);
        if (datos.dibujo.enPunto({ lat: q[0], lng: q[1] }) === p.indice) return q;
    }
    return p.centro;
}
arrancar();
