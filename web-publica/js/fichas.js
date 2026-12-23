// Los textos de la hoja: parcela, zona y listado de zonas.

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const numero = (n, decimales = 2) => new Intl.NumberFormat('es-AR', { maximumFractionDigits: decimales }).format(n);
export const metros2 = (n) => `${numero(n, n < 100 ? 2 : 0)} m²`;
export const metros = (n) => `${numero(n)} m`;
const porcentaje = (n) => `${numero(n * 100, 0)} %`;
const sinCeros = (v) => v.replace(/^0+(?=.)/, '');

const FLECHA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';
export const CERRAR = '<button type="button" class="cerrar" data-ir="" aria-label="Cerrar"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>';
const fila = (nombre, valor, clase = '') => (valor ? `<div><dt>${nombre}</dt><dd class="${clase}">${esc(valor)}</dd></div>` : '');

const MENORES = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e']);
export function titulo(v) {
    return String(v || '').toLowerCase().split(' ')
        .map((p, i) => (i && MENORES.has(p) ? p : p.replace(/^\p{L}/u, (c) => c.toUpperCase()))).join(' ');
}

export function direccion(p) {
    return p.calle ? titulo(p.calle) + (p.numero ? ` ${p.numero}` : '') : '';
}

export function partes(nomenclatura) {
    return nomenclatura.length === 22
        ? { manzana: sinCeros(nomenclatura.slice(4, 10)), parcela: sinCeros(nomenclatura.slice(10, 16)) } : {};
}

export function fichaParcela(p, zonas, ruta) {
    const { manzana, parcela } = partes(p.nomenclatura);
    const dir = direccion(p);
    const encabezado = dir || (parcela ? `Manzana ${manzana}, parcela ${parcela}` : 'Parcela sin identificar');
    const [lat, lng] = p.centro;
    return `
        <div class="cabeza"><div><h1>${esc(encabezado)}</h1><p class="suave">${esc(titulo(p.barrio) || 'Villa de Merlo')}</p></div>${CERRAR}</div>
        <div class="numeros">
            <div><b>${metros2(p.superficie)}</b><span>${p.segunPlano ? 'Superficie aproximada, según el plano' : 'Superficie'}</span></div>
            <div><b>${p.frente ? metros(p.frente) : 'Sin dato'}</b><span>Frente</span></div>
        </div>
        ${p.zonas.map((c) => `<button type="button" class="zona" data-ir="${esc(ruta)}/zona/${encodeURIComponent(c)}"><span><b>${esc(zonas.get(c).nombre)}</b>Qué se puede construir acá</span>${FLECHA}</button>`).join('')
            || '<p class="sin-zona">La zona de esta parcela no está cargada. Consultala en Catastro.</p>'}
        <dl>
            ${fila('Estado', { B: 'Baldío', E: 'Construido' }[p.estado] || 'Sin dato')}
            ${fila('Ubicación en la manzana', { E: 'Esquina', M: 'Medial (entre otros lotes)' }[p.ubicacion] || 'Sin dato')}
            ${p.ph ? fila('Tipo', 'Propiedad horizontal') : ''}
            ${fila('Manzana', manzana)}
            ${fila('Parcela', parcela)}
            ${fila('Nomenclatura', p.nomenclatura, 'larga')}
        </dl>
        <div class="acciones">
            <a class="boton" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(6)},${lng.toFixed(6)}">Cómo llegar</a>
            <button type="button" class="boton" data-hacer="compartir">Compartir</button>
        </div>
        <p class="nota">Información orientativa. No reemplaza un certificado ni una mensura.</p>`;
}

// FOS y FOT que le tocan al lote. En algunas zonas residenciales y turísticas,
// los lotes más chicos que el mínimo usan la tabla de la Ord. VIII-0494/2012.
export function indicesDelLote(zona, superficie, tabla) {
    const i = zona.indicadores;
    if (!i) return null;
    if (zona.lotesChicos && superficie < i.loteMinimo) {
        if (zona.lotesChicos !== 'tabla') return null;
        const t = tabla.find((x) => x.hasta === null || superficie <= x.hasta);
        return { fos: t.fos, fot: t.fot, chico: true };
    }
    return { fos: i.fos, fot: i.fot, chico: false };
}

