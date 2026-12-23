/* ============================================================================
   herramientas.js  —  MEDIR, ENLACES A LA PARCELA Y ATAJOS DE TECLADO
   ----------------------------------------------------------------------------
   Se carga después de app.js y usa lo que ese archivo declara (map,
   selectedLayer, avisar, contienePunto...). El tablero está en tablero.js.
   ============================================================================ */

        // ====================================================================
        // MEDIDAS SOBRE EL TERRENO
        // --------------------------------------------------------------------
        // map.distance() de Leaflet supone una Tierra esférica y a esta latitud
        // se desvía hasta un 0,3 %: 30 cm cada 100 m. Acá se usa el elipsoide
        // WGS84, que para distancias de una ciudad queda por debajo del
        // centímetro cada 100 m.
        // ====================================================================
        function metrosPorGrado(lat) {
            const a = 6378137, e2 = 0.00669437999014, rad = Math.PI / 180;
            const w = 1 - e2 * Math.sin(lat * rad) ** 2;
            return { x: a / Math.sqrt(w) * Math.cos(lat * rad) * rad, y: a * (1 - e2) / w ** 1.5 * rad };
        }

        function distanciaEnMetros(p, q) {
            const m = metrosPorGrado((p.lat + q.lat) / 2);
            return Math.hypot((q.lng - p.lng) * m.x, (q.lat - p.lat) * m.y);
        }

        function superficieEnMetros(puntos) {
            if (puntos.length < 3) return 0;
            const origen = puntos[0];
            const m = metrosPorGrado(puntos.reduce((s, p) => s + p.lat, 0) / puntos.length);
            const xy = puntos.map((p) => [(p.lng - origen.lng) * m.x, (p.lat - origen.lat) * m.y]);
            let doble = 0;
            xy.forEach(([x, y], i) => {
                const [x2, y2] = xy[(i + 1) % xy.length];
                doble += x * y2 - x2 * y;
            });
            return Math.abs(doble) / 2;
        }

        /** Con los lados cruzados la superficie no tiene sentido: hay que avisarlo. */
        function ladosSeCruzan(puntos) {
            const giro = (a, b, c) => Math.sign((b.lng - a.lng) * (c.lat - a.lat) - (b.lat - a.lat) * (c.lng - a.lng));
            const n = puntos.length;
            for (let i = 0; i < n; i++) {
                for (let j = i + 2; j < n; j++) {
                    if (i === 0 && j === n - 1) continue;
                    const [a, b, c, d] = [puntos[i], puntos[i + 1], puntos[j], puntos[(j + 1) % n]];
                    if (giro(a, b, c) * giro(a, b, d) < 0 && giro(c, d, a) * giro(c, d, b) < 0) return true;
                }
            }
            return false;
        }

        const numero = (valor, decimales = 0) => valor.toLocaleString('es-AR', { minimumFractionDigits: decimales, maximumFractionDigits: decimales });
        const textoDistancia = (m) => m < 1000 ? `${numero(m, 2)} m` : `${numero(m / 1000, 3)} km`;
        const textoSuperficie = (m2) => m2 < 10000 ? `${numero(m2, 1)} m²` : `${numero(m2 / 10000, 2)} ha`;

        // ====================================================================
        // MEDIR EN EL MAPA
        // --------------------------------------------------------------------
        // El dibujo va en un panel propio y en SVG: el resto del mapa usa un
        // canvas con 46.000 polígonos, y mover una línea ahí adentro obligaría
        // a redibujarlo con cada movimiento del mouse.
        // ====================================================================
        const panelMedicion = map.createPane('medicion');
        panelMedicion.style.zIndex = 620;
        panelMedicion.style.pointerEvents = 'none';
        // La plancheta es una captura del mapa: la medición no tiene que salir.
        panelMedicion.setAttribute('data-html2canvas-ignore', 'true');

        const medicion = {
            activa: false, modo: 'distancia', puntos: [], terminada: false, puntero: null,
            capa: L.layerGroup(), guia: L.layerGroup(), dibujante: L.svg({ pane: 'medicion', padding: 0.5 })
        };
        const RADIO_ENGANCHE = 12;   // píxeles

        /** La esquina de parcela más cercana al puntero, o el mismo lugar si no hay. */
        function engancharAEsquina(latlng) {
            if (!document.getElementById('medir-enganche').checked || map.getZoom() < 16 || !map.hasLayer(geojsonLayer)) return latlng;
            const p = map.latLngToContainerPoint(latlng);
            const caja = L.latLngBounds(
                map.containerPointToLatLng(p.subtract([RADIO_ENGANCHE, RADIO_ENGANCHE])),
                map.containerPointToLatLng(p.add([RADIO_ENGANCHE, RADIO_ENGANCHE]))
            );
            let mejor = latlng, menor = RADIO_ENGANCHE;
            geojsonLayer.eachLayer((grupo) => grupo.eachLayer((l) => {
                if (!l.getBounds().intersects(caja)) return;
                for (const v of l.getLatLngs().flat(Infinity)) {
                    if (!caja.contains(v)) continue;
                    const d = map.latLngToContainerPoint(v).distanceTo(p);
                    if (d < menor) { menor = d; mejor = v; }
                }
            }));
            return L.latLng(mejor.lat, mejor.lng);
        }

        const pixelesEntre = (a, b) => map.latLngToContainerPoint(a).distanceTo(map.latLngToContainerPoint(b));

        function agregarPuntoDeMedicion(latlng) {
            if (medicion.terminada) { medicion.puntos = []; medicion.terminada = false; }
            const { puntos, modo } = medicion;
            const punto = engancharAEsquina(latlng);
            const minimo = modo === 'superficie' ? 3 : 2;
            const repiteUltimo = puntos.length && pixelesEntre(punto, puntos[puntos.length - 1]) < 6;
            const vuelveAlInicio = modo === 'superficie' && puntos.length >= 3 && pixelesEntre(punto, puntos[0]) < RADIO_ENGANCHE;
            if (repiteUltimo || vuelveAlInicio) medicion.terminada = puntos.length >= minimo;
            else puntos.push(punto);
            medicion.puntero = null;
            dibujarMedicion();
        }

        function dibujarMedicion() {
            const { puntos, modo, terminada, capa } = medicion;
            const trazo = { renderer: medicion.dibujante, pane: 'medicion', interactive: false, color: '#be123c', weight: 3 };
            capa.clearLayers();
            const cierra = modo === 'superficie' && puntos.length >= 3;
            if (cierra) L.polygon(puntos, { ...trazo, fillOpacity: 0.15 }).addTo(capa);
            else if (puntos.length > 1) L.polyline(puntos, trazo).addTo(capa);

            const lados = puntos.slice(1).map((p, i) => [puntos[i], p]);
            if (cierra) lados.push([puntos[puntos.length - 1], puntos[0]]);
            for (const [a, b] of lados) {
                if (pixelesEntre(a, b) < 55) continue;
                L.marker([(a.lat + b.lat) / 2, (a.lng + b.lng) / 2], {
                    pane: 'medicion', interactive: false, keyboard: false,
                    icon: L.divIcon({ className: 'medir-etiqueta', iconSize: null, html: `<span>${textoDistancia(distanciaEnMetros(a, b))}</span>` })
                }).addTo(capa);
            }
            for (const p of puntos) L.circleMarker(p, { ...trazo, radius: 4, weight: 2, fillColor: '#fff', fillOpacity: 1 }).addTo(capa);

            const largo = lados.reduce((s, [a, b]) => s + distanciaEnMetros(a, b), 0);
            const area = superficieEnMetros(puntos);
            const cruzada = cierra && ladosSeCruzan(puntos);
            document.getElementById('medir-total').textContent = modo === 'distancia'
                ? textoDistancia(largo)
                : (cruzada ? 'Sin superficie' : textoSuperficie(area));
            document.getElementById('medir-detalle').textContent = modo === 'superficie' && cierra
                ? `Perímetro ${textoDistancia(largo)}${!cruzada && area >= 10000 ? ` · ${numero(area)} m²` : ''}`
                : '';
            document.getElementById('medir-ayuda').textContent = cruzada
                ? 'Los lados se cruzan. Deshacé el último punto y marcá las esquinas en orden.'
                : terminada ? 'Listo. Tocá el mapa para empezar otra medición.'
                    : !puntos.length ? 'Tocá el mapa para marcar el primer punto.'
                        : modo === 'superficie' && !cierra ? 'Marcá las otras esquinas, en orden.'
                            : puntos.length < 2 ? 'Marcá el siguiente punto.'
                                : 'Para terminar, tocá de nuevo el último punto.';
            document.getElementById('medir-deshacer').disabled = !puntos.length;
            document.getElementById('medir-borrar').disabled = !puntos.length;
            dibujarGuia();
        }

        /** Línea punteada desde el último punto hasta el puntero. */
        function dibujarGuia() {
            const { guia, puntos, terminada, puntero } = medicion;
            guia.clearLayers();
            if (!puntero || terminada) return;
            const punto = engancharAEsquina(puntero);
            const estilo = { renderer: medicion.dibujante, pane: 'medicion', interactive: false, color: '#be123c', weight: 2 };
            if (puntos.length) L.polyline([puntos[puntos.length - 1], punto], { ...estilo, dashArray: '5, 6' }).addTo(guia);
            if (!punto.equals(puntero, 0)) L.circleMarker(punto, { ...estilo, radius: 7, fillOpacity: 0 }).addTo(guia);
        }

        function alternarMedicion(mostrar) {
            const abrir = mostrar === undefined ? !medicion.activa : mostrar;
            if (abrir === medicion.activa) return;
            medicion.activa = abrir;
            Object.assign(medicion, { puntos: [], terminada: false, puntero: null });
            document.getElementById('panel-medir').hidden = !abrir;
            document.getElementById('boton-medir').setAttribute('aria-pressed', String(abrir));
            map.getContainer().classList.toggle('midiendo', abrir);
            map.doubleClickZoom[abrir ? 'disable' : 'enable']();
            if (abrir) {
                medicion.capa.addTo(map);
                medicion.guia.addTo(map);
                toggleLayers(false);
                // En el celular la ficha ocupa más de la mitad de la pantalla.
                if (window.innerWidth < 768) deseleccionarParcela();
                dibujarMedicion();
            } else {
                medicion.capa.remove();
                medicion.guia.remove();
            }
        }

        function elegirModoDeMedicion(modo) {
            medicion.modo = modo;
            medicion.terminada = false;
            dibujarMedicion();
        }

        function deshacerMedicion() {
            if (medicion.terminada) medicion.terminada = false;
            else medicion.puntos.pop();
            dibujarMedicion();
        }

        function borrarMedicion() {
            Object.assign(medicion, { puntos: [], terminada: false, puntero: null });
            dibujarMedicion();
        }

        // Mientras se mide, el clic marca un punto y no abre la ficha: se atrapa
        // antes de que le llegue a Leaflet.
        (() => {
            const contenedor = map.getContainer();
            const esDelMapa = (e) => medicion.activa && !e.target.closest('.leaflet-control');
            contenedor.addEventListener('click', (e) => {
                if (!esDelMapa(e)) return;
                e.stopPropagation();
                if (map.dragging.moved()) return;   // terminó de arrastrar el mapa
                agregarPuntoDeMedicion(map.mouseEventToLatLng(e));
            }, true);

            let pendiente = false;
            contenedor.addEventListener('pointermove', (e) => {
                if (e.pointerType === 'touch' || !esDelMapa(e)) return;
                medicion.puntero = map.mouseEventToLatLng(e);
                if (pendiente) return;
                pendiente = true;
                requestAnimationFrame(() => { pendiente = false; if (medicion.activa) dibujarGuia(); });
            });
            contenedor.addEventListener('pointerleave', () => { medicion.puntero = null; if (medicion.activa) dibujarGuia(); });
            map.on('zoomend', () => { if (medicion.activa) dibujarMedicion(); });
        })();

        // ====================================================================
        // ENLACES A LA PARCELA
        // --------------------------------------------------------------------
        // A Google va solamente el lugar: ni padrón, ni nomenclatura, ni
        // titular.
        // ====================================================================
        /** Un punto que cae adentro de la parcela aunque tenga forma de L. */
        function puntoInterior(capa) {
            const g = capa.feature.geometry;
            const anillo = g.type === 'MultiPolygon' ? g.coordinates[0][0] : g.coordinates[0];
            const centro = capa.getBounds().getCenter();
            if (contienePunto(capa, centro.lat, centro.lng)) return centro;
            const cortes = [];
            anillo.forEach(([x, y], i) => {
                const [x2, y2] = anillo[(i + 1) % anillo.length];
                if ((y > centro.lat) !== (y2 > centro.lat)) cortes.push(x + (centro.lat - y) * (x2 - x) / (y2 - y));
            });
            cortes.sort((a, b) => a - b);
            let mejor = centro.lng, ancho = 0;
            for (let i = 0; i + 1 < cortes.length; i += 2) {
                if (cortes[i + 1] - cortes[i] > ancho) { ancho = cortes[i + 1] - cortes[i]; mejor = (cortes[i] + cortes[i + 1]) / 2; }
            }
            return L.latLng(centro.lat, mejor);
        }

        const lugarEnTexto = (capa) => { const p = puntoInterior(capa); return `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`; };

        function abrirEnGoogle(tipo) {
            if (!selectedLayer) return;
            const lugar = encodeURIComponent(lugarEnTexto(selectedLayer));
            window.open(tipo === 'calle'
                ? `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lugar}`
                : `https://www.google.com/maps/search/?api=1&query=${lugar}`, '_blank', 'noopener,noreferrer');
        }

        function enlaceDeParcela() {
            const p = currentFeatureProps || {};
            const padron = String(p.NRO_RENTA || p.PADRON || '').trim();
            return `${location.origin}/?ver=${lugarEnTexto(selectedLayer)}${padron ? `&padron=${encodeURIComponent(padron)}` : ''}`;
        }

        async function copiarTexto(texto) {
            try {
                await navigator.clipboard.writeText(texto);
                return true;
            } catch (e) {
                // Sin HTTPS el navegador no ofrece navigator.clipboard, y en la
                // red de la Municipalidad el visor se abre por http.
                const campo = document.createElement('textarea');
                campo.value = texto;
                campo.setAttribute('readonly', '');
                campo.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
                document.body.appendChild(campo);
                campo.select();
                try { return document.execCommand('copy'); } catch (err) { return false; } finally { campo.remove(); }
            }
        }

        async function copiarEnlaceDeParcela() {
            if (!selectedLayer) return;
            const enlace = enlaceDeParcela();
            if (!await copiarTexto(enlace)) {
                avisar(`No se pudo copiar solo. El enlace es:<br><b style="overflow-wrap:anywhere">${escaparHtml(enlace)}</b>`, { tipo: 'advertencia', duracion: 0 });
            } else if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
                avisar('Enlace copiado, pero solo abre en esta computadora. Para compartirlo, entrá al visor con la dirección que usan los demás.', { tipo: 'advertencia', duracion: 10000 });
            } else {
                avisar('Enlace copiado. Quien lo abra tiene que iniciar sesión.');
            }
        }

        // ====================================================================
        // ATAJOS DE TECLADO
        // --------------------------------------------------------------------
        // Esc cierra una sola cosa por vez, la que está más adelante. Lo que ya
        // tenía su propio Esc (ficha, menús, apariencia) lo sigue resolviendo
        // app.js: acá solo se atrapa lo que no lo tenía.
        // ====================================================================
        function alternarAtajos() {
            const ventana = document.getElementById('atajos');
            if (ventana.open) ocultarVentana(ventana); else { alternarMenuUsuario(false); mostrarVentana(ventana); }
        }

        window.addEventListener('keydown', (e) => {
            if (document.querySelector('dialog[open]')) return;   // Esc lo maneja el navegador
            const visible = (id) => { const el = document.getElementById(id); return Boolean(el) && !el.hidden && !el.classList.contains('hidden'); };

            if (e.key === 'Escape') {
                // Una lista de opciones abierta se cierra sola, y nada más que ella.
                const lista = e.target.closest && e.target.closest('select');
                if (lista && CSS.supports('selector(:open)') && lista.matches(':open')) return e.stopImmediatePropagation();
                const cajon = document.getElementById('layers-drawer');
                const apariencia = document.getElementById('panel-apariencia');
                const otroLoCierra = visible('menu-usuario') || visible('menu-documentos') || visible('sugerencias-busqueda') ||
                    (apariencia && apariencia.classList.contains('abierto'));
                if (visible('filter-table-modal')) closeFilterModal();
                else if (otroLoCierra) return;
                else if (medicion.activa) alternarMedicion(false);
                else if (!selectedLayer && cajon.classList.contains('active')) toggleLayers();
                else return;
                e.preventDefault();
                e.stopImmediatePropagation();
                return;
            }

            const escribiendo = e.target.closest && e.target.closest('input, textarea, select, [contenteditable]');
            if (escribiendo || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
            const buscador = document.getElementById('search-input');
            const accion = {
                '/': () => { buscador.focus(); buscador.select(); },
                m: () => alternarMedicion(),
                t: () => abrirTablero(),
                '?': () => alternarAtajos()
            }[e.key.toLowerCase()];
            if (!accion) return;
            e.preventDefault();
            accion();
        }, true);
