/* ============================================================================
   tablero.js  —  TABLERO DE NÚMEROS
   ----------------------------------------------------------------------------
   Dos orígenes, siempre separados en pantalla:
     - EL PLANO: se cuenta acá, con lo que el visor ya tiene cargado. Es real
       aunque no haya conexión con Renta.
     - RENTA: lo cuenta el servidor (/api/tablero). Con MODO_DEMO son números
       inventados, y cada tarjeta lo dice para que una captura suelta no engañe.
   ============================================================================ */

        let numerosDelPlano = null;

        function contarPlano() {
            const capas = obtenerCapasParcelarias();
            if (!capas.length) return null;

            // Construcciones por parcela: las parcelas se reparten en una
            // grilla para no comparar 28.000 construcciones contra todas.
            const grilla = new Map();
            let metros = 0;
            const secciones = new Map();
            const manzanas = new Set();
            let sinSeccion = 0, sinPadron = 0;
            for (const capa of capas) {
                const p = capa.feature.properties || {};
                const nomenclatura = normalizarNomenclatura(p.NOMENCLA);
                const seccion = nomenclatura.slice(0, 4);
                // Las que empiezan con 00 son nomenclaturas mal cargadas en el dibujo.
                if (nomenclatura.length < 16 || seccion.startsWith('00')) sinSeccion++;
                else {
                    secciones.set(seccion, (secciones.get(seccion) || 0) + 1);
                    manzanas.add(nomenclatura.slice(0, 10));
                }
                if (!String(p.NRO_RENTA || '').trim()) sinPadron++;
                for (const anillos of capa.getLatLngs()) metros += superficieEnMetros(Array.isArray(anillos[0]) ? anillos[0] : anillos);

                const b = capa.getBounds();
                for (let x = Math.floor(b.getWest() / CELDA_INDICE); x <= Math.floor(b.getEast() / CELDA_INDICE); x++) {
                    for (let y = Math.floor(b.getSouth() / CELDA_INDICE); y <= Math.floor(b.getNorth() / CELDA_INDICE); y++) {
                        const clave = x + ':' + y;
                        if (!grilla.has(clave)) grilla.set(clave, []);
                        grilla.get(clave).push(capa);
                    }
                }
            }

            const construidas = new Set();
            let construcciones = 0;
            edificadoLayer.eachLayer((grupo) => grupo.eachLayer((c) => {
                if (!c.getBounds) return;
                construcciones++;
                const { lat, lng } = c.getBounds().getCenter();
                for (const capa of grilla.get(claveCelda(lng, lat)) || []) {
                    if (!construidas.has(capa) && capa.getBounds().contains([lat, lng]) && contienePunto(capa, lat, lng)) construidas.add(capa);
                }
            }));

            let barrios = null, unidadesPH = null;
            try {
                const informe = calcularDatosInformeParcelario();
                unidadesPH = informe.unidadesPH;
                barrios = informe.grupos.map((g) => [g.nombre, g.cantidad]);
            } catch (e) {
                console.warn('⚠️ Tablero: no se pudo agrupar por barrio.', e.message);
            }

            return {
                parcelas: capas.length, hectareas: metros / 10000, manzanas: manzanas.size, sinPadron, sinSeccion, unidadesPH, barrios,
                construidas: construcciones ? construidas.size : null,
                secciones: [...secciones]
            };
        }

        // --------------------------------------------------------------------
        // Piezas
        // --------------------------------------------------------------------
        const tableroDato = (valor, etiqueta, nota = '') =>
            `<div class="tablero-dato"><strong>${valor}</strong><span>${etiqueta}</span>${nota ? `<small>${nota}</small>` : ''}</div>`;

        const tableroTarjeta = (titulo, nota, cuerpo, prueba) => `
            <section class="tablero-tarjeta">
                <h4>${titulo}${prueba ? ' <em class="tablero-prueba">Datos de prueba</em>' : ''}</h4>
                ${nota ? `<p>${nota}</p>` : ''}${cuerpo}
            </section>`;

        /** Barras de mayor a menor. Lo que no es una categoría más va aparte, al final. */
        function tableroBarras(filas, { limite = Infinity, resto, aparte = [] } = {}) {
            const orden = [...filas].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'es'));
            const visibles = orden.slice(0, limite);
            const ocultas = orden.slice(limite);
            const maximo = Math.max(1, ...visibles.map((f) => f[1]));
            const fila = ([nombre, cantidad]) => `
                <li><span class="tablero-nombre" title="${escaparHtml(nombre)}">${escaparHtml(nombre)}</span>
                <span class="tablero-pista"><i style="width:${(cantidad / maximo * 100).toFixed(1)}%"></i></span>
                <b>${numero(cantidad)}</b></li>`;
            const sinBarra = ([nombre, cantidad]) => `<li class="tablero-aparte"><span>${escaparHtml(nombre)}</span><b>${numero(cantidad)}</b></li>`;
            const alFinal = aparte.filter((f) => f[1] > 0);
            if (ocultas.length) alFinal.unshift([resto(ocultas.length), ocultas.reduce((s, f) => s + f[1], 0)]);
            return `<ul class="tablero-barras">${visibles.map(fila).join('')}</ul>${alFinal.length ? `<ul class="tablero-barras">${alFinal.map(sinBarra).join('')}</ul>` : ''}`;
        }

        const porcentaje = (parte, total) => total ? `${numero(parte / total * 100, 1)} %` : '0 %';

        function tableroDosPartes([nombreA, a], [nombreB, b]) {
            return `
                <div class="tablero-partes" aria-hidden="true"><i style="flex-grow:${a}"></i><i style="flex-grow:${b}"></i></div>
                <ul class="tablero-leyenda">
                    <li><i></i>${nombreA}<b>${numero(a)}</b><small>${porcentaje(a, a + b)}</small></li>
                    <li><i></i>${nombreB}<b>${numero(b)}</b><small>${porcentaje(b, a + b)}</small></li>
                </ul>`;
        }

        /** La forma de lo que va a venir, mientras se cuenta. */
        const tableroEspera = (aviso, cuantas) =>
            `<div class="tablero-datos tablero-espera" role="status" aria-label="${aviso}">${'<div class="tablero-dato"></div>'.repeat(cuantas)}</div>`;

        // --------------------------------------------------------------------
        // Las dos mitades
        // --------------------------------------------------------------------
        function pintarTableroPlano() {
            const destino = document.getElementById('tablero-plano');
            numerosDelPlano = numerosDelPlano || contarPlano();
            const n = numerosDelPlano;
            if (!n) {
                destino.innerHTML = '<p class="tablero-aviso">El plano todavía se está cargando. Cerrá el tablero y volvé a abrirlo en unos segundos.</p>';
                return;
            }
            const sinBarrio = (n.barrios || []).filter(([nombre]) => nombre === 'Sin barrio asignado');
            destino.innerHTML = `
                <div class="tablero-datos">
                    ${tableroDato(numero(n.parcelas), 'parcelas dibujadas', n.sinPadron ? `${numero(n.sinPadron)} sin padrón` : '')}
                    ${tableroDato(numero(n.manzanas), 'manzanas')}
                    ${tableroDato(numero(n.hectareas), 'hectáreas en parcelas')}
                    ${n.unidadesPH === null ? '' : tableroDato(numero(n.unidadesPH), 'unidades en propiedad horizontal')}
                </div>
                <div class="tablero-grilla">
                    ${tableroTarjeta('Parcelas por sección', '', tableroBarras(n.secciones, { aparte: [['Sin sección o mal cargada', n.sinSeccion]] }))}
                    <div class="tablero-columna">
                        ${n.construidas === null ? '' : tableroTarjeta('Parcelas con construcción dibujada', 'Según la capa Edificado 2026 del plano. No es lo mismo que el estado baldío o edificado de Renta.',
                            tableroDosPartes(['Con construcción', n.construidas], ['Sin construcción', n.parcelas - n.construidas]))}
                        ${n.barrios === null ? '' : tableroTarjeta('Parcelas por barrio', '', tableroBarras(n.barrios.filter((b) => !sinBarrio.includes(b)), {
                            limite: 15, resto: (c) => `Otros ${c} barrios`, aparte: sinBarrio.map(([, c]) => ['Fuera de los barrios dibujados', c])
                        }))}
                    </div>
                </div>`;
        }

        async function pintarTableroRenta() {
            const destino = document.getElementById('tablero-renta');
            destino.innerHTML = tableroEspera('Consultando Renta', 2);
            const datos = await traerJson('api/tablero');
            if (!datos) {
                destino.innerHTML = '<p class="tablero-aviso"><span class="material-icons" aria-hidden="true">cloud_off</span>Renta no responde en este momento, así que estos números no se pueden mostrar. Los del plano no dependen de esa conexión.</p>';
                return;
            }
            const prueba = Boolean(datos._DEMO);
            const { baldios, edificados, sinDato } = datos.parcelas;
            destino.innerHTML = `
                ${prueba ? `<div class="aviso-demo"><span class="material-icons" aria-hidden="true">science</span><div>
                    <strong>Datos de prueba</strong><span>No hay conexión con Renta. Los números de esta parte son inventados: no los uses ni los muestres como reales.</span></div></div>` : ''}
                <div class="tablero-grilla">
                    ${tableroTarjeta('Baldíos y edificados', `${numero(baldios + edificados + sinDato)} padrones activos.`,
                        tableroDosPartes(['Edificados', edificados], ['Baldíos', baldios]) +
                        (sinDato ? `<ul class="tablero-barras"><li class="tablero-aparte"><span>Sin estado claro en Renta</span><b>${numero(sinDato)}</b></li></ul>` : ''), prueba)}
                    ${datos.comercios ? tableroTarjeta('Comercios por rubro', `${numero(datos.comercios.total)} cuentas de comercio. Una cuenta con dos rubros suma en los dos.`,
                        tableroBarras(datos.comercios.rubros.map((r) => [r.rubro, r.cantidad]), { limite: 12, resto: (c) => `Otros ${c} rubros` }), prueba)
                        : tableroTarjeta('Comercios por rubro', 'Renta no devolvió los comercios.', '')}
                </div>`;
        }

        function abrirTablero() {
            const ventana = document.getElementById('tablero');
            if (ventana.open && !ventana.classList.contains('saliendo')) return;
            toggleLayers(false);
            mostrarVentana(ventana);
            const plano = document.getElementById('plano-fecha');
            document.getElementById('tablero-fecha').textContent =
                `${new Date().toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' })}${plano.hidden ? '' : `. ${plano.textContent}.`}`;
            pintarTableroRenta();
            // Un respiro para que la ventana aparezca antes de ponerse a contar.
            if (!numerosDelPlano) document.getElementById('tablero-plano').innerHTML = tableroEspera('Contando parcelas', 4);
            setTimeout(pintarTableroPlano, 30);
        }

        function imprimirTablero() {
            document.body.classList.add('imprimiendo-tablero');
            window.addEventListener('afterprint', () => document.body.classList.remove('imprimiendo-tablero'), { once: true });
            window.print();
        }
