/* global L */
import { cargarParcelas, cargarEdificado, cargarFondo, cargarTrazas } from './datos.js';
import { capaPlano, SIN_DATO } from './plano.js';
import { esc, titulo, esGenerica } from './texto.js';
import { CERRAR, direccion, partes, fichaParcela, fichaCalle, fichaBarrio, listaDeBarrios, fichaZona, listaDeZonas } from './fichas.js';
import { GRUPOS, translucido } from './grupos.js';
import { crearBuscador } from './buscador.js';
import { trazaDeCalle } from './calle.js';
import { crearBarrios, dibujoDeBarrio } from './barrios.js';
import { crearMedidor } from './medir.js';

const $ = (id) => document.getElementById(id);
const hoja = $('hoja'), contenido = $('contenido');
const sinMovimiento = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const esCelular = () => window.matchMedia('(max-width: 759px) and (min-height: 481px)').matches;

const mapa = L.map('mapa', { zoomControl: false, minZoom: 12, maxZoom: 20, attributionControl: false }).setView([-32.3436, -65.0137], 16);
L.control.attribution({ position: 'topright', prefix: false }).addTo(mapa);
if (!L.Browser.mobile) L.control.zoom({ position: 'topright', zoomInTitle: 'Acercar', zoomOutTitle: 'Alejar' }).addTo(mapa);
mapa.createPane('plano').style.zIndex = 350;

