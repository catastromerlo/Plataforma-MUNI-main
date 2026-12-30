// Los textos de la hoja: parcela, zona y listado de zonas.

import { esc, titulo, cantidad, esGenerica } from './texto.js';
import { dibujarLote, miradaDesdeLaCalle } from './lote.js';
import { GRUPOS } from './grupos.js';

const numero = (n, decimales = 2) => new Intl.NumberFormat('es-AR', { maximumFractionDigits: decimales }).format(n);
export const metros2 = (n) => `${numero(n, n < 100 ? 2 : 0)} m²`;
export const metros = (n) => `${numero(n)} m`;
const porcentaje = (n) => `${numero(n * 100, 0)} %`;
const sinCeros = (v) => v.replace(/^0+(?=.)/, '');

const FLECHA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';
export const CERRAR = '<button type="button" class="cerrar" data-ir="" aria-label="Cerrar"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>';
const fila = (nombre, valor, clase = '') => (valor ? `<div><dt>${nombre}</dt><dd class="${clase}">${esc(valor)}</dd></div>` : '');

export function direccion(p) {
    return p.calle ? titulo(p.calle) + (p.numero ? ` ${p.numero}` : '') : '';
}

export function partes(nomenclatura) {
    return nomenclatura.length === 22
        ? { manzana: sinCeros(nomenclatura.slice(4, 10)), parcela: sinCeros(nomenclatura.slice(10, 16)) } : {};
}

const punto = (zona) => `<i class="punto" style="--color:${GRUPOS[zona.grupo]}"></i>`;

