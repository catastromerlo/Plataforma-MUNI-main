/* ============================================================================
   informe.js  —  ESTADÍSTICA PARCELARIA
   ----------------------------------------------------------------------------
   Panel, informe imprimible, plano grande y planilla. Todo sale de una misma
   lista: las parcelas dibujadas en el plano, cada una con la superficie, la
   edificación y las zonas que Renta tiene para su padrón
   (/api/informe/parcelas). Por eso los cuadros y los planos coinciden.

   Los grupos de superficie se guardan como cortes (350, 500, 800...) y no como
   rangos sueltos: así no se pueden superponer ni dejar huecos.
   ============================================================================ */

        const CORTES_ORIGINALES = [350, 500, 800, 1000, 1500, 2500, 5000, 10000];
        const MAX_CORTES = 11;
        const CLAVE_CORTES = 'estadistica-cortes';
        const VIGENCIA_DATOS_MS = 5 * 60 * 1000;
        const SIN_BARRIO = 'Sin barrio asignado';
        const COLOR_ESTADO = { E: '#1f78b0', B: '#e0a030', '': '#d5dbe2' };
        const NOMBRE_ESTADO = { E: 'Edificada', B: 'Baldía', '': 'Sin dato' };
        // En milímetros, con la hoja parada. "Oficio" no es una medida única: en
        // Argentina se venden las dos, por eso el panel muestra los números.
        const HOJAS = {
            A4: { medidas: [210, 297] },
            Oficio: { medidas: [216, 340] },
            Legal: { medidas: [216, 356], nombre: 'Oficio largo (Legal)' },
            Carta: { medidas: [216, 279] },
            A3: { medidas: [297, 420] },
            A2: { medidas: [420, 594], soloPlano: true },
            A1: { medidas: [594, 841], soloPlano: true },
            A0: { medidas: [841, 1189], soloPlano: true },
            '4A0': { medidas: [1682, 2378], soloPlano: true }
        };
        const CLAVE_HOJAS = 'estadistica-hojas';

        let cortes = leerCortes();
        let datosEstadistica = null;
        let pedidoEstadistica = null;

        const est = (id) => document.getElementById(id);
        const escaparTexto = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
        // En el plano hay nombres pegados: "LosFresnos", "SanCarlos".
        const nombreDeBarrio = (n) => n.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');

        function parteDe(parte, total) {
            const p = total ? parte / total * 100 : 0;
            return p > 0 && p < 1 ? 'menos de 1 %' : `${Math.round(p)} %`;
        }

        // --------------------------------------------------------------------
        // Grupos de superficie
        // --------------------------------------------------------------------
        function ordenarCortes(lista) {
            return [...new Set(lista.map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
        }

        function leerCortes() {
            try {
                const guardados = JSON.parse(localStorage.getItem(CLAVE_CORTES));
                const validos = Array.isArray(guardados) ? ordenarCortes(guardados) : [];
                if (validos.length && validos.length <= MAX_CORTES) return validos;
            } catch (e) { /* sin permiso para guardar, o dato viejo */ }
            return CORTES_ORIGINALES.slice();
        }

        function guardarCortes(lista) {
            cortes = ordenarCortes(lista);
            try { localStorage.setItem(CLAVE_CORTES, JSON.stringify(cortes)); } catch (e) { /* vale igual para esta vez */ }
            pintarGrupos();
        }

        // Una parcela de exactamente 500 m² cae en "500 a 800". Sin superficie: -1.
        function grupoDeSuperficie(superficie) {
            if (superficie === null) return -1;
            const i = cortes.findIndex((c) => superficie < c);
            return i < 0 ? cortes.length : i;
        }

        function nombresDeGrupos() {
            return [
                `Menos de ${numero(cortes[0])}`,
                ...cortes.slice(1).map((c, i) => `${numero(cortes[i])} a ${numero(c)}`),
                `${numero(cortes[cortes.length - 1])} o más`
            ];
        }

        // Un solo tono, de oscuro (parcelas chicas) a claro (grandes). Al revés,
        // los campos taparían el plano de tinta y no se vería lo loteado.
        function coloresDeGrupos(cantidad) {
            return Array.from({ length: cantidad }, (_, i) => {
                const t = cantidad === 1 ? 0.5 : i / (cantidad - 1);
                const L = 0.30 + 0.62 * t;
                const C = 0.035 + 0.085 * Math.sin(Math.PI * Math.min(1, t * 0.8 + 0.12));
                const a = C * Math.cos(232 * Math.PI / 180), b = C * Math.sin(232 * Math.PI / 180);
                const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
                const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
                const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
                return '#' + [
                    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
                    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
                    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
                ].map((v) => {
                    const c = Math.min(1, Math.max(0, v));
                    const canal = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
                    return Math.round(canal * 255).toString(16).padStart(2, '0');
                }).join('');
            });
        }

        // --------------------------------------------------------------------
        // Datos
        // --------------------------------------------------------------------
        async function pedirEstadistica() {
            if (!labelsData.length || !barriosData.length || !obtenerCapasParcelarias().length) {
                throw new Error('El plano todavía se está cargando. Probá de nuevo en unos segundos.');
            }
            let respuesta;
            try {
                respuesta = await fetch(CONFIG.url('api/informe/parcelas'));
            } catch (e) {
                throw new Error('No se pudo conectar con el servidor. Revisá la red y probá de nuevo.');
            }
            const cuerpo = await respuesta.json().catch(() => ({}));
            if (!respuesta.ok || !Array.isArray(cuerpo.parcelas)) {
                throw new Error(cuerpo.error || 'No se pudieron leer los datos de Renta.');
            }

            const renta = new Map(cuerpo.parcelas.map(([padron, superficie, estado, zonas]) =>
                [normalizarPadron(padron), { superficie, estado, zonas }]));
            const plano = calcularDatosInformeParcelario();
            const vacia = { superficie: null, estado: '', zonas: [], falta: true };
            const parcelas = plano.parcelas.map((p) => {
                const r = (p.padron && renta.get(normalizarPadron(p.padron))) || vacia;
                return {
                    geometria: p.layer.feature.geometry, padron: p.padron, nomenclatura: p.nomenclatura, barrio: p.barrio,
                    superficie: r.superficie, estado: r.estado, zonas: r.zonas, falta: !!r.falta
                };
            });
            return {
                demo: !!cuerpo.demo, cuando: new Date(), parcelas,
                unidadesPH: new Map(plano.grupos.map((g) => [g.nombre, g.unidadesPH])),
                totalPH: plano.unidadesPH, parcelasConPH: plano.parcelasConPH
            };
        }

        function obtenerEstadistica() {
            if (datosEstadistica && Date.now() - datosEstadistica.cuando < VIGENCIA_DATOS_MS) return Promise.resolve(datosEstadistica);
            if (!pedidoEstadistica) {
                pedidoEstadistica = pedirEstadistica()
                    .then((d) => (datosEstadistica = d))
                    .finally(() => { pedidoEstadistica = null; });
            }
            return pedidoEstadistica;
        }

        const enAlcance = (datos, barrio) => (barrio ? datos.parcelas.filter((p) => p.barrio === barrio) : datos.parcelas);

        function mediana(valores) {
            if (!valores.length) return null;
            const v = valores.slice().sort((a, b) => a - b), m = v.length >> 1;
            return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
        }

        function contarParcelas(lista) {
            const c = {
                total: lista.length, E: 0, B: 0, sinEstado: 0, sinSuperficie: 0, faltan: 0,
                grupos: new Array(cortes.length + 1).fill(0)
            };
            const superficies = [];
            for (const p of lista) {
                c[p.estado || 'sinEstado']++;
                if (p.falta) c.faltan++;
                const g = grupoDeSuperficie(p.superficie);
                if (g < 0) c.sinSuperficie++;
                else { c.grupos[g]++; superficies.push(p.superficie); }
            }
            c.tipica = mediana(superficies);
            return c;
        }

        function agruparParcelas(lista, claves) {
            const grupos = new Map();
            for (const p of lista) {
                for (const k of claves(p)) {
                    if (!grupos.has(k)) grupos.set(k, []);
                    grupos.get(k).push(p);
                }
            }
            return [...grupos].map(([nombre, parcelas]) => ({ nombre, ...contarParcelas(parcelas) }));
        }

        // --------------------------------------------------------------------
        // Panel
        // --------------------------------------------------------------------
        function decirEstado(mensaje, esError = false) {
            const p = est('est-estado');
            p.textContent = mensaje;
            p.hidden = !mensaje;
            p.classList.toggle('est-error', esError);
        }

        const avisoDePrueba = () => (datosEstadistica && datosEstadistica.demo ? 'Datos de prueba: los números no son reales.' : '');

        function pintarGrupos() {
            const cuenta = datosEstadistica ? contarParcelas(enAlcance(datosEstadistica, est('est-alcance').value)) : null;
            const colores = coloresDeGrupos(cortes.length + 1), nombres = nombresDeGrupos();
            const mayor = cuenta ? Math.max(1, ...cuenta.grupos) : 1;

            // Los cortes van debajo del borde entre dos barras, salteados si no entran.
            const salto = Math.ceil(cortes.length / 4);
            est('est-grafico').innerHTML = `
                <div class="est-barras${cuenta ? '' : ' est-espera'}" role="img" aria-label="${escaparTexto(cuenta
                    ? nombres.map((n, i) => `${n} m²: ${numero(cuenta.grupos[i])}`).join('. ')
                    : 'Sin datos todavía')}">
                    ${colores.map((c, i) => `<i style="height:${cuenta ? cuenta.grupos[i] / mayor * 100 : 35}%;${cuenta ? `background:${c}` : ''}"></i>`).join('')}
                </div>
                <div class="est-ejes" aria-hidden="true">${[...cortes, null].map((c, i) => `<span>${c === null || i % salto ? '' : numero(c)}</span>`).join('')}</div>`;

            const lista = est('est-grupos');
            if (lista.children.length !== colores.length) {
                lista.innerHTML = colores.map((_, i) => `<li><b></b><span>${i < cortes.length
                    ? `<span class="est-desde"></span> <input type="text" inputmode="numeric" maxlength="9" data-corte="${i}"> m²`
                    : '<span class="est-desde"></span> m²'}</span><em></em>${i < cortes.length
                    ? `<button type="button" class="material-icons" data-quitar="${i}">close</button>` : ''}</li>`).join('');
            }
            [...lista.children].forEach((li, i) => {
                li.querySelector('b').style.background = colores[i];
                li.querySelector('.est-desde').textContent = i === cortes.length ? `Desde ${numero(cortes[i - 1])}`
                    : i ? `${numero(cortes[i - 1])} a` : 'Menos de';
                li.querySelector('em').textContent = cuenta ? numero(cuenta.grupos[i]) : '';
                if (i === cortes.length) return;
                const campo = li.querySelector('input'), quitar = li.querySelector('button');
                campo.value = numero(cortes[i]);
                campo.setAttribute('aria-label', `Corte ${i + 1}, en metros cuadrados`);
                quitar.setAttribute('aria-label', `Quitar el corte de ${numero(cortes[i])} m²`);
                quitar.hidden = cortes.length === 1;
            });
            est('est-agregar').disabled = cortes.length >= MAX_CORTES;

            const nota = est('est-sin-superficie');
            nota.hidden = !cuenta || !cuenta.sinSuperficie;
            if (cuenta) nota.textContent = `${numero(cuenta.sinSuperficie)} ${cuenta.sinSuperficie === 1 ? 'parcela no tiene' : 'parcelas no tienen'} la superficie cargada en Renta.`;
        }

        async function actualizarPanel() {
            try {
                await obtenerEstadistica();
                const alcance = est('est-alcance');
                if (alcance.options.length === 1) {
                    [...new Set(datosEstadistica.parcelas.map((p) => p.barrio))]
                        .map((b) => [b, nombreDeBarrio(b)])
                        .sort((a, b) => (a[0] === SIN_BARRIO) - (b[0] === SIN_BARRIO) || a[1].localeCompare(b[1], 'es'))
                        .forEach(([valor, texto]) => alcance.add(new Option(texto, valor)));
                }
                decirEstado(avisoDePrueba());
            } catch (e) {
                decirEstado(e.message, true);
            }
            pintarGrupos();
        }

        function cambiarCorte(campo) {
            const i = Number(campo.dataset.corte);
            const valor = Math.round(Number(campo.value.replace(/[.\s]/g, '').replace(',', '.')));
            const repetido = cortes.some((c, k) => k !== i && c === valor);
            if (!(valor > 0) || repetido) {
                campo.value = numero(cortes[i]);
                decirEstado(repetido ? `Ya hay un corte en ${numero(valor)} m².` : 'El corte tiene que ser un número mayor que cero.', true);
                return;
            }
            decirEstado('');
            guardarCortes(cortes.map((c, k) => (k === i ? valor : c)));
        }

        // El corte nuevo parte al medio el grupo con más parcelas.
        function agregarCorte() {
            const grupos = datosEstadistica ? contarParcelas(enAlcance(datosEstadistica, est('est-alcance').value)).grupos : [];
            const limites = [0, ...cortes, cortes[cortes.length - 1] * 3];
            const orden = limites.slice(1).map((_, i) => i).sort((a, b) => (grupos[b] || 0) - (grupos[a] || 0));
            for (const i of orden) {
                const medio = (limites[i] + limites[i + 1]) / 2;
                const redondo = [100, 50, 10, 1].map((r) => Math.round(medio / r) * r).find((v) => v > limites[i] && v < limites[i + 1]);
                if (!redondo) continue;
                guardarCortes([...cortes, redondo]);
                const campo = est('est-grupos').querySelector(`[data-corte="${cortes.indexOf(redondo)}"]`);
                campo.focus();
                campo.select();
                return;
            }
        }

        // --------------------------------------------------------------------
        // Planos en SVG
        // --------------------------------------------------------------------
        function dibujarPlanoParcelario(parcelas, colorDe, { conEjido, borde }) {
            const ANCHO = 1000, ALTO = 700, MARGEN = 16;
            const anillos = (g) => (g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : []);
            const ejido = conEjido ? ejidoData.map((f) => f.geometry).filter(Boolean) : [];
            let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
            for (const g of [...ejido, ...parcelas.map((p) => p.geometria)]) {
                for (const anillo of anillos(g)) {
                    for (const [x, y] of anillo) {
                        if (x < x0) x0 = x;
                        if (x > x1) x1 = x;
                        if (y < y0) y0 = y;
                        if (y > y1) y1 = y;
                    }
                }
            }
            const angosto = Math.cos((y0 + y1) / 2 * Math.PI / 180);
            // Abajo queda lugar para la escala, así no pisa parcelas.
            const altoUtil = ALTO - 2 * MARGEN - 34;
            const e = Math.min((ANCHO - 2 * MARGEN) / ((x1 - x0) * angosto), altoUtil / (y1 - y0));
            const dx = (ANCHO - (x1 - x0) * angosto * e) / 2, dy = MARGEN + (altoUtil - (y1 - y0) * e) / 2;
            // Dos decimales: en 4A0 el plano se amplía más de dos veces.
            const trazo = (g) => anillos(g).map((a) => 'M' + a.map(([x, y]) =>
                `${((x - x0) * angosto * e + dx).toFixed(2)} ${((y1 - y) * e + dy).toFixed(2)}`).join('L') + 'Z').join('');

            const porColor = new Map();
            for (const p of parcelas) {
                const c = colorDe(p);
                if (!porColor.has(c)) porColor.set(c, []);
                porColor.get(c).push(trazo(p.geometria));
            }
            const porMetro = e / 111320;
            const maximo = ANCHO * 0.22 / porMetro, potencia = 10 ** Math.floor(Math.log10(maximo));
            const metros = [5, 2, 1].map((f) => f * potencia).find((v) => v <= maximo);
            const texto = metros >= 1000 ? `${numero(metros / 1000)} km` : `${numero(metros)} m`;

            // Un path por parcela: juntas en uno solo, las superpuestas se anularían.
            return `<svg viewBox="0 0 ${ANCHO} ${ALTO}" xmlns="http://www.w3.org/2000/svg">
                <g fill="none" stroke="#94a3b8" stroke-width="1.3" stroke-dasharray="7 4">${ejido.map((g) => `<path d="${trazo(g)}"/>`).join('')}</g>
                <g stroke="${borde}" stroke-width=".28" stroke-linejoin="round" fill-rule="evenodd">${[...porColor].map(([c, d]) =>
                    `<g fill="${c}">${d.map((t) => `<path d="${t}"/>`).join('')}</g>`).join('')}</g>
                <g transform="translate(18 ${ALTO - 30})" font-family="Inter,Arial,sans-serif" font-size="13" fill="#334155">
                    <path d="M0 0v7h${metros * porMetro}v-7" fill="none" stroke="#334155" stroke-width="1.5"/>
                    <text x="${metros * porMetro + 8}" y="8">${texto}</text>
                </g>
                <g transform="translate(${ANCHO - 26} 12)" fill="#334155" font-family="Inter,Arial,sans-serif" font-size="14" font-weight="600" text-anchor="middle">
                    <path d="M0 0l9 26-9-6-9 6z"/><text y="42">N</text>
                </g></svg>`;
        }

        function planoDeSuperficie(parcelas, cuenta, conEjido) {
            const colores = coloresDeGrupos(cortes.length + 1);
            const leyenda = nombresDeGrupos().map((n, i) => [colores[i], `${n} m²`, cuenta.grupos[i]]);
            if (cuenta.sinSuperficie) leyenda.push([COLOR_ESTADO[''], 'Sin dato', cuenta.sinSuperficie]);
            return {
                svg: dibujarPlanoParcelario(parcelas, (p) => colores[grupoDeSuperficie(p.superficie)] || COLOR_ESTADO[''], { conEjido, borde: '#8fa6b8' }),
                leyenda
            };
        }

        const listaDeLeyenda = (leyenda) => `<ul class="leyenda">${leyenda.map(([color, texto, cantidad]) =>
            `<li><i style="background:${color}"></i><span>${texto}</span><b>${numero(cantidad)}</b></li>`).join('')}</ul>`;

        // --------------------------------------------------------------------
        // Documentos: el informe y el plano grande
        // --------------------------------------------------------------------
        const ESTILO_DOCUMENTO = `
            * { box-sizing: border-box; }
            body { margin: 0; background: #dfe4ea; color: #26323f; font: 10.5px/1.5 Inter, Arial, sans-serif; font-variant-numeric: tabular-nums; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            .barra { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 10px 20px; background: #0b2f3d; color: #fff; font-size: 13px; font-weight: 600; }
            .barra button { padding: 9px 18px; border: 0; background: #fff; color: #0b2f3d; font: 600 13px Inter, Arial, sans-serif; cursor: pointer; }
            .barra button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
            .leyenda { margin: 0; padding: 0; list-style: none; }
            .leyenda i { box-shadow: inset 0 0 0 .6px rgb(15 60 90 / .35); }
            .leyenda b { font-weight: 600; }
            .prueba { background: #fdf0d5; color: #7a4b00; font-weight: 600; }
            @media print { body { background: #fff; } .barra { display: none; } }`;

        // El informe está diseñado sobre 210 mm de ancho. En las otras hojas se
        // agranda en proporción, y lo que cambia es cuánto entra a lo alto.
        const estiloInforme = (ancho, alto, escala) => `
            @page { size: ${ancho}mm ${alto}mm; margin: 0; }
            @page apaisada { size: ${alto}mm ${ancho}mm; margin: 0; }
            .hoja { position: relative; zoom: ${escala}; width: 210mm; min-height: ${alto / escala - 0.5}mm; margin: 18px auto; padding: 16mm 16mm 18mm; background: #fff; }
            .hoja.apaisada { page: apaisada; width: ${alto / escala}mm; min-height: 209.5mm; padding: 12mm 14mm; }
            .hoja > footer { position: absolute; left: 16mm; right: 16mm; bottom: 8mm; display: flex; justify-content: space-between; color: #6b7886; font-size: 8.5px; }
            header { display: flex; align-items: center; gap: 14px; padding-bottom: 12px; border-bottom: 2px solid #0b2f3d; line-height: 1.45; }
            header img { height: 54px; }
            header b { display: block; color: #0b2f3d; font-size: 12px; }
            header time { margin-left: auto; color: #52606e; text-align: right; }
            .prueba { margin: 12px 0 -10px; padding: 6px 10px; font-size: 10px; }
            h1 { margin: 26px 0 4px; color: #0b2f3d; font-size: 30px; font-weight: 650; line-height: 1.1; letter-spacing: -.02em; }
            .resumen { max-width: 62ch; margin: 0 0 20px; color: #3b4856; font-size: 14px; }
            h2 { margin: 0 0 3px; color: #0b2f3d; font-size: 16px; font-weight: 650; letter-spacing: -.01em; }
            h2 + p { max-width: 90ch; margin: 0 0 12px; color: #52606e; }
            .bloque { margin-top: 26px; }
            .tira { display: flex; gap: 1.5px; width: 100%; height: 10px; }
            .tira i { display: block; }
            .estado .tira { height: 30px; }
            .estado dl { display: grid; grid-template-columns: 1fr 1fr 1fr 1.35fr; gap: 14px; margin: 10px 0 0; }
            .estado dt { color: #52606e; white-space: nowrap; }
            .estado dt i { display: inline-block; width: 9px; height: 9px; margin-right: 6px; }
            .estado dd { margin: 0; color: #0b2f3d; font-size: 21px; font-weight: 650; line-height: 1.25; }
            .estado dd small { color: #52606e; font-size: 11px; font-weight: 500; }
            .grupos > div { display: grid; grid-template-columns: 124px 1fr; align-items: center; height: 24px; color: #3b4856; }
            .riel { display: flex; align-items: center; gap: 7px; padding-right: 118px; white-space: nowrap; }
            .riel i { flex: none; min-width: 2px; height: 17px; border-radius: 0 3px 3px 0; box-shadow: inset 0 0 0 .6px rgb(15 60 90 / .3); }
            .riel b { color: #26323f; font-weight: 600; }
            .riel small { color: #6b7886; font-size: 9.5px; }
            .notas { columns: 2; column-gap: 10mm; margin-top: 8px; color: #3b4856; font-size: 9.5px; }
            .notas p { margin: 0 0 7px; break-inside: avoid; }
            .notas b { color: #0b2f3d; }
            table { width: 100%; border-collapse: collapse; }
            th { padding: 5px 6px; border-bottom: 1.5px solid #0b2f3d; color: #52606e; font-size: 9px; font-weight: 600; line-height: 1.25; text-align: right; vertical-align: bottom; }
            td { height: 18.3px; padding: 0 6px; border-bottom: 1px solid #e8ecf0; font-size: 9.5px; text-align: right; }
            th:first-child, td:first-child { padding-left: 0; text-align: left; }
            td:first-child { font-weight: 500; }
            td.parte { width: 120px; }
            tr.total td { height: 23px; border-top: 1.5px solid #0b2f3d; border-bottom: 0; font-weight: 650; }
            .zonas td { height: 25px; }
            .zonas :is(td, th).celda { padding: 0 2px; text-align: center; }
            .zonas th.celda { padding-bottom: 5px; }
            .zonas td.celda { border: 1.5px solid #fff; }
            .zonas table { table-layout: fixed; }
            .zonas td:first-child { overflow-wrap: anywhere; }
            .aclaracion { margin: 12px 0 0; color: #52606e; }
            .marca { border-bottom: 3px solid; }
            .plano { display: grid; grid-template-columns: 1fr 46mm; gap: 8mm; align-items: end; }
            .plano svg { display: block; width: 100%; max-height: 158mm; }
            .leyenda li { display: grid; grid-template-columns: 13px 1fr auto; gap: 8px; align-items: center; height: 22px; font-size: 10px; }
            .leyenda i { width: 13px; height: 13px; }
            @media print { .hoja { margin: 0; break-after: page; } .hoja:last-child { break-after: auto; } }`;

        const pagina = (titulo, estilo, cuerpo) => `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1"><title>${escaparTexto(titulo)}</title>
            <link rel="stylesheet" href="${new URL('vendor/inter/inter.css', document.baseURI)}"><style>${ESTILO_DOCUMENTO}${estilo}</style></head>
            <body><div class="barra"><span>${escaparTexto(titulo)}</span><button type="button" onclick="window.print()">Imprimir o guardar en PDF</button></div>${cuerpo}</body></html>`;

        const fechaLarga = (f) => f.toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' });
        const escudo = () => new URL('img/escudoMerlo.png', document.baseURI);

        function enTandas(lista, tamano) {
            const tandas = [];
            for (let i = 0; i < lista.length; i += tamano) tandas.push(lista.slice(i, i + tamano));
            return tandas;
        }

        const tiraDeEstado = (c) => `<span class="tira">${[['E', c.E], ['B', c.B], ['', c.sinEstado]].filter(([, n]) => n)
            .map(([k, n]) => `<i style="width:${n / c.total * 100}%;background:${COLOR_ESTADO[k]}"></i>`).join('')}</span>`;

        function hojaDeResumen(datos, barrio, cuenta) {
            const nombres = nombresDeGrupos(), colores = coloresDeGrupos(nombres.length);
            const mayor = Math.max(1, ...cuenta.grupos, cuenta.sinSuperficie);
            const top = cuenta.grupos.indexOf(Math.max(...cuenta.grupos));
            const lugar = !barrio ? 'Merlo' : barrio === SIN_BARRIO ? 'La parte de Merlo sin barrio asignado' : `El barrio ${nombreDeBarrio(barrio)}`;
            const deMerlo = barrio ? contarParcelas(datos.parcelas) : null;
            const frases = [`${lugar} tiene ${numero(cuenta.total)} ${cuenta.total === 1 ? 'parcela' : 'parcelas'}.`];
            if (cuenta.E + cuenta.B) frases.push(`El ${parteDe(cuenta.E, cuenta.total)} está edificado${deMerlo ? `, contra el ${parteDe(deMerlo.E, deMerlo.total)} en todo Merlo` : ''}.`);
            if (cuenta.tipica !== null) frases.push(`La parcela típica mide ${numero(cuenta.tipica)}\u00a0m² y el grupo más numeroso es el de ${nombres[top].toLowerCase()}\u00a0m².`);

            const filas = nombres.map((n, i) => [`${n} m²`, colores[i], cuenta.grupos[i]]);
            if (cuenta.sinSuperficie) filas.push(['Sin dato', COLOR_ESTADO[''], cuenta.sinSuperficie]);
            const ph = barrio ? datos.unidadesPH.get(barrio) || 0 : datos.totalPH;
            const dato = (clave, titulo, n) => `<div><dt><i style="background:${COLOR_ESTADO[clave]}"></i>${titulo}</dt><dd>${numero(n)} <small>${parteDe(n, cuenta.total)}</small></dd></div>`;

            return `<header><img src="${escudo()}" alt=""><div><b>Municipalidad de Villa de Merlo</b>Secretaría de Ambiente y Ordenamiento Territorial<br>Dirección de Catastro</div>
                    <time>${fechaLarga(datos.cuando)}</time></header>
                ${datos.demo ? '<p class="prueba">Datos de prueba. Los números de este informe no son reales.</p>' : ''}
                <h1>Estadística parcelaria</h1>
                <p class="resumen">${escaparTexto(frases.join(' '))}</p>
                <div class="estado">${tiraDeEstado(cuenta)}<dl>
                    ${dato('E', 'Edificadas', cuenta.E)}${dato('B', 'Baldías', cuenta.B)}${dato('', 'Sin dato', cuenta.sinEstado)}
                    <div><dt>Unidades de propiedad horizontal</dt><dd>${numero(ph)}${barrio ? '' : ` <small>en ${numero(datos.parcelasConPH)} parcelas</small>`}</dd></div></dl></div>
                <div class="bloque"><h2>Parcelas según su superficie</h2><p>Cantidad de parcelas en cada grupo y su parte del total.</p>
                    <div class="grupos">${filas.map(([n, c, v]) => `<div><span>${n}</span><span class="riel">${v ? `<i style="width:${v / mayor * 100}%;background:${c}"></i>` : ''}<b>${numero(v)}</b><small>${parteDe(v, cuenta.total)}</small></span></div>`).join('')}</div></div>
                <div class="bloque"><h2>Cómo leer estos números</h2><div class="notas">
                    <p><b>Qué se cuenta.</b> Cada parcela dibujada en el plano, una vez. Los cuadros y los planos salen de esa misma cuenta.</p>
                    <p><b>Superficie, edificación y zona.</b> Son los datos de Renta para el padrón de cada parcela, leídos el ${datos.cuando.toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' }).replace(',', ' a las')}.</p>
                    ${cuenta.faltan ? `<p><b>Sin dato.</b> ${numero(cuenta.faltan)} ${cuenta.faltan === 1 ? 'parcela del plano no tiene' : 'parcelas del plano no tienen'} un padrón activo en Renta. Las demás figuran, pero sin ese dato cargado.</p>` : ''}
                    <p><b>Propiedad horizontal.</b> Las unidades se informan aparte y no suman como parcelas.</p>
                    <p><b>Parcela típica.</b> Es la mediana: la mitad mide menos y la otra mitad mide más. A diferencia del promedio, no la infla un campo grande.</p>
                </div></div>`;
        }

        function hojasDeBarrios(datos, total, altoUtil) {
            const barrios = agruparParcelas(datos.parcelas, (p) => [p.barrio])
                .map((b) => ({ ...b, ph: datos.unidadesPH.get(b.nombre) || 0, titulo: nombreDeBarrio(b.nombre) }))
                .sort((a, b) => (a.nombre === SIN_BARRIO) - (b.nombre === SIN_BARRIO) || a.titulo.localeCompare(b.titulo, 'es'));
            const fila = (b, clase = '') => `<tr${clase}><td>${escaparTexto(b.titulo)}</td><td>${numero(b.total)}</td><td>${numero(b.E)}</td><td>${numero(b.B)}</td><td>${numero(b.sinEstado)}</td>
                <td class="parte">${tiraDeEstado(b)}</td><td>${b.tipica === null ? '' : numero(b.tipica)}</td><td>${b.ph ? numero(b.ph) : ''}</td></tr>`;
            const marca = (k, t) => `<span class="marca" style="border-color:${COLOR_ESTADO[k]}">${t}</span>`;
            const tandas = enTandas(barrios, Math.floor((altoUtil - 73) / 4.84));
            return tandas.map((tanda, i) => `<h2>Por barrio${i ? ' (sigue)' : ''}</h2>
                <p>La barra muestra qué parte está ${marca('E', 'edificada')}, ${marca('B', 'baldía')} y ${marca('', 'sin dato')}.</p>
                <table><thead><tr><th>Barrio</th><th>Parcelas</th><th>Edificadas</th><th>Baldías</th><th>Sin dato</th><th></th><th>Superficie<br>típica (m²)</th><th>Unidades<br>de PH</th></tr></thead>
                <tbody>${tanda.map((b) => fila(b)).join('')}${i === tandas.length - 1 ? fila({ ...total, titulo: 'Total', ph: datos.totalPH }, ' class="total"') : ''}</tbody></table>`);
        }

        function hojasDeZonas(parcelas, altoUtil) {
            const SIN_ZONA = 'Sin zona cargada';
            const zonas = agruparParcelas(parcelas, (p) => (p.zonas.length ? p.zonas : [SIN_ZONA]))
                .sort((a, b) => (a.nombre === SIN_ZONA) - (b.nombre === SIN_ZONA) || a.nombre.localeCompare(b.nombre, 'es', { numeric: true }));
            const nombres = nombresDeGrupos().map((n) => n.toLowerCase());
            const celda = (n, total) => {
                const p = total ? n / total : 0;
                return `<td class="celda" style="background:rgb(31 120 176 / ${(p * 0.9).toFixed(2)})${p > 0.75 ? ';color:#fff' : ''}">${!n ? '' : p < 0.005 ? '&lt;1' : Math.round(p * 100)}</td>`;
            };
            const varias = parcelas.filter((p) => p.zonas.length > 1).length;
            // Cuántas zonas entran por hoja, según los renglones que ocupa cada nombre.
            const anchoCelda = nombres.length > 9 ? 34 : 41;
            const letras = Math.floor((673 - 124 - nombres.length * anchoCelda) / 6);
            const lugar = (altoUtil - 34) * 3.78 - 160;
            const tandas = [];
            let usado = Infinity;
            for (const z of zonas) {
                const alto = Math.max(26, Math.ceil(z.nombre.length / letras) * 14.5 + 1);
                if (usado + alto > lugar) { tandas.push([]); usado = 0; }
                tandas[tandas.length - 1].push(z);
                usado += alto;
            }
            return tandas.map((tanda, i) => `<div class="zonas"><h2>Por zona${i ? ' (sigue)' : ''}</h2>
                <p>De cada 100 parcelas de la zona con superficie cargada, cuántas caen en cada grupo (m²). Más oscuro es más parcelas.</p>
                <table><thead><tr><th>Zona</th><th style="width:56px">Parcelas</th><th style="width:68px">Superficie<br>típica (m²)</th>${nombres.map((n) => `<th class="celda" style="width:${anchoCelda}px">${n}</th>`).join('')}</tr></thead>
                <tbody>${tanda.map((z) => `<tr><td>${escaparTexto(z.nombre)}</td><td>${numero(z.total)}</td><td>${z.tipica === null ? '' : numero(z.tipica)}</td>${z.grupos.map((n) => celda(n, z.total - z.sinSuperficie)).join('')}</tr>`).join('')}</tbody></table>
                ${varias && i === tandas.length - 1 ? `<p class="aclaracion">${numero(varias)} ${varias === 1 ? 'parcela tiene' : 'parcelas tienen'} frente a más de una zona y ${varias === 1 ? 'figura' : 'figuran'} en cada una. Por eso la suma de las zonas pasa el total de parcelas.</p>` : ''}</div>`);
        }

        function armarInforme(datos, barrio, { barrios, zonas, planos, hoja }) {
            const [ancho, alto] = HOJAS[hoja].medidas, escala = ancho / 210, altoUtil = alto / escala;
            const parcelas = enAlcance(datos, barrio), cuenta = contarParcelas(parcelas);
            const hojas = [{ cuerpo: hojaDeResumen(datos, barrio, cuenta) }];
            if (barrios && !barrio) hojas.push(...hojasDeBarrios(datos, cuenta, altoUtil).map((cuerpo) => ({ cuerpo })));
            if (zonas) hojas.push(...hojasDeZonas(parcelas, altoUtil).map((cuerpo) => ({ cuerpo })));
            if (planos) {
                const plano = (titulo, texto, { svg, leyenda }) => ({
                    clase: ' apaisada', cuerpo: `<h2>${titulo}</h2><p>${texto}</p><div class="plano">${svg}${listaDeLeyenda(leyenda)}</div>`
                });
                hojas.push(
                    plano('Superficie de las parcelas', 'Cuanto más oscuro, más chica la parcela: se ve dónde está más loteado.', planoDeSuperficie(parcelas, cuenta, !barrio)),
                    plano('Parcelas edificadas y baldías', cuenta.sinEstado ? 'Las grises no tienen el dato en Renta.' : '', {
                        svg: dibujarPlanoParcelario(parcelas, (p) => COLOR_ESTADO[p.estado], { conEjido: !barrio, borde: '#fff' }),
                        leyenda: [[COLOR_ESTADO.E, 'Edificadas', cuenta.E], [COLOR_ESTADO.B, 'Baldías', cuenta.B], [COLOR_ESTADO[''], 'Sin dato', cuenta.sinEstado]]
                    })
                );
            }
            const titulo = `Estadística parcelaria de ${barrio ? nombreDeBarrio(barrio) : 'Villa de Merlo'}`;
            return pagina(titulo, estiloInforme(ancho, alto, escala), hojas.map((h, i) => `<section class="hoja${h.clase || ''}">${h.cuerpo}
                <footer><span>${escaparTexto(titulo)}, ${fechaLarga(datos.cuando)}${datos.demo ? '. Datos de prueba' : ''}</span><span>Hoja ${i + 1} de ${hojas.length}</span></footer></section>`).join(''));
        }

        // Las medidas van en "u", que en A3 es un milímetro: el mismo diseño
        // sirve para A4 y para 4A0, y en pantalla entra completo.
        function armarPlano(datos, barrio, hoja) {
            const [alto, ancho] = HOJAS[hoja].medidas, unidad = Math.min(ancho / 420, alto / 297);
            const parcelas = enAlcance(datos, barrio);
            const { svg, leyenda } = planoDeSuperficie(parcelas, contarParcelas(parcelas), !barrio);
            const u = (n) => `calc(${n} * var(--u))`;
            const titulo = `Superficie de las parcelas de ${barrio ? nombreDeBarrio(barrio) : 'Villa de Merlo'}`;
            return pagina(`${titulo}, ${hoja}`, `
                @page { size: ${ancho}mm ${alto}mm; margin: 0; }
                :root { --u: calc(min(96vw, 1700px) / ${ancho / unidad}); }
                .lamina { display: flex; flex-direction: column; width: ${u(ancho / unidad)}; height: ${u(alto / unidad - 1)}; margin: 18px auto; padding: ${u(10)} ${u(12)}; background: #fff; overflow: hidden; }
                .lamina header { display: flex; align-items: center; gap: ${u(5)}; }
                .lamina img { height: ${u(17)}; }
                .lamina h1 { margin: 0; color: #0b2f3d; font-size: ${u(9)}; font-weight: 650; line-height: 1.15; letter-spacing: -.02em; }
                .lamina header p { margin: 0; color: #52606e; font-size: ${u(3.6)}; }
                .lamina .cuerpo { display: grid; grid-template-columns: 1fr ${u(66)}; gap: ${u(8)}; align-items: end; flex: 1; min-height: 0; }
                .lamina svg { display: block; width: 100%; max-height: ${u(250)}; }
                .lamina .leyenda li { display: grid; grid-template-columns: ${u(5)} 1fr auto; gap: ${u(2.5)}; align-items: center; height: ${u(8)}; font-size: ${u(3.8)}; }
                .lamina .leyenda i { width: ${u(5)}; height: ${u(5)}; }
                .lamina .prueba { padding: ${u(1)} ${u(3)}; }
                @media print { :root { --u: ${unidad}mm; } .lamina { margin: 0; } }`, `
                <section class="lamina"><header><img src="${escudo()}" alt=""><div><h1>${escaparTexto(titulo)}</h1>
                    <p>Municipalidad de Villa de Merlo, Dirección de Catastro. ${fechaLarga(datos.cuando)}. ${datos.demo ? '<span class="prueba">Datos de prueba</span>' : ''}</p></div></header>
                    <div class="cuerpo">${svg}${listaDeLeyenda(leyenda)}</div></section>`);
        }

        // --------------------------------------------------------------------
        // Planilla (.xlsx). El padrón y la nomenclatura van como texto: Excel
        // redondea los números de 22 dígitos.
        // --------------------------------------------------------------------
        function cargarJSZip() {
            if (window.JSZip) return Promise.resolve();
            return new Promise((listo, fallo) => {
                const s = document.createElement('script');
                s.src = 'vendor/jszip/jszip.min.js';
                s.onload = listo;
                s.onerror = () => { s.remove(); fallo(new Error('No se pudo armar la planilla. Probá de nuevo.')); };
                document.head.appendChild(s);
            });
        }

        async function armarPlanilla(datos, barrio) {
            await cargarJSZip();
            const parcelas = enAlcance(datos, barrio), nombres = nombresDeGrupos();
            const texto = (v, estilo = 0) => `<c t="inlineStr" s="${estilo}"><is><t xml:space="preserve">${escaparTexto(String(v ?? '').replace(/[\u0000-\u001f]/g, ' '))}</t></is></c>`;
            const titulos = ['Padrón', 'Nomenclatura', 'Barrio', 'Zona', 'Superficie (m²)', 'Grupo de superficie (m²)', 'Edificación'];
            const filas = parcelas.map((p) => {
                const g = grupoDeSuperficie(p.superficie);
                return `<row>${texto(p.padron)}${texto(p.nomenclatura)}${texto(nombreDeBarrio(p.barrio))}${texto(p.zonas.join(' / '))}${
                    p.superficie === null ? '<c/>' : `<c s="2"><v>${p.superficie}</v></c>`}${texto(g < 0 ? 'Sin dato' : nombres[g])}${texto(NOMBRE_ESTADO[p.estado])}</row>`;
            });
            const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
            const hojas = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
            const relaciones = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
            const paquete = 'http://schemas.openxmlformats.org/package/2006';
            const tipo = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
            const rango = `$A$1:$G$${filas.length + 1}`;
            const zip = new JSZip();
            zip.file('[Content_Types].xml', `${xml}<Types xmlns="${paquete}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${tipo}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${tipo}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${tipo}.styles+xml"/></Types>`);
            zip.file('_rels/.rels', `${xml}<Relationships xmlns="${paquete}/relationships"><Relationship Id="rId1" Type="${relaciones}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
            zip.file('xl/_rels/workbook.xml.rels', `${xml}<Relationships xmlns="${paquete}/relationships"><Relationship Id="rId1" Type="${relaciones}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relaciones}/styles" Target="styles.xml"/></Relationships>`);
            const hoja = datos.demo ? 'Datos de prueba' : 'Parcelas';
            zip.file('xl/workbook.xml', `${xml}<workbook xmlns="${hojas}" xmlns:r="${relaciones}"><sheets><sheet name="${hoja}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${hoja}'!${rango}</definedName></definedNames></workbook>`);
            zip.file('xl/styles.xml', `${xml}<styleSheet xmlns="${hojas}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/><xf xfId="0" numFmtId="4" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
            zip.file('xl/worksheets/sheet1.xml', `${xml}<worksheet xmlns="${hojas}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${[14, 27, 24, 24, 16, 24, 13].map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData><row>${titulos.map((t) => texto(t, 1)).join('')}</row>${filas.join('')}</sheetData><autoFilter ref="${rango.replace(/\$/g, '')}"/></worksheet>`);
            return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: `${tipo}.sheet` });
        }

        // --------------------------------------------------------------------
        // Botones
        // --------------------------------------------------------------------
        async function conBotonOcupado(boton, mensaje, tarea) {
            boton.disabled = true;
            decirEstado(mensaje);
            // Que se llegue a pintar el aviso antes de la cuenta, que traba la página.
            await new Promise((r) => setTimeout(r, 30));
            try {
                decirEstado(await tarea() || '');
            } catch (e) {
                console.error('Estadística parcelaria:', e);
                decirEstado(e.message || 'Algo falló. Probá de nuevo.', true);
            } finally {
                boton.disabled = false;
            }
        }

        // La ventana se abre en el mismo clic; si se espera a tener los datos, el
        // navegador la toma por publicidad y la bloquea.
        function abrirDocumento(boton, mensaje, armar) {
            const ventana = window.open('', '_blank');
            if (!ventana) {
                decirEstado('El navegador bloqueó la ventana. Permití las ventanas emergentes para este sitio y probá de nuevo.', true);
                return;
            }
            ventana.document.write(`<!DOCTYPE html><html lang="es"><title>Preparando…</title><body style="font:15px Arial;color:#475569;padding:40px">${mensaje}</body></html>`);
            ventana.document.close();
            conBotonOcupado(boton, mensaje, async () => {
                try {
                    const html = armar(await obtenerEstadistica());
                    if (ventana.closed) return '';
                    ventana.document.open();
                    ventana.document.write(html);
                    ventana.document.close();
                    pintarGrupos();
                    return avisoDePrueba();
                } catch (e) {
                    ventana.close();
                    throw e;
                }
            });
        }

        function verInforme() {
            const barrio = est('est-alcance').value;
            const partes = { barrios: est('est-barrios').checked, zonas: est('est-zonas').checked, planos: est('est-planos').checked, hoja: est('est-hoja-informe').value };
            abrirDocumento(est('est-ver'), 'Preparando el informe…', (d) => armarInforme(d, barrio, partes));
        }

        function verPlanoParaImprimir() {
            const barrio = est('est-alcance').value, hoja = est('est-hoja-plano').value;
            abrirDocumento(est('est-plano'), 'Preparando el plano…', (d) => armarPlano(d, barrio, hoja));
        }

        function descargarPlanilla() {
            const barrio = est('est-alcance').value;
            conBotonOcupado(est('est-planilla'), 'Preparando la planilla…', async () => {
                const datos = await obtenerEstadistica();
                const enlace = document.createElement('a');
                enlace.href = URL.createObjectURL(await armarPlanilla(datos, barrio));
                const dia = new Date(datos.cuando - datos.cuando.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
                enlace.download = `Parcelas ${barrio ? nombreDeBarrio(barrio) : 'Merlo'} ${dia}${datos.demo ? ' PRUEBA' : ''}.xlsx`;
                enlace.click();
                setTimeout(() => URL.revokeObjectURL(enlace.href), 60000);
                return `Planilla descargada: ${numero(enAlcance(datos, barrio).length)} parcelas.`;
            });
        }

        function llenarHojas() {
            const campos = { informe: est('est-hoja-informe'), plano: est('est-hoja-plano') };
            let elegidas = {};
            try { elegidas = JSON.parse(localStorage.getItem(CLAVE_HOJAS)) || {}; } catch (e) { /* sin permiso para guardar */ }
            for (const [cual, campo] of Object.entries(campos)) {
                for (const [clave, { medidas, nombre, soloPlano }] of Object.entries(HOJAS)) {
                    if (cual === 'informe' && soloPlano) continue;
                    campo.add(new Option(`${nombre || clave}, ${medidas.map((m) => numero(m)).join(' × ')} mm`, clave));
                }
                campo.value = elegidas[cual];
                if (!campo.value) campo.value = cual === 'informe' ? 'A4' : 'A3';
                campo.addEventListener('change', () => {
                    try {
                        localStorage.setItem(CLAVE_HOJAS, JSON.stringify({ informe: campos.informe.value, plano: campos.plano.value }));
                    } catch (e) { /* vale igual para esta vez */ }
                });
            }
        }

        function iniciarEstadistica() {
            llenarHojas();
            pintarGrupos();
            const cabecera = document.querySelector('[aria-controls="informe-panel-content"]');
            cabecera.addEventListener('click', () => { if (cabecera.getAttribute('aria-expanded') === 'true') actualizarPanel(); });

            est('est-alcance').addEventListener('change', () => {
                decirEstado(avisoDePrueba());
                est('est-fila-barrios').hidden = !!est('est-alcance').value;
                pintarGrupos();
            });
            est('est-editar').addEventListener('click', () => {
                const editar = est('est-lista').hidden;
                est('est-lista').hidden = !editar;
                est('est-grafico').hidden = editar;
                est('est-editar').textContent = editar ? 'Listo' : 'Cambiar';
                est('est-editar').setAttribute('aria-expanded', String(editar));
            });
            est('est-grupos').addEventListener('change', (e) => { if (e.target.dataset.corte) cambiarCorte(e.target); });
            est('est-grupos').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset.corte) e.target.blur(); });
            est('est-grupos').addEventListener('click', (e) => {
                const quitar = e.target.closest('[data-quitar]');
                if (quitar) guardarCortes(cortes.filter((_, i) => i !== Number(quitar.dataset.quitar)));
            });
            est('est-agregar').addEventListener('click', agregarCorte);
            est('est-originales').addEventListener('click', () => { decirEstado(''); guardarCortes(CORTES_ORIGINALES); });
            est('est-ver').addEventListener('click', verInforme);
            est('est-plano').addEventListener('click', verPlanoParaImprimir);
            est('est-planilla').addEventListener('click', descargarPlanilla);
        }
        iniciarEstadistica();