// ---------------------------------------------------------------- mapas base
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const fondo = (servicio, zoomPropio) => L.tileLayer(`${ESRI}/${servicio}/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 20, maxNativeZoom: zoomPropio, attribution: '© Esri' });
const calles = fondo('World_Street_Map', 18).addTo(mapa);
const satelite = fondo('World_Imagery', 18);

// -------------------------------------------------------------------- estado
let datos = null, zonas = new Map(), elegida = null, contorno = null, tocada = -1, buscador = null, trazas = new Map(), marcado = null, marca = null, barrios = [], desde = '';
const capas = {};
const visibles = { edificado: true, barrios: true, arroyos: true };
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
// quieto: cuando se repinta la misma pantalla no hay nada que anunciar.
// asomada: en el celular deja ver el mapa y la ficha se sube con el dedo.
function mostrar(html, { quieto = false, asomada = false } = {}) {
    const antes = hoja.getBoundingClientRect().top;
    abierta = !asomada;
    contenido.innerHTML = html;
    contenido.scrollTop = 0;
    acomodar();
    if (quieto || sinMovimiento() || !hoja.animate) return;
    const estilo = getComputedStyle(document.documentElement), curva = estilo.getPropertyValue('--mov-curva').trim();
    const tiempo = (n) => parseFloat(estilo.getPropertyValue(n));
    contenido.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: tiempo('--mov-medio'), easing: curva });
    // La hoja sube o baja desde donde estaba, en vez de cambiar de alto de golpe.
    if (esCelular()) hoja.animate([{ transform: `translateY(${antes - (window.innerHeight - hoja.offsetHeight)}px)` }, { transform: hoja.style.transform || 'none' }], { duration: tiempo('--mov-largo'), easing: curva });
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
//   #parcela/<nomenclatura>[/zona/<código>]   #zonas[/<código>]   #calle/<nombre>   #barrios   #barrio/<nombre>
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
    contorno = p && L.polygon(p.anillos, { className: 'contorno', color: '#0b5d43', weight: 4, fillColor: '#f0a92e', fillOpacity: .45, interactive: false }).addTo(mapa);
}
// La calle o el barrio elegido queda pintado hasta que se elige otra cosa.
function marcar(cosa, dibujar) {
    if (marcado === cosa) return;
    marcado = cosa;
    if (marca) marca.remove();
    marca = cosa && dibujar(cosa).addTo(mapa);
    if (marca) encuadrar(marca.caja, 18);
}
// Deja la caja a la vista, sin que la tapen el buscador ni la hoja.
function encuadrar(caja, zoomMaximo) {
    const celular = esCelular(), arriba = document.querySelector('.arriba').getBoundingClientRect().bottom + 12;
    const opciones = {
        maxZoom: zoomMaximo,
        paddingTopLeft: celular ? [24, arriba] : [470, conZonas ? 84 : 24],
        paddingBottomRight: celular ? [24, Math.min(hoja.offsetHeight, window.innerHeight * .62) + 16] : [80, 24]
    };
    // De cerca se viaja; de lejos el viaje marea y obliga a bajar fotos de más.
    const cerca = mapa.getBounds().pad(2).contains(caja.getCenter());
    if (cerca && !sinMovimiento()) mapa.flyToBounds(caja, { ...opciones, duration: .7 });
    else mapa.fitBounds(caja, { ...opciones, animate: false });
}

function buscarParcela(tipo, valor) {
    if (tocada >= 0 && rutaDe(datos.parcelas[tocada]) === `${tipo}/${encodeURIComponent(valor)}`.replace('%2C', ',')) return datos.parcelas[tocada];
    if (tipo === 'parcela') return elegida && elegida.nomenclatura === valor ? elegida : datos.porNomenclatura.get(valor);
    const [lat, lng] = valor.split(',').map(Number);
    const n = Number.isFinite(lat) && Number.isFinite(lng) ? datos.dibujo.enPunto({ lat, lng }) : -1;
    return n >= 0 ? datos.parcelas[n] : null;
}

// ------------------------------------------------------- mapa por zonas
// Una capa más, apagada al entrar. El color es el del grupo; con foco se ve uno solo.
let capaZonas = null, foco = null, conZonas = false;
function colorDeZona(n) {
    const suyas = datos.parcelas[n].zonas;
    if (!suyas.length) return foco && foco !== SIN_DATO ? null : SIN_DATO;
    const codigo = suyas.find((c) => !foco || zonas.get(c).grupo === foco);
    return codigo ? translucido(GRUPOS[zonas.get(codigo).grupo], .5) : null;
}
function verZonas(si, nuevoFoco = null) {
    if (si === conZonas && nuevoFoco === foco) return;
    conZonas = si;
    foco = nuevoFoco;
    const vieja = capaZonas;
    capaZonas = si ? capaPlano(datos.dibujo, { color: colorDeZona, borde: 'rgba(255,255,255,.85)', orden: 3, desde: 12 }).addTo(mapa) : null;
    if (vieja) setTimeout(() => vieja.remove(), si ? 250 : 0);   // la nueva aparece sobre la anterior
    $('leyenda').hidden = !si;
    for (const b of $('leyenda').querySelectorAll('[data-foco]')) b.setAttribute('aria-pressed', String(b.dataset.foco === foco));
    const tilde = contenido.querySelector('[data-zonas]');
    if (tilde) tilde.checked = si;
    actualizarCapas();
}
function armarLeyenda() {
    $('leyenda').innerHTML = `<div>${[...Object.entries(GRUPOS), [SIN_DATO, null]].map(([g, color]) =>
        `<button type="button" data-foco="${esc(g)}" aria-pressed="false"><i class="punto${color ? '' : ' rayado'}" ${color ? `style="--color:${color}"` : ''}></i>${color ? esc(g) : 'Sin dato'}</button>`).join('')}</div>
        <button type="button" class="quitar" aria-label="Quitar los colores"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>`;
}
$('leyenda').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('quitar')) { verZonas(false); return; }
    const nuevo = b.getAttribute('aria-pressed') === 'true' ? null : b.dataset.foco;
    verZonas(true, nuevo);
});

function inicio() {
    elegir(null);
    marcar(null);
    const fecha = new Date(datos.fecha).toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' });
    mostrar(`<h1>Tocá una parcela</h1>
        <p class="suave">Vas a ver su tamaño, su dirección y qué se puede construir en la zona.</p>
        <button type="button" class="boton entero lleno" data-ir="barrios">Elegir un barrio</button>
        <p class="suave chico">Datos actualizados el ${fecha}</p>`);
}

function pantalla() {
    if (!datos) return;
    let trozos;
    try { trozos = location.hash.slice(1).split('/').map(decodeURIComponent); } catch { trozos = ['']; }
    const [que, valor, sub, codigo] = trozos;
    if (buscado && location.hash.slice(1) !== buscado) { buscado = ''; campo.value = ''; $('limpiar').hidden = true; }

    if (que !== 'calle' && que !== 'barrio' && !(que === 'zonas' && valor && desde)) marcar(null);
    if (que === 'zonas') {
        if (!valor) desde = '';
        elegir(null);
        const z = zonas.get(valor);
        mostrar(z ? fichaZona(z, datos.normativa, { ...(desde ? { volver: desde, textoVolver: 'Volver' } : { volver: 'zonas', textoVolver: 'Todas las zonas' }) }) : listaDeZonas(datos.normativa));
        return undefined;
    }
    // Desde una calle o un barrio se puede abrir una zona y volver.
    desde = que === 'calle' || que === 'barrio' ? location.hash.slice(1) : '';
    if (que === 'barrios') { elegir(null); return mostrar(listaDeBarrios(barrios)); }
    if (que === 'barrio') {
        const barrio = barrios.find((b) => b.nombre === valor);
        if (!barrio) { avisar('No encontramos ese barrio.'); return inicio(); }
        elegir(null);
        mostrar(fichaBarrio(barrio, zonas));
        return marcar(barrio, dibujoDeBarrio);
    }
    if (que === 'calle') {
        const calle = buscador.calles.find((c) => c.nombre === valor && c.lotes.length);
        if (!calle) { avisar('No encontramos esa calle.'); return inicio(); }
        elegir(null);
        mostrar(fichaCalle(calle, zonas, trazas.has(calle.indice)));
        return marcar(calle, (c) => trazaDeCalle(c, trazas.get(c.indice)));
    }
    if ((que === 'parcela' || que === 'lugar') && valor) {
        const p = buscarParcela(que, valor);
        if (!p) { avisar('No encontramos esa parcela en el plano actual.'); return inicio(); }
        const nueva = p !== elegida;
        elegir(p);
        const z = sub === 'zona' && zonas.get(codigo);
        mostrar(z ? fichaZona(z, datos.normativa, { parcela: p, volver: rutaDe(p), textoVolver: 'Volver a la parcela' }) : fichaParcela(p, zonas, rutaDe(p), { ...datos, traza: trazas.get(p.calleIndice) }));
        if (nueva) encuadrar(L.latLngBounds(p.anillos[0]).pad(.6), Math.max(18, Math.min(mapa.getZoom(), 19)));
        return undefined;
    }
    return inicio();
}
window.addEventListener('hashchange', pantalla);
window.addEventListener('popstate', () => { if (!location.hash) pantalla(); });

async function compartir() {
    const enlace = location.href;
    if (navigator.share) { try { await navigator.share({ title: document.title, text: direccion(elegida), url: enlace }); } catch { /* canceló */ } return; }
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
    if (mapa.getZoom() < 15) return mapa.setView(e.latlng, 17);
    tocada = datos.dibujo.enPunto(e.latlng);
    return tocada >= 0 ? ir(rutaDe(datos.parcelas[tocada])) : ir('');
});

// ------------------------------------------------------------------ buscador
const campo = $('texto'), resultados = $('resultados');
let opciones = [], resaltada = -1, buscado = '';
const cerrarResultados = () => { resultados.hidden = true; campo.setAttribute('aria-expanded', 'false'); resaltar(-1); };

function resaltar(n) {
    resaltada = n;
    [...resultados.querySelectorAll('[role=option]')].forEach((li, i) => {
        li.setAttribute('aria-selected', String(i === n));
        if (i === n) li.scrollIntoView({ block: 'nearest' });
    });
    if (n >= 0) campo.setAttribute('aria-activedescendant', `op-${n}`); else campo.removeAttribute('aria-activedescendant');
}

const ICONO_CALLE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3 5 21M16 3l3 18M12 4v3m0 4v3m0 4v3"/></svg>';
const ICONO_CASA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';
const ICONO_BARRIO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 7 7-3 9 4-2 10-8 2-6-4Z"/></svg>';
function renglon({ calle, barrio, marcadas, parcela }) {
    if (calle || barrio) {
        const nombre = (calle ? titulo(calle.nombre) : barrio.nombre).split(' ').map((w, i) => (marcadas.has(i) ? `<mark>${esc(w.slice(0, marcadas.get(i)))}</mark>${esc(w.slice(marcadas.get(i)))}` : esc(w))).join(' ');
        const n = (calle || barrio).lotes.length;
        return `${calle ? ICONO_CALLE : ICONO_BARRIO}<span>${nombre}<small>${calle ? 'Calle' : 'Barrio'} · ${n === 1 ? '1 parcela' : `${n} parcelas`}</small></span>`;
    }
    const { manzana, parcela: numero } = partes(parcela.nomenclatura);
    return `${ICONO_CASA}<span>${esc(direccion(parcela) || parcela.nomenclatura)}<small>${esc([titulo(parcela.barrio), manzana && `Manzana ${manzana}, parcela ${numero}`].filter(Boolean).join(' · '))}</small></span>`;
}
function sugerir() {
    if (!datos || campo.value.trim().length < 2) return cerrarResultados();
    opciones = buscador.buscar(campo.value);
    resultados.innerHTML = opciones.map((o, i) => `<li role="option" id="op-${i}" aria-selected="false" data-opcion="${i}">${renglon(o)}</li>`).join('')
        || '<li class="nada">No encontramos esa dirección. Probá solo con el nombre de la calle.</li>';
    resultados.hidden = false;
    campo.setAttribute('aria-expanded', 'true');
    return resaltar(-1);
}
function abrirResultado({ calle, barrio, parcela }) {
    campo.value = barrio ? barrio.nombre : calle ? titulo(calle.nombre) : direccion(parcela) || parcela.nomenclatura;
    $('limpiar').hidden = false;
    cerrarResultados();
    campo.blur();
    if (parcela) tocada = parcela.indice;
    buscado = barrio ? `barrio/${encodeURIComponent(barrio.nombre)}` : calle ? `calle/${encodeURIComponent(calle.nombre)}` : rutaDe(parcela);
    return ir(buscado);
}
let espera;
campo.addEventListener('input', () => { $('limpiar').hidden = !campo.value; clearTimeout(espera); espera = setTimeout(sugerir, 90); });
campo.addEventListener('focus', () => { campo.select(); sugerir(); });
campo.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { cerrarResultados(); return; }
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || resultados.hidden || !opciones.length) return;
    e.preventDefault();
    resaltar((resaltada + (e.key === 'ArrowDown' ? 1 : resaltada < 0 ? 0 : -1) + opciones.length) % opciones.length);
});
$('limpiar').addEventListener('click', () => { campo.value = ''; $('limpiar').hidden = true; cerrarResultados(); campo.focus(); });
$('busca').addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(espera);
    const elegido = resaltada;
    if (elegido < 0) sugerir();
    if (opciones.length && !resultados.hidden) abrirResultado(opciones[Math.max(0, elegido)]);
});
// Al tocar una sugerencia el campo no pierde el foco antes de tiempo.
resultados.addEventListener('pointerdown', (e) => e.preventDefault());
resultados.addEventListener('click', (e) => { const li = e.target.closest('[data-opcion]'); if (li) abrirResultado(opciones[li.dataset.opcion]); });

// -------------------------------------------------------------- herramientas
$('b-medir').addEventListener('click', () => {
    if (medidor.activo()) return ir('');
    elegir(null);
    marcar(null);
    history.pushState(null, '', location.pathname);
    medidor.abrir();
    abierta = true;
    acomodar();
    return $('b-medir').setAttribute('aria-pressed', 'true');
});

function panelCapas(quieto) {
    if (medidor.activo()) { medidor.cerrar(); $('b-medir').setAttribute('aria-pressed', 'false'); }
    const conSatelite = mapa.hasLayer(satelite);
    const opcion = (id, nombre) => `<label class="capa">${nombre}<input type="checkbox" data-capa="${id}" ${visibles[id] ? 'checked' : ''}></label>`;
    mostrar(`<div class="cabeza"><h1>Capas</h1>${CERRAR}</div>
        <div class="acciones" style="margin-bottom:14px">
            <button type="button" class="boton" data-base="calles" aria-pressed="${!conSatelite}">Calles</button>
            <button type="button" class="boton" data-base="satelite" aria-pressed="${conSatelite}">Satélite</button>
        </div>
        <label class="capa">Colores por zona<input type="checkbox" data-zonas ${conZonas ? 'checked' : ''}></label>
        ${opcion('edificado', 'Construcciones')}${opcion('barrios', 'Nombres de barrios')}${opcion('arroyos', 'Arroyos')}
        <button type="button" class="boton entero" data-ir="zonas">Qué dice cada zona</button>`, { quieto });
}
$('b-capas').addEventListener('click', () => panelCapas(false));
contenido.addEventListener('click', (e) => {
    const b = e.target.closest('[data-base]');
    if (!b) return;
    const nueva = b.dataset.base === 'satelite' ? satelite : calles;
    for (const c of [satelite, calles]) if (c !== nueva) c.remove();
    nueva.addTo(mapa);
    panelCapas(true);
});
contenido.addEventListener('change', (e) => {
    if ('zonas' in e.target.dataset) { verZonas(e.target.checked); return; }
    if (!e.target.dataset.capa) return;
    visibles[e.target.dataset.capa] = e.target.checked;
    actualizarCapas();
});

// Los nombres de barrio se ven de lejos; de cerca taparían los lotes.
function actualizarCapas() {
    for (const [id, capa] of Object.entries(capas)) {
        const z = mapa.getZoom();
        const va = visibles[id] && (id !== 'barrios' || (z >= 14 && z <= 16)) && (id !== 'edificado' || !conZonas) && (id !== 'arroyos' || z >= 14);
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
        const a = p.anillos[0];
        const lats = a.map((q) => q[0]), lngs = a.map((q) => q[1]);
        p.centro = [(Math.min(...lats) + Math.max(...lats)) / 2, (Math.min(...lngs) + Math.max(...lngs)) / 2];
        if (!p.nomenclatura && datos.dibujo.enPunto({ lat: p.centro[0], lng: p.centro[1] }) !== p.indice) p.centro = puntoInterior(p);
        if (p.nomenclatura && !datos.porNomenclatura.has(p.nomenclatura)) datos.porNomenclatura.set(p.nomenclatura, p);
    }
    armarLeyenda();
    $('prueba').hidden = !datos.demo;
    const [lineas, fondo] = await Promise.all([cargarTrazas(datos.fecha).catch(() => trazas), cargarFondo().catch(() => null)]);
    trazas = lineas;
    if (fondo) barrios = crearBarrios(fondo, datos.parcelas);
    buscador = crearBuscador(datos.parcelas, datos.calles, esGenerica, barrios);
    const planoCalles = capaPlano(datos.dibujo, { relleno: 'rgba(255,255,255,.3)', borde: '#3f8a70', orden: 2 }).addTo(mapa);
    const planoSatelite = capaPlano(datos.dibujo, { borde: '#fff', orden: 2 });
    satelite.on('add', () => { planoCalles.remove(); planoSatelite.addTo(mapa); });
    satelite.on('remove', () => { planoSatelite.remove(); planoCalles.addTo(mapa); });
    pantalla();

    const edificado = await cargarEdificado().catch(() => null);
    if (edificado) capas.edificado = capaPlano(edificado, { relleno: 'rgba(108,132,121,.45)', orden: 1 });
    if (fondo) {
        capas.arroyos = L.polyline(fondo.arroyos, { color: '#2f8fd0', weight: 2.5, opacity: .8, interactive: false });
        capas.barrios = L.layerGroup(fondo.barrios.map(({ nombre, contorno: c }) =>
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