function enEsteLote(zona, p, tabla) {
    if (!zona.indicadores) return '';
    let cuerpo;
    if (p.ph) cuerpo = '<p>Es una propiedad horizontal: lo que se puede construir se calcula sobre el lote completo y depende del reglamento. Consultalo en Catastro.</p>';
    else {
        const r = indicesDelLote(zona, p.superficie, tabla);
        cuerpo = r
            ? `<p>Con ${metros2(p.superficie)}, se podrían ocupar hasta <b>${metros2(p.superficie * r.fos)}</b> de suelo y construir hasta <b>${metros2(p.superficie * r.fot)}</b> en total, respetando los retiros.</p>
               ${r.chico ? `<p class="suave">El lote es más chico que el mínimo de la zona, así que la norma le aplica otros valores: ${porcentaje(r.fos)} del suelo y ${numero(r.fot)} veces el lote.</p>` : ''}`
            : '<p>El lote es más chico que el mínimo de la zona. Consultá en Catastro qué valores le corresponden.</p>';
    }
    return `<h2>En esta parcela</h2>${cuerpo}`;
}

export function fichaZona(zona, normativa, { parcela, volver, textoVolver }) {
    const i = zona.indicadores;
    const r = i && i.retiros;
    const lateral = r && (r.lateral ? `${metros(r.lateral)}, ${r.lados === 'ambos' ? 'de los dos lados' : 'de un lado'}` : 'No exige');
    const usos = [['Uso principal', zona.usos.principales], ['También se permite', zona.usos.tambien], ['Con condiciones', zona.usos.condicionados]].filter(([, v]) => v);
    return `
        <button type="button" class="volver" data-ir="${esc(volver)}">‹ ${textoVolver}</button>
        <div class="cabeza"><h1>${esc(zona.nombre)}</h1>${CERRAR}</div>
        <p>${esc(zona.resumen)}</p>
        ${normativa.revisado ? '' : '<p class="revision">Catastro todavía está revisando esta ficha. Confirmá los valores antes de usarlos.</p>'}
        ${i ? `
        <div class="numeros">
            <div><b>${i.altura ? metros(i.altura) : 'Sin dato'}</b><span>Altura máxima</span></div>
            <div><b>${porcentaje(i.fos)}</b><span>Del lote se puede ocupar (FOS)</span></div>
        </div>` : ''}
        ${i && parcela ? enEsteLote(zona, parcela, normativa.lotesChicos) : ''}
        ${usos.length ? `<h2>Para qué se puede usar</h2><ul class="usos">${usos.map(([n, v]) => `<li><b>${n}</b>${esc(v)}</li>`).join('')}</ul>` : ''}
        ${i ? `<h2>Medidas y retiros</h2>
        <dl>
            ${fila('Total construible (FOT)', `${numero(i.fot)} veces el lote`)}
            ${fila('Espacio verde mínimo', `${porcentaje(i.verde)} del lote`)}
            ${fila('Lote mínimo', metros2(i.loteMinimo))}
            ${fila('Frente mínimo', i.frenteMinimo ? metros(i.frenteMinimo) : 'Ver aclaración')}
            ${i.fachada ? fila('Altura sobre la vereda', metros(i.fachada)) : ''}
            ${fila('Retiro de frente', r.frente ? metros(r.frente) : 'No exige')}
            ${fila('Retiro lateral', lateral)}
            ${fila('Retiro de fondo', r.fondo === null ? 'Ver aclaración' : r.fondo ? metros(r.fondo) : 'No exige')}
        </dl>` : ''}
        ${zona.notas.length ? `<h2>Aclaraciones</h2>${zona.notas.map((n) => `<p>${esc(n)}</p>`).join('')}` : ''}
        <p class="nota">Fuente: <a href="${esc(normativa.fuente.url)}" target="_blank" rel="noopener">${esc(normativa.fuente.nombre)}</a>, punto ${esc(zona.norma.punto)}. Ordenanzas ${esc(zona.norma.ordenanzas.join(', '))}. Resumen orientativo: para un proyecto, consultá en Catastro.</p>`;
}

export function listaDeZonas(normativa) {
    const grupos = Map.groupBy ? Map.groupBy(normativa.zonas, (z) => z.grupo) : normativa.zonas.reduce((m, z) => m.set(z.grupo, [...(m.get(z.grupo) || []), z]), new Map());
    return `
        <div class="cabeza"><h1>Zonas de la Villa</h1>${CERRAR}</div>
        <p class="suave">Cada zona tiene sus reglas para construir y para abrir un comercio.</p>
        ${[...grupos].map(([g, zonas]) => `<h2>${esc(g)}</h2><ul class="lista-zonas">${zonas.map((z) =>
            `<li><button type="button" data-ir="zonas/${encodeURIComponent(z.codigo)}">${esc(z.nombre)}<small>${esc(z.resumen)}</small></button></li>`).join('')}</ul>`).join('')}`;
}