// A Google va solamente el lugar, sin ningún dato de la parcela.
function enlaceStreetView(p, { dibujo, traza }) {
    const { lugar, rumbo } = miradaDesdeLaCalle(p, dibujo, traza);
    return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lugar.map((n) => n.toFixed(6)).join('%2C')}${rumbo === null ? '' : `&heading=${rumbo}`}`;
}

export function fichaParcela(p, zonas, ruta, plano) {
    const { manzana, parcela } = partes(p.nomenclatura);
    const dir = direccion(p);
    const encabezado = dir || (parcela ? `Manzana ${manzana}, parcela ${parcela}` : 'Parcela sin identificar');
    const [lat, lng] = p.centro;
    const conNombre = !esGenerica(p.calle);
    const senas = [
        { B: 'Baldío', E: 'Construido' }[p.estado] || 'Estado sin dato',
        { E: 'Esquina', M: 'Medial, entre otros lotes' }[p.ubicacion],
        p.ph && 'Propiedad horizontal'
    ].filter(Boolean);
    return `
        <div class="cabeza"><div><h1>${esc(encabezado)}</h1><p class="suave">${esc(titulo(p.barrio) || 'Villa de Merlo')}</p></div>${CERRAR}</div>
        <ul class="senas">${senas.map((s) => `<li>${s}</li>`).join('')}</ul>
        ${dibujarLote(p, { ...plano, calle: conNombre && p.ubicacion !== 'E' ? titulo(p.calle) : '' })}
        <div class="numeros">
            <div><b>${metros2(p.superficie)}</b><span>${p.segunPlano ? 'Superficie aproximada, según el plano' : 'Superficie'}</span></div>
            <div><b>${p.frente ? metros(p.frente) : 'Sin dato'}</b><span>Frente</span></div>
        </div>
        ${p.zonas.map((c) => `<button type="button" class="zona" data-ir="${esc(ruta)}/zona/${encodeURIComponent(c)}"><span><b>${esc(zonas.get(c).nombre)}</b>${zonas.get(c).pendiente ? 'Todavía sin condiciones cargadas' : 'Qué se puede construir acá'}</span>${FLECHA}</button>`).join('')
            || '<p class="sin-zona">La zona de esta parcela no está cargada.</p>'}
        <h2>Identificación</h2>
        <dl>
            ${fila('Manzana', manzana)}
            ${fila('Parcela', parcela)}
            ${fila('Nomenclatura', p.nomenclatura || 'Sin dato', 'larga')}
        </dl>
        <a class="boton entero" target="_blank" rel="noopener" href="${esc(enlaceStreetView(p, plano))}">Ver en Street View</a>
        <div class="acciones">
            <a class="boton" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(6)},${lng.toFixed(6)}">Cómo llegar</a>
            <button type="button" class="boton" data-hacer="compartir">Compartir</button>
        </div>
        <p class="nota">Información orientativa. No reemplaza un certificado ni una mensura.</p>`;
}

function zonasDe(lotes, zonas, encabezado) {
    const suyas = new Map();
    for (const p of lotes) for (const c of p.zonas) suyas.set(c, (suyas.get(c) || 0) + 1);
    const orden = [...suyas].sort((a, b) => b[1] - a[1]).slice(0, 6);
    return orden.length ? `<h2>${encabezado}</h2><div class="fichitas">${orden.map(([c]) =>
        `<button type="button" data-ir="zonas/${encodeURIComponent(c)}">${esc(zonas.get(c).nombre)}</button>`).join('')}</div>` : '';
}
const cuantas = (lotes) => (lotes.length === 1 ? '1 parcela' : `${cantidad(lotes.length)} parcelas`);

export function listaDeBarrios(barrios) {
    return `
        <div class="cabeza"><div><h1>Barrios</h1><p class="suave">Elegí uno para verlo en el mapa.</p></div>${CERRAR}</div>
        <ul class="lista-zonas lista-barrios">${barrios.map((b) =>
            `<li><button type="button" data-ir="barrio/${encodeURIComponent(b.nombre)}">${esc(b.nombre)}<small>${cuantas(b.lotes)}</small></button></li>`).join('')}</ul>`;
}

export function fichaBarrio(barrio, zonas) {
    return `
        <button type="button" class="volver" data-ir="barrios">‹ Todos los barrios</button>
        <div class="cabeza"><div><h1>${esc(barrio.nombre)}</h1><p class="suave">${cuantas(barrio.lotes)}</p></div>${CERRAR}</div>
        ${zonasDe(barrio.lotes, zonas, 'Zonas del barrio')}
        <p class="nota">Tocá una parcela para ver sus datos.</p>`;
}

export function fichaCalle(calle, zonas, conTraza) {
    const barrios = [...new Set(calle.lotes.map((p) => titulo(p.barrio)).filter((b) => b && !/sin definir/i.test(b)))];
    const numerada = calle.lotes.find((p) => parseInt(p.numero, 10) > 0);
    return `
        <div class="cabeza"><div><h1>${esc(titulo(calle.nombre))}</h1>
            <p class="suave">${cuantas(calle.lotes)} con esta dirección</p></div>${CERRAR}</div>
        ${conTraza ? '' : '<p class="sin-zona">No tenemos el recorrido de esta calle. En el mapa están marcadas sus parcelas.</p>'}
        ${barrios.length ? `<p>${barrios.length === 1 ? 'Barrio' : 'Barrios'}: ${esc(barrios.slice(0, 4).join(', '))}${barrios.length > 4 ? ` y ${barrios.length - 4} más` : ''}.</p>` : ''}
        ${zonasDe(calle.lotes, zonas, 'Zonas que atraviesa')}
        ${numerada ? `<p class="nota">Para ir a una casa, sumale el número en el buscador. Por ejemplo: ${esc(direccion(numerada))}.</p>` : ''}`;
}

// FOS y FOT que le tocan al lote. En algunas zonas residenciales y turísticas,
// los lotes más chicos que el mínimo usan la tabla de la Ord. VIII-0494/2012.
export function indicesDelLote(zona, superficie, tabla) {
    const i = zona.indicadores;
    if (!i) return null;
    if (zona.lotesChicos && superficie < i.loteMinimo) {
        if (zona.lotesChicos !== 'tabla') return null;
        const t = tabla.find((x) => x.hasta === null || superficie <= x.hasta);
        return { fos: t.fos, fot: t.fot, verde: t.verde, chico: true };
    }
    return { fos: i.fos, fot: i.fot, verde: i.verde, chico: false };
}

function enEsteLote(zona, p, tabla) {
    if (!zona.indicadores) return '';
    let cuerpo;
    if (p.ph) cuerpo = '<p>Es una propiedad horizontal: lo que se puede construir se calcula sobre el lote completo y depende del reglamento.</p>';
    else {
        const r = indicesDelLote(zona, p.superficie, tabla);
        cuerpo = r
            ? `<p>Con ${metros2(p.superficie)}, se podrían ocupar hasta <b>${metros2(p.superficie * r.fos)}</b> de suelo y construir hasta <b>${metros2(p.superficie * r.fot)}</b> en total, respetando los retiros.</p>
               ${r.chico ? `<p class="suave">El lote es más chico que el mínimo de la zona, así que la norma le aplica otros valores: ${porcentaje(r.fos)} del suelo y ${numero(r.fot)} veces el lote.</p>` : ''}`
            : '<p>El lote es más chico que el mínimo de la zona y la norma publicada no dice qué valores usar en ese caso.</p>';
    }
    return `<h2>En esta parcela</h2>${cuerpo}`;
}

export function fichaZona(zona, normativa, { parcela, volver, textoVolver }) {
    // Zona que usa Catastro y no figura en la ordenanza publicada.
    if (zona.pendiente) return `
        <button type="button" class="volver" data-ir="${esc(volver)}">‹ ${textoVolver}</button>
        <div class="cabeza"><div><h1>${esc(zona.nombre)}</h1><p class="suave con-punto">${punto(zona)}${esc(zona.grupo)}</p></div>${CERRAR}</div>
        <p class="sin-zona">Todavía no tenemos las condiciones de esta zona: no figura en la ordenanza publicada.</p>`;
    const i = zona.indicadores;
    const r = i && i.retiros;
    // Los valores de esta parcela, que en un lote chico no son los generales.
    const propio = parcela && !parcela.ph && indicesDelLote(zona, parcela.superficie, normativa.lotesChicos);
    const valores = propio || i;
    const lateral = r && (r.lateral ? `${metros(r.lateral)}, ${r.lados === 'ambos' ? 'de los dos lados' : 'de un lado'}` : 'No exige');
    const usos = [['Uso principal', zona.usos.principales], ['También se permite', zona.usos.tambien], ['Con condiciones', zona.usos.condicionados]].filter(([, v]) => v);
    return `
        <button type="button" class="volver" data-ir="${esc(volver)}">‹ ${textoVolver}</button>
        <div class="cabeza"><div><h1>${esc(zona.nombre)}</h1><p class="suave con-punto">${punto(zona)}${esc(zona.grupo)}</p></div>${CERRAR}</div>
        <p>${esc(zona.resumen)}</p>
        ${i ? `
        <div class="numeros">
            <div><b>${i.altura ? metros(i.altura) : 'Sin dato'}</b><span>Altura máxima</span></div>
            <div><b>${porcentaje(valores.fos)}</b><span>${!parcela || propio ? 'Del lote se puede ocupar (FOS)' : 'Valor general de la zona (FOS)'}</span></div>
        </div>` : ''}
        ${i && parcela ? enEsteLote(zona, parcela, normativa.lotesChicos) : ''}
        ${usos.length ? `<h2>Para qué se puede usar</h2><ul class="usos">${usos.map(([n, v]) => `<li><b>${n}</b>${esc(v)}</li>`).join('')}</ul>` : ''}
        ${i ? `<h2>Medidas y retiros</h2>
        <dl>
            ${fila('Total construible (FOT)', `${numero(valores.fot)} veces el lote`)}
            ${fila('Espacio verde mínimo', `${porcentaje(valores.verde)} del lote`)}
            ${fila('Lote mínimo', metros2(i.loteMinimo))}
            ${fila('Frente mínimo', i.frenteMinimo ? metros(i.frenteMinimo) : 'Ver aclaración')}
            ${i.fachada ? fila('Altura sobre la vereda', metros(i.fachada)) : ''}
            ${fila('Retiro de frente', r.frente ? metros(r.frente) : 'No exige')}
            ${fila('Retiro lateral', lateral)}
            ${fila('Retiro de fondo', r.fondo === null ? 'Ver aclaración' : r.fondo ? metros(r.fondo) : 'No exige')}
        </dl>` : ''}
        ${zona.notas.length ? `<h2>Aclaraciones</h2>${zona.notas.map((n) => `<p>${esc(n)}</p>`).join('')}` : ''}
        <p class="nota">Fuente: <a href="${esc(normativa.fuente.url)}" target="_blank" rel="noopener">${esc(normativa.fuente.nombre)}</a>, punto ${esc(zona.norma.punto)}. Ordenanzas ${esc(zona.norma.ordenanzas.join(', '))}. Resumen orientativo: vale lo que dice la ordenanza.</p>`;
}

export function listaDeZonas(normativa) {
    const grupos = Map.groupBy ? Map.groupBy(normativa.zonas, (z) => z.grupo) : normativa.zonas.reduce((m, z) => m.set(z.grupo, [...(m.get(z.grupo) || []), z]), new Map());
    return `
        <div class="cabeza"><h1>Zonas de la Villa</h1>${CERRAR}</div>
        <p class="suave">Cada zona tiene sus reglas para construir y para abrir un comercio. Las parcelas rayadas todavía no tienen la zona cargada.</p>
        ${[...grupos].map(([g, zonas]) => `<h2 class="con-punto">${punto(zonas[0])}${esc(g)}</h2><ul class="lista-zonas">${zonas.map((z) =>
            `<li><button type="button" data-ir="zonas/${encodeURIComponent(z.codigo)}">${esc(z.nombre)}<small>${esc(z.resumen)}</small></button></li>`).join('')}</ul>`).join('')}`;
}
