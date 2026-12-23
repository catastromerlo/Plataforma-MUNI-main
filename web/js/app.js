/* ============================================================================
   app.js  —  TODA LA LÓGICA DEL VISOR (mapa, ficha, plancheta, filtros)
   ----------------------------------------------------------------------------
   Es un archivo largo. Para ubicarte, sus partes principales (buscá el nombre):

     MAPAS BASE ............. de dónde salen las calles del fondo, con respaldo
     ÍNDICE... (x4) ......... búsquedas rápidas: por punto, por padrón, por manzana
     encuadrarParcela() .... al hacer clic, muestra la parcela dentro de su manzana
     showModalData() ....... arma la ficha que aparece en pantalla
     procesarParcela() ..... decide qué mostrar (parcela simple o propiedad horizontal)
     imprimirFicha() ....... la PLANCHETA catastral (el PDF con el mapa)
     imprimirLibreDeuda() .. la constancia del Juzgado de Faltas
     aplicarFiltros() ...... búsqueda por filtros combinados de parcelas
     buscarComercios() ..... búsqueda por rubro comercial
     paintMapFromFilter() .. pinta en el mapa el resultado de un filtro
     loadData() ............ carga los archivos del plano al arrancar
     const PLANO ........... LOS NOMBRES DE LOS ARCHIVOS DEL PLANO van acá
     buscarPadron() ........ el buscador de arriba

   Cada parte tiene su propio comentario explicando QUÉ hace y POR QUÉ así.
   OJO: a qué servidor se le piden los datos NO se cambia acá, sino en config.js
   ============================================================================ */

        // ====================================================================
        // SESIÓN
        // --------------------------------------------------------------------
        // Todo el visor está detrás del login (servidor/auth.js). Si la sesión
        // vence mientras alguien lo usa, el servidor responde 401 a la próxima
        // consulta: en vez de mostrar un error suelto, se vuelve al login.
        // ====================================================================
        (() => {
            const fetchOriginal = window.fetch.bind(window);
            window.fetch = async (...args) => {
                const respuesta = await fetchOriginal(...args);
                if (respuesta.status === 401) {
                    const destino = new URL(respuesta.url || window.location.href, window.location.href);
                    if (destino.origin === window.location.origin) window.location.replace('/login');
                }
                return respuesta;
            };
        })();

        async function cerrarSesion() {
            try {
                await fetch(CONFIG.url('logout'), { method: 'POST', credentials: 'same-origin' });
            } finally {
                window.location.replace('/login');
            }
        }

        async function mostrarUsuarioActual() {
            try {
                const r = await fetch(CONFIG.url('api/sesion'), { credentials: 'same-origin' });
                if (!r.ok) return;
                const { usuario, panel } = await r.json();
                document.getElementById('menu-panel').hidden = !panel;
                const el = document.getElementById('usuario-actual');
                if (el && usuario) {
                    el.textContent = usuario;
                    document.getElementById('menu-usuario-nombre').textContent = usuario;
                }
            } catch (err) {
                // Sin usuario visible el visor sigue funcionando igual.
            }
        }
        document.addEventListener('DOMContentLoaded', mostrarUsuarioActual);

        function alternarMenuUsuario(mostrar) {
            const lista = document.getElementById('menu-usuario');
            const abrir = mostrar === undefined ? lista.hidden : mostrar;
            lista.hidden = !abrir;
            document.getElementById('boton-usuario').setAttribute('aria-expanded', String(abrir));
        }
        moverConFlechas(document.getElementById('menu-usuario'));
        resaltarAlPasar(document.getElementById('menu-usuario'), 'a, button');
        document.getElementById('boton-usuario').addEventListener('keydown', (e) => {
            if (e.key !== 'ArrowDown') return;
            e.preventDefault();
            alternarMenuUsuario(true);
            document.querySelector('#menu-usuario :is(a, button):not([hidden])').focus();
        });
        document.addEventListener('click', (e) => {
            if (!e.target.closest('.usuario-menu')) alternarMenuUsuario(false);
        });
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || document.getElementById('menu-usuario').hidden) return;
            alternarMenuUsuario(false);
            document.getElementById('boton-usuario').focus();
        });

        // ====================================================================
        // MOVIMIENTO
        // --------------------------------------------------------------------
        // Las animaciones viven en app.css (sección MOVIMIENTO). Acá está lo
        // que el CSS no puede hacer solo: esperar a que una ventana termine de
        // salir y animar contenido que se reemplaza. Si el sistema operativo
        // pide reducir el movimiento, todo pasa de golpe.
        // ====================================================================
        const REDUCIR_MOVIMIENTO = window.matchMedia('(prefers-reduced-motion: reduce)');
        const SALIDA_MS = 140; // igual que --mov-rapido
        const salidas = new WeakMap();

        function animar(el, cuadros, duracion) {
            if (REDUCIR_MOVIMIENTO.matches || !el.animate) return null;
            return el.animate(cuadros, { duration: duracion, easing: 'cubic-bezier(.2, .8, .2, 1)' });
        }

        // Sirven para las dos clases de ventana del visor: las que se muestran
        // con clases (ficha, PH, resultados) y las <dialog> (tablero, atajos).
        const esDialogo = (ventana) => ventana instanceof HTMLDialogElement;

        function mostrarVentana(ventana) {
            clearTimeout(salidas.get(ventana));
            if (esDialogo(ventana)) {
                ventana.classList.remove('saliendo');
                if (!ventana.open) ventana.showModal();
                return;
            }
            ventana.classList.remove('hidden', 'saliendo');
            ventana.classList.add('flex');
        }

        function ocultarVentana(ventana) {
            const cerrada = esDialogo(ventana) ? !ventana.open : ventana.classList.contains('hidden');
            if (cerrada || ventana.classList.contains('saliendo')) return;
            const terminar = () => {
                if (esDialogo(ventana)) {
                    ventana.close();
                    ventana.classList.remove('saliendo');
                    return;
                }
                ventana.classList.add('hidden');
                ventana.classList.remove('flex', 'saliendo');
            };
            if (REDUCIR_MOVIMIENTO.matches) return terminar();
            ventana.classList.add('saliendo');
            salidas.set(ventana, setTimeout(terminar, SALIDA_MS));
        }

        // Esc y el botón de cerrar de los <dialog> los cierra el navegador de
        // golpe: se desvían para que también se los vea salir.
        for (const dialogo of document.querySelectorAll('dialog.ventana')) {
            const salir = (e) => { e.preventDefault(); ocultarVentana(dialogo); };
            dialogo.addEventListener('cancel', salir);
            dialogo.querySelector('form[method="dialog"]').addEventListener('submit', salir);
        }

        // ====================================================================
        // MAPAS BASE
        // --------------------------------------------------------------------
        // POR QUE NO SE USAN LOS SERVIDORES DE OPENSTREETMAP
        //   Antes el mapa de calles se pedía directamente a
        //   tile.openstreetmap.org, y en la Municipalidad el mapa aparecía
        //   cubierto de carteles "Access blocked - Referer is required by tile
        //   usage policy of OpenStreetMap's volunteer-run servers".
        //
        //   No es un error de configuración: es la política de uso de OSM. Sus
        //   servidores los mantienen voluntarios y están para el sitio de
        //   OpenStreetMap, no para aplicaciones de terceros. Bloquean según el
        //   volumen y el origen de las consultas, así que puede funcionar desde
        //   una red y estar bloqueado desde otra —exactamente lo que pasó acá,
        //   donde andaba en desarrollo y no en la red municipal—.
        //
        //   CARTO y Esri publican estos mismos mapas para que los usen
        //   aplicaciones. Los datos siguen siendo de OpenStreetMap; cambia
        //   quién sirve las imágenes. Por eso la atribución los nombra a los
        //   dos.
        // ====================================================================
        const ATRIB_OSM = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

        // --------------------------------------------------------------------
        // MAPA DE CALLES CON RESPALDO AUTOMATICO
        //
        // Un solo proveedor es un punto unico de falla: si esa red bloquea ese
        // dominio -o el proveedor bloquea a esa red, como hizo OpenStreetMap-,
        // el mapa queda cubierto de carteles de error y no hay nada que el
        // usuario pueda hacer.
        //
        // Ahora hay una lista. Si el proveedor activo falla al traer las
        // imagenes, el visor pasa solo al siguiente y lo deja anotado en la
        // consola. Con que uno de los tres responda, el mapa se ve.
        // --------------------------------------------------------------------
        // --------------------------------------------------------------------
        // ORDEN DE LA LISTA
        //   Primero Esri. Ninguno de estos servicios pide clave ni cuenta: se
        //   comprobó que los tres entregan las imágenes sin credencial alguna,
        //   así que cuando el mapa no aparece no es que "falte una API", es que
        //   la red desde la que se está usando no deja salir a ese dominio.
        //
        //   Esri sirve las imágenes desde un único servidor propio
        //   (server.arcgisonline.com). CARTO las sirve desde una red de
        //   distribución de contenido (cartocdn.com), y los filtros de red
        //   corporativos suelen bloquear ese tipo de dominios por categoría, sin
        //   que nadie lo haya decidido para este caso en particular. En la
        //   Municipalidad el mapa no aparecía justamente por eso.
        //
        //   OpenStreetMap va último porque bloquea por política de uso, no por
        //   red: es el que más chances tiene de fallar en cualquier lado.
        // --------------------------------------------------------------------
        const PROVEEDORES_CALLE = [
            {
                 nombre: 'OpenStreetMap',
                url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
                opciones: { subdomains: 'abc', attribution: ATRIB_OSM },
                tipo: 'raster'
            },
            {
                nombre: 'CARTO',
                url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
                opciones: { subdomains: 'abcd', attribution: ATRIB_OSM + ' &copy; <a href="https://carto.com/attributions">CARTO</a>' }
            },
            {
                nombre: 'OpenStreetMap',
                url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
                opciones: { subdomains: 'abc', attribution: ATRIB_OSM }
            }
        ];

        let proveedorActual = 0;

        function crearCapaCalles(indice) {
            const p = PROVEEDORES_CALLE[indice];
            const capa = L.tileLayer(p.url, Object.assign({ maxZoom: 22, maxNativeZoom: 19 }, p.opciones));

            // Si fallan varias imagenes seguidas, este proveedor no sirve en
            // esta red. Se cuenta y se cambia; un error suelto puede ser una
            // imagen que no existe en ese zoom y no justifica cambiar.
            let fallas = 0;
            capa.on('tileerror', () => {
                fallas++;
                if (fallas === 4 && indice === proveedorActual) usarProveedor(indice + 1);
            });

            capa.on('load', () => { fallas = 0; });
            return capa;
        }

        /** Cambia el mapa de calles al proveedor indicado. */
        function usarProveedor(indice) {
            if (indice >= PROVEEDORES_CALLE.length) { avisarSinMapaBase(); return; }

            const anterior = window.__capaCalles;
            const nueva = crearCapaCalles(indice);
            proveedorActual = indice;
            window.__capaCalles = nueva;
            console.log(`🗺️ Mapa de calles: ${PROVEEDORES_CALLE[indice].nombre}`);

            if (anterior && map.hasLayer(anterior)) {
                map.removeLayer(anterior);
                nueva.addTo(map);
                nueva.bringToBack();
            }
        }

        // --------------------------------------------------------------------
        // COMPROBACION AL ARRANCAR
        //
        // Esperar a que fallen las imágenes para cambiar de proveedor funciona,
        // pero mientras tanto el usuario ve el mapa cubierto de recuadros de
        // error, y si el bloqueo de la red hace que las consultas queden
        // colgadas en vez de fallar rápido, el aviso de error puede no llegar
        // nunca y el mapa se queda gris para siempre. Eso es lo que se veía en
        // la Municipalidad.
        //
        // Por eso, al abrir el visor se pide UNA imagen de prueba a cada
        // proveedor, las tres al mismo tiempo, y se usa el primero de la lista
        // que haya contestado. Si ninguno contesta en 6 segundos, se avisa en
        // pantalla en vez de dejar un mapa vacío sin explicación.
        // --------------------------------------------------------------------
        const TESELA_PRUEBA = { z: 13, x: 2616, y: 4872 };   // cae sobre Villa de Merlo

        function urlDePrueba(p) {
            const sub = (p.opciones && p.opciones.subdomains) ? p.opciones.subdomains[0] : 'a';
            return p.url
                .replace('{s}', sub)
                .replace('{z}', TESELA_PRUEBA.z)
                .replace('{x}', TESELA_PRUEBA.x)
                .replace('{y}', TESELA_PRUEBA.y)
                .replace('{r}', '');
        }

        function proveedorResponde(p) {
            return new Promise((resolve) => {
                const img = new Image();
                let resuelto = false;
                const terminar = (ok) => { if (!resuelto) { resuelto = true; resolve(ok); } };
                const plazo = setTimeout(() => terminar(false), 6000);
                img.onload  = () => { clearTimeout(plazo); terminar(true); };
                img.onerror = () => { clearTimeout(plazo); terminar(false); };
                img.src = urlDePrueba(p);
            });
        }

        async function elegirProveedorQueResponda() {
            const respuestas = await Promise.all(PROVEEDORES_CALLE.map(proveedorResponde));

            PROVEEDORES_CALLE.forEach((p, i) => {
                if (!respuestas[i]) console.warn(`⚠️ El mapa de ${p.nombre} no responde desde esta red.`);
            });

            const elegido = respuestas.findIndex(Boolean);
            if (elegido === -1) { avisarSinMapaBase(); return; }
            if (elegido !== proveedorActual) usarProveedor(elegido);
            else console.log(`🗺️ Mapa de calles: ${PROVEEDORES_CALLE[elegido].nombre}`);
        }

        /**
         * Ningún proveedor responde. El visor sigue siendo utilizable -las
         * parcelas son archivos locales y se dibujan igual-, pero sin las
         * calles de fondo cuesta ubicarse, así que hay que decirlo: un mapa
         * gris sin explicación parece un programa roto.
         */
        function avisarSinMapaBase() {
            console.error('❌ Ningún proveedor de mapa de calles responde desde esta red.');
            avisar('No se pudo cargar el mapa de calles. Las parcelas se ven igual.', {
                id: 'aviso-sin-mapa',
                tipo: 'advertencia',
                duracion: 15000,
                detalle: 'La causa habitual es que la red de la Municipalidad no deje salir a los ' +
                    'servidores de mapas. Hay que pedirle a sistemas que permitan el acceso a ' +
                    '<b>server.arcgisonline.com</b>.'
            });
        }

        // ====================================================================
        // AVISOS
        // --------------------------------------------------------------------
        // Mensajes chicos en una esquina, que se van solos, en vez de carteles
        // sobre el mapa o ventanas de alert() que frenan todo. Si traen
        // "detalle", se despliega al tocar "Por qué".
        //   tipo: 'info' | 'advertencia' | 'error'
        // ====================================================================
        function avisar(mensaje, opciones = {}) {
            const { id, tipo = 'info', duracion = 6000, detalle } = opciones;
            if (id && document.getElementById(id)) return;

            let pila = document.getElementById('pila-avisos');
            if (!pila) {
                pila = document.createElement('div');
                pila.id = 'pila-avisos';
                pila.setAttribute('data-html2canvas-ignore', 'true');
                pila.setAttribute('aria-live', 'polite');
                document.body.appendChild(pila);
            }

            const aviso = document.createElement('div');
            if (id) aviso.id = id;
            aviso.className = `aviso aviso-${tipo}`;
            aviso.setAttribute('role', tipo === 'error' ? 'alert' : 'status');
            const icono = { info: 'info', advertencia: 'warning', error: 'error' }[tipo] || 'info';
            aviso.innerHTML = `
                <span class="material-icons aviso-icono" aria-hidden="true">${icono}</span>
                <div class="aviso-texto">
                    <div>${mensaje}</div>
                    ${detalle ? `<button type="button" class="aviso-mas">Por qué</button><div class="aviso-detalle" hidden>${detalle}</div>` : ''}
                </div>
                <button type="button" class="aviso-cerrar" aria-label="Cerrar aviso"><span class="material-icons">close</span></button>`;

            let temporizador = null;
            const cerrar = () => { clearTimeout(temporizador); aviso.classList.add('aviso-saliendo'); setTimeout(() => aviso.remove(), 200); };
            const programar = () => { if (duracion > 0) temporizador = setTimeout(cerrar, duracion); };
            aviso.querySelector('.aviso-cerrar').addEventListener('click', cerrar);
            const mas = aviso.querySelector('.aviso-mas');
            if (mas) mas.addEventListener('click', () => {
                aviso.querySelector('.aviso-detalle').hidden = false;
                mas.remove();
                clearTimeout(temporizador); // si lo está leyendo, no se va
            });
            aviso.addEventListener('mouseenter', () => clearTimeout(temporizador));
            aviso.addEventListener('mouseleave', programar);

            pila.appendChild(aviso);
            programar();
        }

        const osm = crearCapaCalles(0);
        window.__capaCalles = osm;

        const sat = L.tileLayer('https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', {
            maxZoom: 22,
            maxNativeZoom: 19,
            attribution: '&copy; Google'
        });

        const topo = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', {
            maxZoom: 22,
            maxNativeZoom: 19,
            attribution: 'Esri'
        });

        // --------------------------------------------------------------------
        // LIENZO QUE NO REVISA EL PLANO ENTERO CON CADA MOVIMIENTO DEL CURSOR
        // Para saber sobre qué polígono está el cursor, Leaflet recorre los
        // 46.000 del plano hasta 30 veces por segundo. Este recorre solo los
        // que están en pantalla, y rehace esa lista cuando cambia el dibujo.
        // Pisa funciones internas de Leaflet 1.9.4, que está en web/vendor: si
        // se cambia de versión, revisar _handleMouseHover.
        // --------------------------------------------------------------------
        const LienzoDelPlano = L.Canvas.extend({
            _handleMouseHover(e, punto) {
                if (this._mouseHoverThrottled) return;
                if (!this._enPantalla) {
                    this._enPantalla = [];
                    for (let o = this._drawFirst; o; o = o.next) {
                        const caja = o.layer._pxBounds;
                        if (o.layer.options.interactive && (!caja || this._bounds.intersects(caja))) this._enPantalla.push(o.layer);
                    }
                }
                let encontrada;
                for (const capa of this._enPantalla) if (capa._containsPoint(punto)) encontrada = capa;
                if (encontrada !== this._hoveredLayer) {
                    this._handleMouseOut(e);
                    if (encontrada) {
                        L.DomUtil.addClass(this._container, 'leaflet-interactive');
                        this._fireEvent([encontrada], e, 'mouseover');
                        this._hoveredLayer = encontrada;
                    }
                }
                this._fireEvent(this._hoveredLayer ? [this._hoveredLayer] : false, e);
                this._mouseHoverThrottled = true;
                setTimeout(() => { this._mouseHoverThrottled = false; }, 32);
            }
        });
        for (const cambio of ['_update', '_updatePaths', '_updatePath', '_initPath', '_removePath', '_bringToFront', '_bringToBack']) {
            LienzoDelPlano.prototype[cambio] = function (...datos) {
                this._enPantalla = null;
                return L.Canvas.prototype[cambio].apply(this, datos);
            };
        }

        const map = L.map('map', { 
            zoomControl: false, 
            renderer: new LienzoDelPlano(),
            layers: [osm], 
            preferCanvas: true,
            zoomSnap: 0.25,          
            zoomDelta: 0.5,          
            wheelPxPerZoomLevel: 120,
            zoomAnimation: !REDUCIR_MOVIMIENTO.matches,
            fadeAnimation: !REDUCIR_MOVIMIENTO.matches,
            markerZoomAnimation: !REDUCIR_MOVIMIENTO.matches
        }).setView([-32.3435, -65.0112], 15);
        
        L.control.zoom({ position: 'bottomright', zoomInTitle: 'Acercar', zoomOutTitle: 'Alejar' }).addTo(map);

        // Se comprueba cuál de los proveedores de mapa de calles responde desde
        // esta red y se usa el primero que conteste. No hace esperar a nada: el
        // visor sigue cargando mientras tanto.
        elegirProveedorQueResponda();

        const geojsonLayer = L.featureGroup().addTo(map); 
        const labelsLayer = L.layerGroup(); 
        const manzanasLayer = L.layerGroup().addTo(map); 
        const barriosLayer = L.featureGroup().addTo(map); 
        const barriosLabelsLayer = L.layerGroup(); 
        const edificadoLayer = L.featureGroup(); 
        const ejidoLayer = L.featureGroup();
        const hidrografiaLayer = L.featureGroup();
        const cambiosLayer = L.featureGroup();
        const revisarLayer = L.featureGroup();
        
        let currentFeatureProps = null; 
        let selectedLayer = null; 

        // En labelsData almacenaremos los Puntos (MerloPuntosNomeclaParcelasV2.json)
        // que contienen la cardinalidad de la Propiedad Horizontal
        let labelsData = []; 
        let manzanasData = [];
        let barriosData = []; 
        let ejidoData = [];
        
        let showLabels = false;
        let showManzanas = false;
        let showBarrios = true; 
        let showEdificado = false;

        // Algoritmo Ray-casting para determinar si un punto cae dentro de un polígono
        function isPointInPolygon(point, polygonCoords) {
            const x = point[1], y = point[0]; 
            let inside = false;
            for (let i = 0, j = polygonCoords.length - 1; i < polygonCoords.length; j = i++) {
                const xi = polygonCoords[i][0], yi = polygonCoords[i][1];
                const xj = polygonCoords[j][0], yj = polygonCoords[j][1];
                const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
                if (intersect) inside = !inside;
            }
            return inside;
        }

        // ====================================================================
        // ÍNDICE ESPACIAL DE PUNTOS DE NOMENCLATURA
        // --------------------------------------------------------------------
        // Antes, cada clic recorría los 17.512 puntos del padrón para encontrar
        // el que cae dentro de la parcela. Ahora los puntos se reparten una
        // sola vez en una grilla de celdas de ~0,002° (unos 200 m), y cada clic
        // solo mira las celdas que tocan el bounding box de la parcela: ~1,4
        // puntos en promedio.
        //
        // EL RESULTADO ES EL MISMO, y hay una razón por la que hay que tener
        // cuidado: 35 polígonos tienen MÁS DE UN punto adentro. En esos casos
        // el algoritmo original devuelve el primero según el orden del archivo,
        // así que la grilla guarda el índice original de cada punto y los
        // candidatos se ordenan por ese índice antes de evaluarlos. Sin eso, el
        // resultado cambiaría en esos 35 casos sin que nadie lo note.
        // ====================================================================
        const CELDA_INDICE = 0.002;
        let indicePuntos = null;
        let indicePuntosOrigen = null;

        function claveCelda(lng, lat) {
            return Math.floor(lng / CELDA_INDICE) + ':' + Math.floor(lat / CELDA_INDICE);
        }

        function construirIndicePuntos(features) {
            const grilla = new Map();
            for (let idx = 0; idx < features.length; idx++) {
                const pt = features[idx];
                if (!pt.geometry || pt.geometry.type !== 'Point') continue;
                const lng = pt.geometry.coordinates[0];
                const lat = pt.geometry.coordinates[1];
                const clave = claveCelda(lng, lat);
                let celda = grilla.get(clave);
                if (!celda) { celda = []; grilla.set(clave, celda); }
                celda.push({ idx, lng, lat, pt });
            }
            indicePuntos = grilla;
            indicePuntosOrigen = features;
            console.log(`🗂️  Índice espacial construido: ${features.length} puntos en ${grilla.size} celdas.`);
            return grilla;
        }

        // ====================================================================
        // ÍNDICE DE BÚSQUEDA POR PADRÓN
        // --------------------------------------------------------------------
        // Antes, cada búsqueda recorría los 17.512 puntos y, por cada uno,
        // probaba los 50 PADRON_x de propiedad horizontal: hasta 875.600
        // comparaciones por tecleo. Ahora es un Map armado una sola vez.
        //
        // EQUIVALENCIA: el .find() original devuelve el PRIMER punto del
        // archivo que coincide por cualquiera de sus campos. El Map se arma
        // recorriendo en el mismo orden y sin pisar lo ya cargado
        // (if (!mapa.has(clave))), así que para cada valor guarda exactamente
        // ese mismo primer punto.
        // ====================================================================
        let indiceBusqueda = null;

        function construirIndiceBusqueda(features) {
            const mapa = new Map();
            const registrar = (valor, pt) => {
                const clave = String(valor || '').trim();
                if (clave !== '' && !mapa.has(clave)) mapa.set(clave, pt);
            };

            for (const pt of features) {
                const p = pt.properties || {};
                registrar(p.PADRON, pt);
                registrar(p.NRO_RENTA || p.PADRON, pt);
                registrar(p.TEXTSTRING, pt);
                for (let i = 1; i <= 50; i++) registrar(p[`PADRON_${i}`], pt);
            }

            indiceBusqueda = mapa;
            console.log(`🔎 Índice de búsqueda construido: ${mapa.size} claves.`);
            return mapa;
        }

        // ====================================================================
        // ÍNDICE DE MANZANAS Y ENCUADRE CON CONTEXTO
        // --------------------------------------------------------------------
        // La nomenclatura catastral tiene forma SECCIÓN(4) + MANZANA(6) +
        // PARCELA(6) + SUBPARCELA(6) = 22 caracteres. Los primeros 10
        // identifican la manzana, así que agrupar por ahí es determinístico:
        // sale de la clave del propio polígono, no de un cálculo espacial.
        //
        // Sirve para que al abrir una parcela se vea la manzana entera y las
        // calles que la rodean, en vez de un polígono suelto sin referencias.
        // ====================================================================
        // Tono sobrio a propósito: las parcelas son el fondo de trabajo, y lo
        // que tiene que resaltar es lo que se toca (hover), lo que se eligió
        // (selección, ámbar) y el resultado de un filtro.
        const ESTILO_BASE = { color: '#14b8a6', weight: 0.7, fillOpacity: 0.03, fillColor: '#14b8a6' };
        const ESTILO_HOVER = { color: '#0f766e', weight: 2.2, fillOpacity: 0.18, fillColor: '#14b8a6' };
        const ESTILO_MANZANA = { color: '#0ea5e9', weight: 1.6, fillOpacity: 0.12, fillColor: '#0ea5e9' };
        const ESTILO_SELECCION = { color: '#f59e0b', weight: 3, fillOpacity: 0.4, fillColor: '#f59e0b' };
        const ESTILO_EDIFICADO = { color: '#dc2626', weight: 1.2, fillOpacity: 0.25, fillColor: '#ef4444' };

        // ====================================================================
        // CUANTO SE PUEDE ALEJAR EL MAPA PARA MOSTRAR LA MANZANA
        // --------------------------------------------------------------------
        // Medido en NIVELES DE ZOOM, no en un número de zoom fijo. Esto último
        // fue un error que costó dos intentos, y vale la pena dejarlo anotado:
        //
        //   El criterio era "mostrar la manzana entera salvo que haya que bajar
        //   de tal zoom". Primero ese tope fue 17 y dejaba sin mostrar 141
        //   manzanas de tamaño corriente -una de 16 parcelas se perdía por
        //   necesitar 16,8-. Al bajarlo a 15 esas manzanas pasaron a mostrarse
        //   completas, pero con un efecto peor: parcelas que se ven a zoom 19
        //   quedaban encuadradas a 15, o sea a un dieciseisavo del ancho. La
        //   manzana se veía entera y la parcela no se veía.
        //
        //   El problema es que un zoom fijo no dice nada por sí solo: que 15
        //   sea mucho o poco depende del tamaño de la parcela. Lo que importa
        //   es cuánto detalle se PIERDE al alejarse, y eso es una diferencia,
        //   no un valor absoluto.
        //
        // Con 2 niveles, la parcela nunca baja de ocupar un cuarto del ancho de
        // la pantalla. Medido sobre el plano, 1.013 de las 1.131 manzanas con
        // más de una parcela entran dentro de ese margen y se muestran enteras;
        // en las 118 restantes se centra en la parcela y alrededor se ve la
        // parte de la manzana que entre, ya pintada de azul.
        // ====================================================================
        const MAXIMO_ALEJAMIENTO = 2;

        const indiceManzanas = new Map();
        let manzanaResaltada = [];

        function claveManzana(props) {
            const nomen = String((props && (props.NOMENCLA || props.NOMENCLATURA || props.NOMENCLATU)) || '').trim();
            return nomen.length >= 10 ? nomen.substring(0, 10) : null;
        }

        function registrarEnManzana(feature, layer) {
            const clave = claveManzana(feature.properties);
            if (!clave) return;
            let grupo = indiceManzanas.get(clave);
            if (!grupo) { grupo = []; indiceManzanas.set(clave, grupo); }
            grupo.push(layer);
        }

        function limpiarResaltadoManzana() {
            for (const l of manzanaResaltada) {
                try { l.setStyle(ESTILO_BASE); } catch (e) { /* capa ya removida */ }
            }
            manzanaResaltada = [];
        }

        // ====================================================================
        // ÍNDICE DE PARCELAS POR PADRÓN
        // --------------------------------------------------------------------
        // POR QUE EXISTE
        //   Pintar el resultado de un filtro consistía en recorrer las 17.614
        //   parcelas y llamar setStyle en todas: en las que coincidían para
        //   resaltarlas, y en las demás para devolverlas al estilo normal. Con
        //   un filtro amplio -por ejemplo terrenos de 1000 a 1500 m2, que son
        //   miles- eso son decenas de miles de repintados encadenados, todos en
        //   el mismo bloque de código. El navegador no puede atender nada
        //   mientras tanto: la pantalla se congela y parece que el programa se
        //   colgó.
        //
        //   Con este índice, pintar toca únicamente las parcelas involucradas:
        //   las que hay que resaltar (se buscan por padrón, directo) y las que
        //   quedaron pintadas de la búsqueda anterior (se anotan al pintarlas).
        //   El costo pasa a depender de cuántas parcelas cambian de color, no
        //   de cuántas hay en el municipio.
        //
        //   Se arma mientras Leaflet crea las capas, igual que el de manzanas,
        //   así que no cuesta un recorrido extra al abrir el visor.
        //
        // POR QUE UNA LISTA POR PADRON Y NO UNA CAPA
        //   Un mismo padrón puede tener más de un polígono (propiedad
        //   horizontal, parcelas divididas). Si se guardara una sola capa por
        //   padrón, esas parcelas quedarían a medio pintar.
        // ====================================================================
        const indicePadrones = new Map();
        const indiceNomenclaturas = new Map();
        let parcelasPintadas = [];

        // Resultado del último pintado, para poder explicarlo en pantalla:
        // cuántas se pintaron y qué padrones no tienen dibujo en el plano.
        let ultimoPintado = { pintadas: 0, sinDibujo: [] };

        // Qué lista de parcelas está pintada en este momento.
        //
        // Sirve para no repintar lo mismo dos veces. Al hacer la búsqueda el
        // resultado ya se pinta; el botón "Pintar en Mapa" volvía a pintar
        // exactamente lo mismo, sin que cambiara nada en pantalla. El cálculo
        // en sí es barato (unos 7 ms para 2.100 parcelas), pero obliga a
        // Leaflet a redibujar el plano completo, y eso en las computadoras de
        // la Municipalidad se nota. Trabajo de más que no aporta nada.
        let datosPintados = null;

        /**
         * Deja un padrón en una forma comparable.
         *
         * POR QUE NO ALCANZA CON trim() Y MAYUSCULAS
         *   El mismo padrón no siempre está escrito igual en los dos lados. En
         *   el plano figura como `13-958934`, y la base puede devolverlo sin el
         *   guión, con espacios de más o con ceros adelante. Comparando el texto
         *   tal cual, esos casos no coinciden con ninguna parcela y el visor no
         *   las pinta, aunque la parcela esté perfectamente cargada.
         *
         *   Por eso se compara solo por letras y números. Se verificó sobre el
         *   plano completo que esto NO junta dos padrones distintos en uno: las
         *   17.134 claves siguen siendo 17.134 después de normalizar. O sea que
         *   tolera diferencias de escritura sin volverse ambiguo.
         */
        function normalizarPadron(valor) {
            return String(valor == null ? '' : valor).toUpperCase().replace(/[^A-Z0-9]/g, '');
        }

        function clavePadron(props) {
            return normalizarPadron((props && (props.NRO_RENTA || props.PADRON)) || '');
        }

        function registrarEnPadron(feature, layer) {
            const clave = clavePadron(feature.properties);
            if (!clave) return;
            let grupo = indicePadrones.get(clave);
            if (!grupo) { grupo = []; indicePadrones.set(clave, grupo); }
            grupo.push(layer);
        }

        function normalizarNomenclatura(valor) {
            return String(valor == null ? '' : valor).toUpperCase().replace(/[^A-Z0-9]/g, '');
        }

        function registrarEnNomenclatura(feature, layer) {
            const props = feature.properties || {};
            const clave = normalizarNomenclatura(props.NOMENCLA || props.NOMENCLATURA || props.NOMENCLATU);
            if (!clave) return;
            let grupo = indiceNomenclaturas.get(clave);
            if (!grupo) { grupo = []; indiceNomenclaturas.set(clave, grupo); }
            grupo.push(layer);
        }

        /** Devuelve al estilo normal solo lo que había quedado pintado. */
        function limpiarPintadoFiltro() {
            for (const l of parcelasPintadas) {
                try { l.setStyle(ESTILO_BASE); } catch (e) { /* capa ya removida */ }
            }
            parcelasPintadas = [];
            datosPintados = null;
        }

        /**
         * Encuadra el mapa mostrando la parcela dentro de su manzana.
         *
         * El caso complicado son las manzanas enormes: hay una de 558 parcelas.
         * Encuadrarla entera dejaría la parcela como un punto invisible, que es
         * justo lo contrario de lo que se busca. Por eso, si el zoom necesario
         * para mostrar toda la manzana cae por debajo del umbral en que se leen
         * los nombres de calle, se encuadra la parcela con un margen de
         * contexto en lugar de la manzana completa.
         */
        // Lugar que ocupa la ficha (panel a la derecha en la computadora, hoja
        // abajo en el celular), para que la parcela no quede tapada. Para la
        // captura de la plancheta no se reserva nada: ahí la ficha no se ve.
        function margenesFicha(opciones) {
            if (opciones && opciones.sinPanel) return { tl: L.point(60, 60), br: L.point(60, 60) };
            if (window.innerWidth >= 768) return { tl: L.point(60, 60), br: L.point(60 + 460, 60) };
            return { tl: L.point(30, 30), br: L.point(30, 30 + Math.round(window.innerHeight * 0.62)) };
        }

        function encuadrarParcela(layerParcela, feature, opciones) {
            limpiarResaltadoManzana();
            const { tl, br } = margenesFicha(opciones);

            const boundsParcela = layerParcela.getBounds();
            const clave = claveManzana(feature.properties);
            const grupo = clave ? indiceManzanas.get(clave) : null;

            let objetivo = boundsParcela;

            if (grupo && grupo.length > 1) {
                // ------------------------------------------------------------
                // RESALTAR Y ENCUADRAR SON DOS DECISIONES DISTINTAS
                //
                //   Antes las dos estaban juntas: la manzana se pintaba de azul
                //   SOLO si además entraba entera y legible en pantalla. El
                //   efecto era que 5.009 parcelas -el 28% del plano- no
                //   resaltaban su manzana al seleccionarlas, y no por ser casos
                //   raros: alcanzaba con que la manzana necesitara zoom 16,8
                //   teniendo el umbral en 17. Manzanas de 16 o 22 parcelas,
                //   completamente normales, quedaban sin pintar por dos
                //   décimas de zoom.
                //
                //   Que la manzana no entre completa en pantalla no es motivo
                //   para no pintarla: se ve la parte que entra, y si el
                //   operador se aleja aparece el resto. Así que ahora se pinta
                //   SIEMPRE, y el zoom decide únicamente qué se encuadra.
                // ------------------------------------------------------------
                for (const l of grupo) {
                    if (l === layerParcela) continue;
                    try { l.setStyle(ESTILO_MANZANA); manzanaResaltada.push(l); } catch (e) { /* ignorar */ }
                }

                const boundsManzana = L.latLngBounds([]);
                for (const l of grupo) {
                    if (l.getBounds) boundsManzana.extend(l.getBounds());
                }

                if (boundsManzana.isValid()) {
                    const margen = tl.add(br);

                    // Zoom al que la parcela sola llena la pantalla: es el
                    // máximo detalle que tiene sentido, y la referencia contra
                    // la que se mide cuánto cuesta alejarse.
                    const zoomParcela = Math.min(map.getBoundsZoom(boundsParcela, false, margen), 19);
                    const zoomManzana = map.getBoundsZoom(boundsManzana, false, margen);

                    if (zoomParcela - zoomManzana <= MAXIMO_ALEJAMIENTO) {
                        // Alejarse hasta abarcar la manzana cuesta poco detalle:
                        // se muestra completa, que es lo que más ayuda a
                        // ubicarse.
                        objetivo = boundsManzana;
                    } else {
                        // La manzana es mucho más grande que la parcela (zona
                        // rural, o manzanas que agrupan parcelas dispersas).
                        // Mostrarla entera dejaría la parcela como un punto.
                        //
                        // Se centra en la parcela y se retrocede solo lo
                        // permitido: la parcela se sigue viendo con buen tamaño
                        // y alrededor aparece la parte de la manzana que entre,
                        // ya pintada de azul más arriba.
                        // Centro corrido para que la parcela quede en el medio
                        // del espacio libre, no detrás de la ficha.
                        const z = zoomParcela - MAXIMO_ALEJAMIENTO;
                        const centro = map.unproject(map.project(boundsParcela.getCenter(), z).add(br.subtract(tl).divideBy(2)), z);
                        map.setView(centro, z, {
                            animate: !(opciones && opciones.animate === false)
                        });
                        return;
                    }
                }
            } else {
                // Parcela sin manzana identificable (nomenclatura vacía o
                // corta): se le da igual un margen para que no quede sola.
                objetivo = boundsParcela.pad(0.35);
            }

            map.fitBounds(objetivo, {
                paddingTopLeft: tl,
                paddingBottomRight: br,
                maxZoom: 19,
                animate: !(opciones && opciones.animate === false)
            });
        }

        // ====================================================================
        // TRAZO DE LA PARCELA ELEGIDA
        // --------------------------------------------------------------------
        // Al elegir una parcela, su contorno se dibuja una vez, para que el ojo
        // la encuentre después del salto del mapa. Va en un SVG propio con un
        // único polígono: animarlo sobre el lienzo de las parcelas obligaría a
        // redibujar el plano en cada cuadro.
        // ====================================================================
        let trazo = null;
        let trazoPendiente = null;
        let lienzoTrazo = null;

        function quitarTrazo() {
            if (trazoPendiente) { map.off('moveend', trazoPendiente); trazoPendiente = null; }
            if (trazo) { trazo.remove(); trazo = null; }
        }

        function trazarContorno(capa) {
            quitarTrazo();
            if (!lienzoTrazo) {
                map.createPane('trazo');
                lienzoTrazo = L.svg({ pane: 'trazo' });
            }
            trazo = L.polygon(capa.getLatLngs(), {
                renderer: lienzoTrazo, pane: 'trazo', interactive: false, fill: false, smoothFactor: 0,
                color: ESTILO_SELECCION.color, weight: 7, className: 'trazo-parcela'
            }).addTo(map);
            const linea = trazo.getElement();
            linea.setAttribute('pathLength', '1');
            linea.addEventListener('animationend', (e) => { if (e.animationName === 'desaparece') quitarTrazo(); });
        }

        // Hay que llamarla ANTES de mover el mapa: si el encuadre no cambia,
        // Leaflet avisa que terminó dentro de la misma llamada.
        function trazarAlLlegar(capa) {
            quitarTrazo();
            if (REDUCIR_MOVIMIENTO.matches || !capa.getLatLngs) return;
            trazoPendiente = () => {
                trazoPendiente = null;
                requestAnimationFrame(() => { if (selectedLayer === capa) trazarContorno(capa); });
            };
            map.once('moveend', trazoPendiente);
        }

        // ====================================================================
        // PARCELA BAJO EL CURSOR
        // --------------------------------------------------------------------
        // El realce es un polígono suelto que va arriba del plano. Antes se le
        // cambiaba el estilo a la propia parcela, y cada vez que el cursor
        // entraba o salía de un lote había que redibujar ese pedazo del lienzo.
        // Son dos que se turnan: uno se apaga mientras el otro se enciende.
        // ====================================================================
        const realce = { lienzo: null, turnos: [], turno: 0, debajo: null, capa: null, etiqueta: null, espera: 0, x: 0, y: 0 };

        function prepararRealce() {
            const panel = map.createPane('realce');
            panel.setAttribute('data-html2canvas-ignore', 'true');
            realce.lienzo = L.svg({ pane: 'realce' });
            realce.etiqueta = document.createElement('div');
            realce.etiqueta.className = 'etiqueta-parcela';
            realce.etiqueta.setAttribute('data-html2canvas-ignore', 'true');
            realce.etiqueta.setAttribute('aria-hidden', 'true');
            map.getContainer().appendChild(realce.etiqueta);
            map.on('mousemove', (e) => {
                ({ x: realce.x, y: realce.y } = e.containerPoint);
                // Después de mover o acercar el mapa el cursor puede seguir en el
                // mismo lote, y ahí Leaflet no vuelve a avisar que entró.
                if (!realce.capa && realce.debajo && !map.dragging.moving()) encenderRealce(realce.debajo);
                if (realce.etiqueta.classList.contains('visible')) seguirConEtiqueta();
            });
            map.on('zoomstart movestart', () => apagarRealce());
        }

        function seguirConEtiqueta() {
            realce.etiqueta.style.transform = `translate(${realce.x + 14}px, ${realce.y + 18}px)`;
        }

        function encenderRealce(capa) {
            apagarRealce();
            if (!realce.lienzo) prepararRealce();
            realce.capa = capa;
            // Solo se realza lo que está en el estilo base: una selección, una
            // manzana buscada o el resultado de un filtro conservan su color.
            if (capa.options.color === ESTILO_BASE.color && capa.options.weight === ESTILO_BASE.weight) {
                realce.turno = 1 - realce.turno;
                let forma = realce.turnos[realce.turno];
                if (!forma) {
                    forma = realce.turnos[realce.turno] = L.polygon(capa.getLatLngs(), {
                        renderer: realce.lienzo, pane: 'realce', interactive: false, smoothFactor: 0, className: 'realce-parcela'
                    }).addTo(map);
                    void forma.getElement().getBoundingClientRect();
                } else forma.setLatLngs(capa.getLatLngs());
                forma.setStyle(ESTILO_HOVER);
                forma.getElement().classList.add('visible');
            }
            // El padrón se busca recién cuando el cursor se queda quieto en el
            // lote: al cruzar el mapa no se hace ninguna cuenta de más.
            if (!medicion.activa) realce.espera = setTimeout(() => {
                realce.etiqueta.innerHTML = textoDeEtiqueta(capa);
                seguirConEtiqueta();
                realce.etiqueta.classList.add('visible');
            }, 220);
        }

        function apagarRealce() {
            clearTimeout(realce.espera);
            realce.capa = null;
            for (const forma of realce.turnos) if (forma) forma.getElement().classList.remove('visible');
            if (realce.etiqueta) realce.etiqueta.classList.remove('visible');
        }

        // El mismo padrón que va a mostrar la ficha si se hace clic (ver el
        // evento click de las parcelas).
        function textoDeEtiqueta(capa) {
            const f = capa.feature;
            const punto = labelsData && labelsData.length ? getPointInLayer(capa, labelsData) : null;
            const p = punto && puntoEsDeLaParcela(punto, f, capa) ? punto.properties : {};
            const limpio = (v) => String(v || '').trim();
            if (!limpio(p.PADRON) && limpio(p.PADRON_1)) {
                let unidades = 0;
                for (let i = 1; i <= 50; i++) if (limpio(p[`PADRON_${i}`])) unidades++;
                return `<strong>Propiedad horizontal</strong><span>${unidades} ${unidades === 1 ? 'unidad' : 'unidades'}</span>`;
            }
            const padron = limpio(p.PADRON || f.properties.NRO_RENTA || f.properties.PADRON);
            return padron ? `<span>Padrón</span><strong>${escaparHtml(padron)}</strong>` : '<span>Sin padrón en el plano</span>';
        }

        // Recupera el punto exacto asociado al polígono haciendo un análisis topológico espacial
        function getPointInLayer(layer, features) {
            if (!features || features.length === 0) return null;

            const bounds = layer.getBounds();
            const geojson = layer.toGeoJSON();

            let polygonCoords = [];
            if (geojson.geometry && geojson.geometry.type === "Polygon") {
                polygonCoords = geojson.geometry.coordinates[0];
            } else if (geojson.geometry && geojson.geometry.type === "MultiPolygon") {
                polygonCoords = geojson.geometry.coordinates[0][0];
            }

            let bestMatch = null;
            let minDistance = Infinity;
            const center = bounds.getCenter();

            // Candidatos: del índice si está disponible para ESTE conjunto de
            // puntos; si no, se recorre todo como antes (red de seguridad).
            let candidatos;
            if (indicePuntos && indicePuntosOrigen === features) {
                const sw = bounds.getSouthWest();
                const ne = bounds.getNorthEast();
                const gx0 = Math.floor(sw.lng / CELDA_INDICE), gx1 = Math.floor(ne.lng / CELDA_INDICE);
                const gy0 = Math.floor(sw.lat / CELDA_INDICE), gy1 = Math.floor(ne.lat / CELDA_INDICE);

                candidatos = [];
                for (let gx = gx0; gx <= gx1; gx++) {
                    for (let gy = gy0; gy <= gy1; gy++) {
                        const celda = indicePuntos.get(gx + ':' + gy);
                        if (celda) candidatos.push(...celda);
                    }
                }
                // CRÍTICO: restaurar el orden del archivo (ver comentario arriba).
                candidatos.sort((a, b) => a.idx - b.idx);
            } else {
                candidatos = [];
                for (let idx = 0; idx < features.length; idx++) {
                    const pt = features[idx];
                    if (!pt.geometry || pt.geometry.type !== 'Point') continue;
                    candidatos.push({ idx, lng: pt.geometry.coordinates[0], lat: pt.geometry.coordinates[1], pt });
                }
            }

            for (const c of candidatos) {
                const lng = c.lng, lat = c.lat;

                // Optimizador: solo analizar puntos dentro del Bounding Box de la parcela
                if (bounds.contains(L.latLng(lat, lng))) {
                    if (polygonCoords.length > 0 && isPointInPolygon([lat, lng], polygonCoords)) {
                        return c.pt;
                    }
                    // Fallback: el más cercano al centro si el polígono es deforme
                    const dist = Math.pow(lat - center.lat, 2) + Math.pow(lng - center.lng, 2);
                    if (dist < minDistance) {
                        minDistance = dist;
                        bestMatch = c.pt;
                    }
                }
            }
            return bestMatch;
        }

        /**
         * getPointInLayer devuelve el punto más cercano cuando ninguno cae
         * adentro, y ese puede ser el de la parcela de al lado. Se acepta solo
         * si está adentro o si nombra el mismo padrón que el polígono: si no,
         * la ficha mostraría los datos de un vecino.
         */
        function puntoEsDeLaParcela(punto, feature, layer) {
            const [lng, lat] = punto.geometry.coordinates;
            if (contienePunto(layer, lat, lng)) return true;
            const propio = String(feature.properties.NRO_RENTA || feature.properties.PADRON || '').trim();
            if (!propio) return false;
            return Object.entries(punto.properties).some(([k, v]) => /^(PADRON(_\d+)?|NRO_RENTA)$/.test(k) && String(v || '').trim() === propio);
        }

        function contienePunto(layer, lat, lng) {
            const g = layer.feature.geometry;
            const poligonos = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
            return poligonos.some((p) => isPointInPolygon([lat, lng], p[0]));
        }

        /** Abre la ficha de la parcela que está en ese lugar del mapa. */
        function abrirParcelaEn(lat, lng) {
            let mejor = null, menor = Infinity;
            geojsonLayer.eachLayer((grupo) => grupo.eachLayer((l) => {
                const b = l.getBounds();
                if (!b.contains([lat, lng]) || !contienePunto(l, lat, lng)) return;
                // Si hay dos encimadas, se elige la más chica.
                const tamano = (b.getEast() - b.getWest()) * (b.getNorth() - b.getSouth());
                if (tamano < menor) { menor = tamano; mejor = l; }
            }));
            if (mejor) mejor.fire('click');
            return mejor;
        }

        function mergeProperties(polyProps, pointProps, sqlProps) {
            const merged = {};
            for (let key in polyProps) {
                if (polyProps[key] !== null && polyProps[key] !== undefined && String(polyProps[key]).trim() !== "") {
                    merged[key.toUpperCase()] = polyProps[key];
                }
            }
            for (let key in pointProps) {
                const upperKey = key.toUpperCase();
                if (pointProps[key] !== null && pointProps[key] !== undefined && String(pointProps[key]).trim() !== "") {
                    if (!merged[upperKey]) merged[upperKey] = pointProps[key];
                }
            }
            for (let key in sqlProps) {
                const upperKey = key.toUpperCase();
                if (sqlProps[key] !== null && sqlProps[key] !== undefined && String(sqlProps[key]).trim() !== "") {
                    merged[upperKey] = sqlProps[key];
                }
            }
            return merged;
        }

        function showModalLoading(title) {
            const modal = document.getElementById('parcel-modal');
            document.getElementById('modal-title').innerText = title || 'Cargando...';
            document.getElementById('modal-geo-info').innerHTML = ['SECCIÓN', 'MANZANA', 'PARCELA']
                .map((nombre) => `<div class="chip-geo"><span>${nombre}</span><strong>…</strong></div>`).join('');
            // La forma de la ficha que va a venir, para que al llegar los datos
            // no salte todo de lugar.
            const bloque = (campos) => `
                <div class="bloque" aria-hidden="true">
                    <div class="bloque-cab"></div>
                    <div class="bloque-cuerpo">${campos}</div>
                </div>`;
            const campo = '<div class="campo"></div>';
            const ancho = '<div class="campo campo-ancho"></div>';
            document.getElementById('modal-content').innerHTML = `
                <div class="espera">
                    <p class="espera-aviso" role="status">Consultando la base de datos…</p>
                    ${bloque(ancho + ancho)}
                    ${bloque(ancho + campo.repeat(6))}
                </div>
            `;
            mostrarVentana(modal);
        }

        function closeModal() {
            cerrarMenuDocumentos();
            ocultarVentana(document.getElementById('parcel-modal'));
        }

        function deseleccionarParcela() {
            quitarTrazo();
            limpiarResaltadoManzana();
            if (selectedLayer && selectedLayer.setStyle) {
                try { selectedLayer.setStyle(ESTILO_BASE); } catch (e) { /* capa ya removida */ }
            }
            selectedLayer = null;
            currentFeatureProps = null;
            closeModal();
            closePhModal();
            window.currentPHContext = null;
        }

        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape' || !selectedLayer) return;
            event.preventDefault();
            deseleccionarParcela();
        });

        function showModalData(props) {
            document.getElementById('modal-title').innerText = props.NRO_RENTA || props.PADRON || props.NOMENCLA || props.NOMENCLATURA || props.NOMENCLATU || 'S/P';

            let nomenCompleta = String(props.NOMENCLA || props.NOMENCLATURA || props.NOMENCLATU || '').trim();
            let seccionValor = props.SECCION || '-';
            let manzanaValor = props.MANZANA || '-';
            let parcelaValor = props.PARCELA_ME || props.PARCELA || '-';

            if (nomenCompleta.length >= 16) {
                seccionValor = nomenCompleta.substring(0, 4);
                manzanaValor = nomenCompleta.substring(4, 10);
                parcelaValor = nomenCompleta.substring(10, 16);
            } else {
                if (seccionValor !== '-' && /^\d+$/.test(String(seccionValor).trim())) seccionValor = String(seccionValor).trim().padStart(4, '0');
                if (manzanaValor !== '-' && /^\d+$/.test(String(manzanaValor).trim())) manzanaValor = String(manzanaValor).trim().padStart(6, '0');
                if (parcelaValor !== '-' && /^\d+$/.test(String(parcelaValor).trim())) parcelaValor = String(parcelaValor).trim().padStart(6, '0');
            }

            const chip = (etiqueta, valor) => `
                <div class="chip-geo"><span>${etiqueta}</span><strong>${valor}</strong></div>
            `;

            let htmlGeoInfo = chip('SECCIÓN', seccionValor) + chip('MANZANA', manzanaValor) + chip('PARCELA', parcelaValor);

            // Si proviene de una PH, agregamos el tag de sub-parcela
            if (props.SUBPARCELA && String(props.SUBPARCELA).trim() !== '') {
                htmlGeoInfo += `<div class="chip-geo chip-geo-ph"><span>SUB-PARC</span><strong>${props.SUBPARCELA}</strong></div>`;
            }

            document.getElementById('modal-geo-info').innerHTML = htmlGeoInfo;

            /**
             * Campo de la ficha.
             *
             * Antes cada campo ocupaba una fila entera, así que ver los ~20
             * datos de una parcela obligaba a un scroll largo. Ahora van en dos
             * columnas y los que necesitan aire (nombres, nomenclatura) se
             * marcan como anchos. Un valor ausente se muestra en gris tenue
             * para que se distinga de un dato real corto.
             */
            const campo = (etiqueta, valor, ancho) => {
                const v = (valor === null || valor === undefined) ? '' : String(valor).trim();
                const vacio = v === '' || v === '-';
                return `
                    <div class="campo${ancho ? ' campo-ancho' : ''}">
                        <span class="campo-et">${etiqueta}</span>
                        <span class="campo-vl${vacio ? ' campo-vacio' : ''}">${vacio ? 'sin dato' : v}</span>
                    </div>
                `;
            };

            const bloque = (icono, titulo, contenido) => `
                <section class="bloque">
                    <header class="bloque-cab">
                        <span class="material-icons">${icono}</span>
                        <h4>${titulo}</h4>
                    </header>
                    <div class="bloque-cuerpo">${contenido}</div>
                </section>
            `;

            /**
             * Bloque de titulares.
             *
             * Una parcela puede tener varios: condominios, sucesiones y
             * propiedad horizontal. Sobre la base real son 4.645 parcelas con
             * más de un titular (el 23,5% de las que tienen titular), y una
             * llega a 29. Antes se mostraba solamente el primero y el resto
             * desaparecía sin ningún aviso, así que una ficha de tres
             * condóminos se veía completa mostrando uno.
             *
             * Si la respuesta trae la lista (TITULARES), se listan todos. Si no
             * la trae —una versión vieja del backend, por ejemplo— se cae al
             * titular suelto de siempre, para no quedar peor que antes.
             */
            const listaTitulares = Array.isArray(props.TITULARES) && props.TITULARES.length
                ? props.TITULARES
                : (props.APELLIDO || props.NOMBRE
                    ? [{ APELLIDO: props.APELLIDO, NOMBRE: props.NOMBRE, CALLE: props.CALLE,
                         NUMERACION: props.NUMERACION, BARRIO: props.BARRIO,
                         CODIGO_POS: props.CODIGO_POS, PROVINCIA: props.PROVINCIA }]
                    : []);

            const nombreDe = (t) => [t.APELLIDO, t.NOMBRE]
                .filter(x => x && String(x).trim()).join(' ').trim();

            const domicilioDe = (t) => {
                const partes = [];
                const calle = [t.CALLE, t.NUMERACION].filter(x => x && String(x).trim()).join(' ').trim();
                if (calle) partes.push(calle);
                const unidad = [
                    t.PISO && String(t.PISO).trim() ? 'Piso ' + String(t.PISO).trim() : '',
                    t.DEPARTAMENTO && String(t.DEPARTAMENTO).trim() ? 'Dpto ' + String(t.DEPARTAMENTO).trim() : ''
                ].filter(Boolean).join(' ');
                if (unidad) partes.push(unidad);
                const loc = [t.BARRIO, t.LOCALIDAD, t.PROVINCIA]
                    .filter(x => x && String(x).trim()).join(', ');
                if (loc) partes.push(loc);
                return partes.join(' · ');
            };

            let htmlTitulares;
            if (listaTitulares.length === 0) {
                htmlTitulares = props.PH_SIN_NOMENCLATURA
                    ? '<div class="campo campo-ancho"><span class="campo-vl campo-vacio">El plano no trae la nomenclatura de esta unidad funcional, así que no se puede buscar su titular. El resto de los datos corresponde al padrón ' + (props.NRO_RENTA || props.PADRON || '—') + '.</span></div>'
                    : '<div class="campo campo-ancho"><span class="campo-vl campo-vacio">sin titular registrado</span></div>';
            } else {
                htmlTitulares = '<div class="lista-titulares">' + listaTitulares.map((t, i) => {
                    const doc = [t.TIPO_DOCUMENTO, t.DOCUMENTO]
                        .filter(x => x && String(x).trim()).join(' ').trim();
                    const dom = domicilioDe(t);
                    const nombre = nombreDe(t);
                    return `
                        <div class="titular">
                            <span class="titular-orden">${i + 1}</span>
                            <div class="titular-datos">
                                <span class="titular-nombre">${nombre || '<span class="campo-vacio">sin nombre</span>'}</span>
                                ${doc ? `<span class="titular-doc">${doc}</span>` : ''}
                                ${dom ? `<span class="titular-dom">${dom}</span>` : ''}
                            </div>
                        </div>
                    `;
                }).join('') + '</div>';
            }

            // Cuando hay más de uno conviene decirlo en el encabezado: es la
            // diferencia entre "el titular" y "uno de varios".
            const tituloTitulares = listaTitulares.length > 1
                ? `Titulares <span class="contador">${listaTitulares.length}</span>`
                : 'Titular';

            const contenedorFicha = document.getElementById('modal-content');
            // Al abrir otra parcela el contenido se reemplaza pero el scroll se
            // queda donde estaba, así que la ficha nueva aparecía empezada por
            // la mitad. Se vuelve arriba siempre.
            contenedorFicha.scrollTop = 0;

            contenedorFicha.innerHTML =
                (props._DEMO ? `
                    <div class="aviso-demo">
                        <span class="material-icons">science</span>
                        <div>
                            <strong>Datos de prueba</strong>
                            <span>No hay conexión con la base municipal. Lo que se muestra es inventado y no corresponde a ninguna parcela real.</span>
                        </div>
                    </div>
                ` : '') +

                bloque('person', tituloTitulares, htmlTitulares) +

                bloque('landscape', 'Parcela', [
                    campo('NOMENCLATURA', props.NOMENCLA || props.NOMENCLATURA || props.NOMENCLATU, true),
                    campo('NRO. RENTA', props.NRO_RENTA || props.PADRON),
                    campo('CUENTA', props.CUENTA),
                    campo('SUPERFICIE TERRENO', props.SUP_TER),
                    campo('METROS DE FRENTE', props.MET_FRENTE),
                    campo('ZONIFICACIÓN', props.ZONIFICACION || props.CONCEPTO),
                    campo('ESQ. MEDIAL', props.ESQ_MED),
                    campo('BAL. EDIFICIO', props.BAL_EDIF),
                    campo('ACTIVO', props.ACTIVO === '1' || props.ACTIVO === 1 ? 'Sí' : props.ACTIVO),
                    // Datos de propiedad horizontal: estaban en la vista y no se
                    // mostraban. Solo aparecen cuando la parcela realmente es PH.
                    (Number(props.UNIDADES_LOCATIVAS) > 1
                        ? campo('UNIDADES LOCATIVAS', props.UNIDADES_LOCATIVAS) : ''),
                    (props.PORCENTAJE_COPROPIEDAD
                        ? campo('% COPROPIEDAD', props.PORCENTAJE_COPROPIEDAD) : '')
                ].join('')) +

                bloque('place', 'Ubicación', [
                    campo('CALLE', props.CALLE1),
                    campo('NRO', props.NRO),
                    campo('BARRIO', props.BARRIO1),
                    campo('DESIG. OFICIAL', props.DESIG_OFI, true)
                ].join(''));
        }

        /**
         * Captura el mapa para la plancheta.
         *
         * Antes se capturaba #map tal cual, así que la imagen salía con los
         * controles de zoom, el selector de capas y el cartel de atribución
         * encima. En un documento que se archiva o se entrega al vecino eso es
         * ruido. Acá se ocultan esos elementos, se saca la foto y se restauran.
         */
        // Proporción (ancho / alto) del marco donde entra el mapa en la
        // plancheta. Sale de las medidas reales de la hoja A4 apaisada: el
        // marco mide unos 146 mm de ancho por 135 de alto.
        const PROPORCION_MARCO_MAPA = 146 / 135;

        async function capturarMapaLimpio() {
            quitarTrazo(); // que no salga en la plancheta
            const contenedor = document.getElementById('map');
            const aOcultar = contenedor.querySelectorAll(
                '.leaflet-control-container, .leaflet-control-zoom, .leaflet-control-attribution'
            );
            const previos = [];

            aOcultar.forEach(el => {
                previos.push([el, el.style.visibility]);
                el.style.visibility = 'hidden';
            });

            // --------------------------------------------------------------
            // El mapa en pantalla es apaisado (más o menos 2,5 de ancho por 1
            // de alto) y el marco de la plancheta es casi cuadrado. Si se
            // captura tal cual y después se encaja en el marco, hay que
            // recortarle los costados: el terreno aparece cortado.
            //
            // Por eso, antes de la foto, se le da al mapa la MISMA proporción
            // que el marco de destino y se vuelve a encuadrar. Así la imagen
            // entra entera, sin recortar nada, y la parcela queda centrada.
            //
            // El cambio dura lo que tarda la captura y se deshace enseguida;
            // mientras tanto el usuario ve el indicador de carga.
            // --------------------------------------------------------------
            const anchoPrevio = contenedor.style.width;
            const altoPrevio = contenedor.style.height;
            const alto = contenedor.offsetHeight;
            const anchoObjetivo = Math.round(alto * PROPORCION_MARCO_MAPA);

            try {
                contenedor.style.width = anchoObjetivo + 'px';
                map.invalidateSize({ animate: false });

                // Con el nuevo tamaño hay que reencuadrar: si no, la parcela
                // queda descentrada o directamente fuera de la vista.
                if (selectedLayer && selectedLayer.feature) {
                    encuadrarParcela(selectedLayer, selectedLayer.feature, { animate: false, sinPanel: true });
                }
                await new Promise(r => setTimeout(r, 900)); // que carguen los tiles

                const canvas = await html2canvas(contenedor, { useCORS: true, scale: 2, logging: false });
                return canvas.toDataURL('image/jpeg', 0.85);
            } finally {
                contenedor.style.width = anchoPrevio;
                contenedor.style.height = altoPrevio;
                map.invalidateSize({ animate: false });
                previos.forEach(([el, valor]) => { el.style.visibility = valor; });
            }
        }

        // ====================================================================
        // CONSTANCIA DE LIBRE DE DEUDA (JUZGADO DE FALTAS)
        // --------------------------------------------------------------------
        // Documento distinto de la plancheta catastral y para otro trámite:
        // certifica que el titular no registra infracciones. El texto, el orden
        // y la redacción vienen de la plantilla LIBRE__DEUDA__DE__FALTAS.docx
        // que usa la Municipalidad, así que NO se tocan: es un documento con
        // valor administrativo y tiene que salir como lo esperan en la mesa de
        // entrada.
        //
        // A diferencia de la plancheta, es solo texto: no lleva captura del
        // mapa, así que no interviene html2canvas.
        //
        // Los campos van editables a propósito (contenteditable), para que el
        // agente pueda corregir cualquier dato antes de imprimir, y el N° de
        // ticket queda en blanco porque se completa a mano.
        // ====================================================================
        const DIAS_EN_LETRAS = [
            '', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ',
            'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE',
            'VEINTIUNO', 'VEINTIDÓS', 'VEINTITRÉS', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISÉIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE', 'TREINTA', 'TREINTA Y UNO'
        ];
        const MESES_EN_LETRAS = ['ENERO','FEBRERO','MARZO','ABRIL','MAYO','JUNIO','JULIO','AGOSTO','SEPTIEMBRE','OCTUBRE','NOVIEMBRE','DICIEMBRE'];
        function diaEnLetras(dia) { return DIAS_EN_LETRAS[dia] || String(dia); }

        async function imprimirLibreDeuda() {
            if (!currentFeatureProps) return;
            closeModal();
            document.getElementById('loader').style.display = 'flex';

            try {
                const p = currentFeatureProps;
                const nomen = p.NOMENCLA || p.NOMENCLATURA || p.NOMENCLATU || 'S/N';

                // Misma descomposición de la nomenclatura que la plancheta.
                let nomenCompleta = String(nomen).trim();
                let seccionValor = p.SECCION || '-';
                let manzanaValor = p.MANZANA || '-';
                let parcelaValor = p.PARCELA_ME || p.PARCELA || '-';

                if (nomenCompleta.length >= 16) {
                    seccionValor = nomenCompleta.substring(0, 4);
                    manzanaValor = nomenCompleta.substring(4, 10);
                    parcelaValor = nomenCompleta.substring(10, 16);
                } else {
                    if (seccionValor !== '-' && /^\d+$/.test(String(seccionValor).trim())) seccionValor = String(seccionValor).trim().padStart(4, '0');
                    if (manzanaValor !== '-' && /^\d+$/.test(String(manzanaValor).trim())) manzanaValor = String(manzanaValor).trim().padStart(6, '0');
                    if (parcelaValor !== '-' && /^\d+$/.test(String(parcelaValor).trim())) parcelaValor = String(parcelaValor).trim().padStart(6, '0');
                }

                // Fecha redactada como la exige el formato protocolar:
                // "A LOS VEINTICINCO DÍAS DEL MES DE JUNIO DEL AÑO 2026".
                const hoy = new Date();
                const diaTexto = diaEnLetras(hoy.getDate());
                const mesTexto = MESES_EN_LETRAS[hoy.getMonth()];
                const anioTexto = hoy.getFullYear();

                // --------------------------------------------------------
                // De dónde salen los datos del titular.
                //
                // La lista TITULARES es la fuente buena: una parcela puede
                // tener varios condóminos. El documento, en cambio, está
                // redactado en singular ("EL/LA SR./SRA. ..."), que es como lo
                // usa el Juzgado, así que se completa con el primero y el campo
                // queda editable.
                //
                // Cuando hay más de uno se avisa EN PANTALLA, en la zona que no
                // se imprime: sin eso, la constancia saldría a nombre de un
                // solo condómino sin que nadie lo note. Es el mismo problema de
                // fondo que ya arreglamos en la ficha, y acá importa más porque
                // el papel se entrega.
                // --------------------------------------------------------
                const titulares = Array.isArray(p.TITULARES) && p.TITULARES.length
                    ? p.TITULARES
                    : (p.APELLIDO || p.NOMBRE
                        ? [{ APELLIDO: p.APELLIDO, NOMBRE: p.NOMBRE, CALLE: p.CALLE,
                             NUMERACION: p.NUMERACION, DOCUMENTO: p.DOCUMENTO }]
                        : []);
                const titular = titulares[0] || {};

                const nombreTitular = `${titular.APELLIDO || ''} ${titular.NOMBRE || ''}`.trim() || 'S/D';
                const domicilioTitular = `${titular.CALLE || 'S/D'} N° ${titular.NUMERACION || '---'}`;
                const numdocumento = `${titular.DOCUMENTO || ''}`;

                const origen = CONFIG.API_BASE || window.location.origin;

                // Escapado defensivo, igual que en la plancheta: los datos
                // vienen de la base y se insertan en HTML.
                const esc = (v) => String(v === null || v === undefined ? '' : v)
                    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

                const avisoVariosTitulares = titulares.length > 1 ? `
                    <div class="aviso-condominos no-print">
                        <b>Atención:</b> esta parcela tiene ${titulares.length} titulares registrados.
                        La constancia se completó con el primero
                        (${esc(nombreTitular)}). Si corresponde nombrar a otro, o a todos,
                        corregilo en el documento antes de imprimir: los campos se editan
                        haciendo clic.
                        <div class="lista-condominos">
                            ${titulares.map((t, i) => `<div>${i + 1}. ${esc(`${t.APELLIDO || ''} ${t.NOMBRE || ''}`.trim())}${t.DOCUMENTO ? ` — DNI ${esc(t.DOCUMENTO)}` : ''}</div>`).join('')}
                        </div>
                    </div>` : '';

                const printWindow = window.open('', '_blank');
                if (!printWindow) {
                    avisar('El navegador bloqueó la ventana del documento. Habilitá las ventanas emergentes para este sitio y volvé a intentar.', { tipo: 'error', duracion: 12000 });
                    return;
                }

                printWindow.document.write(`
<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>Libre de Deuda de Faltas - ${esc(p.NRO_RENTA || p.PADRON || '')}</title>
<style>
    /* SIN DEPENDENCIAS EXTERNAS: todo el CSS está acá, para que el documento
       se vea igual en una computadora municipal sin salida a internet.

       La redacción es la del modelo oficial (LIBRE__DEUDA__DE__FALTAS.docx)
       y no se toca: acá solo cambia la presentación. */
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 64px 16px 32px; background: #e8edf0; color: #111; font-family: Arial, Helvetica, sans-serif; }

    .barra {
        position: fixed; top: 0; left: 0; right: 0; z-index: 5; min-height: 48px; padding: 8px 16px;
        background: #064e3b; color: #fff; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;
        box-shadow: 0 2px 8px rgba(0,0,0,.2); font-size: 12px;
    }
    .barra-grupo { display: flex; gap: 8px; }
    .boton { border: 0; padding: 9px 14px; cursor: pointer; font: 700 11px Arial, sans-serif; text-transform: uppercase; letter-spacing: .04em; background: #fff; color: #064e3b; }
    .boton-borde { background: transparent; color: #fff; border: 1px solid rgba(255,255,255,.6); }

    .aviso-condominos {
        width: 210mm; max-width: 100%; margin: 0 auto 12px; background: #fef3c7; border: 1px solid #f59e0b; color: #78350f;
        padding: 10px 14px; font-size: 12px; line-height: 1.5;
    }
    .lista-condominos { margin-top: 6px; font-weight: 700; }

    .hoja {
        width: 210mm; min-height: 297mm; margin: 0 auto; padding: 18mm 22mm 20mm; background: #fff;
        box-shadow: 0 3px 14px rgba(15,23,42,.16); display: flex; flex-direction: column;
    }

    .encabezado { display: grid; grid-template-columns: 22mm 1fr 22mm; align-items: center; padding-bottom: 5mm; border-bottom: 2.5px solid #111; }
    .encabezado img { width: 20mm; height: 22mm; object-fit: contain; }
    .encabezado-texto { text-align: center; }
    .titulo-faltas { font-size: 25px; font-weight: 900; letter-spacing: .14em; text-transform: uppercase; line-height: 1.1; }
    .subtitulo-faltas { margin-top: 2mm; font-size: 12px; font-weight: 700; letter-spacing: .3em; text-transform: uppercase; color: #333; }
    .linea-fina { height: 0; border-top: .5px solid #111; margin-top: 1.2mm; }

    .franja-prueba { margin-top: 5mm; padding: 6px; border: 2px solid #b91c1c; color: #b91c1c; text-align: center; font-weight: 800; }
    .titulo-doc { margin: 12mm 0 9mm; text-align: center; font-size: 15px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; text-decoration: underline; text-underline-offset: 4px; }

    .cuerpo-parrafo { margin: 0 0 6mm; text-align: justify; text-transform: uppercase; font-size: 12.5px; line-height: 1.9; }

    /* Campos corregibles: subrayado punteado sutil, y resaltan en amarillo al
       hacer foco, para que se vea de un vistazo qué se puede editar. */
    .campo-editable { outline: none; cursor: text; font-weight: 700; border-bottom: 1px dashed #94a3b8; padding: 0 2px; }
    .campo-editable:focus { background: #fef9c3; border-bottom: 1px solid #ca8a04; }

    .observaciones { display: flex; flex-wrap: wrap; align-items: center; gap: 3mm; margin-top: 4mm; padding: 4mm 5mm; border: 1px solid #c8cdd2; background: #f8fafb; font-size: 12px; }
    .observaciones u { font-weight: 700; }
    .ticket-field { outline: none; cursor: text; font-weight: 800; border: 1px solid #111; background: #fff; padding: 2mm 4mm; min-width: 48mm; }
    .ticket-field:focus { background: #fef9c3; }
    .ticket-field:empty:before { content: attr(data-placeholder); color: #9ca3af; font-weight: 400; }

    /* Bloque de firma al pie de la hoja: cada dato con su línea para firmar. */
    .firma-block { margin-top: auto; padding-top: 20mm; display: grid; grid-template-columns: max-content 75mm; gap: 7mm 4mm; align-items: end; font-size: 12px; }
    .firma-block span { font-weight: 700; }
    .firma-block div { border-bottom: 1px solid #111; height: 6mm; }

    @media print {
        body { padding: 0; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .no-print { display: none !important; }
        .hoja { box-shadow: none; margin: 0; height: 297mm; }
        .campo-editable { border-bottom-color: transparent; }
        .observaciones { background: #fff; }
        .ticket-field:empty:before { content: ''; }
    }
    @media screen and (max-width: 840px) { .hoja { width: 100%; min-height: 0; padding: 10mm 6mm; } .aviso-condominos { width: 100%; } }
</style>
</head>
<body>
    <div class="barra no-print">
        <span>Revisá los campos editables (se resaltan al hacer clic) y completá el N° de ticket antes de imprimir.</span>
        <div class="barra-grupo">
            <button class="boton" onclick="window.print()">Imprimir / PDF</button>
            <button class="boton boton-borde" onclick="window.close()">Cerrar</button>
        </div>
    </div>

    ${avisoVariosTitulares}

    <main class="hoja">
        <div class="encabezado">
            <img src="${origen}/img/escudoMerlo.jpg" alt="Escudo de Villa de Merlo">
            <div class="encabezado-texto">
                <div class="titulo-faltas">Juzgado de Faltas</div>
                <div class="subtitulo-faltas">Villa de Merlo</div>
            </div>
            <div></div>
        </div>
        <div class="linea-fina"></div>
        ${p._DEMO ? '<div class="franja-prueba">DOCUMENTO SIN VALIDEZ. DATOS DE PRUEBA, NO CORRESPONDE A NINGUNA PARCELA REAL.</div>' : ''}

        <div class="titulo-doc">Constancia de Libre de Deuda</div>

        <p class="cuerpo-parrafo">
            POR LA PRESENTE SE DEJA CONSTANCIA QUE
            <span class="campo-editable" contenteditable="true">EL/LA SR./SRA.</span>
            <span class="campo-editable" contenteditable="true">${esc(nombreTitular)}</span>,
            D.N.I. N°<span class="campo-editable" contenteditable="true">${esc(numdocumento)}</span>,
            CON DOMICILIO EN CALLE <span class="campo-editable" contenteditable="true">${esc(domicilioTitular)}</span>,
            VILLA DE MERLO, SAN LUIS, PROPIETARIO/A DEL INMUEBLE QUE SE DESIGNA COMO SECCIÓN
            <span class="campo-editable" contenteditable="true">${esc(seccionValor)}</span>,
            MANZANA <span class="campo-editable" contenteditable="true">${esc(manzanaValor)}</span>,
            PARCELA <span class="campo-editable" contenteditable="true">${esc(parcelaValor)}</span>,
            NO REGISTRA ANTECEDENTES MOTIVADOS EN INFRACCIONES DETECTADAS POR INSPECTORES DE LA
            MUNICIPALIDAD DE LA VILLA DE MERLO, SAN LUIS. --------
        </p>

        <p class="cuerpo-parrafo">
            LA VIGENCIA DE LA CONSTANCIA SE EXTIENDE POR EL TÉRMINO DE <b>48 HORAS</b>, PARA SER
            PRESENTADOS ANTE LA AUTORIDAD MUNICIPAL REQUIRENTE; EN LA VILLA DE MERLO, SAN LUIS,
            A LOS <span class="campo-editable" contenteditable="true">${esc(diaTexto)}</span> DÍAS DEL MES DE
            <span class="campo-editable" contenteditable="true">${esc(mesTexto)}</span> DEL AÑO
            <span class="campo-editable" contenteditable="true">${esc(anioTexto)}</span>.
        </p>

        <div class="observaciones">
            <u>OBSERVACIONES:</u> N° DE TICKET DE LIBRE DE DEUDA:
            <span class="ticket-field" contenteditable="true" data-placeholder="Completar N°"></span>
        </div>

        <div class="firma-block">
            <span>Firma del solicitante:</span><div></div>
            <span>Aclaración:</span><div></div>
            <span>DNI:</span><div></div>
        </div>
    </main>
</body>
</html>
                `);
                printWindow.document.close();
            } catch (e) {
                console.error('❌ No se pudo generar el Libre de Deuda:', e);
            } finally {
                document.getElementById('loader').style.display = 'none';
            }
        }

        // ====================================================================
        // DOCUMENTOS DE LA PARCELA
        // --------------------------------------------------------------------
        // La lista del menú "Documentos" de la ficha. Para sumar un documento
        // se agrega una entrada: titulo, icono (Material Icons) y abrir(), que
        // recibe las propiedades de la parcela seleccionada.
        // ====================================================================
        const DOCUMENTOS_PARCELA = [
            { titulo: 'Libre deuda de faltas', icono: 'gavel', abrir: () => imprimirLibreDeuda() },
            { titulo: 'Certificado final de obra', icono: 'description', abrir: () => imprimirCertificadoFinalObra() },
            { titulo: 'Certificado de aprobación', icono: 'verified', abrir: (p) => abrirDocumentoDeParcela('certificado-aprobacion.html', p) }
        ];

        // Los documentos que viven en su propia página reciben la parcela por
        // la dirección (solo padrón y nomenclatura) y consultan el resto.
        function abrirDocumentoDeParcela(pagina, p) {
            const params = new URLSearchParams({
                padron: String(p.NRO_RENTA || p.PADRON || '').trim(),
                nomenclatura: String(p.NOMENCLA || p.NOMENCLATURA || p.NOMENCLATU || '').trim()
            });
            const ventana = window.open(CONFIG.url(`${pagina}?${params}`), '_blank');
            if (!ventana) avisar('El navegador bloqueó la ventana del documento. Habilitá las ventanas emergentes para este sitio y volvé a intentar.', { tipo: 'error', duracion: 12000 });
        }

        function cerrarMenuDocumentos() {
            const lista = document.getElementById('menu-documentos');
            const boton = document.getElementById('boton-documentos');
            if (lista) lista.hidden = true;
            if (boton) boton.setAttribute('aria-expanded', 'false');
        }

        moverConFlechas(document.getElementById('menu-documentos'));
        resaltarAlPasar(document.getElementById('menu-documentos'), 'button');

        function alternarMenuDocumentos(event) {
            event.stopPropagation();
            const lista = document.getElementById('menu-documentos');
            const boton = document.getElementById('boton-documentos');
            if (!lista.hidden) return cerrarMenuDocumentos();
            lista.innerHTML = '';
            DOCUMENTOS_PARCELA.forEach((doc) => {
                const item = document.createElement('button');
                item.type = 'button';
                item.setAttribute('role', 'menuitem');
                item.innerHTML = '<span class="material-icons" aria-hidden="true"></span><span></span>';
                item.firstChild.textContent = doc.icono;
                item.lastChild.textContent = doc.titulo;
                item.addEventListener('click', () => {
                    cerrarMenuDocumentos();
                    if (currentFeatureProps) doc.abrir(currentFeatureProps);
                });
                lista.appendChild(item);
            });
            lista.hidden = false;
            boton.setAttribute('aria-expanded', 'true');
            lista.firstChild.focus();
        }

        document.addEventListener('click', (e) => {
            if (!e.target.closest || !e.target.closest('.docs-menu')) cerrarMenuDocumentos();
        });
        document.addEventListener('keydown', (e) => {
            const lista = document.getElementById('menu-documentos');
            if (e.key === 'Escape' && lista && !lista.hidden) {
                e.stopImmediatePropagation();
                cerrarMenuDocumentos();
                document.getElementById('boton-documentos').focus();
            }
        }, true);

        function imprimirCertificadoFinalObra() {
            if (!currentFeatureProps) return;

            const p = currentFeatureProps;
            const esc = (v) => String(v === null || v === undefined ? '' : v)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
            const nomen = String(p.NOMENCLA || p.NOMENCLATURA || p.NOMENCLATU || '').trim();
            let seccion = p.SECCION || '-';
            let manzana = p.MANZANA || '-';
            let parcela = p.PARCELA_ME || p.PARCELA || '-';

            if (nomen.length >= 16) {
                seccion = nomen.substring(0, 4);
                manzana = nomen.substring(4, 10);
                parcela = nomen.substring(10, 16);
            } else {
                if (seccion !== '-' && /^\d+$/.test(String(seccion).trim())) seccion = String(seccion).trim().padStart(4, '0');
                if (manzana !== '-' && /^\d+$/.test(String(manzana).trim())) manzana = String(manzana).trim().padStart(6, '0');
                if (parcela !== '-' && /^\d+$/.test(String(parcela).trim())) parcela = String(parcela).trim().padStart(6, '0');
            }

            const titulares = Array.isArray(p.TITULARES) && p.TITULARES.length
                ? p.TITULARES
                : (p.APELLIDO || p.NOMBRE
                    ? [{ APELLIDO: p.APELLIDO, NOMBRE: p.NOMBRE }]
                    : []);
            const propietarios = titulares
                .map(t => [t.APELLIDO, t.NOMBRE].filter(v => v && String(v).trim()).join(' ').trim())
                .filter(Boolean);
            const propietariosHtml = propietarios.length
                ? propietarios.map((nombre, i) => `
                    <div class="propietario">
                        <span>${i === 0 ? 'Propiedad de' : 'Y de'}</span>
                        <strong>${esc(nombre)}</strong>
                    </div>`).join('')
                : '<div class="propietario"><span>Propiedad de</span><strong>—</strong></div>';
            const logoUrl = CONFIG.url('img/escudoMerlo.jpg');
            const printWindow = window.open('', '_blank');
            if (!printWindow) {
                avisar('El navegador bloqueó la ventana del certificado. Habilitá las ventanas emergentes para este sitio y volvé a intentar.', { tipo: 'error', duracion: 12000 });
                return;
            }

            printWindow.document.write(`
<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Certificado Final de Obra - ${esc(p.NRO_RENTA || p.PADRON || '')}</title>
<style>
    @page { size: B5 landscape; margin: 5mm; }
    * { box-sizing: border-box; }
    body {
        margin: 0; padding: 62px 18px 18px; color: #17212b;
        background: #e8edf0; font-family: Arial, Helvetica, sans-serif;
    }
    .acciones {
        position: fixed; top: 0; left: 0; right: 0; z-index: 2;
        min-height: 48px; padding: 8px 18px; background: #064e3b; color: #fff;
        display: flex; justify-content: space-between; align-items: center; gap: 12px;
        box-shadow: 0 2px 8px rgba(0,0,0,.2); font-size: 12px;
    }
    .acciones-grupo { display: flex; gap: 8px; }
    .boton {
        border: 0; padding: 9px 14px; cursor: pointer; font: 700 11px Arial, sans-serif;
        text-transform: uppercase; letter-spacing: .04em;
    }
    .boton-imprimir { background: #fff; color: #064e3b; }
    .boton-cerrar { background: transparent; color: #fff; border: 1px solid rgba(255,255,255,.6); }
    .certificado {
        position: relative; width: min(100%, 234mm); min-height: 160mm; margin: 0 auto;
        padding: 0 8mm 6mm; background: #fff; border: 1px solid #8b969d;
        box-shadow: 0 3px 14px rgba(15,23,42,.16); overflow: hidden; font-size: 12px;
    }
    .encabezado {
        position: relative; display: flex; align-items: center; justify-content: flex-end;
        min-height: 24mm; margin: 0 -8mm 4mm; padding: 2mm 8mm 4mm;
        overflow: hidden; background: #050707; color: #fff;
        -webkit-print-color-adjust: exact; print-color-adjust: exact;
    }
    .encabezado::before {
        content: ""; position: absolute; z-index: 0; left: 0; bottom: 0;
        width: 49%; height: 7mm; background: #00a6b8;
        clip-path: polygon(0 0, 94% 0, 100% 100%, 0 100%);
    }
    .encabezado::after {
        content: ""; position: absolute; left: 0; right: 0; bottom: 0;
        height: 1px; background: #00a6b8;
    }
    .marca {
        position: relative; z-index: 1; display: flex; align-items: center; gap: 3mm;
        width: 46%; padding-bottom: 2mm;
    }
    .marca img {
        flex: 0 0 auto; width: 17mm; height: 19mm; object-fit: contain;
        background: #fff; padding: 1mm;
        mix-blend-mode: normal; filter: none;
        -webkit-print-color-adjust: exact; print-color-adjust: exact;
    }
    .municipalidad { flex: 0 0 38mm; color: #888b8c; font-size: 12px; line-height: 1.15; }
    .municipalidad strong { display: block; font-size: inherit; }
    .separador-marca { flex: 0 0 auto; height: 11mm; border-left: 1px solid #555b5c; margin: 0 1mm; }
    .direccion { flex: 0 0 31mm; color: #888b8c; font-size: 12px; font-weight: 700; line-height: 1.15; }
    h1 {
        margin: 0 0 3mm; padding-bottom: 2mm; border-bottom: 1px solid #b7dadd;
        color: #174e5a; font-size: 12px; letter-spacing: .08em; text-align: center;
    }
    .rotulo { font-size: 12px; color: #597078; font-weight: 700; text-transform: uppercase; }
    .datos-catastrales {
        display: grid; grid-template-columns: repeat(7, minmax(0, 1fr));
        border: 1px solid #8f9da2; margin-bottom: 3mm; background: #f7fafb;
    }
    .dato-cat { min-height: 12mm; padding: 1.5mm 1mm; text-align: center; border-right: 1px solid #aeb8bb; }
    .dato-cat:last-child { border-right: 0; }
    .dato-cat .rotulo { display: block; min-height: 5mm; font-size: 12px; }
    .dato-cat strong { display: block; overflow-wrap: anywhere; font-size: 12px; }
    .dato-cat .editable.expediente { width: 100%; min-width: 0; padding: 0; border: 0; text-align: center; font-weight: 700; }
    .linea-identificacion {
        display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
        gap: 2mm 5mm; align-items: center; margin: 0 0 3mm; font-size: 12px;
        padding: 2mm 3mm; border-left: 2px solid #00a6b8; background: #f2f7f7;
    }
    .propietarios { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1mm 4mm; }
    .propietario { display: flex; align-items: baseline; gap: 2mm; min-width: 0; }
    .propietario span { flex: 0 0 auto; color: #52646b; font-size: 12px; font-weight: 700; text-transform: uppercase; }
    .propietario strong { min-width: 0; overflow-wrap: anywhere; }
    .dato-linea { display: flex; align-items: baseline; gap: 2px; min-width: 0; }
    .dato-linea strong { overflow-wrap: anywhere; }
    .texto { font-size: 12px; line-height: 1.6; text-align: justify; }
    .texto p { margin: 0 0 3mm; }
    .parrafo-titulo {
        display: block; margin-bottom: .7mm; color: #174e5a;
        font-size: 12px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase;
    }
    .editable {
        display: inline-block; vertical-align: baseline; min-width: 22mm; height: 5mm;
        padding: 0 1mm; border: 0; border-bottom: 1px dotted #647780; border-radius: 0;
        outline: none; background: transparent; color: inherit; font: inherit;
    }
    .editable:focus { background: #fef9c3; }
    .editable.nombre { min-width: 43mm; }
    .editable.libro, .editable.folio, .editable.bajo { width: 5ch; min-width: 5ch; }
    .editable.fecha { min-width: 25mm; }
    .editable.matricula { width: 5ch; min-width: 5ch; }
    .editable.unidades { width: 3ch; min-width: 3ch; }
    .editable.destino { width: calc(30mm + 20ch); min-width: calc(30mm + 20ch); }
    .editable.superficie { width: 5ch; min-width: 5ch; }
    select.editable { appearance: none; }
    input[type="date"].editable { width: 29mm; }
    input[type="date"]::-webkit-calendar-picker-indicator { display: none; }
    .firmas { display: flex; justify-content: space-between; gap: 18mm; margin: 11mm 0 3mm; }
    .firma { width: 42%; padding-top: 0; border-top: 0; text-align: center; font-size: 12px; line-height: 1.35; }
    .firma::before {
        content: ""; display: block; width: 50%; height: 16mm; margin: 0 auto 2mm;
        border-bottom: 1px solid #56636a;
    }
    .pie { border-top: 1px solid #b8c2c5; padding-top: 2mm; text-align: center; font-size: 12px; color: #52646b; }
    @media print {
        body { padding: 0; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .acciones { display: none !important; }
        .certificado, .certificado * { font-size: 11px !important; }
        .certificado { width: 100%; min-height: 0; margin: 0; padding: 0; border: 0; box-shadow: none; overflow: visible; }
        .encabezado { min-height: 20mm; margin: 0 0 2mm; padding: 1mm 3mm 2mm; }
        .marca { width: 42%; gap: 2mm; }
        .marca img { width: 15mm; height: 17mm; background: #fff; mix-blend-mode: normal; filter: none; }
        .municipalidad { flex-basis: 34mm; }
        .direccion { flex-basis: 28mm; }
        .datos-catastrales { margin-bottom: 2mm; }
        .dato-cat { min-height: 10mm; padding: 1mm .7mm; }
        .linea-identificacion { margin-bottom: 2mm; padding: 1mm 2mm; }
        .texto { line-height: 1.35; }
        .texto p { margin-bottom: 1.5mm; }
        .firmas { margin: 6mm 0 2mm; break-inside: avoid; page-break-inside: avoid; }
        .firma::before { height: 18mm; }
        .pie { padding-top: 1mm; }
        .propietarios { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .editable { background: transparent !important; }
    }
    @media screen and (max-width: 700px) {
        .acciones { align-items: flex-start; }
        .acciones > span { display: none; }
        .certificado { min-height: 0; padding: 0 20px 20px; }
        .encabezado { margin: 0 -20px 16px; }
        .marca { width: 100%; justify-content: center; gap: 10px; }
        .marca img { width: 48px; height: 52px; }
        .municipalidad, .direccion { font-size: 12px; }
        .municipalidad strong { font-size: inherit; }
        .datos-catastrales { grid-template-columns: repeat(4, minmax(0, 1fr)); }
        .dato-cat:nth-child(4) { border-right: 0; }
        .dato-cat:nth-child(n+5) { border-top: 1px solid #aeb8bb; }
        .linea-identificacion { grid-template-columns: 1fr; }
        .propietarios { grid-template-columns: 1fr; }
        .texto { line-height: 1.8; }
    }
</style>
</head>
<body>
    <div class="acciones">
        <span>Certificado listo. Para guardar como PDF, elegí <strong>Guardar como PDF</strong> en el destino de impresión.</span>
        <div class="acciones-grupo">
            <button type="button" class="boton boton-imprimir" onclick="window.print()">Imprimir / Guardar PDF</button>
            <button type="button" class="boton boton-cerrar" onclick="window.close()">Cerrar</button>
        </div>
    </div>
    <main class="certificado">
        <header class="encabezado">
            <div class="marca">
                <img src="${esc(logoUrl)}" alt="Escudo de Villa de Merlo">
                <div class="municipalidad">Municipalidad de<strong>Villa de Merlo</strong></div>
                <span class="separador-marca" aria-hidden="true"></span>
                <div class="direccion">Dirección de<br>Obras Privadas</div>
            </div>
        </header>
        <h1>CERTIFICADO DE FINAL DE OBRA</h1>
        <section class="datos-catastrales" aria-label="Datos catastrales de la parcela">
            <div class="dato-cat"><span class="rotulo">Sección</span><strong>${esc(seccion)}</strong></div>
            <div class="dato-cat"><span class="rotulo">Manzana</span><strong>${esc(manzana)}</strong></div>
            <div class="dato-cat"><span class="rotulo">Parcela</span><strong>${esc(parcela)}</strong></div>
            <div class="dato-cat"><span class="rotulo">Zona</span><strong>${esc(p.ZONIFICACION || p.CONCEPTO || '-')}</strong></div>
            <div class="dato-cat"><span class="rotulo">N° de Contribuyente</span><strong>${esc(p.CUENTA || '-')}</strong></div>
            <div class="dato-cat"><span class="rotulo">N° Padrón</span><strong>${esc(p.NRO_RENTA || p.PADRON || '-')}</strong></div>
            <div class="dato-cat"><span class="rotulo">N° Exp. digital</span><input class="editable expediente" aria-label="Número de expediente digital"></div>
        </section>
        <section class="linea-identificacion" aria-label="Titular y domicilio">
            <div class="propietarios">${propietariosHtml}</div>
            <span class="dato-linea">Ubicado en calle <strong>${esc(p.CALLE1 || '—')} ${p.NRO ? `N° ${esc(p.NRO)}` : ''}</strong></span>
        </section>
        <section class="texto">
            <p>
                <span class="parrafo-titulo">Datos profesionales y plano aprobado</span>
                Se hace constar que la Obra gestionada por el Profesional
                <input class="editable nombre" aria-label="Nombre del profesional">
                Título
                <select class="editable" aria-label="Título del profesional">
                    <option value="">Seleccionar</option>
                    <option>M.M.O.</option>
                    <option>Ing. Civil</option>
                    <option>Arquitecto</option>
                    <option>Tec. Constructor</option>
                </select>
                Matrícula N° <input class="editable matricula" aria-label="Matrícula profesional">
                en virtud del Plano
                <select class="editable" aria-label="Tipo de plano">
                    <option value="">Seleccionar</option>
                    <option>De obra nueva</option>
                    <option>Ampliación</option>
                    <option>Relevamiento</option>
                </select>.
            </p>
            <p>
                Aprobado e inscripto en Libro N° <input class="editable libro" aria-label="Número de libro de edificaciones">
                de edificaciones de la Municipalidad de Villa de Merlo, Pcia. San Luis; en FOLIO N°
                <input class="editable folio" aria-label="Folio del libro de edificaciones">
                BAJO N° <input class="editable bajo" aria-label="Bajo del libro de edificaciones">
                con Fecha <input type="date" class="editable fecha" aria-label="Fecha del libro de edificaciones">.
            </p>
            <p>
                Se encuentra terminada, de acuerdo a plano presentado y aprobado en trámite mencionado y dando
                cumplimiento a las disposiciones del reglamento y las legislaciones vigentes, reuniendo las condiciones necesarias para ser habilitadas.
            </p>
            <p>
                <span class="parrafo-titulo">Certificación de final de obra</span>
                Por lo tanto se extiende el presente Certificado, asentando trámite FINAL DE OBRA
                <select class="editable" aria-label="Estado del trámite final de obra">
                    <option value="">Seleccionar</option>
                    <option>Total</option>
                    <option>Parcial</option>
                    <option>Conforme</option>
                </select>
                de <input class="editable unidades" aria-label="Unidades funcionales"> Unidades funcionales,
                Destino <input class="editable destino" aria-label="Destino de la obra">,
                con una superficie Construida Cubierta total de
                <input class="editable superficie" aria-label="Superficie cubierta total"> M2,
                semicubierta de <input class="editable superficie" aria-label="Superficie semicubierta"> M2
                e impermeabilizada de <input class="editable superficie" aria-label="Superficie impermeabilizada"> M2.
                En Libro N° 2 de Finales de Obra, en FOLIO N°
                <input class="editable folio" aria-label="Folio del libro de finales de obra">
                BAJO N° <input class="editable bajo" aria-label="Bajo del libro de finales de obra">
                Fecha <input type="date" class="editable fecha" aria-label="Fecha del libro de finales de obra">.
            </p>
        </section>
        <section class="firmas" aria-label="Firmas municipales">
            <div class="firma">FIRMA Y ACLARACIÓN<br>Inspector de Obra<br>MUNICIPALIDAD DE VILLA DE MERLO</div>
            <div class="firma">FIRMA Y ACLARACIÓN<br>Director Obras Privadas<br>MUNICIPALIDAD DE VILLA DE MERLO</div>
        </section>
        <footer class="pie">Villa de Merlo · Provincia de San Luis</footer>
    </main>
    <script>
        document.querySelectorAll('.editable.libro, .editable.folio, .editable.bajo, .editable.superficie, .editable.destino, .editable.matricula, .editable.unidades').forEach(function (campo) {
            function ajustarAncho() {
                var anchoMinimo = campo.classList.contains('unidades') ? 3 : 5;
                campo.style.width = Math.max(anchoMinimo, campo.value.length + 3) + 'ch';
            }
            campo.addEventListener('input', ajustarAncho);
            ajustarAncho();
        });
    </script>
</body>
</html>`);
            printWindow.document.close();
        }

        async function imprimirFicha() {
            if (!currentFeatureProps) return;
            closeModal();
            document.getElementById('loader').style.display = 'flex';

            try {
                // Se espera un instante a que el modal termine de cerrarse para
                // que no aparezca su sombra en la captura.
                await new Promise(r => setTimeout(r, 250));

                // capturarMapaLimpio() se encarga de reencuadrar la parcela
                // dentro de su manzana antes de la foto, con el mapa ya puesto
                // en la proporción del marco de la plancheta.
                const imgData = await capturarMapaLimpio();

                const p = currentFeatureProps;
                const nomen = p.NOMENCLA || p.NOMENCLATURA || p.NOMENCLATU || 'S/N';

                let nomenCompleta = String(nomen).trim();
                let seccionValor = p.SECCION || '-';
                let manzanaValor = p.MANZANA || '-';
                let parcelaValor = p.PARCELA_ME || p.PARCELA || '-';

                if (nomenCompleta.length >= 16) {
                    seccionValor = nomenCompleta.substring(0, 4);
                    manzanaValor = nomenCompleta.substring(4, 10);
                    parcelaValor = nomenCompleta.substring(10, 16);
                } else {
                    if (seccionValor !== '-' && /^\d+$/.test(String(seccionValor).trim())) seccionValor = String(seccionValor).trim().padStart(4, '0');
                    if (manzanaValor !== '-' && /^\d+$/.test(String(manzanaValor).trim())) manzanaValor = String(manzanaValor).trim().padStart(6, '0');
                    if (parcelaValor !== '-' && /^\d+$/.test(String(parcelaValor).trim())) parcelaValor = String(parcelaValor).trim().padStart(6, '0');
                }

                const subparc = p.SUBPARCELA || '---';
                const padron = p.NRO_RENTA || p.PADRON || '-';
                const origen = CONFIG.API_BASE || window.location.origin;

                const ahora = new Date();
                const fechaEmision = ahora.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
                const horaEmision = ahora.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });

                // Escapado defensivo: los datos vienen de la base municipal y
                // se insertan en HTML. Sin esto, un apellido con "&" o "<"
                // rompería el documento.
                const esc = (v) => String(v === null || v === undefined ? '' : v)
                    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
                const dato = (v) => { const s = esc(v).trim(); return s === '' ? '<span class="vacio">—</span>' : s; };

                const titular = [p.APELLIDO, p.NOMBRE].map(x => esc(x || '').trim()).filter(Boolean).join(' ');

                // Un domicilio sin calle ni altura debe mostrar un solo guion,
                // no "— N.º —", que parece un dato a medias en vez de un vacio.
                const armarDomicilio = (calle, numero) => {
                    const c = esc(calle || '').trim();
                    const n = esc(numero || '').trim();
                    if (!c && !n) return '<span class="vacio">&mdash;</span>';
                    if (!n) return c;
                    if (!c) return 'N.º ' + n;
                    return c + ' &nbsp;N.º ' + n;
                };
                const domicilioInmueble = armarDomicilio(p.DIRECCION || p.CALLE1, p.NRO || p.NUMERACION || p.ALTURA);
                const domicilioPostal   = armarDomicilio(p.CALLE, p.NUMERACION);

                // ------------------------------------------------------------
                // TABLA DE TITULARES
                //
                // Se listan TODOS. Una plancheta con un solo nombre donde hay
                // tres condóminos es un documento incorrecto, y se entrega al
                // vecino. Si son muchos la tabla crece y puede pasar a una
                // segunda hoja: preferible dos hojas completas a una incompleta.
                //
                // El campo de nombre queda editable, como estaba antes, para
                // poder corregir a mano sobre el documento.
                // ------------------------------------------------------------
                const titulares = Array.isArray(p.TITULARES) && p.TITULARES.length
                    ? p.TITULARES
                    : (p.APELLIDO || p.NOMBRE
                        ? [{ APELLIDO: p.APELLIDO, NOMBRE: p.NOMBRE, CALLE: p.CALLE,
                             NUMERACION: p.NUMERACION, BARRIO: p.BARRIO,
                             CODIGO_POS: p.CODIGO_POS, PROVINCIA: p.PROVINCIA }]
                        : []);

                const tituloSeccionTitulares = titulares.length > 1
                    ? `Titulares (${titulares.length})`
                    : 'Datos del titular';

                // ------------------------------------------------------------
                // La plancheta tiene que entrar en UNA hoja.
                //
                // El alto disponible para esta tabla es fijo, así que en vez de
                // dejar que crezca y desborde, la densidad se ajusta a la
                // cantidad: con pocos titulares las filas van cómodas, con
                // muchos se compactan. Pasado cierto punto ya no se puede
                // achicar más sin volverlo ilegible, y ahí se listan los que
                // entran y se deja constancia de cuántos faltan (nunca se
                // ocultan en silencio: el aviso es parte del documento).
                // ------------------------------------------------------------
                // Los topes salen de medir el alto real del documento contra el
                // alto útil de una A4 apaisada (192 mm ≈ 726 px), no de una
                // estimación: con 12 titulares y filas compactas el contenido
                // se pasaba 158 px y saltaba a una segunda hoja.
                // Medido: con la columna de datos por encima de ~568 px la hoja
                // se parte en dos. Cada fila de titular ocupa unos 20 px, así
                // que ocho es el máximo que entra dejando lugar al resto de las
                // secciones.
                let densidad, tope;
                if (titulares.length <= 4)      { densidad = 'comoda';       tope = 4; }
                else if (titulares.length <= 6) { densidad = 'compacta';     tope = 6; }
                else                            { densidad = 'muy-compacta'; tope = 7; }

                const visibles = titulares.slice(0, tope);
                const ocultos = titulares.length - visibles.length;

                let tablaTitulares;
                if (titulares.length === 0) {
                    tablaTitulares = `
                        <table class="datos">
                            <tr>
                                <td colspan="3">
                                    <span class="et">Apellido y nombre / Razón social</span>
                                    <span class="vl editable" contenteditable="true"></span>
                                </td>
                            </tr>
                        </table>`;
                } else {
                    const filas = visibles.map((t, i) => {
                        const nombre = [t.APELLIDO, t.NOMBRE]
                            .map(x => esc(x || '').trim()).filter(Boolean).join(' ');
                        const doc = [t.TIPO_DOCUMENTO, t.DOCUMENTO]
                            .map(x => esc(x || '').trim()).filter(Boolean).join(' ');
                        const dom = armarDomicilio(t.CALLE, t.NUMERACION);
                        const lugar = [t.BARRIO, t.LOCALIDAD, t.PROVINCIA, t.CODIGO_POS]
                            .map(x => esc(x || '').trim()).filter(Boolean).join(', ');

                        // Con las filas compactas el domicilio va en una sola
                        // línea: dos líneas por titular multiplican el alto.
                        // Con densidad cómoda entra el domicilio completo en dos
                        // líneas. Compactado, se recorta a calle + número +
                        // barrio y se fuerza UNA sola línea: dos líneas por
                        // titular duplican el alto de la tabla y es lo que
                        // empujaba la plancheta a una segunda hoja.
                        const barrio = esc(t.BARRIO || '').trim();
                        const domCompleto = densidad === 'comoda'
                            ? `<span class="vl">${dom}</span>${lugar ? `<span class="sub">${lugar}</span>` : ''}`
                            : `<span class="vl una-linea">${dom}${barrio ? ' · ' + barrio : ''}</span>`;

                        return `
                            <tr>
                                <td class="col-orden">${titulares.length > 1 ? (i + 1) : ''}</td>
                                <td class="col-nombre">
                                    <span class="vl editable${densidad === 'comoda' ? '' : ' una-linea'}" contenteditable="true">${nombre || ''}</span>
                                    ${doc ? `<span class="sub">${doc}</span>` : ''}
                                </td>
                                <td class="col-domicilio">${domCompleto}</td>
                            </tr>`;
                    }).join('');

                    const aviso = ocultos > 0
                        ? `<tr class="resto">
                               <td class="col-orden"></td>
                               <td colspan="2">y ${ocultos} titular${ocultos > 1 ? 'es' : ''} más, no listado${ocultos > 1 ? 's' : ''} por espacio — consultar la ficha completa en el visor</td>
                           </tr>`
                        : '';

                    tablaTitulares = `
                        <table class="datos tabla-titulares ${densidad}">
                            <tr class="cab">
                                <td class="col-orden">${titulares.length > 1 ? '#' : ''}</td>
                                <td class="col-nombre"><span class="et">Apellido y nombre / Razón social</span></td>
                                <td class="col-domicilio"><span class="et">Domicilio postal</span></td>
                            </tr>
                            ${filas}
                            ${aviso}
                        </table>`;
                }

                const printWindow = window.open('', '_blank');
                if (!printWindow) {
                    avisar('El navegador bloqueó la ventana de la plancheta. Habilitá las ventanas emergentes para este sitio y volvé a intentar.', { tipo: 'error', duracion: 12000 });
                    return;
                }

                printWindow.document.write(`
<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>Plancheta Catastral ${esc(padron)} - Villa de Merlo</title>
<style>
    /* ================================================================
       PLANCHETA CATASTRAL - hoja A4 apaisada
       ----------------------------------------------------------------
       Sin dependencias externas: todo el estilo va acá. Antes esta
       ventana cargaba Tailwind desde un CDN, así que si la conexión
       fallaba el documento salía impreso sin ningún formato. Un
       documento que se archiva no puede depender de una descarga.
       ================================================================ */
    @page { size: A4 landscape; margin: 9mm; }

    :root {
        --tinta:      #111827;
        --tenue:      #6b7280;
        --linea:      #9ca3af;
        --linea-fina: #d1d5db;
        --institucional: #064e3b;
        --realce:     #f3f4f6;
    }

    * { box-sizing: border-box; }

    body {
        font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif;
        font-size: 9.5px;
        line-height: 1.35;
        color: var(--tinta);
        margin: 0;
        padding: 14px 16px;
        background: #fff;
    }

    /* ---------- Encabezado ---------- */
    .encabezado {
        display: flex;
        justify-content: space-between;
        align-items: stretch;
        gap: 14px;
        border-bottom: 2.5px solid var(--institucional);
        padding-bottom: 7px;
        margin-bottom: 8px;
    }
    .escudo {
        width: 54px; height: 54px;
        flex-shrink: 0;
        display: flex; align-items: center; justify-content: center;
        border: 1px solid var(--linea-fina);
        padding: 3px; background: #fff;
    }
    .escudo img { max-width: 100%; max-height: 100%; }

    .titulo-bloque { flex-grow: 1; }
    .titulo {
        font-size: 15px; font-weight: 700;
        letter-spacing: .07em; text-transform: uppercase;
        color: var(--institucional);
        margin-bottom: 2px;
    }
    .subtitulo { font-size: 8.5px; color: var(--tenue); letter-spacing: .04em; }

    .organismo { text-align: right; font-size: 8.5px; line-height: 1.45; flex-shrink: 0; }
    .organismo .fuerte { font-weight: 700; font-size: 9.5px; color: var(--tinta); }

    /* Identificación destacada: lo primero que se busca en la hoja */
    .identificacion {
        display: flex; gap: 0; margin-bottom: 8px;
        border: 1.5px solid var(--institucional);
    }
    .ident-celda {
        padding: 5px 11px;
        border-right: 1px solid var(--linea-fina);
        flex: 1;
    }
    .ident-celda:last-child { border-right: none; }
    /* EL PADRON NO LLEVA FONDO DE COLOR
       Es el dato que más se busca en la hoja, así que la primera versión lo
       destacaba con el verde institucional de fondo y el número en blanco. En
       pantalla se veía bien, pero estas planchetas se imprimen casi siempre en
       blanco y negro: ahí el verde se convierte en una mancha gris oscura y el
       número, que era blanco, queda ilegible.
       Se destaca con el tamaño y el grosor de la tipografía, que se ven igual
       en cualquier impresora y no dependen del color. */
    .ident-celda.principal { flex: 0 0 27%; }
    .ident-celda .et {
        font-size: 7px; text-transform: uppercase; letter-spacing: .11em;
        display: block; margin-bottom: 2px; color: var(--tenue);
    }
    .ident-celda .vl { font-size: 13px; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
    /* La nomenclatura tiene 22 digitos: se achica lo justo para no partirse. */
    .ident-celda.nomenclatura { flex: 0 0 24%; }
    .ident-celda.nomenclatura .vl { font-size: 11px; letter-spacing: -.01em; }
    .ident-celda.principal .vl {
        font-size: 17px; letter-spacing: .01em;
        font-weight: 800; color: var(--institucional);
    }

    /* ---------- Cuerpo en dos columnas ---------- */
    .cuerpo { display: flex; gap: 11px; align-items: flex-start; }
    .col-datos { width: 46%; flex-shrink: 0; }
    .col-mapa  { width: 54%; display: flex; flex-direction: column; }

    .seccion-titulo {
        font-size: 8px; font-weight: 700; text-transform: uppercase;
        letter-spacing: .13em; color: var(--institucional);
        margin: 5px 0 2px; padding-bottom: 2px;
        border-bottom: 1px solid var(--institucional);
    }
    .seccion-titulo:first-child { margin-top: 0; }

    /* table-layout: fixed mantiene las columnas alineadas entre filas y entre
       tablas. Sin esto cada tabla reparte el ancho según su contenido y las
       secciones quedan desalineadas entre sí. */
    table.datos { width: 100%; border-collapse: collapse; border: 1px solid var(--linea); table-layout: fixed; }
    table.datos td {
        border: 1px solid var(--linea-fina);
        padding: 4px 6px;
        vertical-align: top;
    }
    .et {
        font-size: 7px; font-weight: 600; text-transform: uppercase;
        letter-spacing: .07em; color: var(--tenue);
        display: block; margin-bottom: 1px;
    }
    .vl {
        font-size: 10.5px; font-weight: 600; color: var(--tinta);
        display: block; min-height: 13px; word-break: break-word;
    }
    .vl.numero { font-variant-numeric: tabular-nums; }
    /* Una línea con puntos suspensivos: mantiene el alto de la fila previsible */
    .vl.recorte { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .vacio { color: #c5cad3; font-weight: 400; }

    /* Campos que el operador completa a mano sobre el documento */
    .editable {
        outline: none; cursor: text;
        background: #fffdf3;
        border-bottom: 1px dashed #d6c48a;
        min-height: 13px;
    }
    .editable:focus { background: #fff9e0; }

    /* ---------- Marca de datos de prueba ----------
       Va IMPRESA, no solo en pantalla. Una plancheta de demostración se ve
       igual que una real: si alguien la imprime y la archiva sin esta franja,
       queda un documento falso circulando. Por eso se imprime en rojo, arriba
       de todo y con print-color-adjust, para que salga aunque el navegador
       intente ahorrar tinta. */
    .franja-demo {
        background: #b91c1c;
        color: #fff;
        text-align: center;
        font-size: 10px;
        font-weight: 700;
        letter-spacing: .16em;
        padding: 5px 8px;
        margin-bottom: 9px;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
    }

    /* ---------- Tabla de titulares ----------
       Una parcela puede tener uno o treinta titulares, y la plancheta tiene
       que entrar SIEMPRE en una hoja. La densidad de las filas se ajusta a la
       cantidad (clases .comoda / .compacta / .muy-compacta que pone el JS).

       table-layout: fixed es lo que mantiene las columnas alineadas: sin eso
       el navegador reparte el ancho según el contenido y cada fila queda con
       las columnas corridas respecto de la anterior. */
    .tabla-titulares { table-layout: fixed; }
    .tabla-titulares td { padding: 3px 6px; vertical-align: top; }
    .tabla-titulares tr.cab td { background: var(--realce); padding: 2px 6px; }

    .tabla-titulares .col-orden {
        width: 18px; text-align: center;
        font-size: 8.5px; font-weight: 700; color: var(--tenue);
        font-variant-numeric: tabular-nums;
    }
    .tabla-titulares .col-nombre    { width: 47%; }
    .tabla-titulares .col-domicilio { width: 47%; }

    .tabla-titulares .vl {
        font-size: 10px; min-height: 0;
        overflow-wrap: break-word;
    }
    .tabla-titulares .sub {
        display: block;
        font-size: 8px; color: var(--tenue);
        font-variant-numeric: tabular-nums;
        margin-top: 0;
        overflow-wrap: break-word;
    }

    /* Densidades: mismo diseño, distinto aire según cuántos titulares haya */
    .tabla-titulares.comoda td       { padding: 4px 6px; }
    .tabla-titulares.comoda .vl      { font-size: 10.5px; line-height: 1.3; }

    .tabla-titulares.compacta td     { padding: 2px 6px; }
    .tabla-titulares.compacta .vl    { font-size: 9.5px; line-height: 1.2; }
    .tabla-titulares.compacta .sub   { font-size: 7.5px; line-height: 1.15; }

    .tabla-titulares.muy-compacta td   { padding: 1px 5px; }
    .tabla-titulares.muy-compacta .vl  { font-size: 8.5px; line-height: 1.15; }
    .tabla-titulares.muy-compacta .sub { font-size: 7px; line-height: 1.1; }

    /* Una sola línea, recortando con puntos suspensivos si no entra.
       Garantiza que cada titular ocupe un alto fijo y previsible. */
    .tabla-titulares .una-linea {
        display: block;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    /* Aviso de los que no entraron: nunca se ocultan sin decirlo */
    .tabla-titulares tr.resto td {
        font-size: 7.5px; font-style: italic; color: var(--tenue);
        background: var(--realce); padding: 3px 6px;
    }

    /* Una fila no se parte entre dos hojas */
    .tabla-titulares tr { page-break-inside: avoid; break-inside: avoid; }

    .caja-observaciones {
        border: 1px solid var(--linea);
        min-height: 52px; padding: 5px;
    }
    .caja-observaciones div { outline: none; min-height: 42px; font-size: 9.5px; }

    /* ---------- Mapa ---------- */
    .mapa-cabecera {
        display: flex; justify-content: space-between; align-items: baseline;
        margin-bottom: 3px;
    }
    .mapa-rotulo {
        font-size: 8px; font-weight: 700; text-transform: uppercase;
        letter-spacing: .13em; color: var(--institucional);
    }
    .mapa-nota { font-size: 7.5px; color: var(--tenue); }
    .marco-mapa {
        border: 1.5px solid var(--linea);
        padding: 3px; background: #fff;
        flex-grow: 1; min-height: 330px;
    }
    /* 'contain' y no 'cover': la imagen ya viene con la proporción del marco
       (ver PROPORCION_MARCO_MAPA), así que llena el espacio sin que se recorte
       nada. Si alguna vez la proporción no coincidiera, es preferible una
       banda de aire antes que un terreno cortado. */
    .marco-mapa img { width: 100%; height: 100%; object-fit: contain; display: block; }

    .referencias {
        display: flex; gap: 13px; margin-top: 5px;
        font-size: 7.5px; color: var(--tenue); align-items: center;
    }
    .muestra { display: inline-block; width: 15px; height: 9px; margin-right: 3px; vertical-align: middle; border: 1px solid rgba(0,0,0,.35); }
    .muestra.parcela { background: rgba(245,158,11,.55); border-color: #f59e0b; }
    .muestra.manzana { background: rgba(14,165,233,.28); border-color: #0ea5e9; }

    /* ---------- Pie ---------- */
    .pie {
        margin-top: 6px; padding-top: 4px;
        border-top: 1px solid var(--linea-fina);
        display: flex; justify-content: space-between;
        font-size: 7.5px; color: var(--tenue);
    }

    /* ---------- Barra de acciones (no se imprime) ---------- */
    .acciones {
        position: fixed; top: 0; left: 0; right: 0;
        background: var(--institucional); color: #fff;
        padding: 9px 16px;
        display: flex; justify-content: space-between; align-items: center;
        box-shadow: 0 2px 9px rgba(0,0,0,.22);
        z-index: 99;
    }
    .acciones .leyenda { font-size: 11px; letter-spacing: .03em; }
    .acciones .leyenda strong { font-weight: 700; }
    .acciones .grupo { display: flex; gap: 8px; }
    .boton {
        border: none; cursor: pointer;
        padding: 7px 17px;
        font-size: 11px; font-weight: 700;
        letter-spacing: .05em; text-transform: uppercase;
        font-family: inherit;
    }
    .boton.principal { background: #fff; color: var(--institucional); }
    .boton.principal:hover { background: #d1fae5; }
    .boton.secundario { background: transparent; color: #fff; border: 1px solid rgba(255,255,255,.55); }
    .boton.secundario:hover { background: rgba(255,255,255,.14); }

    body { padding-top: 60px; }

    @media print {
        .acciones { display: none !important; }
        body { padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .editable { background: transparent; border-bottom: 1px solid var(--linea-fina); }
    }
</style>
</head>
<body>

<div class="acciones">
    <div class="leyenda">
        Plancheta lista. Para guardarla como PDF elegí <strong>Guardar como PDF</strong> en el destino de impresión.
    </div>
    <div class="grupo">
        <button class="boton principal" onclick="window.print()">Descargar / Imprimir PDF</button>
        <button class="boton secundario" onclick="window.close()">Cerrar</button>
    </div>
</div>

${p._DEMO ? `
<div class="franja-demo">
    DOCUMENTO SIN VALIDEZ &middot; DATOS DE PRUEBA &middot; NO CORRESPONDE A NINGUNA PARCELA REAL
</div>` : ''}

<div class="encabezado">
    <div class="escudo">
        <img src="${origen}/img/escudoMerlo.jpg" alt="Escudo de Villa de Merlo">
    </div>
    <div class="titulo-bloque">
        <div class="titulo">Plancheta Catastral</div>
        <div class="subtitulo">Ficha descriptiva y gráfica de la parcela</div>
    </div>
    <div class="organismo">
        <div class="fuerte">Municipalidad de Villa de Merlo</div>
        <div>Secretaría de Ordenamiento Territorial y Planificación Urbana</div>
        <div>Dirección de Catastro</div>
        <div>Provincia de San Luis</div>
    </div>
</div>

<div class="identificacion">
    <div class="ident-celda principal">
        <span class="et">Padrón / Nro. Renta</span>
        <span class="vl">${esc(padron)}</span>
    </div>
    <div class="ident-celda nomenclatura">
        <span class="et">Nomenclatura catastral</span>
        <span class="vl numero">${esc(nomen)}</span>
    </div>
    <div class="ident-celda">
        <span class="et">Sección</span>
        <span class="vl numero">${esc(seccionValor)}</span>
    </div>
    <div class="ident-celda">
        <span class="et">Manzana</span>
        <span class="vl numero">${esc(manzanaValor)}</span>
    </div>
    <div class="ident-celda">
        <span class="et">Parcela</span>
        <span class="vl numero">${esc(parcelaValor)}</span>
    </div>
</div>

<div class="cuerpo">
    <div class="col-datos">

        <div class="seccion-titulo">Datos del inmueble</div>
        <table class="datos">
            <tr>
                <td colspan="4">
                    <span class="et">Domicilio del inmueble</span>
                    <span class="vl">${domicilioInmueble}</span>
                </td>
            </tr>
            <tr>
                <td width="25%"><span class="et">Superficie terreno</span><span class="vl numero">${dato(p.SUP_TER)}${p.SUP_TER ? ' m²' : ''}</span></td>
                <td width="25%"><span class="et">Metros de frente</span><span class="vl numero">${dato(p.MET_FRENTE)}</span></td>
                <td width="25%"><span class="et">Esquina / Medial</span><span class="vl">${dato(p.ESQ_MED)}</span></td>
                <td width="25%"><span class="et">Estado edificación</span><span class="vl">${dato(p.BAL_EDIF)}</span></td>
            </tr>
            <tr>
                <td colspan="2"><span class="et">N.º de contribuyente</span><span class="vl numero">${dato(p.CUENTA)}</span></td>
                <td colspan="2"><span class="et">Designación oficial</span><span class="vl recorte">${dato(p.DESIG_OFI)}</span></td>
            </tr>
            <tr>
                <td colspan="2">
                    <span class="et">Sub-parcela (PH)</span>
                    <span class="vl editable" contenteditable="true">${esc(subparc)}</span>
                </td>
                <td colspan="2">
                    <span class="et">Plano de mensura</span>
                    <span class="vl editable" contenteditable="true">${dato(p.MENSURA)}</span>
                </td>
            </tr>
        </table>

        <div class="seccion-titulo">${tituloSeccionTitulares}</div>
        ${tablaTitulares}

        <div class="seccion-titulo">Datos de la finca</div>
        <table class="datos">
            <tr>
                <td width="50%"><span class="et">Barrio</span><span class="vl">${dato(p.BARRIO1)}</span></td>
                <td width="50%">
                    <span class="et">Contribuyente</span>
                    <span class="vl editable" contenteditable="true">${dato(p.CONTRIBUYENTE)}</span>
                </td>
            </tr>
            <tr>
                <td><span class="et">Zonificación</span><span class="vl">${dato(p.CONCEPTO || p.ZONIFICACION)}</span></td>
                <td><span class="et">Estado registral</span><span class="vl">${dato(p.ACTIVO === 1 || p.ACTIVO === '1' ? 'Activo' : p.ACTIVO)}</span></td>
            </tr>
        </table>

        <div class="seccion-titulo">Observaciones</div>
        <div class="caja-observaciones">
            <div contenteditable="true">${esc(p.OBSERVACIONES || '')}</div>
        </div>

    </div>

    <div class="col-mapa">
        <div class="mapa-cabecera">
            <span class="mapa-rotulo">Ubicación · ${esc(p.BARRIO1 || p.BARRIO || 'Villa de Merlo')}</span>
            <span class="mapa-nota">POSGAR 98 / Argentina Zona 3</span>
        </div>
        <div class="marco-mapa">
            <img src="${imgData}" alt="Croquis de ubicación de la parcela">
        </div>
        <div class="referencias">
            <span><span class="muestra parcela"></span>Parcela consultada</span>
            <span><span class="muestra manzana"></span>Manzana que la contiene</span>
        </div>
    </div>
</div>

<div class="pie">
    <span>Sistema de Información Geográfica · Dirección de Catastro · Municipalidad de Villa de Merlo</span>
    <span>Emitida el ${fechaEmision} a las ${horaEmision}</span>
</div>

</body>
</html>
                `);
                printWindow.document.close();
            } catch (e) { console.error(e); }
            finally { document.getElementById('loader').style.display = 'none'; }
        }

        function renderDynamicLabels() {
            const zoom = map.getZoom();
            const bounds = map.getBounds();

            barriosLabelsLayer.clearLayers();
            if (showBarrios && zoom >= 15) {
                // Los nombres de barrio que se pisarían con uno ya puesto no se
                // dibujan: aparecen al acercarse. Se estima la caja de cada
                // nombre en píxeles a partir de su largo.
                const ocupadas = [];
                const choca = (c) => ocupadas.some((o) => c.x1 < o.x2 && c.x2 > o.x1 && c.y1 < o.y2 && c.y2 > o.y1);
                barriosData.forEach(feature => {
                    const p = feature.properties;
                    const textValue = p.Nombre || p.NOMBRE || p.nombre || p.BARRIO || "";
                    if (textValue && feature.center) {
                        if (bounds.contains(feature.center)) {
                            const pt = map.latLngToContainerPoint(feature.center);
                            const ancho = String(textValue).length * 8.5 + 12;
                            const caja = { x1: pt.x - ancho / 2, x2: pt.x + ancho / 2, y1: pt.y - 11, y2: pt.y + 11 };
                            if (choca(caja)) return;
                            ocupadas.push(caja);
                            L.marker(feature.center, {
                                icon: L.divIcon({ className: 'barrio-label', html: `<span>${textValue}</span>`, iconSize: [0, 0] }),
                                interactive: false, pane: 'markerPane'
                            }).addTo(barriosLabelsLayer);
                        }
                    }
                });
            }

            manzanasLayer.clearLayers();
            if (showManzanas && zoom >= 15) {
                manzanasData.forEach(f => {
                    if (!f.geometry || !f.geometry.coordinates) return;
                    const coord = [f.geometry.coordinates[1], f.geometry.coordinates[0]];
                    if (bounds.contains(L.latLng(coord))) {
                        L.marker(coord, {
                            icon: L.divIcon({ className: 'manzana-label', html: `<span>${f.properties.TEXTSTRING || f.properties.MANZANA || ''}</span>`, iconSize: [0, 0] }),
                            interactive: false
                        }).addTo(manzanasLayer);
                    }
                });
            }

            labelsLayer.clearLayers();
            if (showLabels && zoom >= 16) {
                let count = 0;
                for (let f of labelsData) {
                    if (!f.geometry || !f.geometry.coordinates) continue;
                    const coord = [f.geometry.coordinates[1], f.geometry.coordinates[0]];
                    if (bounds.contains(L.latLng(coord))) {
                        const numParcela = f.properties.PARCELA || f.properties.PARCELA || f.properties.TEXTSTRING || '';
                        if (numParcela) {
                            L.marker(coord, {
                                icon: L.divIcon({ className: 'parcel-label', html: `<span>${numParcela}</span>`, iconSize: [0, 0] }),
                                interactive: false
                            }).addTo(labelsLayer);
                            count++;
                        }
                    }
                    if (count > 800) break; 
                }
            }
        }


        // Esta función procesa la ejecución contra SQL después de que el Padrón (simple o PH) ha sido resuelto.
        async function procesarParcela(padronId, nomenclaturaId, f, l, propsAdicionales, subparcela) {

            // ¿Es una sub-unidad de propiedad horizontal? subparcela trae el
            // índice (1..29) para PH, y '' para una parcela simple.
            const esSubPH = subparcela !== '' && subparcela !== null && subparcela !== undefined;
            const subSinNomenclatura = esSubPH && nomenclaturaId === "";

            // Reconstruir la nomenclatura SOLO para parcelas simples.
            //
            // En una parcela simple la nomenclatura reconstruida termina en
            // 000000 y es la suya, así que sirve de respaldo. En una sub-unidad
            // de PH, en cambio, 000000 es la parcela MADRE: reconstruirla haría
            // que el titular se busque por la nomenclatura de la madre y la
            // ficha muestre al dueño equivocado. Por eso acá se excluye el caso
            // PH: si la unidad no trajo su nomenclatura propia, se deja vacía y
            // la ficha lo aclara (ver más abajo y showModalData).
            if (nomenclaturaId === "" && !esSubPH && propsAdicionales.SECCION && propsAdicionales.MANZANA && (propsAdicionales.PARCELA_ME || propsAdicionales.PARCELA)) {
                const sec = String(propsAdicionales.SECCION).trim().toUpperCase().padStart(4, '0');
                const manz = String(propsAdicionales.MANZANA).trim().padStart(6, '0');
                const parc = String(propsAdicionales.PARCELA_ME || propsAdicionales.PARCELA).trim().padStart(6, '0');
                nomenclaturaId = `${sec}${manz}${parc}000000`;
            }

            // Hasta que lleguen los datos, que no se pueda imprimir ni compartir
            // con los de la parcela anterior.
            currentFeatureProps = null;
            showModalLoading(padronId || nomenclaturaId);

            let datosSQL = {};
            if ((padronId && padronId !== "") || (nomenclaturaId && nomenclaturaId !== "")) {
                try {
                    const params = new URLSearchParams({ padron: padronId, nomenclatura: nomenclaturaId });
                    const urlApi = CONFIG.url(`api/catastro?${params.toString()}`);
                    const response = await fetch(urlApi);
                    if (response.ok) datosSQL = await response.json();
                } catch (error) {
                    console.warn("⚠️ No se pudo consultar la base municipal (/api/catastro).", error);
                }
            }

            if (selectedLayer !== l) return;

            // Unir propiedades combinando el GeoJSON de la parcela, el Punto con datos y la respuesta SQL
            currentFeatureProps = mergeProperties(f.properties, propsAdicionales, datosSQL);
            
            // Garantizar que siempre haya nomenclatura (sección, manzana, parcela) sacándola del archivo de puntos
            if ((!currentFeatureProps.SECCION || String(currentFeatureProps.SECCION).trim() === "") && propsAdicionales.SECCION) {
                currentFeatureProps.SECCION = propsAdicionales.SECCION;
            }
            if ((!currentFeatureProps.MANZANA || String(currentFeatureProps.MANZANA).trim() === "") && propsAdicionales.MANZANA) {
                currentFeatureProps.MANZANA = propsAdicionales.MANZANA;
            }
            if ((!currentFeatureProps.PARCELA || String(currentFeatureProps.PARCELA).trim() === "") && (propsAdicionales.PARCELA_ME || propsAdicionales.PARCELA)) {
                currentFeatureProps.PARCELA = propsAdicionales.PARCELA_ME || propsAdicionales.PARCELA;
            }
            // ============================================================
            // >>> INICIO CAMBIO (fix padrón PH en modal de datos) <<<
            // ============================================================
            // FIX (Modal PH -> Modal de datos): cuando la parcela es de Propiedad
            // Horizontal y el usuario eligió una Unidad Funcional específica en el
            // modal "Selección de Unidad (PH)" (mostrarModalPH / seleccionarPH), el
            // parámetro "subparcela" llega con el índice de esa unidad (1, 2, 3...).
            // En ese caso el padrón que debe mostrarse en el modal de datos (y usarse
            // en las impresiones) es SIEMPRE el padronId elegido por el usuario, y NO
            // el que pueda venir cargado como PADRON/NRO_RENTA en el polígono físico
            // compartido (Merlo2026Parcelas-V1.json) ni en el archivo de puntos
            // general, ya que ambos representan a la parcela completa (el edificio)
            // y no a la sub-unidad puntual seleccionada. Por eso acá se fuerza
            // (sobreescribe), a diferencia del caso de parcela simple.
            //
            // Mismo problema con la NOMENCLATURA: mergeProperties() le da prioridad
            // a f.properties (el polígono físico de Merlo2026Parcelas-V1.json), que
            // trae SIEMPRE la nomenclatura de la Unidad Funcional 1 (NOMENCLAT1) fija
            // (ej: 4405000121000005000010), sin importar qué sub-parcela se eligió.
            // "nomenclaturaId" ya llega correctamente resuelto como parámetro de esta
            // función (calculado en seleccionarPH()/el click de PH explícito a partir
            // de NOMENCLAT{n}/NOMENCLA{n}), así que lo usamos para sobreescribir
            // currentFeatureProps.NOMENCLA. Como todos los puntos de lectura del
            // resto del código (showModalData, imprimirFicha, imprimirLibreDeuda)
            // consultan "NOMENCLA" antes que "NOMENCLATURA"/"NOMENCLATU", con pisar
            // NOMENCLA alcanza para que la unidad correcta se propague a todos lados.
            if (subparcela && String(subparcela).trim() !== "") {
                currentFeatureProps.NRO_RENTA = padronId;
                currentFeatureProps.PADRON = padronId;
                if (nomenclaturaId && String(nomenclaturaId).trim() !== "") {
                    currentFeatureProps.NOMENCLA = nomenclaturaId;
                }
            } else if (!currentFeatureProps.NRO_RENTA && padronId !== "") {
                // Parcela simple (no PH): comportamiento original, solo completa el
                // dato si no vino ya resuelto desde el merge de propiedades.
                currentFeatureProps.NRO_RENTA = padronId;
            }

            // ============================================================
            // >>> FIN CAMBIO (fix padrón PH en modal de datos) <<<
            // ============================================================

            // Inyectamos la sub-parcela (Si proviene de una PH)
            currentFeatureProps.SUBPARCELA = subparcela;

            // Si es una unidad de PH sin nomenclatura propia y aun así no vino
            // ningún titular, la ficha lo explica en vez de dejar el titular en
            // blanco sin motivo. (Si el backend tuviera activado el respaldo por
            // padrón y encontró titular, este flag queda en false y no se avisa.)
            const sinTitular = !currentFeatureProps.TITULARES || currentFeatureProps.TITULARES.length === 0;
            currentFeatureProps.PH_SIN_NOMENCLATURA = subSinNomenclatura && sinTitular;

            showModalData(currentFeatureProps);
            animar(document.getElementById('modal-content'), [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], 220);
            trazarAlLlegar(l);
            // Encuadre con contexto: la parcela dentro de su manzana, con las
            // calles del entorno visibles (ver encuadrarParcela).
            encuadrarParcela(l, f);
        }

        // La nomenclatura PROPIA de una sub-unidad de PH, o '' si el plano no
        // la trae. A propósito NO cae a la nomenclatura de la parcela madre:
        // el plano solo tiene columnas de nomenclatura para las sub-unidades 1
        // a 19; de la 20 en adelante no hay, y usar la de la madre haría que la
        // ficha muestre el titular equivocado. Ver procesarParcela.
        function nomenclaturaDeSub(props, i) {
            return String((props && (props['NOMENCLAT' + i] || props['NOMENCLA' + i])) || '').trim();
        }

        // Abre el modal intermedio permitiendo al usuario elegir la sub-unidad (PH)
        function mostrarModalPH(phList, f, l, propsAdicionales) {
            const phModal = document.getElementById('ph-modal');
            const container = document.getElementById('ph-list-container');
            
            let html = `<div class="grid grid-cols-2 md:grid-cols-3 gap-3">`;
            phList.forEach(ph => {
                html += `
                    <button onclick="seleccionarPH('${ph.padron}', '${ph.index}')" 
                        class="unidad-ph">
                        <span>Subparcela ${ph.index}</span>
                        <strong>${ph.padron}</strong>
                    </button>
                `;
            });
            html += `</div>`;
            
            // Guardamos el contexto actual en el objeto window para usarlo después del clic
            window.currentPHContext = { f, l, propsAdicionales };

            container.innerHTML = html;
            mostrarVentana(phModal);
        }

        window.seleccionarPH = function(padronId, subparcela) {
            closePhModal();
            const { f, l, propsAdicionales } = window.currentPHContext;
            
            /*
             * Nomenclatura PROPIA de la unidad elegida (NOMENCLATx para 1-9,
             * NOMENCLAx para 10-19). Si el plano no la trae —sub-unidades de la
             * 20 en adelante—, queda vacía a propósito: es preferible no traer
             * titular a traer el de la parcela madre o el de otra unidad.
             */
            const nomenclaturaId = nomenclaturaDeSub(propsAdicionales, subparcela);

            procesarParcela(padronId, nomenclaturaId, f, l, propsAdicionales, subparcela);
        }

        function closePhModal() {
            ocultarVentana(document.getElementById('ph-modal'));
        }

        function closeFilterModal() {
            ocultarVentana(document.getElementById('filter-table-modal'));
        }

        function abrirModalResultados(titulo, data, columnaValor, configPintado, tipoFiltro, opciones = {}) {
            document.getElementById('filter-modal-title').textContent = titulo;
            document.getElementById('filter-modal-count').innerText = data.length === 1 ? '1 registro encontrado' : `${numero(data.length)} registros encontrados`;

            const columnas = opciones.columnas || [
                { clave: 'PADRON', titulo: 'Padrón / Nro Renta' },
                { clave: 'NOMENCLA', titulo: 'Nomenclatura' },
                { clave: columnaValor, titulo: columnaValor === 'SUP_TER' ? 'Superficie (m²)' : columnaValor }
            ];
            const encabezado = document.getElementById('filter-modal-thead');
            const filaEncabezado = document.createElement('tr');
            for (const columna of columnas) {
                const celda = document.createElement('th');
                if (columna.clave === columnaValor) celda.className = 'destacada';
                celda.textContent = columna.titulo;
                filaEncabezado.appendChild(celda);
            }
            encabezado.replaceChildren(filaEncabezado);

            const tbody = document.getElementById('filter-modal-tbody');
            tbody.replaceChildren();

            if (data.length === 0) {
                const filaVacia = document.createElement('tr');
                const celdaVacia = document.createElement('td');
                celdaVacia.colSpan = columnas.length;
                celdaVacia.className = 'resultados-vacio';
                celdaVacia.innerHTML = '<span class="material-icons" aria-hidden="true">search_off</span><strong>Ninguna coincidencia</strong>Probá con menos condiciones o con un rango más amplio.';
                filaVacia.appendChild(celdaVacia);
                tbody.appendChild(filaVacia);
            } else {
                const previewData = data.slice(0, 100);
                for (const row of previewData) {
                    const fila = document.createElement('tr');
                    for (const columna of columnas) {
                        const celda = document.createElement('td');
                        if (columna.clave === columnaValor) celda.className = 'destacada';
                        const valor = row[columna.clave];
                        celda.textContent = valor == null || valor === '' ? '-' : String(valor);
                        fila.appendChild(celda);
                    }
                    tbody.appendChild(fila);
                }

                if (data.length > 100) {
                    const filaAviso = document.createElement('tr');
                    const celdaAviso = document.createElement('td');
                    celdaAviso.colSpan = columnas.length;
                    celdaAviso.className = 'resultados-mas';
                    celdaAviso.textContent = `Hay ${numero(data.length - 100)} ${opciones.nombrePlural || 'parcelas'} más que no entran en esta lista. Pintalas en el mapa para verlas todas.`;
                    filaAviso.appendChild(celdaAviso);
                    tbody.appendChild(filaAviso);
                }
            }

            // El cartel de "cargando" se apaga SIEMPRE, tanto si el pintado
            // sale bien como si falla. Antes se encendía y no se apagaba
            // nunca: aunque el pintado hubiera terminado, la pantalla quedaba
            // tapada por el cartel y el visor parecía colgado.
            const btnPaint = document.getElementById('btn-paint-map');
            btnPaint.innerHTML = `<span class="material-icons" aria-hidden="true">format_paint</span>${opciones.etiquetaPintar || 'Pintar parcelas en el mapa'}`;
            btnPaint.onclick = () => {
                closeFilterModal();
                const cartel = document.getElementById('loader');
                cartel.style.display = 'flex';

                // El pintado se hace en el siguiente ciclo para que el
                // navegador alcance a dibujar el cartel antes de ponerse a
                // trabajar. Si se hiciera acá mismo, no se vería.
                setTimeout(() => {
                    try {
                        // Al hacer la búsqueda ya se pintó este mismo resultado.
                        // Volver a pintarlo no cambia nada en pantalla y cuesta
                        // otro segundo de mapa trabado, así que solo se pinta si
                        // por algo dejó de estarlo (por ejemplo, si se limpiaron
                        // los filtros con el listado abierto).
                        if (datosPintados !== data) {
                            if (opciones.pintar) opciones.pintar(data);
                            else paintMapFromFilter(data, configPintado);
                        }
                        encuadrarPintado();
                    } catch (error) {
                        console.error('❌ No se pudieron pintar las parcelas del filtro:', error);
                    } finally {
                        cartel.style.display = 'none';
                    }
                }, 50);
            };

            mostrarVentana(document.getElementById('filter-table-modal'));
        }

        /**
         * Pinta en el mapa las parcelas que devolvió un filtro.
         *
         * Solo toca las parcelas que cambian de color: las que hay que resaltar
         * ahora -que se ubican por el índice de padrones, sin recorrer nada- y
         * las que habían quedado pintadas de la búsqueda anterior. Ver el
         * comentario del índice de padrones para el motivo.
         */
        function paintMapFromFilter(data, config) {
            const resaltado = {
                color: config.color || '#7c3aed',
                fillColor: config.fillColor || '#7c3aed',
                weight: config.weight || 2,
                fillOpacity: config.fillOpacity || 0.5
            };

            // Si por lo que sea el índice no llegó a armarse -el GeoJSON de
            // parcelas no cargó, o cambiaron los nombres de los campos-, se
            // recorre como se hacía antes. Es lento, pero pintar despacio es
            // mejor que no pintar.
            if (indicePadrones.size === 0) {
                return pintarRecorriendoTodo(data, resaltado);
            }

            limpiarPintadoFiltro();

            const pintadas = [];
            const sinDibujo = [];          // padrones que la base trae pero el plano no tiene

            for (const fila of data) {
                const clave = normalizarPadron(fila.PADRON);
                if (!clave) continue;
                const capas = indicePadrones.get(clave);
                if (!capas) { sinDibujo.push(fila.PADRON); continue; }
                for (const capa of capas) {
                    if (!capa.setStyle) continue;
                    capa.setStyle(resaltado);
                    pintadas.push(capa);
                }
            }

            parcelasPintadas = pintadas;
            ultimoPintado = { pintadas: pintadas.length, sinDibujo: sinDibujo };
            datosPintados = data;

            // Si la base devuelve parcelas que el plano no tiene dibujadas, hay
            // que decirlo: si no, el operador ve una lista de 300 resultados y
            // 280 parcelas pintadas, y no tiene forma de saber por qué faltan.
            if (sinDibujo.length > 0) {
                console.warn(
                    `⚠️ ${sinDibujo.length} parcela(s) de la búsqueda no están dibujadas en el plano ` +
                    `y por eso no se pintan. Padrones: ${sinDibujo.slice(0, 20).join(', ')}` +
                    (sinDibujo.length > 20 ? ` … y ${sinDibujo.length - 20} más` : '')
                );
            }

            return pintadas.length;
        }

        function pintarComerciosEnMapa(data, config) {
            const resaltado = {
                color: config.color,
                fillColor: config.fillColor,
                weight: config.weight,
                fillOpacity: config.fillOpacity
            };

            limpiarPintadoFiltro();

            const pintadas = [];
            const conjuntoPintadas = new Set();
            const sinDibujo = [];
            for (const comercio of data) {
                const nomenclatura = normalizarNomenclatura(comercio.NOMENCLATURA);
                if (!nomenclatura) {
                    sinDibujo.push(comercio.NOMENCLATURA || '(sin nomenclatura)');
                    continue;
                }
                const capas = indiceNomenclaturas.get(nomenclatura);
                if (!capas) {
                    sinDibujo.push(comercio.NOMENCLATURA);
                    continue;
                }
                for (const capa of capas) {
                    if (!capa.setStyle || conjuntoPintadas.has(capa)) continue;
                    capa.setStyle(resaltado);
                    conjuntoPintadas.add(capa);
                    pintadas.push(capa);
                }
            }

            parcelasPintadas = pintadas;
            ultimoPintado = { pintadas: pintadas.length, sinDibujo };
            datosPintados = data;
            return { pintadas: pintadas.length, sinDibujo };
        }

        /**
         * Camino de respaldo: recorre las capas una por una.
         *
         * OJO con el recorrido: geojsonLayer es un featureGroup que contiene la
         * capa GeoJSON, y es esa capa la que contiene las parcelas. Un
         * eachLayer directo devuelve el grupo intermedio, que no tiene
         * .feature, y rompe con "cannot read properties of undefined". Hay que
         * bajar en profundidad, igual que hace el buscador.
         */
        function pintarRecorriendoTodo(data, resaltado) {
            const padrones = new Set();
            for (const fila of data) {
                const clave = normalizarPadron(fila.PADRON);
                if (clave) padrones.add(clave);
            }

            const pintadas = [];
            geojsonLayer.eachLayer(function recorrer(capa) {
                if (capa.eachLayer) { capa.eachLayer(recorrer); return; }
                if (!capa.feature || !capa.setStyle) return;

                const renta = clavePadron(capa.feature.properties);
                if (renta && padrones.has(renta)) {
                    capa.setStyle(resaltado);
                    pintadas.push(capa);
                } else {
                    capa.setStyle(ESTILO_BASE);
                }
            });

            parcelasPintadas = pintadas;
            ultimoPintado = { pintadas: pintadas.length, sinDibujo: [] };
            datosPintados = data;
            return pintadas.length;
        }

        // ====================================================================
        // ENCUADRE DEL RESULTADO DE UN FILTRO
        // --------------------------------------------------------------------
        // POR QUE HAY UN ZOOM MINIMO
        //   Encuadrar el resultado de un filtro parece inofensivo, pero cuando
        //   las parcelas que coinciden están repartidas por todo el municipio,
        //   el encuadre tiene que alejar el mapa hasta ver Merlo entero, y a ese
        //   zoom entran en pantalla las 17.614 parcelas a la vez.
        //
        //   Medido en una computadora de escritorio, ese salto de zoom bloquea
        //   unos 150 ms contra los 50 ms del zoom normal de trabajo: el triple.
        //   Y no es por una sola vez, que se aguantaría: el mapa QUEDA en ese
        //   zoom, así que cada paneo y cada rueda del mouse siguen costando lo
        //   mismo hasta que alguien vuelva a acercarse. En las computadoras de
        //   la Municipalidad, bastante más lentas, eso es lo que se siente como
        //   que el programa se trabó.
        //
        //   Es una de las dos cosas que el botón "Pintar en Mapa" hacía de más
        //   respecto de simplemente cerrar el listado -la otra era repintar lo
        //   que ya estaba pintado-, y por eso cerrar el listado se sentía bien
        //   y el botón no.
        //
        //   Ahora se calcula de antemano a qué zoom habría que ir. Si queda por
        //   debajo del mínimo, no se encuadra: el resultado está desparramado,
        //   y en ese caso acercarse a "todo" no muestra nada útil de todas
        //   formas. El pintado ya está hecho y se ve al navegar el mapa.
        // ====================================================================
        const ZOOM_MINIMO_SEGURO = 14;

        /**
         * Muestra debajo del panel de filtros por qué el mapa puede tener menos
         * parcelas pintadas que las que dice la lista. Con la lista vacía, se
         * oculta.
         */
        function mostrarAvisosDelFiltro(avisos) {
            // Se muestran en dos lugares a propósito: en el modal de resultados,
            // que es donde el operador está parado cuando decide pintar, y en el
            // panel lateral, para que sigan a mano después de cerrarlo. El panel
            // solo se colapsa, así que por sí solo no alcanza.
            const cajas = [
                document.getElementById('filtro-avisos'),
                document.getElementById('filtro-avisos-modal')
            ].filter(Boolean);

            const vacio = !avisos || avisos.length === 0;
            const html = vacio ? '' : avisos.map((texto) => `
                <div class="flex gap-2 items-start bg-amber-50 border border-amber-300 text-amber-900
                            text-[10px] leading-snug font-semibold normal-case px-3 py-2 rounded">
                    <span class="material-icons text-[13px] leading-none mt-[1px]">info</span>
                    <span>${texto}</span>
                </div>`).join('');

            for (const caja of cajas) {
                caja.innerHTML = html;
                caja.classList.toggle('hidden', vacio);
            }
        }

        /**
         * Acerca el mapa a lo que se acaba de pintar, si se puede hacer sin
         * trabar el navegador. Devuelve true si encuadró.
         */
        function encuadrarPintado() {
            if (parcelasPintadas.length === 0) return false;
            try {
                let limites = parcelasPintadas[0].getBounds();
                for (let i = 1; i < parcelasPintadas.length; i++) {
                    limites = limites.extend(parcelasPintadas[i].getBounds());
                }

                const zoomNecesario = map.getBoundsZoom(limites, false, L.point(40, 40));
                if (zoomNecesario < ZOOM_MINIMO_SEGURO) {
                    console.log('ℹ️ El resultado abarca casi todo el municipio: se deja el mapa como está para no trabar el visor.');
                    return false;
                }

                map.fitBounds(limites, { padding: [40, 40] });
                return true;
            } catch (e) {
                console.warn('No se pudo encuadrar el resultado del filtro:', e);
                return false;
            }
        }

        // ====================================================================
        // BÚSQUEDA POR FILTROS COMBINADOS
        // --------------------------------------------------------------------
        // Antes había una función por criterio y cada una hacía su consulta por
        // separado, así que no se podían cruzar. Ahora se leen todos los campos
        // del panel, se mandan juntos, y el servidor los combina con Y.
        //
        // DE DÓNDE SALEN ESTOS DATOS
        //   La superficie, los metros de frente, el estado de la finca, la
        //   zonificación y el barrio NO están en el GeoJSON: vienen todos de la
        //   base municipal, vía /api/filtrar. El visor solo sabe la forma de
        //   cada parcela, su nomenclatura y su número de renta.
        //
        //   Por eso, sin conexión a la base, el filtrado no puede hacerse del
        //   lado del navegador ni siquiera parcialmente. Lo que se pinta con
        //   MODO_DEMO son superficies inventadas por el servidor, y por eso el
        //   resultado se marca en pantalla como datos de prueba.
        // ====================================================================

        /** Lee el panel y arma los criterios. Los campos vacíos no filtran. */
        function leerFiltros() {
            const num = (id) => {
                const v = document.getElementById(id).value.trim();
                return v === '' ? null : Number(v);
            };
            const texto = (id) => document.getElementById(id).value.trim();
            const radio = document.querySelector('input[name="filtro-edificacion"]:checked');

            return {
                supMin: num('filtro-sup-min'),
                supMax: num('filtro-sup-max'),
                frenteMin: num('filtro-frente-min'),
                frenteMax: num('filtro-frente-max'),
                edificacion: radio ? radio.value : '',
                zonificacion: texto('filtro-zonificacion'),
                barrio: texto('filtro-barrio')
            };
        }

        /** Describe los filtros activos en palabras, para el título de la tabla. */
        function describirFiltros(f) {
            const partes = [];
            if (f.supMin !== null && f.supMax !== null) partes.push(`${f.supMin} a ${f.supMax} m²`);
            else if (f.supMin !== null) partes.push(`desde ${f.supMin} m²`);
            else if (f.supMax !== null) partes.push(`hasta ${f.supMax} m²`);

            if (f.frenteMin !== null && f.frenteMax !== null) partes.push(`frente ${f.frenteMin} a ${f.frenteMax} m`);
            else if (f.frenteMin !== null) partes.push(`frente desde ${f.frenteMin} m`);
            else if (f.frenteMax !== null) partes.push(`frente hasta ${f.frenteMax} m`);

            if (f.edificacion) partes.push(f.edificacion.toLowerCase());
            if (f.zonificacion) partes.push(f.zonificacion);
            if (f.barrio) partes.push(f.barrio);

            return partes;
        }

        async function aplicarFiltros() {
            const filtros = leerFiltros();
            const activos = describirFiltros(filtros);

            // Sin ningún criterio, la consulta devolvería el padrón entero.
            if (activos.length === 0) {
                const resumen = document.getElementById('filtro-resumen');
                resumen.textContent = 'Indicá al menos un criterio de búsqueda';
                resumen.classList.remove('hidden');
                return;
            }

            // Validación de rangos: si están invertidos, se corrigen en vez de
            // devolver una lista vacía que parece un "no hay resultados".
            if (filtros.supMin !== null && filtros.supMax !== null && filtros.supMin > filtros.supMax) {
                [filtros.supMin, filtros.supMax] = [filtros.supMax, filtros.supMin];
                document.getElementById('filtro-sup-min').value = filtros.supMin;
                document.getElementById('filtro-sup-max').value = filtros.supMax;
            }
            if (filtros.frenteMin !== null && filtros.frenteMax !== null && filtros.frenteMin > filtros.frenteMax) {
                [filtros.frenteMin, filtros.frenteMax] = [filtros.frenteMax, filtros.frenteMin];
                document.getElementById('filtro-frente-min').value = filtros.frenteMin;
                document.getElementById('filtro-frente-max').value = filtros.frenteMax;
            }

            document.getElementById('loader').style.display = 'flex';

            try {
                const params = new URLSearchParams();
                for (const [clave, valor] of Object.entries(filtros)) {
                    if (valor !== null && valor !== '') params.set(clave, valor);
                }

                const respuesta = await fetch(CONFIG.url(`api/filtrar?${params.toString()}`));
                if (!respuesta.ok) {
                    const detalle = await respuesta.json().catch(() => ({}));
                    throw new Error(detalle.error || 'No se pudo consultar la base municipal.');
                }

                // ¿Vienen de la base o son datos de prueba? La superficie, el
                // frente, la zonificación y el estado de la finca SIEMPRE salen
                // de la base municipal. Cuando no hay conexión y el modo de
                // prueba está activo, el servidor los inventa y lo avisa por
                // esta cabecera. Hay que decirlo en pantalla: una superficie
                // inventada tiene exactamente la misma cara que una real.
                const sonDePrueba = respuesta.headers.get('X-Datos-De-Prueba') === 'true';

                // Si la búsqueda encontró más parcelas que el tope del
                // servidor, solo llegaron las primeras. Sin este aviso, el mapa
                // queda con parcelas sin pintar y parece un error del visor.
                const tope = respuesta.headers.get('X-Resultado-Recortado');

                const datos = await respuesta.json();

                const resumen = document.getElementById('filtro-resumen');
                resumen.textContent = datos.length === 0
                    ? 'Sin resultados para esos criterios'
                    : `${datos.length} parcela${datos.length > 1 ? 's' : ''} encontrada${datos.length > 1 ? 's' : ''}`;
                resumen.classList.remove('hidden');
                resumen.classList.toggle('resumen-demo', sonDePrueba);
                if (sonDePrueba) {
                    resumen.textContent += ' · DATOS DE PRUEBA';
                }

                document.getElementById('filtros-activos').textContent = activos.length;
                document.getElementById('filtros-activos').classList.remove('hidden');

                if (datos.length > 0) {
                    const config = { color: '#7c3aed', fillColor: '#7c3aed', weight: 2, fillOpacity: 0.45 };
                    paintMapFromFilter(datos, config);

                    // Qué pasó realmente con el pintado. Que la lista diga 300
                    // y el mapa muestre 280 tiene una explicación concreta, y el
                    // operador tiene que poder verla sin abrir la consola.
                    const avisos = [];
                    if (tope) {
                        avisos.push(`Hay más de ${tope} parcelas que cumplen los criterios: se muestran las primeras ${tope}. Achicá el rango para verlas todas.`);
                    }
                    if (ultimoPintado.sinDibujo.length > 0) {
                        avisos.push(`${ultimoPintado.sinDibujo.length} parcela${ultimoPintado.sinDibujo.length > 1 ? 's' : ''} de la lista no ${ultimoPintado.sinDibujo.length > 1 ? 'están dibujadas' : 'está dibujada'} en el plano, así que no se pinta${ultimoPintado.sinDibujo.length > 1 ? 'n' : ''}: figuran en la base pero les falta el polígono.`);
                    }
                    mostrarAvisosDelFiltro(avisos);

                    const encabezado = sonDePrueba
                        ? `⚠ DATOS DE PRUEBA — ${activos.join(' · ')}`
                        : `Búsqueda: ${activos.join(' · ')}`;
                    abrirModalResultados(encabezado, datos, 'SUP_TER', config, 'combinado');
                } else {
                    mostrarAvisosDelFiltro([]);
                }

            } catch (error) {
                console.error('❌ Error en la búsqueda por filtros:', error);
                const resumen = document.getElementById('filtro-resumen');
                resumen.textContent = error.message || 'Error al consultar';
                resumen.classList.remove('hidden');
            } finally {
                document.getElementById('loader').style.display = 'none';
            }
        }

        function limpiarFiltros() {
            ['filtro-sup-min', 'filtro-sup-max', 'filtro-frente-min', 'filtro-frente-max']
                .forEach((id) => { document.getElementById(id).value = ''; });
            document.getElementById('filtro-zonificacion').value = '';
            document.getElementById('filtro-barrio').value = '';
            const todas = document.querySelector('input[name="filtro-edificacion"][value=""]');
            if (todas) todas.checked = true;

            document.getElementById('filtro-resumen').classList.add('hidden');
            document.getElementById('filtros-activos').classList.add('hidden');
            mostrarAvisosDelFiltro([]);

            // Devuelve a su estilo normal lo que estaba resaltado. Solo eso:
            // recorrer las 17.614 parcelas para repintar las pocas que
            // cambiaron congelaba la pantalla sin motivo.
            limpiarResaltadoManzana();
            limpiarPintadoFiltro();
            if (selectedLayer && selectedLayer.setStyle) {
                try { selectedLayer.setStyle(ESTILO_BASE); } catch (e) { /* capa ya removida */ }
            }
            selectedLayer = null;
        }

        /**
         * Llena las listas de zonificación y barrio con los valores que
         * existen realmente en la base, para no tener que adivinar cómo se
         * escriben. Si la base no está disponible, las listas quedan con la
         * opción "Todas" y los demás filtros siguen funcionando.
         */
        async function cargarOpcionesFiltro() {
            try {
                const respuesta = await fetch(CONFIG.url('api/opciones'));
                if (!respuesta.ok) return;

                const opciones = await respuesta.json();
                const llenar = (id, valores) => {
                    const select = document.getElementById(id);
                    if (!select || !Array.isArray(valores)) return;
                    for (const valor of valores) {
                        const opcion = document.createElement('option');
                        opcion.value = valor;
                        opcion.textContent = valor;
                        select.appendChild(opcion);
                    }
                };

                llenar('filtro-zonificacion', opciones.zonificaciones);
                llenar('filtro-barrio', opciones.barrios);
                console.log(`🔧 Opciones de filtro cargadas: ${(opciones.zonificaciones || []).length} zonificaciones, ${(opciones.barrios || []).length} barrios.`);
            } catch (error) {
                console.warn('⚠️ No se pudieron cargar las opciones de filtro:', error);
            }
        }

        function mostrarEstadoComercio(mensaje, esError = false) {
            const resumen = document.getElementById('comercio-resumen');
            resumen.textContent = mensaje;
            resumen.classList.remove('hidden', 'text-red-700', 'text-slate-500');
            resumen.classList.add(esError ? 'text-red-700' : 'text-slate-500');
        }

        async function cargarRubrosComercio() {
            const select = document.getElementById('filtro-comercio-rubro');
            const boton = document.getElementById('buscar-comercio');
            mostrarEstadoComercio('Cargando rubros comerciales...');

            try {
                const respuesta = await fetch(CONFIG.url('api/comercios/opciones'));
                if (!respuesta.ok) {
                    const detalle = await respuesta.json().catch(() => ({}));
                    throw new Error(detalle.error || 'No se pudieron cargar los rubros comerciales.');
                }

                const opciones = await respuesta.json();
                const rubros = Array.isArray(opciones.rubros) ? opciones.rubros : [];
                select.replaceChildren(new Option('Seleccione un rubro', ''));
                for (const rubro of rubros) {
                    const opcion = document.createElement('option');
                    opcion.value = rubro;
                    opcion.textContent = rubro;
                    select.appendChild(opcion);
                }

                select.disabled = rubros.length === 0;
                boton.disabled = rubros.length === 0;
                mostrarEstadoComercio(
                    rubros.length > 0
                        ? `${rubros.length} rubros disponibles. Seleccione uno para buscar.`
                        : 'La base no devolvió rubros comerciales.'
                );
            } catch (error) {
                console.error('❌ Error al cargar los rubros comerciales:', error);
                select.replaceChildren(new Option('Rubros no disponibles', ''));
                select.disabled = true;
                boton.disabled = true;
                mostrarEstadoComercio(error.message || 'No se pudieron cargar los rubros comerciales.', true);
            }
        }

        async function buscarComercios() {
            const select = document.getElementById('filtro-comercio-rubro');
            const rubro = select.value.trim();
            if (!rubro) {
                mostrarEstadoComercio('Seleccione un rubro comercial para buscar.', true);
                return;
            }

            document.getElementById('loader').style.display = 'flex';
            try {
                const params = new URLSearchParams({ rubro });
                const respuesta = await fetch(CONFIG.url(`api/comercios?${params.toString()}`));
                if (!respuesta.ok) {
                    const detalle = await respuesta.json().catch(() => ({}));
                    throw new Error(detalle.error || 'No se pudieron consultar los comercios.');
                }

                const tope = respuesta.headers.get('X-Resultado-Recortado');
                const datos = await respuesta.json();
                const config = { color: '#ea580c', fillColor: '#ea580c', weight: 2, fillOpacity: 0.5 };
                const pintado = pintarComerciosEnMapa(datos, config);
                const avisos = [];
                if (tope) avisos.push(`La búsqueda alcanzó el límite de ${tope} resultados.`);
                if (pintado.sinDibujo.length > 0) {
                    avisos.push(`${pintado.sinDibujo.length} comercio(s) no tienen una parcela con nomenclatura coincidente en el plano.`);
                }

                mostrarEstadoComercio(
                    `${datos.length} comercio(s) encontrado(s)` +
                    (avisos.length ? ` · ${avisos.join(' ')}` : '')
                );
                mostrarAvisosDelFiltro([]);
                abrirModalResultados(
                    `Comercios · ${rubro}`,
                    datos,
                    'CTA_COMERCIO',
                    config,
                    'comercio',
                    {
                        columnas: [
                            { clave: 'NOMENCLATURA', titulo: 'Nomenclatura' },
                            { clave: 'CTA_COMERCIO', titulo: 'CTA Comercio' },
                            { clave: 'CODIGO_RUBRO', titulo: 'Código rubro' },
                            { clave: 'RUBRO', titulo: 'Rubro' }
                        ],
                        nombrePlural: 'comercios',
                        etiquetaPintar: 'Pintar comercios en el mapa',
                        pintar: (resultados) => pintarComerciosEnMapa(resultados, config)
                    }
                );
            } catch (error) {
                console.error('❌ Error en la búsqueda de comercios:', error);
                mostrarEstadoComercio(error.message || 'No se pudieron consultar los comercios.', true);
            } finally {
                document.getElementById('loader').style.display = 'none';
            }
        }

        function limpiarBusquedaComercio() {
            document.getElementById('filtro-comercio-rubro').value = '';
            document.getElementById('comercio-resumen').classList.add('hidden');
            closeFilterModal();
            mostrarAvisosDelFiltro([]);
            limpiarResaltadoManzana();
            limpiarPintadoFiltro();
            if (selectedLayer && selectedLayer.setStyle) {
                try { selectedLayer.setStyle(ESTILO_BASE); } catch (e) { /* capa ya removida */ }
            }
            selectedLayer = null;
        }

        function mostrarEstadoInforme(mensaje, esError = false) {
            const resumen = document.getElementById('informe-resumen');
            resumen.textContent = mensaje;
            resumen.classList.remove('hidden', 'text-red-700', 'text-slate-500');
            resumen.classList.add(esError ? 'text-red-700' : 'text-slate-500');
        }

        function limitesGeoJson(geometry) {
            const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
            const recorrer = (coordinates) => {
                if (!Array.isArray(coordinates)) return;
                if (typeof coordinates[0] === 'number' && typeof coordinates[1] === 'number') {
                    bounds.minX = Math.min(bounds.minX, coordinates[0]);
                    bounds.minY = Math.min(bounds.minY, coordinates[1]);
                    bounds.maxX = Math.max(bounds.maxX, coordinates[0]);
                    bounds.maxY = Math.max(bounds.maxY, coordinates[1]);
                    return;
                }
                for (const coordinate of coordinates) recorrer(coordinate);
            };
            recorrer(geometry && geometry.coordinates);
            return bounds;
        }

        function puntoEnGeometriaGeoJson(punto, geometry) {
            const poligonos = geometry && geometry.type === 'Polygon'
                ? [geometry.coordinates]
                : geometry && geometry.type === 'MultiPolygon'
                    ? geometry.coordinates
                    : [];

            for (const anillos of poligonos) {
                if (!anillos.length || !isPointInPolygon([punto[1], punto[0]], anillos[0])) continue;
                if (!anillos.slice(1).some((hueco) => isPointInPolygon([punto[1], punto[0]], hueco))) {
                    return true;
                }
            }
            return false;
        }

        function obtenerCapasParcelarias() {
            const parcelas = [];
            const recorrer = (grupo) => {
                grupo.eachLayer((layer) => {
                    if (layer.feature && layer.feature.geometry) {
                        parcelas.push(layer);
                    } else if (typeof layer.eachLayer === 'function') {
                        recorrer(layer);
                    }
                });
            };
            recorrer(geojsonLayer);
            return parcelas;
        }

        function calcularDatosInformeParcelario() {
            const puntosPorNomenclatura = new Map();
            const puntosPorPadron = new Map();
            const gruposPH = new Set();
            const unidadesPH = new Set();

            for (let indice = 0; indice < labelsData.length; indice++) {
                const feature = labelsData[indice];
                const props = feature.properties || {};
                const nomenclatura = normalizarNomenclatura(props.NOMENCLATU || '');
                const coordinates = feature.geometry && feature.geometry.type === 'Point'
                    ? feature.geometry.coordinates
                    : null;
                if (nomenclatura && coordinates && !puntosPorNomenclatura.has(nomenclatura)) {
                    puntosPorNomenclatura.set(nomenclatura, coordinates);
                }
                const clavePadron = normalizarPadron(props.PADRON || '');
                if (clavePadron && coordinates && !puntosPorPadron.has(clavePadron)) {
                    puntosPorPadron.set(clavePadron, coordinates);
                }

                const padronesSecundarios = [];
                for (let unidad = 2; unidad <= 30; unidad++) {
                    const padron = String(props[`PADRON_${unidad}`] || '').trim();
                    if (padron) padronesSecundarios.push(padron);
                }
                if (!padronesSecundarios.length) continue;

                const padronesUnidad = [];
                for (let unidad = 1; unidad <= 30; unidad++) {
                    const padron = String(props[`PADRON_${unidad}`] || '').trim();
                    if (!padron) continue;
                    padronesUnidad.push(normalizarPadron(padron));
                    unidadesPH.add(normalizarPadron(padron));
                }
                const claveGrupo = nomenclatura ||
                    padronesUnidad.slice().sort().join('|') ||
                    `feature-${indice}`;
                gruposPH.add(claveGrupo);
            }

            const barrios = barriosData
                .map((feature) => ({
                    nombre: String((feature.properties || {}).Nombre || '').trim(),
                    geometry: feature.geometry,
                    bounds: limitesGeoJson(feature.geometry)
                }))
                .filter((barrio) => barrio.nombre && Number.isFinite(barrio.bounds.minX));
            if (barrios.length === 0) {
                throw new Error('No se cargaron los límites de barrios. No se puede agrupar el informe.');
            }

            const grupos = new Map(barrios.map((barrio) => [
                barrio.nombre,
                { nombre: barrio.nombre, cantidad: 0, parcelas: [], unidadesPH: new Set() }
            ]));
            const barrioParaPunto = (punto) => {
                if (!punto) return '';
                return (barrios.find((barrio) => {
                    const bounds = barrio.bounds;
                    return punto[0] >= bounds.minX && punto[0] <= bounds.maxX &&
                        punto[1] >= bounds.minY && punto[1] <= bounds.maxY &&
                        puntoEnGeometriaGeoJson(punto, barrio.geometry);
                }) || {}).nombre || '';
            };
            const unidadesPHAsignadas = new Set();
            for (const feature of labelsData) {
                const props = feature.properties || {};
                let tieneUnidadesPH = false;
                for (let unidad = 2; unidad <= 30; unidad++) {
                    if (String(props[`PADRON_${unidad}`] || '').trim()) {
                        tieneUnidadesPH = true;
                        break;
                    }
                }
                if (!tieneUnidadesPH) continue;

                const punto = feature.geometry && feature.geometry.type === 'Point'
                    ? feature.geometry.coordinates
                    : null;
                const nombreBarrio = barrioParaPunto(punto);
                const claveBarrio = nombreBarrio || 'Sin barrio asignado';
                if (!grupos.has(claveBarrio)) {
                    grupos.set(claveBarrio, { nombre: claveBarrio, cantidad: 0, parcelas: [], unidadesPH: new Set() });
                }

                for (let unidad = 1; unidad <= 30; unidad++) {
                    const padron = normalizarPadron(props[`PADRON_${unidad}`] || '');
                    if (!padron || unidadesPHAsignadas.has(padron)) continue;
                    unidadesPHAsignadas.add(padron);
                    grupos.get(claveBarrio).unidadesPH.add(padron);
                }
            }
            let sinNomenclatura = 0;
            const parcelas = obtenerCapasParcelarias();
            if (parcelas.length === 0) {
                throw new Error('No se cargaron los polígonos de parcelas. No se puede generar el informe.');
            }
            const parcelasInforme = [];

            for (const layer of parcelas) {
                const feature = layer.feature;
                const props = feature && feature.properties ? feature.properties : {};
                const nomenclaturaOriginal = String(props.NOMENCLA || '').trim();
                const nomenclatura = normalizarNomenclatura(nomenclaturaOriginal);
                const padron = String(props.NRO_RENTA || '').trim();
                let punto = nomenclatura ? puntosPorNomenclatura.get(nomenclatura) : null;
                if (!punto && padron) punto = puntosPorPadron.get(normalizarPadron(padron));

                if (!punto && layer.getBounds) {
                    const centro = layer.getBounds().getCenter();
                    punto = [centro.lng, centro.lat];
                }
                if (!nomenclaturaOriginal) sinNomenclatura++;

                const nombreBarrio = barrioParaPunto(punto);
                const claveBarrio = nombreBarrio || 'Sin barrio asignado';
                if (!grupos.has(claveBarrio)) {
                    grupos.set(claveBarrio, { nombre: claveBarrio, cantidad: 0, parcelas: [], unidadesPH: new Set() });
                }
                const grupo = grupos.get(claveBarrio);
                grupo.cantidad++;
                parcelasInforme.push({ layer, padron, barrio: claveBarrio });
                if (padron && nomenclaturaOriginal) {
                    grupo.parcelas.push({ padron, nomenclatura: nomenclaturaOriginal });
                }
            }

            return {
                totalParcelas: parcelas.length,
                parcelasConPH: gruposPH.size,
                unidadesPH: unidadesPH.size,
                sinNomenclatura,
                parcelas: parcelasInforme,
                grupos: [...grupos.values()]
                    .filter((grupo) => grupo.cantidad > 0 || grupo.unidadesPH.size > 0)
                    .map((grupo) => ({ ...grupo, unidadesPH: grupo.unidadesPH.size }))
                    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
            };
        }

        function crearIndiceEstadosEdificacionInforme(registros) {
            if (!Array.isArray(registros)) {
                throw new Error('La respuesta de estados de edificación no tiene un formato válido.');
            }

            const estados = new Map();
            const padronesEnConflicto = new Set();
            for (const registro of registros) {
                const padron = normalizarPadron(registro.PADRON);
                const estado = String(registro.BAL_EDIF || '')
                    .normalize('NFD')
                    .replace(/[\u0300-\u036f]/g, '')
                    .trim()
                    .toUpperCase();
                if (!padron || !['BALDIO', 'EDIFICADO'].includes(estado)) continue;
                if (estados.has(padron) && estados.get(padron) !== estado) {
                    padronesEnConflicto.add(padron);
                    continue;
                }
                estados.set(padron, estado);
            }
            for (const padron of padronesEnConflicto) estados.delete(padron);
            return estados;
        }

        function aplicarEstadosEdificacionInforme(informe, estados) {
            const grupos = new Map();
            for (const grupo of informe.grupos) {
                grupo.parcelasBaldias = 0;
                grupo.parcelasEdificadas = 0;
                grupo.parcelasSinClasificar = 0;
                grupos.set(grupo.nombre, grupo);
            }

            for (const parcela of informe.parcelas) {
                const grupo = grupos.get(parcela.barrio);
                if (!grupo) continue;
                const estado = estados.get(normalizarPadron(parcela.padron));
                if (estado === 'BALDIO') {
                    grupo.parcelasBaldias++;
                } else if (estado === 'EDIFICADO') {
                    grupo.parcelasEdificadas++;
                } else {
                    grupo.parcelasSinClasificar++;
                }
            }

            informe.totalBaldias = informe.grupos.reduce((total, grupo) => total + grupo.parcelasBaldias, 0);
            informe.totalEdificadas = informe.grupos.reduce((total, grupo) => total + grupo.parcelasEdificadas, 0);
            informe.totalSinClasificar = informe.grupos.reduce((total, grupo) => total + grupo.parcelasSinClasificar, 0);
        }

        const COLORES_SUPERFICIE_INFORME = [
            '#73c2e4', '#a6d9e8', '#c8e7dc', '#e3edbd', '#fff0a8',
            '#f8d68b', '#f4b77a', '#ed9281', '#dc6b78'
        ];
        const COLORES_EDIFICACION_INFORME = {
            BALDIO: '#f4b740',
            EDIFICADO: '#4f81bd'
        };

        function obtenerRangosSuperficieInforme() {
            const rangos = [];
            for (let indice = 1; indice <= COLORES_SUPERFICIE_INFORME.length; indice++) {
                const campo = document.getElementById(`informe-rango-${indice}`);
                const texto = campo.value.trim();
                const coincidencia = texto.match(/^(<|>)?\s*(\d+(?:[.,]\d+)?)\s*(?:-\s*(\d+(?:[.,]\d+)?))?$/);
                if (!coincidencia) {
                    throw new Error(`El rango del grupo ${indice} no es válido. Use, por ejemplo, "0 - 300", "< 350" o "> 10000".`);
                }

                const numero = (valor) => Number(valor.replace(',', '.'));
                const operador = coincidencia[1] || '';
                const primero = numero(coincidencia[2]);
                const segundo = coincidencia[3] ? numero(coincidencia[3]) : null;
                let rango;
                if (operador === '<' && segundo === null) {
                    rango = { indice: indice - 1, etiqueta: texto, minimo: null, maximo: primero, minimoExclusivo: false, maximoInclusivo: false };
                } else if (operador === '>' && segundo === null) {
                    rango = { indice: indice - 1, etiqueta: texto, minimo: primero, maximo: null, minimoExclusivo: true, maximoInclusivo: false };
                } else if (!operador && segundo !== null && primero < segundo) {
                    rango = { indice: indice - 1, etiqueta: texto, minimo: primero, maximo: segundo, minimoExclusivo: false, maximoInclusivo: false };
                } else {
                    throw new Error(`El rango del grupo ${indice} debe tener un límite válido y, si tiene dos, el primero debe ser menor que el segundo.`);
                }
                if ((rango.minimo !== null && (!Number.isFinite(rango.minimo) || rango.minimo < 0)) ||
                    (rango.maximo !== null && (!Number.isFinite(rango.maximo) || rango.maximo <= 0))) {
                    throw new Error(`El rango del grupo ${indice} debe usar superficies numéricas no negativas.`);
                }
                rangos.push(rango);
            }

            for (let primero = 0; primero < rangos.length; primero++) {
                for (let segundo = primero + 1; segundo < rangos.length; segundo++) {
                    const a = rangos[primero];
                    const b = rangos[segundo];
                    const limiteInferior = Math.max(a.minimo === null ? -Infinity : a.minimo, b.minimo === null ? -Infinity : b.minimo);
                    const limiteSuperior = Math.min(a.maximo === null ? Infinity : a.maximo, b.maximo === null ? Infinity : b.maximo);
                    const incluyeLimite = (rango, valor) =>
                        (rango.minimo === null || valor > rango.minimo || (valor === rango.minimo && !rango.minimoExclusivo)) &&
                        (rango.maximo === null || valor < rango.maximo || (valor === rango.maximo && rango.maximoInclusivo));
                    if (limiteInferior < limiteSuperior ||
                        (limiteInferior === limiteSuperior && incluyeLimite(a, limiteInferior) && incluyeLimite(b, limiteInferior))) {
                        throw new Error(`Los grupos ${primero + 1} y ${segundo + 1} se superponen. Ajuste sus límites para que cada parcela pertenezca a un solo grupo.`);
                    }
                }
            }

            const ordenados = rangos.slice().sort((a, b) =>
                (a.minimo === null ? -Infinity : a.minimo) - (b.minimo === null ? -Infinity : b.minimo)
            );
            for (let indice = 0; indice < ordenados.length - 1; indice++) {
                const actual = ordenados[indice];
                const siguiente = ordenados[indice + 1];
                if (actual.maximo !== null && siguiente.minimoExclusivo && actual.maximo === siguiente.minimo) {
                    actual.maximoInclusivo = true;
                }
            }
            return rangos;
        }

        function rangoSuperficieCoincidente(superficie, rangos) {
            const valor = Number(superficie);
            if (!Number.isFinite(valor)) return null;
            return rangos.find((rango) =>
                (rango.minimo === null || (rango.minimoExclusivo ? valor > rango.minimo : valor >= rango.minimo)) &&
                (rango.maximo === null || (rango.maximoInclusivo ? valor <= rango.maximo : valor < rango.maximo))
            ) || null;
        }

        function dibujarMapaInformeParcelario(parcelas, superficies, rangos, clasificacionEdificacion = null) {
            const geometriaEjido = ejidoData.map((feature) => feature.geometry).filter(Boolean);
            const geometriasParcelas = parcelas.map((layer) => layer.feature && layer.feature.geometry).filter(Boolean);
            const geometrias = geometriaEjido.concat(geometriasParcelas);
            const limites = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
            const limitesLatitud = { minimo: Infinity, maximo: -Infinity };
            const visitarCoordenadas = (geometry, callback) => {
                const visitar = (coordenadas) => {
                    if (!Array.isArray(coordenadas)) return;
                    if (typeof coordenadas[0] === 'number' && typeof coordenadas[1] === 'number') {
                        callback(coordenadas);
                        return;
                    }
                    for (const coordenada of coordenadas) visitar(coordenada);
                };
                if (geometry) visitar(geometry.coordinates);
            };
            for (const geometry of geometrias) {
                visitarCoordenadas(geometry, (coordenada) => {
                    limitesLatitud.minimo = Math.min(limitesLatitud.minimo, coordenada[1]);
                    limitesLatitud.maximo = Math.max(limitesLatitud.maximo, coordenada[1]);
                });
            }
            if (!Number.isFinite(limitesLatitud.minimo) || !Number.isFinite(limitesLatitud.maximo)) {
                throw new Error('No se encontraron límites geográficos para dibujar el plano.');
            }
            const latitudCentral = (limitesLatitud.minimo + limitesLatitud.maximo) / 2 * Math.PI / 180;
            const proyectar = (coordenada) => {
                const longitud = coordenada[0] * Math.PI / 180;
                const latitud = coordenada[1] * Math.PI / 180;
                return [6378137 * longitud * Math.cos(latitudCentral), 6378137 * latitud];
            };
            for (const geometry of geometrias) {
                visitarCoordenadas(geometry, (coordenada) => {
                    const punto = proyectar(coordenada);
                    limites.minX = Math.min(limites.minX, punto[0]);
                    limites.minY = Math.min(limites.minY, punto[1]);
                    limites.maxX = Math.max(limites.maxX, punto[0]);
                    limites.maxY = Math.max(limites.maxY, punto[1]);
                });
            }
            if (!Number.isFinite(limites.minX) || !Number.isFinite(limites.minY)) {
                throw new Error('No se encontraron límites geográficos para dibujar el plano.');
            }

            const ancho = 2000;
            const alto = 1370;
            const margen = { izquierda: 75, derecha: 75, arriba: 65, abajo: 155 };
            const anchoUtil = ancho - margen.izquierda - margen.derecha;
            const altoUtil = alto - margen.arriba - margen.abajo;
            const escala = Math.min(
                anchoUtil / (limites.maxX - limites.minX),
                altoUtil / (limites.maxY - limites.minY)
            );
            const centroX = (limites.minX + limites.maxX) / 2;
            const centroY = (limites.minY + limites.maxY) / 2;
            const posicion = (coordenada) => {
                const [x, y] = proyectar(coordenada);
                return [
                    ancho / 2 + (x - centroX) * escala,
                    alto / 2 - (y - centroY) * escala
                ];
            };
            const pathGeometria = (geometry) => {
                const poligonos = geometry.type === 'Polygon'
                    ? [geometry.coordinates]
                    : geometry.type === 'MultiPolygon'
                        ? geometry.coordinates
                        : [];
                const segmentos = [];
                for (const anillos of poligonos) {
                    for (const anillo of anillos) {
                        if (!anillo.length) continue;
                        const inicio = posicion(anillo[0]);
                        segmentos.push(`M${inicio[0].toFixed(2)} ${inicio[1].toFixed(2)}`);
                        for (let indice = 1; indice < anillo.length; indice++) {
                            const punto = posicion(anillo[indice]);
                            segmentos.push(`L${punto[0].toFixed(2)} ${punto[1].toFixed(2)}`);
                        }
                        segmentos.push('Z');
                    }
                }
                return segmentos.join('');
            };

            const cantidades = new Array(rangos.length).fill(0);
            let sinClasificar = 0;
            let cantidadCoincidente = 0;
            let cantidadEnBlanco = 0;
            const elementosParcelas = [];
            for (const layer of parcelas) {
                const feature = layer.feature;
                const geometry = feature && feature.geometry;
                if (!geometry) continue;
                const padron = normalizarPadron((feature.properties || {}).NRO_RENTA || '');
                let color;
                if (clasificacionEdificacion) {
                    const estado = clasificacionEdificacion.estados.get(padron);
                    const coincide = estado === clasificacionEdificacion.objetivo;
                    if (coincide) cantidadCoincidente++;
                    else cantidadEnBlanco++;
                    color = coincide ? COLORES_EDIFICACION_INFORME[clasificacionEdificacion.objetivo] : '#fff';
                } else {
                    const dato = superficies.get(padron);
                    const rango = dato
                        ? rangos.find((item) => item.indice === dato.grupo) || rangoSuperficieCoincidente(dato.SUP_TER, rangos)
                        : null;
                    if (!rango) sinClasificar++;
                    else cantidades[rango.indice]++;
                    color = rango ? COLORES_SUPERFICIE_INFORME[rango.indice] : '#d8dee5';
                }
                const path = pathGeometria(geometry);
                if (path) {
                    const colorContorno = clasificacionEdificacion ? '#64748b' : '#fff';
                    const grosorContorno = clasificacionEdificacion ? '0.55' : '0.22';
                    elementosParcelas.push(`<path d="${path}" fill="${color}" stroke="${colorContorno}" stroke-width="${grosorContorno}" stroke-linejoin="round"/>`);
                }
            }

            const elementosEjido = [];
            for (const geometry of geometriaEjido) {
                const path = pathGeometria(geometry);
                if (path) elementosEjido.push(`<path d="${path}" fill="none" stroke="#24718d" stroke-width="2.2" stroke-linejoin="round"/>`);
            }

            const metrosPorPixel = 1 / escala;
            const largoMaximo = anchoUtil * 0.4 * metrosPorPixel;
            const potencia = Math.pow(10, Math.floor(Math.log10(largoMaximo)));
            const escalasPosibles = [1, 2, 5, 10].map((factor) => factor * potencia);
            const largoBarra = largoMaximo >= 4000
                ? 4000
                : escalasPosibles.filter((valor) => valor <= largoMaximo).pop() || potencia;
            const medioBarra = largoBarra / 2;
            const xBarra = margen.izquierda;
            const yBarra = alto - 75;
            const anchoBarra = largoBarra * escala;
            const escalaSvg = `
                <g fill="#1e293b" stroke="#1e293b" stroke-width="2">
                    <rect x="${xBarra}" y="${yBarra}" width="${anchoBarra / 2}" height="12"/>
                    <rect x="${xBarra + anchoBarra / 2}" y="${yBarra}" width="${anchoBarra / 2}" height="12" fill="#fff"/>
                    <rect x="${xBarra}" y="${yBarra}" width="${anchoBarra}" height="12" fill="none"/>
                </g>
                <g fill="#1e293b" font-family="Arial,sans-serif" font-size="24" text-anchor="middle">
                    <text x="${xBarra}" y="${yBarra + 42}">0</text>
                    <text x="${xBarra + anchoBarra / 2}" y="${yBarra + 42}">${new Intl.NumberFormat('es-AR').format(medioBarra / 1000)} km</text>
                    <text x="${xBarra + anchoBarra}" y="${yBarra + 42}">${new Intl.NumberFormat('es-AR').format(largoBarra / 1000)} km</text>
                </g>`;
            const norteX = ancho - 100;
            const norteY = 135;
            const flechaNorte = `<g fill="#0f1b32">
                <path d="M${norteX} ${norteY - 55} L${norteX - 28} ${norteY + 20} L${norteX} ${norteY + 5} L${norteX + 28} ${norteY + 20} Z"/>
                <text x="${norteX}" y="${norteY - 68}" text-anchor="middle" font-family="Arial,sans-serif" font-size="28" font-weight="700">N</text>
            </g>`;

            return {
                svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ancho} ${alto}" role="img" aria-label="${clasificacionEdificacion ? `Plano de ${clasificacionEdificacion.objetivo === 'BALDIO' ? 'parcelas baldías' : 'parcelas edificadas'}` : 'Plano parcelario clasificado por superficie'}">
                    <rect width="${ancho}" height="${alto}" fill="#fff"/>
                    <g>${elementosParcelas.join('')}</g>
                    <g>${elementosEjido.join('')}</g>
                    ${escalaSvg}
                    ${flechaNorte}
                </svg>`,
                cantidades,
                sinClasificar,
                cantidadCoincidente,
                cantidadEnBlanco
            };
        }

        function seleccionarMuestrasBarrio(parcelas, limite = 3) {
            const ordenadas = parcelas.slice().sort((a, b) =>
                a.padron.localeCompare(b.padron, 'es', { numeric: true })
            );
            const cantidad = Math.min(limite, ordenadas.length);
            if (cantidad === 0) return [];
            if (cantidad === 1) return [ordenadas[Math.floor((ordenadas.length - 1) / 2)]];

            const indices = new Set();
            for (let indice = 0; indice < cantidad; indice++) {
                indices.add(Math.round(indice * (ordenadas.length - 1) / (cantidad - 1)));
            }
            return [...indices].map((indice) => ordenadas[indice]);
        }

        function prepararDistribucionesPorZona(registros, rangos) {
            const zonas = new Map();
            for (const fila of registros) {
                const nombre = String(fila.ZONIFICACION || '').trim();
                const indiceGrupo = Number(fila.GRUPO) - 1;
                const cuenta = Number(fila.CANTIDAD);
                const media = Number(fila.MEDIA);
                const moda = Number(fila.MODA);
                if (!nombre || !Number.isInteger(indiceGrupo) || indiceGrupo < 0 || indiceGrupo >= rangos.length ||
                    !Number.isFinite(cuenta) || cuenta <= 0 ||
                    !Number.isFinite(media) || media <= 0 ||
                    !Number.isFinite(moda) || moda <= 0) continue;

                if (!zonas.has(nombre)) {
                    zonas.set(nombre, {
                        nombre,
                        media,
                        moda,
                        bins: rangos.map((rango) => ({ indice: rango.indice, cantidad: 0 }))
                    });
                }
                const zona = zonas.get(nombre);
                zona.bins[indiceGrupo].cantidad += cuenta;
                zona.media = media;
                zona.moda = moda;
            }
            return [...zonas.values()]
                .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es', { numeric: true }));
        }

        function dibujarInfografiaZona(zona, rangos, formatoCantidad, formatoSuperficie, escapar) {
            const ancho = 960;
            const alto = 390;
            const margen = { izquierda: 74, derecha: 24, arriba: 45, abajo: 77 };
            const anchoGrafico = ancho - margen.izquierda - margen.derecha;
            const altoGrafico = alto - margen.arriba - margen.abajo;
            const maximoY = Math.max(1, ...zona.bins.map((bin) => bin.cantidad));
            const escalaY = Math.ceil(maximoY / 5);
            const dominioY = escalaY * 5;
            const anchoBarra = anchoGrafico / rangos.length;
            const x = (indice) => margen.izquierda + (indice + 0.5) * anchoBarra;
            const y = (valor) => margen.arriba + altoGrafico - valor / dominioY * altoGrafico;
            const lineasGuia = Array.from({ length: 6 }, (_, indice) => {
                const valor = escalaY * indice;
                const posicionY = y(valor);
                return `<g>
                    <line x1="${margen.izquierda}" y1="${posicionY}" x2="${ancho - margen.derecha}" y2="${posicionY}" stroke="#cbd5e1" stroke-width="1"/>
                    <text x="${margen.izquierda - 10}" y="${posicionY + 4}" text-anchor="end" fill="#334155" font-size="12">${formatoCantidad(valor)}</text>
                </g>`;
            }).join('');
            const etiquetasX = zona.bins.map((bin) => {
                const rango = rangos[bin.indice];
                return `<text x="${x(bin.indice)}" y="${alto - margen.abajo + 18}" text-anchor="middle" fill="#334155" font-size="11">${escapar(rango.etiqueta)}</text>`;
            }).join('');
            const barrasSvg = zona.bins.map((bin) => {
                const altura = margen.arriba + altoGrafico - y(bin.cantidad);
                return `<rect x="${(x(bin.indice) - anchoBarra / 2 + 1).toFixed(2)}" y="${y(bin.cantidad).toFixed(2)}" width="${Math.max(1, anchoBarra - 2).toFixed(2)}" height="${Math.max(0, altura).toFixed(2)}" fill="#4f81bd"/>`;
            }).join('');
            const rangoMedia = rangoSuperficieCoincidente(zona.media, rangos);
            const rangoModa = rangoSuperficieCoincidente(zona.moda, rangos);
            const mismoGrupoEstadistico = rangoMedia && rangoModa && rangoMedia.indice === rangoModa.indice;
            const mediaX = rangoMedia ? x(rangoMedia.indice) - (mismoGrupoEstadistico ? 5 : 0) : null;
            const modaX = rangoModa ? x(rangoModa.indice) + (mismoGrupoEstadistico ? 5 : 0) : null;
            const etiquetaMediaX = mediaX === null
                ? null
                : Math.min(Math.max(mediaX + 10, margen.izquierda + 8), ancho - 170);
            const etiquetaModaX = modaX === null
                ? null
                : Math.min(Math.max(modaX + 10, margen.izquierda + 8), ancho - 180);
            const binPredominante = zona.bins.reduce((mayor, bin) =>
                !mayor || bin.cantidad > mayor.cantidad ? bin : mayor, null);
            const rangoPredominante = rangos[binPredominante.indice];
            const descripcionPredominante = binPredominante
                ? `${escapar(rangoPredominante.etiqueta)} m² (${formatoCantidad(binPredominante.cantidad)} parcelas)`
                : 'Sin datos';

            return `
                <article class="zona-chart">
                    <h3>Distribución - Zona ${escapar(zona.nombre)}</h3>
                    <svg viewBox="0 0 ${ancho} ${alto}" role="img" aria-label="Distribución por los nueve rangos de superficie solicitados para la zona ${escapar(zona.nombre)}. Media ${formatoSuperficie(zona.media)} metros cuadrados. Superficie más frecuente ${formatoSuperficie(zona.moda)} metros cuadrados.">
                        <text x="${ancho / 2}" y="25" text-anchor="middle" fill="#0f172a" font-size="19" font-weight="700">Distribución - Zona ${escapar(zona.nombre)}</text>
                        ${lineasGuia}
                        ${barrasSvg}
                        ${mediaX === null ? '' : `<line x1="${mediaX.toFixed(2)}" y1="${margen.arriba}" x2="${mediaX.toFixed(2)}" y2="${margen.arriba + altoGrafico}" stroke="#ed9144" stroke-width="4" stroke-dasharray="12 9"/>`}
                        ${etiquetaMediaX === null ? '' : `<text x="${etiquetaMediaX.toFixed(2)}" y="${margen.arriba + 18}" fill="#9a4f0a" font-size="15" font-weight="700">Media: ${formatoSuperficie(zona.media)} m²</text>`}
                        ${modaX === null ? '' : `<line x1="${modaX.toFixed(2)}" y1="${margen.arriba}" x2="${modaX.toFixed(2)}" y2="${margen.arriba + altoGrafico}" stroke="#087e8b" stroke-width="4" stroke-dasharray="3 7"/>`}
                        ${etiquetaModaX === null ? '' : `<text x="${etiquetaModaX.toFixed(2)}" y="${margen.arriba + 37}" fill="#075b63" font-size="15" font-weight="700">Moda: ${formatoSuperficie(zona.moda)} m²</text>`}
                        <line x1="${margen.izquierda}" y1="${margen.arriba + altoGrafico}" x2="${ancho - margen.derecha}" y2="${margen.arriba + altoGrafico}" stroke="#64748b" stroke-width="1.5"/>
                        ${etiquetasX}
                        <text x="${ancho / 2}" y="${alto - 12}" text-anchor="middle" fill="#1e293b" font-size="13" font-weight="700">Rango de superficie (m²)</text>
                        <text transform="translate(18 ${margen.arriba + altoGrafico / 2}) rotate(-90)" text-anchor="middle" fill="#1e293b" font-size="13" font-weight="700">Cantidad de parcelas</text>
                    </svg>
                    <p>Rango predominante: <strong>${descripcionPredominante}</strong> · Media: <strong>${formatoSuperficie(zona.media)} m²</strong>${rangoMedia ? ` (Grupo ${rangoMedia.indice + 1})` : ' (fuera de los rangos solicitados)'} · Superficie más frecuente: <strong>${formatoSuperficie(zona.moda)} m²</strong>${rangoModa ? ` (Grupo ${rangoModa.indice + 1})` : ' (fuera de los rangos solicitados)'}</p>
                </article>`;
        }

        function construirHtmlInformeParcelario(informe, muestras, superficies, rangos, mapa, distribucionesZonas, mapasEdificacion) {
            const esc = (valor) => String(valor == null ? '' : valor)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
            const cantidad = (valor) => new Intl.NumberFormat('es-AR').format(valor);
            const superficie = (valor) => {
                const numero = Number(valor);
                return valor != null && Number.isFinite(numero)
                    ? `${new Intl.NumberFormat('es-AR', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2
                    }).format(numero)} m²`
                    : 'Sin dato en la base';
            };
            const generado = new Date().toLocaleString('es-AR');
            const barriosConMuestra = informe.grupos.map((grupo) => ({
                ...grupo,
                muestras: muestras.get(grupo.nombre) || []
            }));
            const filasResumen = barriosConMuestra.map((grupo) => `
                <tr>
                    <td>${esc(grupo.nombre)}</td>
                    <td class="numero">${cantidad(grupo.cantidad)}</td>
                    <td class="numero">${cantidad(grupo.parcelasBaldias)}</td>
                    <td class="numero">${cantidad(grupo.parcelasEdificadas)}</td>
                    <td class="numero">${cantidad(grupo.parcelasSinClasificar)}</td>
                    <td class="numero">${cantidad(grupo.unidadesPH)}</td>
                </tr>`).join('') + `
                <tr class="total-row">
                    <td>Total general</td>
                    <td class="numero">${cantidad(informe.totalParcelas)}</td>
                    <td class="numero">${cantidad(informe.totalBaldias)}</td>
                    <td class="numero">${cantidad(informe.totalEdificadas)}</td>
                    <td class="numero">${cantidad(informe.totalSinClasificar)}</td>
                    <td class="numero">${cantidad(informe.unidadesPH)}</td>
                </tr>`;
            const infografiasZonas = distribucionesZonas.map((zona) =>
                dibujarInfografiaZona(zona, rangos, cantidad, (valor) => new Intl.NumberFormat('es-AR', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2
                }).format(valor), esc)
            ).join('');
            const seccionesDetalle = barriosConMuestra
                .filter((grupo) => grupo.muestras.length > 0)
                .map((grupo) => `
                    <section class="barrio-card">
                        <h3>${esc(grupo.nombre)} <span>${cantidad(grupo.cantidad)} parcelas</span></h3>
                        <table>
                            <thead><tr><th>ID / Padrón</th><th>Nomenclatura</th><th>Barrio</th><th>Superficie exacta</th></tr></thead>
                            <tbody>${grupo.muestras.map((parcela) => `
                                <tr>
                                    <td>${esc(parcela.padron)}</td>
                                    <td class="nomenclatura">${esc(parcela.nomenclatura)}</td>
                                    <td>${esc(grupo.nombre)}</td>
                                    <td class="numero">${superficie(superficies.get(normalizarPadron(parcela.padron)))}</td>
                                </tr>`).join('')}
                            </tbody>
                        </table>
                    </section>`).join('');
            const logo = `${window.location.origin}/img/escudoMerlo.jpg`;
            const sinBarrio = (informe.grupos.find((grupo) => grupo.nombre === 'Sin barrio asignado') || {}).cantidad || 0;
            const filasLeyenda = rangos.map((rango) => `
                <li>
                    <span class="swatch" style="background:${COLORES_SUPERFICIE_INFORME[rango.indice]}"></span>
                    <span>${esc(rango.etiqueta)}</span>
                    <strong>${cantidad(mapa.cantidades[rango.indice])}</strong>
                </li>`).join('');
            const seccionMapaEdificacion = (mapaEstado, titulo, estado) => `
                <section class="mapa-page">
                    <div class="topline"></div>
                    <header class="mapa-heading">
                        <div>
                            <h1>${titulo}</h1>
                            <p>Municipalidad de Villa de Merlo · Dirección de Catastro</p>
                        </div>
                        <img src="${esc(logo)}" alt="Escudo de Villa de Merlo">
                    </header>
                    <div class="mapa-layout">
                        <div class="mapa-svg-container">${mapaEstado.svg}</div>
                        <aside class="mapa-leyenda">
                            <h2>${titulo}</h2>
                            <ul>
                                <li><span class="swatch" style="background:${COLORES_EDIFICACION_INFORME[estado]}"></span><span>${estado === 'BALDIO' ? 'Parcelas baldías' : 'Parcelas edificadas'}</span><strong>${cantidad(mapaEstado.cantidadCoincidente)}</strong></li>
                            </ul>
                            <ul class="sin-clasificar">
                                <li><span class="swatch" style="background:#fff"></span><span>Resto de parcelas (en blanco)</span><strong>${cantidad(mapaEstado.cantidadEnBlanco)}</strong></li>
                            </ul>
                        </aside>
                    </div>
                    <p class="mapa-nota">Se colorean únicamente las parcelas con estado ${estado === 'BALDIO' ? 'baldío' : 'edificado'} en la base municipal. Las demás, incluidas las que no tienen coincidencia o estado reconocido, se dejan en blanco.</p>
                </section>`;

            return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Informe parcelario - Villa de Merlo</title>
<style>
    @page { size: A4 portrait; margin: 13mm 12mm 16mm; }
    @page mapa-apaisado { size: A4 landscape; margin: 9mm 10mm; }
    * { box-sizing: border-box; }
    body { margin: 0; color: #1e293b; font: 10px Arial, sans-serif; line-height: 1.4; }
    .toolbar { position: sticky; top: 0; z-index: 2; padding: 12px; text-align: center; background: #e2e8f0; }
    .toolbar button { border: 0; padding: 10px 24px; background: #047857; color: #fff; font-weight: 800; text-transform: uppercase; cursor: pointer; }
    .document { max-width: 190mm; margin: 14px auto; }
    .topline { height: 7px; background: #13a9b8; margin-bottom: 11px; }
    .institution { display: flex; align-items: center; justify-content: flex-end; gap: 10px; min-height: 52px; margin-bottom: 8px; color: #334155; text-align: right; font-size: 9px; }
    .institution img { width: 44px; height: 44px; object-fit: contain; }
    .title-band { padding: 13px 16px; background: #0f1b32; color: #fff; }
    .title-band h1 { margin: 0; font-size: 18px; line-height: 1.2; }
    .title-band p { margin: 4px 0 0; color: #cbd5e1; font-size: 9px; }
    .generated { margin: 7px 0 12px; color: #64748b; text-align: right; font-size: 8px; }
    .metrics { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 5px; margin-bottom: 16px; }
    .metric { padding: 8px 6px; border: 1px solid #cbd5e1; background: #f8fafc; }
    .metric span { display: block; color: #64748b; font-size: 7px; font-weight: 700; text-transform: uppercase; }
    .metric strong { display: block; margin-top: 3px; color: #0f1b32; font-size: 16px; }
    h2 { margin: 14px 0 7px; padding-bottom: 4px; border-bottom: 1px solid #13a9b8; color: #0f1b32; font-size: 12px; }
    h2.detail-title { break-before: page; page-break-before: always; }
    table { width: 100%; border-collapse: collapse; }
    th { padding: 5px 6px; background: #e8f1f4; color: #334155; text-align: left; font-size: 8px; }
    td { padding: 4px 6px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    .total-row { font-weight: 800; background: #e8f1f4; }
    .numero { text-align: right; white-space: nowrap; }
    .note { margin: 9px 0; padding: 8px 10px; border-left: 3px solid #13a9b8; background: #f0fdfa; color: #334155; font-size: 8px; }
    .zona-chart-grid { display: grid; grid-template-columns: 1fr; gap: 10px; }
    .zona-chart { padding: 7px 9px; border: 1px solid #cbd5e1; break-inside: avoid; page-break-inside: avoid; }
    .zona-chart h3 { margin: 0 0 2px; color: #0f1b32; font-size: 10px; }
    .zona-chart svg { display: block; width: 100%; height: auto; }
    .zona-chart p { margin: 2px 0 0; color: #475569; font-size: 8px; }
    .details-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
    .barrio-card { border: 1px solid #cbd5e1; break-inside: avoid; page-break-inside: avoid; }
    .barrio-card h3 { display: flex; justify-content: space-between; gap: 5px; margin: 0; padding: 6px 7px; background: #f1f5f9; color: #0f1b32; font-size: 9px; }
    .barrio-card h3 span { color: #475569; font-size: 8px; font-weight: 400; white-space: nowrap; }
    .barrio-card table { font-size: 7px; }
    .barrio-card th { padding: 4px 3px; font-size: 6.5px; }
    .barrio-card td { padding: 4px 3px; overflow-wrap: anywhere; }
    .nomenclatura { font-family: Consolas, monospace; font-size: 6.5px; }
    .footer-note { margin-top: 12px; color: #64748b; font-size: 8px; }
    .mapa-page { page: mapa-apaisado; break-before: page; page-break-before: always; }
    .mapa-page .topline { margin-bottom: 5px; }
    .mapa-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 5px 0 8px; }
    .mapa-heading h1 { margin: 0; color: #0f1b32; font-size: 16px; }
    .mapa-heading p { margin: 2px 0 0; color: #475569; font-size: 8px; }
    .mapa-heading img { width: 42px; height: 42px; object-fit: contain; }
    .mapa-layout { display: grid; grid-template-columns: minmax(0, 1fr) 48mm; gap: 8mm; align-items: center; }
    .mapa-svg-container { display: block; width: 100%; max-height: 158mm; border: 1px solid #cbd5e1; }
    .mapa-svg-container svg { display: block; width: 100%; max-height: 158mm; }
    .mapa-leyenda h2 { margin: 0 0 7px; color: #0f1b32; font-size: 10px; }
    .mapa-leyenda ul { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
    .mapa-leyenda li { display: grid; grid-template-columns: 12px minmax(0, 1fr) auto; gap: 5px; align-items: center; font-size: 7px; }
    .mapa-leyenda li strong { text-align: right; font-size: 7px; }
    .swatch { width: 11px; height: 11px; border: 1px solid #64748b; }
    .mapa-leyenda .sin-clasificar { margin-top: 8px; padding-top: 7px; border-top: 1px solid #cbd5e1; }
    .mapa-nota { margin-top: 6px; color: #64748b; font-size: 7px; }
    @media print {
        .toolbar { display: none; }
        .document { max-width: none; margin: 0; }
        .topline, .title-band, .metric, th, .barrio-card h3, .swatch { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        thead { display: table-header-group; }
        tr { break-inside: avoid; page-break-inside: avoid; }
        .mapa-page { break-before: page; page-break-before: always; }
        .zona-chart svg, .zona-chart-grid { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
</style>
</head>
<body>
    <div class="toolbar"><button type="button" onclick="window.print()">Imprimir / Guardar como PDF</button></div>
    <main class="document">
        <div class="topline"></div>
        <div class="institution">
            <div><strong>Secretaría de Ambiente y Ordenamiento Territorial</strong><br>Dirección de Catastro · Villa de Merlo</div>
            <img src="${esc(logo)}" alt="Escudo de Villa de Merlo">
        </div>
        <header class="title-band">
            <h1>Informe de Análisis Parcelario</h1>
            <p>Catastro municipal · distribución por barrio y propiedad horizontal</p>
        </header>
        <p class="generated">Generado: ${esc(generado)}</p>
        <section class="metrics">
            <div class="metric"><span>Total de parcelas</span><strong>${cantidad(informe.totalParcelas)}</strong></div>
            <div class="metric"><span>Parcelas baldías</span><strong>${cantidad(informe.totalBaldias)}</strong></div>
            <div class="metric"><span>Parcelas edificadas</span><strong>${cantidad(informe.totalEdificadas)}</strong></div>
            <div class="metric"><span>Parcelas con unidades PH</span><strong>${cantidad(informe.parcelasConPH)}</strong></div>
            <div class="metric"><span>Unidades funcionales PH</span><strong>${cantidad(informe.unidadesPH)}</strong></div>
        </section>
        <h2>1. Distribución de parcelas por barrio</h2>
        <table>
            <thead><tr><th>Barrio</th><th class="numero">Parcelas en el plano</th><th class="numero">Baldías</th><th class="numero">Edificadas</th><th class="numero">Sin clasificar</th><th class="numero">Unidades funcionales PH</th></tr></thead>
            <tbody>${filasResumen}</tbody>
        </table>
        <p class="note">
            El total cuenta los polígonos del plano; las unidades PH se informan aparte y no se suman como parcelas. Los estados se consultan en vivo desde BAL_EDIF. Las parcelas sin estado baldío o edificado reconocido se muestran como “Sin clasificar”. La asignación por barrio usa los puntos catastrales y los límites de barrios. ${cantidad(informe.sinNomenclatura)} parcelas no tienen nomenclatura registrada; ${cantidad(sinBarrio)} no pudieron ubicarse dentro de un barrio.
        </p>
        <h2>2. Distribución de superficies por zona</h2>
        <p class="note">Cada gráfico compara la cantidad de parcelas de la zona en los nueve rangos configurados en el panel. La línea naranja punteada señala el grupo que contiene la media aritmética; la línea celeste de puntos marca el grupo de la superficie exacta más frecuente (moda). Ambas estadísticas se calculan con las superficies incluidas en los rangos; en caso de empate de moda se muestra la menor superficie. También se destaca el rango con mayor cantidad de parcelas. Una parcela con frentes en más de una zona se contabiliza en cada zonificación correspondiente.</p>
        <div class="zona-chart-grid">${infografiasZonas || '<p class="note">La base no devolvió parcelas con superficie y zona para graficar.</p>'}</div>
        <h2 class="detail-title">3. Muestra detallada de identificadores y nomenclaturas por barrio</h2>
        <p class="footer-note">Se incluyen hasta tres ejemplos por barrio, distribuidos entre los padrones disponibles. Las superficies se consultan en vivo en la base municipal; si una parcela no tiene registro, se indica expresamente.</p>
        <div class="details-grid">${seccionesDetalle}</div>
        <p class="footer-note">Fuente geométrica: Merlo2026Parcelas-V1.json · Propiedad horizontal: MerloPuntosNomeclaParcelasV2.json · Límites barriales: MerloBarrios.json.</p>
        <section class="mapa-page">
            <div class="topline"></div>
            <header class="mapa-heading">
                <div>
                    <h1>Superficie de parcelas (m²)</h1>
                    <p>Municipalidad de Villa de Merlo · Dirección de Catastro</p>
                </div>
                <img src="${esc(logo)}" alt="Escudo de Villa de Merlo">
            </header>
            <div class="mapa-layout">
                <div class="mapa-svg-container">${mapa.svg}</div>
                <aside class="mapa-leyenda">
                    <h2>Superficie de parcelas (m²)</h2>
                    <ul>${filasLeyenda}</ul>
                    <ul class="sin-clasificar">
                        <li><span class="swatch" style="background:#d8dee5"></span><span>Sin dato o fuera de rango</span><strong>${cantidad(mapa.sinClasificar)}</strong></li>
                    </ul>
                </aside>
            </div>
            <p class="mapa-nota">Cada color representa el rango indicado. Las parcelas sin coincidencia de padrón o con superficie fuera de los intervalos se muestran en gris. Fuente: plano parcelario GeoJSON y superficie territorial de la base municipal.</p>
        </section>
        ${seccionMapaEdificacion(mapasEdificacion.baldias, 'Parcelas baldías', 'BALDIO')}
        ${seccionMapaEdificacion(mapasEdificacion.edificadas, 'Parcelas edificadas', 'EDIFICADO')}
    </main>
</body>
</html>`;
        }

        function construirHtmlPlanoSuperficie(mapa, rangos) {
            const esc = (valor) => String(valor == null ? '' : valor)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
            const cantidad = (valor) => new Intl.NumberFormat('es-AR').format(valor);
            const filasLeyenda = rangos.map((rango) => `
                <li>
                    <span class="swatch" style="background:${COLORES_SUPERFICIE_INFORME[rango.indice]}"></span>
                    <span>${esc(rango.etiqueta)}</span>
                    <strong>${cantidad(mapa.cantidades[rango.indice])}</strong>
                </li>`).join('');
            const logo = `${window.location.origin}/img/escudoMerlo.jpg`;

            return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Plano de superficies - ISO FULL 4A0</title>
<style>
    @page { size: 2378mm 1682mm; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; color: #172033; font-family: Arial, sans-serif; }
    .toolbar { position: sticky; top: 0; z-index: 2; padding: 12px; text-align: center; background: #e2e8f0; }
    .toolbar button { border: 0; padding: 10px 24px; background: #075985; color: #fff; font-weight: 800; cursor: pointer; }
    .sheet { width: min(100%, 1800px); min-height: 100vh; margin: 0 auto; padding: 28px; background: #fff; }
    .topline { height: 8px; margin-bottom: 20px; background: #13a9b8; }
    .heading { display: flex; align-items: center; justify-content: space-between; gap: 30px; padding: 8px 0 20px; }
    .heading h1 { margin: 0; color: #0f1b32; font-size: 30px; }
    .heading p { margin: 8px 0 0; color: #475569; font-size: 16px; }
    .heading img { width: 90px; height: 90px; object-fit: contain; }
    .layout { display: grid; grid-template-columns: minmax(0, 1fr) 250px; gap: 24px; align-items: center; }
    .map { min-width: 0; }
    .map svg { display: block; width: 100%; height: auto; }
    .legend { padding: 18px; border: 1px solid #cbd5e1; }
    .legend h2 { margin: 0 0 18px; color: #0f1b32; font-size: 19px; line-height: 1.25; }
    .legend ul { display: grid; gap: 16px; margin: 0; padding: 0; list-style: none; }
    .legend li { display: grid; grid-template-columns: 26px minmax(0, 1fr) auto; gap: 10px; align-items: center; font-size: 15px; }
    .legend li strong { text-align: right; font-size: 14px; }
    .swatch { width: 24px; height: 24px; border: 1px solid #64748b; }
    .unclassified { margin-top: 20px !important; padding-top: 18px !important; border-top: 1px solid #cbd5e1; }
    .note { margin: 16px 0 0; color: #475569; font-size: 13px; }
    @media print {
        .toolbar { display: none; }
        .sheet { width: 2378mm; height: 1682mm; min-height: 0; margin: 0; padding: 42mm 52mm; }
        .topline { height: 8mm; margin-bottom: 14mm; }
        .heading { height: 112mm; padding: 0 0 14mm; }
        .heading h1 { font-size: 25mm; }
        .heading p { margin-top: 5mm; font-size: 11mm; }
        .heading img { width: 82mm; height: 82mm; }
        .layout { height: 1395mm; grid-template-columns: minmax(0, 1fr) 270mm; gap: 30mm; }
        .map { display: flex; align-items: center; justify-content: center; height: 100%; }
        .map svg { width: 100%; max-height: 100%; }
        .legend { padding: 16mm; }
        .legend h2 { margin-bottom: 16mm; font-size: 18mm; }
        .legend ul { gap: 14mm; }
        .legend li { grid-template-columns: 24mm minmax(0, 1fr) auto; gap: 9mm; font-size: 14mm; }
        .legend li strong { font-size: 13mm; }
        .swatch { width: 22mm; height: 22mm; }
        .unclassified { margin-top: 18mm !important; padding-top: 16mm !important; }
        .note { margin-top: 12mm; font-size: 9mm; }
        .topline, .swatch { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
</style>
</head>
<body>
    <div class="toolbar"><button type="button" onclick="window.print()">Imprimir / Guardar como PDF · ISO FULL 4A0</button></div>
    <main class="sheet">
        <div class="topline"></div>
        <header class="heading">
            <div>
                <h1>Superficie de parcelas (m²)</h1>
                <p>Municipalidad de Villa de Merlo · Dirección de Catastro</p>
            </div>
            <img src="${esc(logo)}" alt="Escudo de Villa de Merlo">
        </header>
        <section class="layout">
            <div class="map">${mapa.svg}</div>
            <aside class="legend">
                <h2>Superficie de parcelas (m²)</h2>
                <ul>${filasLeyenda}</ul>
                <ul class="unclassified">
                    <li><span class="swatch" style="background:#d8dee5"></span><span>Sin dato o fuera de rango</span><strong>${cantidad(mapa.sinClasificar)}</strong></li>
                </ul>
            </aside>
        </section>
        <p class="note">Las parcelas se representan como geometría vectorial para conservar el detalle al ampliar el PDF. Escala gráfica: 0–4 km. Fuente: plano parcelario GeoJSON y superficie territorial de la base municipal.</p>
    </main>
    <script>window.addEventListener('load', function () { setTimeout(function () { window.print(); }, 600); });</script>
</body>
</html>`;
        }

        async function consultarDistribucionesPorZona(rangos) {
            const respuesta = await fetch(CONFIG.url('api/informe/distribucion-zonas'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    rangos: rangos.map(({ minimo, maximo, minimoExclusivo, maximoInclusivo }) => ({
                        minimo,
                        maximo,
                        minimoExclusivo,
                        maximoInclusivo
                    }))
                })
            });
            if (!respuesta.ok) {
                const detalle = await respuesta.json().catch(() => ({}));
                throw new Error(detalle.error || 'No se pudo consultar la distribución por rangos y zona.');
            }

            const registros = await respuesta.json();
            if (!Array.isArray(registros)) {
                throw new Error('La respuesta de distribución por zona no tiene un formato válido.');
            }
            return prepararDistribucionesPorZona(registros, rangos);
        }

        async function consultarSuperficiesParaPlano(rangos) {
            const respuesta = await fetch(CONFIG.url('api/informe/mapa-superficies'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    rangos: rangos.map(({ minimo, maximo, minimoExclusivo, maximoInclusivo }) => ({
                        minimo,
                        maximo,
                        minimoExclusivo,
                        maximoInclusivo
                    }))
                })
            });
            if (!respuesta.ok) {
                const detalle = await respuesta.json().catch(() => ({}));
                throw new Error(detalle.error || 'No se pudieron consultar las superficies para el plano.');
            }

            const registros = await respuesta.json();
            return new Map((Array.isArray(registros) ? registros : [])
                .map((fila) => [normalizarPadron(fila.PADRON), {
                    SUP_TER: fila.SUP_TER,
                    grupo: Number(fila.GRUPO) - 1
                }]));
        }

        async function consultarEstadosEdificacionInforme() {
            const respuesta = await fetch(CONFIG.url('api/informe/estados-edificacion'));
            if (!respuesta.ok) {
                const detalle = await respuesta.json().catch(() => ({}));
                throw new Error(detalle.error || 'No se pudieron consultar los estados de edificación.');
            }

            return crearIndiceEstadosEdificacionInforme(await respuesta.json());
        }

        async function imprimirPlanoSuperficie() {
            let rangos;
            try {
                rangos = obtenerRangosSuperficieInforme();
            } catch (error) {
                mostrarEstadoInforme(error.message || 'Revise los rangos de superficie.', true);
                return;
            }

            const ventana = window.open('', '_blank');
            if (!ventana) {
                mostrarEstadoInforme('El navegador bloqueó la ventana del plano. Habilite las ventanas emergentes e inténtelo nuevamente.', true);
                return;
            }

            const boton = document.getElementById('imprimir-plano-superficie');
            boton.disabled = true;
            mostrarEstadoInforme('Preparando el plano vectorial ISO FULL 4A0...');
            try {
                const parcelas = obtenerCapasParcelarias();
                if (parcelas.length === 0) {
                    throw new Error('Espere a que cargue el plano parcelario antes de imprimir.');
                }

                const superficies = await consultarSuperficiesParaPlano(rangos);
                const mapa = dibujarMapaInformeParcelario(parcelas, superficies, rangos);
                ventana.document.open();
                ventana.document.write(construirHtmlPlanoSuperficie(mapa, rangos));
                ventana.document.close();
                mostrarEstadoInforme('Plano vectorial listo para imprimir en ISO FULL 4A0 (2378 × 1682 mm).');
            } catch (error) {
                ventana.close();
                console.error('Error al preparar el plano parcelario:', error);
                mostrarEstadoInforme(error.message || 'No se pudo preparar el plano parcelario.', true);
            } finally {
                boton.disabled = false;
            }
        }

        async function generarInformeParcelario() {
            let rangos;
            try {
                rangos = obtenerRangosSuperficieInforme();
            } catch (error) {
                mostrarEstadoInforme(error.message || 'Revise los rangos de superficie.', true);
                return;
            }

            const ventana = window.open('', '_blank');
            if (!ventana) {
                mostrarEstadoInforme('El navegador bloqueó la ventana del informe. Habilite las ventanas emergentes e inténtelo nuevamente.', true);
                return;
            }

            const boton = document.getElementById('generar-informe');
            boton.disabled = true;
            mostrarEstadoInforme('Preparando el informe y consultando superficies de la base municipal...');

            try {
                if (labelsData.length === 0 || barriosData.length === 0) {
                    throw new Error('Espere a que carguen el plano de parcelas, los puntos y los barrios antes de generar el informe.');
                }

                const informe = calcularDatosInformeParcelario();
                const muestras = new Map(informe.grupos.map((grupo) => [
                    grupo.nombre,
                    seleccionarMuestrasBarrio(grupo.parcelas)
                ]));
                const padrones = [...new Set([...muestras.values()]
                    .flat()
                    .map((parcela) => parcela.padron))];
                if (padrones.length === 0) {
                    throw new Error('No se encontraron padrones para consultar las superficies de muestra.');
                }

                const opcionesPost = (body) => ({
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body)
                });
                const [respuestaMuestras, superficiesMapa, distribucionesZonas, estadosEdificacion] = await Promise.all([
                    fetch(CONFIG.url('api/informe/superficies'), opcionesPost({ padrones })),
                    consultarSuperficiesParaPlano(rangos),
                    consultarDistribucionesPorZona(rangos),
                    consultarEstadosEdificacionInforme()
                ]);
                if (!respuestaMuestras.ok) {
                    const detalle = await respuestaMuestras.json().catch(() => ({}));
                    throw new Error(detalle.error || 'No se pudieron consultar las superficies de muestra.');
                }

                const superficiesDevueltas = await respuestaMuestras.json();
                const superficies = new Map((Array.isArray(superficiesDevueltas) ? superficiesDevueltas : [])
                    .map((fila) => [normalizarPadron(fila.PADRON), fila.SUP_TER]));
                aplicarEstadosEdificacionInforme(informe, estadosEdificacion);
                const capasParcelarias = informe.parcelas.map((parcela) => parcela.layer);
                const mapa = dibujarMapaInformeParcelario(capasParcelarias, superficiesMapa, rangos);
                const mapasEdificacion = {
                    baldias: dibujarMapaInformeParcelario(capasParcelarias, new Map(), rangos, {
                        estados: estadosEdificacion,
                        objetivo: 'BALDIO'
                    }),
                    edificadas: dibujarMapaInformeParcelario(capasParcelarias, new Map(), rangos, {
                        estados: estadosEdificacion,
                        objetivo: 'EDIFICADO'
                    })
                };
                ventana.document.open();
                ventana.document.write(construirHtmlInformeParcelario(informe, muestras, superficies, rangos, mapa, distribucionesZonas, mapasEdificacion));
                ventana.document.close();
                mostrarEstadoInforme(`Informe listo: ${informe.totalParcelas} parcelas y ${informe.grupos.length} grupos por barrio.`);
            } catch (error) {
                ventana.close();
                console.error('Error al generar el informe parcelario:', error);
                mostrarEstadoInforme(error.message || 'No se pudo generar el informe parcelario.', true);
            } finally {
                boton.disabled = false;
            }
        }


        // ====================================================================
        // ARCHIVOS DEL PLANO
        // --------------------------------------------------------------------
        // ESTE ES EL UNICO LUGAR DEL PROGRAMA DONDE SE NOMBRAN LOS ARCHIVOS
        // DEL PLANO. Si hay que cambiar uno, se cambia acá y en ningún otro
        // lado.
        //
        // POR QUE ESTA ASI
        //   El plano no es fijo: Catastro entrega cada tanto una versión nueva
        //   con las parcelas que se fueron incorporando, y eso va a seguir
        //   pasando. Antes el nombre de cada archivo estaba escrito a mano en
        //   seis lugares distintos del código, cada uno con su propia forma de
        //   buscarlo y de avisar si fallaba. Cambiar de versión obligaba a
        //   encontrarlos todos, y alcanzaba con que se escapara uno para que el
        //   visor cargara media capa vieja y media nueva sin avisar nada.
        //
        // COMO SE ACTUALIZA EL PLANO
        //   1. Revisar el archivo nuevo:  node herramientas/revisar-plano.js <archivo>
        //   2. Copiarlo a  web/datos/
        //   3. Cambiar el nombre en la lista de acá abajo
        //   4. Recargar el visor
        //
        //   El paso 1 no es opcional: avisa si al archivo le faltan padrones o
        //   si trae polígonos sin datos, que son parcelas que después no se van
        //   a poder consultar ni pintar. El procedimiento completo, con el
        //   detalle de qué tiene que traer cada archivo, está en
        //   docs/actualizar-el-plano.md
        //
        // QUE SIGNIFICA CADA CAMPO
        //   archivo       nombre del archivo dentro de web/datos/
        //   obligatorio   si falta, el visor no sirve (error). Si no lo es,
        //                 simplemente esa capa no se ve (aviso).
        //   alternativas  otros nombres con los que pudo haber venido, para que
        //                 una instalación vieja siga andando.
        // ====================================================================
        const PLANO = {
            parcelas: {
                archivo: 'Merlo2026Parcelas-V1.json',
                obligatorio: true,
                descripcion: 'polígonos de las parcelas'
            },
            puntos: {
                archivo: 'MerloPuntosNomeclaParcelasV2.json',
                obligatorio: true,
                descripcion: 'puntos con padrón y nomenclatura de cada parcela'
            },
            manzanas: {
                archivo: 'MerloPuntosNomeclaManzanas.json',
                obligatorio: false,
                alternativas: ['MerloTextoNomeclaManzanas.json'],
                descripcion: 'etiquetas de manzana'
            },
            barrios: {
                archivo: 'MerloBarrios.json',
                obligatorio: false,
                descripcion: 'límites de los barrios'
            },
            edificado: {
                archivo: 'Edificado2026.json',
                obligatorio: false,
                descripcion: 'superficie edificada'
            },
            ejido: {
                archivo: 'MerloEjidoMunicipal.json',
                obligatorio: false,
                descripcion: 'límite del ejido municipal'
            },
            hidrografia: {
                archivo: 'Arroyos.json',
                obligatorio: false,
                descripcion: 'capa de hidrografía'
            }
        };

        /**
         * Trae un archivo del plano y devuelve su contenido, o null si no está.
         *
         * Prueba cada nombre posible en web/datos/ y también en la raíz de
         * web/, porque las instalaciones viejas tenían los archivos ahí.
         *
         * Caché: el navegador guarda el archivo y en cada visita le pregunta
         * al servidor si cambió (`cache: 'no-cache'` = revalidar siempre). Si
         * no cambió, el servidor responde 304 sin reenviarlo. Antes se le
         * agregaba `?t=<hora>`, que obligaba a bajar el plano entero en cada
         * visita. Así se sigue viendo el plano nuevo apenas se actualiza, sin
         * vaciar la caché a mano, pero sin bajar lo que no cambió.
         */
        async function traerDelPlano(clave) {
            const cfg = PLANO[clave];
            if (!cfg) { console.error(`❌ No hay ningún archivo declarado para "${clave}".`); return null; }

            const nombres = [cfg.archivo].concat(cfg.alternativas || []);

            for (const nombre of nombres) {
                for (const ruta of [`datos/${nombre}`, nombre]) {
                    try {
                        const r = await fetch(CONFIG.url(ruta), { cache: 'no-cache' });
                        if (!r.ok) continue;
                        const datos = await r.json();
                        const cuantos = Array.isArray(datos.features)
                            ? datos.features.length
                            : Array.isArray(datos.geometries)
                                ? datos.geometries.length
                                : 0;
                        console.log(`✅ ${cfg.descripcion}: ${cuantos} elementos — ${ruta}`);
                        if (cuantos === 0) {
                            console.warn(`⚠️ ${nombre} no tiene ningún elemento adentro. ¿Se exportó vacío?`);
                        }
                        return datos;
                    } catch (e) {
                        console.warn(`⚠️ ${ruta} no se pudo leer (¿archivo cortado o mal exportado?):`, e.message);
                    }
                }
            }

            const donde = nombres.join(' ni ');
            if (cfg.obligatorio) {
                console.error(`❌ Falta el archivo de ${cfg.descripcion}: no se encontró ${donde} en web/datos/. El visor no puede funcionar sin esto.`);
            } else {
                console.warn(`⚠️ Falta el archivo de ${cfg.descripcion} (${donde}): esa capa no se va a ver. El resto del visor funciona igual.`);
            }
            return null;
        }

        async function traerJson(ruta) {
            try {
                const r = await fetch(CONFIG.url(ruta), { cache: 'no-store', credentials: 'same-origin' });
                return r.ok ? await r.json() : null;
            } catch (e) { return null; }
        }

        // ====================================================================
        // CAMBIOS DEL PLANO
        // --------------------------------------------------------------------
        // Pinta sobre el mapa lo que cambió en cada carga. Sale de la base del
        // plano: si el servidor no la tiene, la capa directamente no aparece.
        // ====================================================================
        const TIPOS_DE_CAMBIO = {
            alta: { nombre: 'Nueva', plural: 'Parcelas nuevas', color: '#16a34a' },
            baja: { nombre: 'Ya no está', plural: 'Ya no están', color: '#dc2626' },
            cambio_forma: { nombre: 'Cambió la forma', plural: 'Cambió la forma', color: '#d97706' },
            cambio_datos: { nombre: 'Cambiaron los datos', plural: 'Cambiaron los datos', color: '#7c3aed' }
        };

        function pintarCambios({ features }) {
            cambiosLayer.clearLayers();
            L.geoJSON({ type: 'FeatureCollection', features }, {
                style: (f) => ({ color: TIPOS_DE_CAMBIO[f.properties.tipo].color, weight: 3, fillOpacity: 0.3, dashArray: f.properties.tipo === 'baja' ? '6, 5' : null }),
                onEachFeature: (f, l) => {
                    const { tipo, padron } = f.properties;
                    l.bindTooltip(escaparHtml(`${TIPOS_DE_CAMBIO[tipo].nombre}: ${padron ? 'padrón ' + padron : 'sin padrón'}`), { sticky: true });
                    l.on('click', (e) => { L.DomEvent.stopPropagation(e); abrirParcelaEn(e.latlng.lat, e.latlng.lng); });
                }
            }).addTo(cambiosLayer);
            document.getElementById('cambios-leyenda').innerHTML = Object.entries(TIPOS_DE_CAMBIO).map(([tipo, t]) =>
                `<li><i style="background:${t.color}"></i>${t.plural}<b>${features.filter((f) => f.properties.tipo === tipo).length}</b></li>`).join('');
        }

        function prepararCambios(cambios) {
            const lista = document.getElementById('cambios-fecha');
            lista.innerHTML = cambios.lotes.map((l) => `<option value="${Number(l.id)}">${new Date(l.fecha).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}</option>`).join('');
            lista.onchange = async () => {
                const otro = await traerJson('api/plano/cambios?lote=' + lista.value);
                if (!otro) { avisar('No se pudieron traer los cambios de esa fecha.', { tipo: 'advertencia' }); return; }
                pintarCambios(otro);
                if (otro.features.length) map.fitBounds(cambiosLayer.getBounds(), { padding: [60, 60], maxZoom: 18 });
            };
            pintarCambios(cambios);
        }

        // Casos pendientes de la lista "Para revisar" del panel. Solo los pide
        // quien tiene permiso para administrar el plano.
        async function traerParaRevisar() {
            const sesion = await traerJson('api/sesion');
            if (!sesion || !sesion.administra) return [];
            const r = await traerJson('api/admin/plano/revisar');
            return r ? r.revisar.filter((c) => !c.estado) : [];
        }

        const CASOS_PARA_REVISAR = {
            sin_padron: 'Sin padrón', franja: 'Franja sin padrón', padron_repetido: 'Padrón repetido',
            padron_incompleto: 'Padrón incompleto', nomenclatura_repetida: 'Nomenclatura repetida',
            nomenclatura_rara: 'Nomenclatura con otro largo', varias_claves: 'Varias claves en una parcela', encimada: 'Parcelas encimadas'
        };
        function pintarParaRevisar(casos) {
            for (const c of casos) {
                if (c.lat == null) continue; // contorno sin superficie: no hay dónde marcarlo
                L.circleMarker([c.lat, c.lng], { radius: 7, color: '#fff', weight: 2, fillColor: '#be185d', fillOpacity: 0.95 })
                    .bindTooltip(escaparHtml([CASOS_PARA_REVISAR[c.tipo] || c.tipo, c.nro_renta, c.detalle].filter(Boolean).join('. ')))
                    .on('click', (e) => { L.DomEvent.stopPropagation(e); abrirParcelaEn(c.lat, c.lng); })
                    .addTo(revisarLayer);
            }
        }

        // "/?ver=lat,lng": lo usa el panel para mostrar una parcela puntual.
        // "&padron=" lo agrega "Copiar enlace": elige bien si hay parcelas
        // encimadas, abre la unidad justa en una PH y encuentra la parcela
        // aunque un plano nuevo la haya corrido de lugar.
        function irAlLugarPedido() {
            const pedido = new URLSearchParams(location.search);
            const m = /^(-?\d+\.?\d*),(-?\d+\.?\d*)$/.exec(pedido.get('ver') || '');
            if (!m) return;
            const lugar = [Number(m[1]), Number(m[2])];
            map.setView(lugar, 19);
            const padron = (pedido.get('padron') || '').trim();
            const delPadron = indicePadrones.get(normalizarPadron(padron)) || [];
            const parcela = delPadron.find((l) => contienePunto(l, ...lugar)) || delPadron[0];
            window._searchedPadron = padron || null;
            const abierta = parcela ? parcela.fire('click') : abrirParcelaEn(...lugar);
            window._searchedPadron = null;
            if (!abierta) avisar('En el plano actual no hay ninguna parcela en el lugar de ese enlace.', { tipo: 'advertencia', duracion: 10000 });
        }

        async function loadData() {
            // Se piden todos los archivos a la vez y se procesan en el mismo
            // orden de siempre. Antes se pedían de a uno: cada archivo
            // esperaba a que terminara el anterior.
            const pedidos = {};
            const pedidoCambios = traerJson('api/plano/cambios');
            const pedidoRevisar = traerParaRevisar();
            for (const clave of Object.keys(PLANO)) pedidos[clave] = traerDelPlano(clave);
            try {
                const dataL = await pedidos.puntos;
                if (dataL) {
                    labelsData = dataL.features;
                    // Índices: se arman una sola vez, acá. Todo lo que viene
                    // después (clics y búsquedas) los reutiliza.
                    construirIndicePuntos(labelsData);
                    construirIndiceBusqueda(labelsData);
                }

                const dataB = await pedidos.barrios;
                if (dataB) {
                    L.geoJSON(dataB, {
                        style: { color: '#4338ca', weight: 2, fillOpacity: 0.1, dashArray: '5, 5' },
                        onEachFeature: (f, l) => { if (l.getBounds) f.center = l.getBounds().getCenter(); }
                    }).addTo(barriosLayer);
                    barriosData = dataB.features;
                    barriosLabelsLayer.addTo(map);
                }

                const dataE = await pedidos.edificado;
                if (dataE) {
                    L.geoJSON(dataE, { style: { ...ESTILO_EDIFICADO } }).addTo(edificadoLayer);
                }

                // Límite del ejido municipal: una sola línea de borde, SIN relleno
                // (el polígono cubre todo el municipio y rellenarlo teñiría el mapa
                // entero), discontinua y en tono marrón para que no se confunda con
                // los barrios (índigo). Solo se dibuja; no tiene ficha ni clic.
                const dataEj = await pedidos.ejido;
                if (dataEj) {
                    ejidoData = dataEj.features || [];
                    L.geoJSON(dataEj, {
                        style: { color: '#92400e', weight: 3, fillOpacity: 0, dashArray: '12, 6' },
                        interactive: false
                    }).addTo(ejidoLayer);
                }

                const dataH = await pedidos.hidrografia;
                if (dataH) {
                    L.geoJSON(dataH, {
                        style: { color: '#38bdf8', weight: 2.5, opacity: 0.9 },
                        interactive: false
                    }).addTo(hidrografiaLayer);
                }

                const data = await pedidos.parcelas;
                if (data) {
                    L.geoJSON(data, {
                        style: ESTILO_BASE,
                        onEachFeature: (f, l) => {
                            l.on('mouseover', () => { realce.debajo = l; encenderRealce(l); });
                            l.on('mouseout', () => { if (realce.debajo === l) { realce.debajo = null; apagarRealce(); } });

                            // Índices de manzanas, padrones y nomenclaturas: se arman
                            // mientras Leaflet crea las capas, sin recorrer
                            // todo de nuevo después.
                            registrarEnManzana(f, l);
                            registrarEnPadron(f, l);
                            registrarEnNomenclatura(f, l);

                            // --- EVENTO CLIC EN PARCELA REFACTORIZADO (SOPORTE PARA PH) ---
                            l.on('click', async (e) => {
                                apagarRealce();
                                limpiarResaltadoManzana();
                                if(selectedLayer) selectedLayer.setStyle(ESTILO_BASE);
                                l.setStyle(ESTILO_SELECCION);
                                selectedLayer = l;

                                // 1. Extraemos las propiedades del punto interno de esta parcela
                                let propsAdicionales = {};
                                if (labelsData && labelsData.length > 0) {
                                    const punto = getPointInLayer(l, labelsData);
                                    if (punto && puntoEsDeLaParcela(punto, f, l)) propsAdicionales = punto.properties;
                                }

                                // 2. Verificamos la naturaleza de la parcela (Simple vs Propiedad Horizontal)
                                let isPH = false;
                                let phList = [];
                                let explicitPhPadron = null; // En caso de que se haya buscado uno específico
                                
                                if (propsAdicionales) {
                                    const mainPadron = String(propsAdicionales.PADRON || '').trim();
                                    // REGLA ARQUITECTÓNICA: Si PADRON principal está vacío, pero existe PADRON_1, es PH
                                    if (!mainPadron && propsAdicionales.PADRON_1 && String(propsAdicionales.PADRON_1).trim() !== '') {
                                        isPH = true;
                                        // Iterar sobre posibles sub-parcelas (Hasta un maximo teórico seguro de 50)
                                        for (let i = 1; i <= 50; i++) { 
                                            let phPadron = propsAdicionales[`PADRON_${i}`];
                                            if (phPadron && String(phPadron).trim() !== '') {
                                                const cleanPadron = String(phPadron).trim();
                                                
                                                // NUEVO: Capturamos la nomenclatura individual (Ej: NOMENCLAT1 o NOMENCLA10)
                                                let phNomencla = propsAdicionales[`NOMENCLAT${i}`] || propsAdicionales[`NOMENCLA${i}`] || '';
                                                
                                                phList.push({ padron: cleanPadron, index: i, nomencla: phNomencla });
                                                
                                                // Bypass: Si el usuario buscó específicamente este padron PH
                                                if (window._searchedPadron && window._searchedPadron === cleanPadron) {
                                                    explicitPhPadron = { padron: cleanPadron, index: i, nomencla: phNomencla };
                                                }
                                            }
                                        }
                                    }
                                }

                                // 3. Ruteamos el flujo según el tipo de propiedad detectado
                                if (isPH && explicitPhPadron) {
                                    // Bypass inteligente: va directo a procesar la unidad porque se buscó específicamente.
                                    // Solo su nomenclatura propia; sin caer a la de la madre (ver nomenclaturaDeSub).
                                    const nomenclaturaId = nomenclaturaDeSub(propsAdicionales, explicitPhPadron.index);
                                    procesarParcela(explicitPhPadron.padron, nomenclaturaId, f, l, propsAdicionales, explicitPhPadron.index);
                                    window._searchedPadron = null; // Limpiar flag global
                                    
                                } else if (isPH && phList.length > 0) {
                                    // Mostrar modal de selección de sub-unidades al operador
                                    mostrarModalPH(phList, f, l, propsAdicionales);
                                    window._searchedPadron = null;
                                    
                                } else {
                                    // Flujo Clásico: Parcela Simple
                                    let padronId = String(propsAdicionales.PADRON || f.properties.NRO_RENTA || f.properties.PADRON || '').trim();
                                    let nomenclaturaId = String(propsAdicionales.NOMENCLATU || propsAdicionales.NOMENCLA || f.properties.NOMENCLA || '').trim();
                                    if (!padronId && !nomenclaturaId) {
                                        closeModal();
                                        currentFeatureProps = null;
                                        avisar('Esta parcela no tiene padrón ni nomenclatura en el plano, así que no hay datos para mostrar.', { tipo: 'advertencia' });
                                    } else {
                                        procesarParcela(padronId, nomenclaturaId, f, l, propsAdicionales, '');
                                    }
                                }

                                L.DomEvent.stopPropagation(e);
                            });
                        }
                    }).addTo(geojsonLayer);
                }

                const dataM = await pedidos.manzanas;
                if (dataM) manzanasData = dataM.features || [];

                // El nombre visible tiene que seguir conteniendo "Barrios",
                // "Parcelas", "Manzanas" y "Edificado": los eventos de abajo
                // reconocen la capa por ese texto.
                const capaEtiqueta = (nombre, detalle, muestra) =>
                    `<span class="capa-muestra ${muestra}"></span><span class="capa-texto"><span class="capa-nombre">${nombre}</span><span class="capa-detalle">${detalle}</span></span>`;
                const overlays = {
                    [capaEtiqueta('Ejido municipal', 'Límite del municipio', 'muestra-ejido')]: ejidoLayer,
                    [capaEtiqueta('Hidrografía', 'Ríos y arroyos', 'muestra-agua')]: hidrografiaLayer,
                    [capaEtiqueta('Barrios', 'Nombre de cada barrio', 'muestra-texto')]: barriosLayer,
                    [capaEtiqueta('Plano parcelario', 'Polígonos de los lotes', 'muestra-plano')]: geojsonLayer,
                    [capaEtiqueta('Edificado 2026', 'Superficie construida', 'muestra-edificado')]: edificadoLayer,
                    [capaEtiqueta('Parcelas', 'Número sobre cada lote', 'muestra-texto')]: labelsLayer,
                    [capaEtiqueta('Manzanas', 'Número de manzana', 'muestra-texto')]: manzanasLayer
                };

                const ctrl = L.control.layers(null, overlays, { collapsed: false }).addTo(map);
                document.getElementById('layer-control-container').appendChild(ctrl.getContainer());
                resaltarAlPasar(document.getElementById('layer-control-container'), '.leaflet-control-layers-overlays label');

                // Estas dos salen de la base del plano. Se suman cuando llegan,
                // para no demorar el resto de las capas.
                pedidoCambios.then((cambios) => {
                    if (!cambios) return;
                    if (cambios.publicado) {
                        const el = document.getElementById('plano-fecha');
                        el.textContent = `Plano actualizado el ${cambios.publicado}`;
                        el.hidden = false;
                    }
                    if (!cambios.lotes.length) return;
                    prepararCambios(cambios);
                    ctrl.addOverlay(cambiosLayer, capaEtiqueta('Cambios del plano', 'Qué cambió en cada carga', 'muestra-cambios'));
                });
                pedidoRevisar.then((casos) => {
                    if (!casos.length) return;
                    pintarParaRevisar(casos);
                    ctrl.addOverlay(revisarLayer, capaEtiqueta('Para revisar', 'Solo lo ve quien administra', 'muestra-revisar'));
                });

                map.on('overlayadd', (e) => {
                    if (e.layer === cambiosLayer) document.getElementById('cambios-detalle').hidden = false;
                    if (e.name.includes("Barrios")) showBarrios = true;
                    if (e.name.includes("Parcelas") || e.name.includes("Nomenclatura")) showLabels = true;
                    if (e.name.includes("Manzanas")) showManzanas = true;
                    if (e.name.includes("Edificado")) showEdificado = true;
                    renderDynamicLabels();
                });
                map.on('overlayremove', (e) => {
                    if (e.layer === cambiosLayer) document.getElementById('cambios-detalle').hidden = true;
                    if (e.name.includes("Barrios")) { showBarrios = false; barriosLabelsLayer.clearLayers(); }
                    if (e.name.includes("Parcelas") || e.name.includes("Nomenclatura")) showLabels = false;
                    if (e.name.includes("Manzanas")) showManzanas = false;
                    if (e.name.includes("Edificado")) showEdificado = false;
                    renderDynamicLabels();
                });

                renderDynamicLabels();
                irAlLugarPedido();

            } catch (err) {
                console.error("Error cargando datos catastrales:", err);
            } finally {
                document.getElementById('map').classList.add('plano-listo');
                const carga = document.getElementById('carga-plano');
                carga.classList.add('listo');
                setTimeout(() => carga.remove(), 300);
            }
        }

        function toggleLayers(mostrar) {
            const abierto = document.getElementById('layers-drawer').classList.toggle('active', mostrar);
            document.getElementById('boton-capas').setAttribute('aria-expanded', String(abierto));
        }
        
        function switchBaseLayer(type) {
            // La capa de calles puede haber cambiado de proveedor sola, si el
            // primero no respondia en esta red (ver crearCapaCalles). Por eso
            // se usa la vigente y no la original.
            const calles = window.__capaCalles || osm;

            map.removeLayer(calles);
            map.removeLayer(sat);
            map.removeLayer(topo);

            if(type === 'osm') map.addLayer(calles);
            if(type === 'sat') map.addLayer(sat);
            if(type === 'topo') map.addLayer(topo);

            for (const tipo of ['osm', 'sat', 'topo']) {
                const boton = document.getElementById(`btn-${tipo}`);
                boton.classList.toggle('active', tipo === type);
                boton.setAttribute('aria-pressed', String(tipo === type));
            }
        }

        function buscarPadron() {
            const val = document.getElementById('search-input').value.trim();
            if(!val) return;
            cerrarSugerencias();

            // ----------------------------------------------------------------
            // BÚSQUEDA POR NOMENCLATURA
            //   16 a 22 dígitos: una parcela (se abre su ficha igual que con un
            //   clic). 10 dígitos: una manzana (se encuadra y se resalta).
            //   Puntos, guiones y espacios se ignoran. Si no es nomenclatura,
            //   sigue la búsqueda por padrón de siempre.
            // ----------------------------------------------------------------
            const nomen = normalizarNomenclatura(val);
            if (/^\d{16,22}$/.test(nomen) && !/[-]/.test(val)) {
                const capas = indiceNomenclaturas.get(nomen) || indiceNomenclaturas.get(nomen.padEnd(22, '0'));
                if (capas && capas.length) {
                    capas[0].fire('click');
                    return;
                }
            }
            if (/^\d{10}$/.test(nomen) && indiceManzanas.has(nomen)) {
                deseleccionarParcela();
                const grupo = indiceManzanas.get(nomen);
                const limites = L.latLngBounds([]);
                for (const l of grupo) {
                    if (l.getBounds) limites.extend(l.getBounds());
                    try { l.setStyle(ESTILO_MANZANA); manzanaResaltada.push(l); } catch (e) { /* ignorar */ }
                }
                if (limites.isValid()) map.fitBounds(limites, { padding: [60, 60], maxZoom: 19 });
                avisar(`Manzana ${nomen.substring(4, 10)} de la sección ${nomen.substring(0, 4)}: ${grupo.length} parcelas. Tocá una para ver su ficha.`);
                return;
            }
            
            let found = false;
            let nomenclaturaEncontrada = null;
            let puntoCoordenadas = null;
            
            // Flag global para permitir un bypass inteligente del Modal PH 
            // si el usuario buscó la sub-unidad específica
            window._searchedPadron = val;

            // 1. Buscamos primero en el archivo de puntos (labelsData) que contiene toda la estructura PH
            if (labelsData && labelsData.length > 0) {
                // Búsqueda por índice (ver construirIndiceBusqueda). Si por lo
                // que fuera el índice no está armado, se recorre como antes.
                const puntoEncontrado = indiceBusqueda
                    ? indiceBusqueda.get(val)
                    : labelsData.find(pt => {
                        const padron = String(pt.properties.PADRON || '').trim();
                        const renta = String(pt.properties.NRO_RENTA || pt.properties.PADRON || '').trim();
                        const text = String(pt.properties.TEXTSTRING || '').trim();

                        if (padron === val || renta === val || text === val) return true;

                        // Si no es un padrón simple, iteramos sobre los posibles PADRON_X (Propiedad Horizontal)
                        for (let i = 1; i <= 50; i++) {
                            let phPadron = String(pt.properties[`PADRON_${i}`] || '').trim();
                            if (phPadron === val) return true;
                        }
                        return false;
                    });

                if (puntoEncontrado) {
                    // Extraemos la nomenclatura para cruzar con el polígono
                    nomenclaturaEncontrada = puntoEncontrado.properties.NOMENCLATU || puntoEncontrado.properties.NOMENCLA || puntoEncontrado.properties.NOMENCLATURA;
                    if (puntoEncontrado.geometry && puntoEncontrado.geometry.coordinates) {
                        puntoCoordenadas = L.latLng(puntoEncontrado.geometry.coordinates[1], puntoEncontrado.geometry.coordinates[0]);
                    }
                }
            }

            // 2. Ahora escaneamos la capa de polígonos dibujada para simular el click.
            //
            // FIX (búsqueda de padrones PH): antes, una coincidencia de NOMENCLA/
            // NOMENCLATURA disparaba el click SIN verificar que el polígono fuera
            // realmente el que contiene el punto buscado. Como el archivo estático
            // Merlo2026Parcelas-V1.json es el mismo para todas las sub-unidades de
            // una Propiedad Horizontal (y en algunos casos esa nomenclatura puede
            // coincidir por error de carga con la de OTRA parcela), el resultado
            // podía terminar abriendo la ficha de un padrón vecino distinto al
            // buscado. Ahora toda coincidencia que no sea un match exacto de
            // PADRON/NRO_RENTA del propio polígono debe validarse geométricamente:
            // el punto de MerloPuntosNomeclaParcelasV2.json (fuente de verdad para
            // PH, con sus PADRON_1..PADRON_50) tiene que caer DENTRO del polígono
            // usando el mismo test preciso punto-en-polígono (isPointInPolygon)
            // que ya usa getPointInLayer() al hacer click manual sobre el mapa, en
            // vez de un simple chequeo de bounding box (impreciso y propenso a
            // solapar parcelas linderas).
            const buscarEnCapa = (layer) => {
                if (found) return;
                if (layer.eachLayer) {
                    layer.eachLayer(subLayer => buscarEnCapa(subLayer));
                    return;
                }
                if (!layer.feature || !layer.feature.properties) return;

                const padron = String(layer.feature.properties.PADRON || '').trim();
                const renta = String(layer.feature.properties.NRO_RENTA || '').trim();
                const nomen = String(layer.feature.properties.NOMENCLA || layer.feature.properties.NOMENCLATURA || '').trim();

                // 2.a Coincidencia directa y exacta por Padrón/Nro Renta del propio
                // polígono: válida tal cual, sin necesidad de test espacial (parcela
                // simple, no PH).
                if ((padron && padron === val) || (renta && renta === val)) {
                    layer.fire('click');
                    found = true;
                    return;
                }

                // 2.b Candidato por bounding box: solo a partir de acá se evalúan
                // coincidencias "débiles" (nomenclatura) o el fallback espacial,
                // y siempre exigiendo que el punto esté geométricamente adentro.
                if (puntoCoordenadas && layer.getBounds && layer.getBounds().contains(puntoCoordenadas)) {
                    const geojson = layer.toGeoJSON();
                    let polygonCoords = [];
                    if (geojson.geometry && geojson.geometry.type === "Polygon") {
                        polygonCoords = geojson.geometry.coordinates[0];
                    } else if (geojson.geometry && geojson.geometry.type === "MultiPolygon") {
                        polygonCoords = geojson.geometry.coordinates[0][0];
                    }

                    // Test preciso (ray-casting). isPointInPolygon() espera [lat, lng].
                    const puntoDentroDelPoligono = polygonCoords.length > 0
                        ? isPointInPolygon([puntoCoordenadas.lat, puntoCoordenadas.lng], polygonCoords)
                        : false;

                    // Se acepta si: el punto cae realmente dentro del polígono, o
                    // -como respaldo para polígonos deformes donde el ray-casting
                    // puede fallar- si además coincide la nomenclatura general.
                    if (puntoDentroDelPoligono || (nomenclaturaEncontrada && nomen === nomenclaturaEncontrada)) {
                        layer.fire('click');
                        found = true;
                    }
                }
            };

            geojsonLayer.eachLayer(buscarEnCapa);

            // Limpieza del flag en caso de no encontrarse o finalización
            setTimeout(() => { window._searchedPadron = null; }, 500);

            if(!found) {
                const input = document.getElementById('search-input');
                input.classList.add('ring-2', 'ring-red-500');
                setTimeout(() => input.classList.remove('ring-2', 'ring-red-500'), 2000);
                input.classList.add('no-esta');
                input.addEventListener('animationend', () => input.classList.remove('no-esta'), { once: true });
                avisar(`No se encontró "${escaparHtml(val)}" en el plano.`, { tipo: 'advertencia', duracion: 5000 });
            }
        }

        function escaparHtml(texto) {
            return String(texto).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        }

        // ====================================================================
        // SUGERENCIAS DEL BUSCADOR
        // --------------------------------------------------------------------
        // Mientras se escribe, muestra hasta 8 padrones o nomenclaturas del
        // plano que empiezan con lo escrito. Sale de los índices que ya están
        // en memoria (indiceBusqueda e indiceNomenclaturas): no consulta la base.
        // ====================================================================
        function sugerenciasPara(texto) {
            const val = texto.trim();
            if (val.length < 3) return [];
            const salida = [];
            const vistos = new Set();
            const agregar = (valor, tipo) => {
                if (salida.length >= 8 || vistos.has(valor)) return;
                vistos.add(valor);
                salida.push({ valor, tipo });
            };
            const nomen = normalizarNomenclatura(val);
            const pareceNomenclatura = /^\d{5,}$/.test(nomen) && !/-/.test(val);
            if (pareceNomenclatura) {
                for (const clave of indiceNomenclaturas.keys()) {
                    if (clave.startsWith(nomen)) agregar(clave, 'Nomenclatura');
                    if (salida.length >= 8) break;
                }
            }
            if (indiceBusqueda && salida.length < 8) {
                const buscado = val.toUpperCase();
                for (const clave of indiceBusqueda.keys()) {
                    if (/^\d{16,}$/.test(clave)) continue;
                    if (clave.toUpperCase().startsWith(buscado)) agregar(clave, 'Padrón');
                    if (salida.length >= 8) break;
                }
            }
            return salida;
        }

        function cerrarSugerencias() {
            const lista = document.getElementById('sugerencias-busqueda');
            if (lista) lista.hidden = true;
            document.getElementById('search-input').setAttribute('aria-expanded', 'false');
        }

        function iniciarBuscador() {
            const input = document.getElementById('search-input');
            if (!input) return;
            const lista = document.createElement('ul');
            lista.id = 'sugerencias-busqueda';
            lista.className = 'sugerencias';
            lista.setAttribute('role', 'listbox');
            lista.hidden = true;
            input.after(lista);
            input.setAttribute('autocomplete', 'off');
            input.setAttribute('role', 'combobox');
            input.setAttribute('aria-controls', 'sugerencias-busqueda');
            input.setAttribute('aria-expanded', 'false');
            const resalte = resaltarAlPasar(lista, 'li[data-valor]');
            let activa = -1;

            const pintar = () => {
                const items = sugerenciasPara(input.value);
                activa = -1;
                const escrito = input.value.trim();
                if (escrito.length < 3 || !indiceBusqueda) return cerrarSugerencias();
                // Lo ya escrito va en gris: resalta lo que falta para completar.
                lista.innerHTML = items.length ? items.map((it, i) => {
                    const n = (it.tipo === 'Padrón' ? escrito : normalizarNomenclatura(escrito)).length;
                    return `<li role="option" data-valor="${escaparHtml(it.valor)}" data-i="${i}"><span><i>${escaparHtml(it.valor.slice(0, n))}</i>${escaparHtml(it.valor.slice(n))}</span><small>${it.tipo}</small></li>`;
                }).join('') : '<li class="sin-sugerencias">Nada en el plano empieza así</li>';
                lista.hidden = false;
                input.setAttribute('aria-expanded', 'true');
            };
            const elegir = (valor) => { input.value = valor; cerrarSugerencias(); buscarPadron(); };
            const marcar = (i) => {
                const items = lista.querySelectorAll('li[data-valor]');
                items.forEach((li, j) => li.classList.toggle('activa', j === i));
                if (items[i]) resalte.ir(items[i]);
                activa = i;
            };

            input.addEventListener('input', pintar);
            input.addEventListener('keydown', (e) => {
                const items = lista.querySelectorAll('li[data-valor]');
                if (!items.length && e.key.startsWith('Arrow')) return;
                if (e.key === 'ArrowDown' && !lista.hidden) { e.preventDefault(); marcar(Math.min(activa + 1, items.length - 1)); }
                else if (e.key === 'ArrowUp' && !lista.hidden) { e.preventDefault(); marcar(Math.max(activa - 1, 0)); }
                else if (e.key === 'Enter') {
                    e.preventDefault();
                    if (activa >= 0 && items[activa]) elegir(items[activa].dataset.valor);
                    else buscarPadron();
                } else if (e.key === 'Escape') cerrarSugerencias();
            });
            lista.addEventListener('mousedown', (e) => {
                e.preventDefault();
                const li = e.target.closest('li[data-valor]');
                if (li) elegir(li.dataset.valor);
            });
            input.addEventListener('blur', () => setTimeout(cerrarSugerencias, 120));
        }
        document.addEventListener('DOMContentLoaded', iniciarBuscador);

        function toggleFilter(contentId, iconId) {
            const content = document.getElementById(contentId);
            const icon = document.getElementById(iconId);
            const cabecera = document.querySelector(`[aria-controls="${contentId}"]`);
            const abrir = cabecera.getAttribute('aria-expanded') !== 'true';
            cabecera.setAttribute('aria-expanded', String(abrir));
            icon.style.transform = abrir ? 'rotate(180deg)' : 'rotate(0deg)';
            desplegar(cabecera.parentNode, content, abrir);
        }

        // Abre o cierra un bloque sin animar su alto, que obligaría a acomodar
        // todo el panel en cada cuadro. El bloque ocupa su lugar de una vez y lo
        // que se mueve es lo de abajo, mientras un recorte lo va descubriendo.
        function desplegar(caja, contenido, abrir) {
            (caja.moviendo || []).forEach((a) => a.cancel());
            contenido.classList.remove('hidden');
            const alto = contenido.offsetHeight;
            const cerrado = `inset(-24px -24px ${alto}px)`;
            const pasos = (a, b) => (abrir ? [a, b] : [b, a]);
            const animaciones = [animar(caja, pasos({ clipPath: cerrado }, { clipPath: 'inset(-24px)' }), 220)];
            for (let el = caja.nextElementSibling; el; el = el.nextElementSibling) {
                animaciones.push(animar(el, pasos({ transform: `translateY(${-alto}px)` }, { transform: 'none' }), 220));
            }
            caja.moviendo = animaciones.filter(Boolean);
            if (abrir) return;
            if (caja.moviendo.length) caja.moviendo[0].onfinish = () => contenido.classList.add('hidden');
            else contenido.classList.add('hidden');
        }

        let moveTimer;
        map.on('moveend', () => {
            clearTimeout(moveTimer);
            moveTimer = setTimeout(renderDynamicLabels, 150);
        });

        window.onload = () => {
            loadData();
            // Las listas de zonificación y barrio se llenan aparte: si la base
            // no responde, el mapa igual carga y los demás filtros funcionan.
            cargarOpcionesFiltro();
            cargarRubrosComercio();
        };

        // ====================================================================
        // APARIENCIA: PALETAS Y COLORES A GUSTO
        // --------------------------------------------------------------------
        // Preferencia de cada navegador (localStorage), no del servidor: no
        // toca datos ni afecta a otros usuarios. El acento de la interfaz sale
        // de las variables --acento-* (ver tailwind.config.js y app.css); los
        // colores del mapa pisan los objetos ESTILO_* y se repintan las capas.
        // ====================================================================
        const CLAVE_APARIENCIA = 'apariencia-visor';
        const MAPA_ORIGINAL = {
            parcelas: ESTILO_BASE.color, seleccion: ESTILO_SELECCION.color,
            manzana: ESTILO_MANZANA.color, edificado: ESTILO_EDIFICADO.color, grosor: ESTILO_BASE.weight
        };

        // acento: null = el emerald original, exacto, sin recalcular.
        const PALETAS = [
            { id: 'original', nombre: 'Esmeralda', acento: null,
              parcelas: '#14b8a6', seleccion: '#f59e0b', manzana: '#0ea5e9', edificado: '#dc2626' },
            { id: 'azul', nombre: 'Institucional', acento: '#1d4ed8',
              parcelas: '#3b82f6', seleccion: '#f97316', manzana: '#a855f7', edificado: '#dc2626' },
            { id: 'escudo', nombre: 'Escudo', acento: '#2f7d4f',
              parcelas: '#2f7d4f', seleccion: '#d7261e', manzana: '#5bb8e8', edificado: '#ea580c' },
            { id: 'grafito', nombre: 'Grafito', acento: '#475569',
              parcelas: '#64748b', seleccion: '#e11d48', manzana: '#0284c7', edificado: '#ea580c' },
            { id: 'tierra', nombre: 'Tierra', acento: '#9a3412',
              parcelas: '#b45309', seleccion: '#2563eb', manzana: '#15803d', edificado: '#be123c' },
            { id: 'contraste', nombre: 'Alto contraste', acento: '#111827',
              parcelas: '#1d4ed8', seleccion: '#facc15', manzana: '#db2777', edificado: '#dc2626', grosor: 1.3 }
        ];

        function hexARgb(hex) {
            const n = parseInt(hex.replace('#', ''), 16);
            return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
        }
        function rgbAHex(rgb) {
            return '#' + rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('');
        }

        // Escala 50..950 a partir de un color base (que queda como 600):
        // mezcla con blanco hacia los claros y con negro hacia los oscuros.
        function escalaDeAcento(hex) {
            const base = hexARgb(hex);
            const mezcla = (destino, t) => base.map((c) => c + (destino - c) * t);
            return {
                50: mezcla(255, 0.94), 100: mezcla(255, 0.86), 200: mezcla(255, 0.7),
                300: mezcla(255, 0.5), 400: mezcla(255, 0.28), 500: mezcla(255, 0.12),
                600: base, 700: mezcla(0, 0.18), 800: mezcla(0, 0.34),
                900: mezcla(0, 0.48), 950: mezcla(0, 0.66)
            };
        }

        function leerApariencia() {
            try {
                const guardada = JSON.parse(localStorage.getItem(CLAVE_APARIENCIA) || 'null');
                if (guardada && typeof guardada === 'object') return guardada;
            } catch (e) { /* preferencia corrupta: se ignora */ }
            return { paleta: 'original' };
        }

        // Convierte lo guardado en valores concretos: paleta base + retoques.
        function resolverApariencia(pref) {
            const paleta = PALETAS.find((p) => p.id === pref.paleta) || PALETAS[0];
            return {
                acento: pref.acento !== undefined ? pref.acento : paleta.acento,
                parcelas: pref.parcelas || paleta.parcelas,
                seleccion: pref.seleccion || paleta.seleccion,
                manzana: pref.manzana || paleta.manzana,
                edificado: pref.edificado || paleta.edificado || MAPA_ORIGINAL.edificado,
                grosor: Number(pref.grosor) || paleta.grosor || MAPA_ORIGINAL.grosor
            };
        }

        function aplicarAcento(hex) {
            const raiz = document.documentElement.style;
            Object.keys(escalaDeAcento('#000000')).forEach((t) => raiz.removeProperty(`--acento-${t}`));
            if (!hex) return;
            const escala = escalaDeAcento(hex);
            Object.entries(escala).forEach(([t, rgb]) => {
                raiz.setProperty(`--acento-${t}`, rgb.map(Math.round).join(' '));
            });
        }

        function aplicarColoresMapa(v) {
            const baseAnterior = { color: ESTILO_BASE.color, weight: ESTILO_BASE.weight };
            Object.assign(ESTILO_BASE, { color: v.parcelas, fillColor: v.parcelas, weight: v.grosor });
            document.documentElement.style.setProperty('--color-parcelas', v.parcelas);
            Object.assign(ESTILO_HOVER, { color: rgbAHex(hexARgb(v.parcelas).map((c) => c * 0.7)), fillColor: v.parcelas });
            Object.assign(ESTILO_SELECCION, { color: v.seleccion, fillColor: v.seleccion });
            Object.assign(ESTILO_MANZANA, { color: v.manzana, fillColor: v.manzana });
            // El rojo original rellena con un tono más claro (#ef4444); se respeta.
            const rellenoEdificado = v.edificado === MAPA_ORIGINAL.edificado ? '#ef4444' : v.edificado;
            Object.assign(ESTILO_EDIFICADO, { color: v.edificado, fillColor: rellenoEdificado });
            document.documentElement.style.setProperty('--color-edificado', v.edificado);
            edificadoLayer.eachLayer((grupo) => { if (grupo.setStyle) grupo.setStyle(ESTILO_EDIFICADO); });

            // Repinta solo lo que estaba en el estilo base, la selección y la
            // manzana resaltada. El resultado de un filtro queda como está.
            geojsonLayer.eachLayer((grupo) => {
                const capas = grupo.eachLayer ? [] : [grupo];
                if (grupo.eachLayer) grupo.eachLayer((l) => capas.push(l));
                capas.forEach((l) => {
                    if (!l.setStyle || !l.options) return;
                    if (l === selectedLayer) l.setStyle(ESTILO_SELECCION);
                    else if (manzanaResaltada.includes(l)) l.setStyle(ESTILO_MANZANA);
                    else if (l.options.color === baseAnterior.color && l.options.weight === baseAnterior.weight) l.setStyle(ESTILO_BASE);
                });
            });
        }

        function aplicarApariencia(pref) {
            const v = resolverApariencia(pref);
            aplicarAcento(v.acento);
            aplicarColoresMapa(v);
            return v;
        }

        function guardarApariencia(pref) {
            try { localStorage.setItem(CLAVE_APARIENCIA, JSON.stringify(pref)); } catch (e) { /* modo privado */ }
            const v = aplicarApariencia(pref);
            pintarPanelApariencia(pref, v);
        }

        // Se aplica apenas carga el script para que no parpadee el verde.
        aplicarApariencia(leerApariencia());

        function pintarPanelApariencia(pref, v) {
            const panel = document.getElementById('panel-apariencia');
            if (!panel) return;
            panel.querySelectorAll('[data-paleta]').forEach((b) => {
                const activa = b.dataset.paleta === pref.paleta && !pref.acento && !pref.parcelas && !pref.seleccion && !pref.manzana && !pref.edificado && !pref.grosor;
                b.classList.toggle('activa', activa);
                b.setAttribute('aria-pressed', activa ? 'true' : 'false');
            });
            const acentoActual = v.acento || '#059669';
            panel.querySelector('[data-campo="acento"]').value = acentoActual;
            panel.querySelector('[data-campo="parcelas"]').value = v.parcelas;
            panel.querySelector('[data-campo="seleccion"]').value = v.seleccion;
            panel.querySelector('[data-campo="manzana"]').value = v.manzana;
            panel.querySelector('[data-campo="edificado"]').value = v.edificado;
            panel.querySelector('[data-campo="grosor"]').value = v.grosor;
        }

        function crearPanelApariencia() {
            const panel = document.createElement('div');
            panel.id = 'panel-apariencia';
            panel.className = 'panel-apariencia';
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-label', 'Apariencia');
            panel.setAttribute('data-html2canvas-ignore', 'true');

            const muestras = PALETAS.map((p) => {
                const acento = p.acento || '#059669';
                const grilla = `linear-gradient(${p.parcelas} 1px, transparent 1px), linear-gradient(90deg, ${p.parcelas} 1px, transparent 1px)`;
                return `
                <button type="button" class="paleta" data-paleta="${p.id}" aria-pressed="false" title="${escaparHtml(p.nombre)}">
                    <span class="paleta-mini" aria-hidden="true">
                        <b style="background:${rgbAHex(escalaDeAcento(acento)[950])}"></b>
                        <i style="background-image:${grilla}"></i>
                        <u style="background:${p.manzana}"></u>
                        <em style="background:${p.seleccion}"></em>
                    </span>
                    <span class="paleta-pie">
                        <span class="paleta-nombre">${escaparHtml(p.nombre)}</span>
                        <span class="paleta-check material-icons">check_circle</span>
                    </span>
                </button>`;
            }).join('');

            panel.innerHTML = `
                <div class="apariencia-cab">
                    <div><small>Preferencias</small><strong>Apariencia</strong></div>
                    <button type="button" class="apariencia-cerrar" aria-label="Cerrar"><span class="material-icons">close</span></button>
                </div>
                <div class="apariencia-seccion">Paletas</div>
                <div class="paletas">${muestras}</div>
                <div class="apariencia-seccion">Ajuste fino</div>
                <label class="apariencia-fila">Interfaz <input type="color" data-campo="acento"></label>
                <label class="apariencia-fila">Parcelas <input type="color" data-campo="parcelas"></label>
                <label class="apariencia-fila">Selección <input type="color" data-campo="seleccion"></label>
                <label class="apariencia-fila">Manzana buscada <input type="color" data-campo="manzana"></label>
                <label class="apariencia-fila">Edificado <input type="color" data-campo="edificado"></label>
                <label class="apariencia-fila">Grosor de línea <input type="range" min="0.4" max="2.5" step="0.1" data-campo="grosor"></label>
                <div class="apariencia-pie">
                    <p class="apariencia-nota">Se guarda en este navegador.</p>
                    <button type="button" class="apariencia-restablecer">Restablecer</button>
                </div>`;

            panel.querySelector('.apariencia-cerrar').addEventListener('click', () => alternarApariencia(false));
            panel.querySelectorAll('[data-paleta]').forEach((b) => {
                b.addEventListener('click', () => guardarApariencia({ paleta: b.dataset.paleta }));
            });
            panel.querySelectorAll('[data-campo]').forEach((input) => {
                input.addEventListener('input', () => {
                    const pref = leerApariencia();
                    pref[input.dataset.campo] = input.type === 'range' ? Number(input.value) : input.value;
                    guardarApariencia(pref);
                });
            });
            panel.querySelector('.apariencia-restablecer').addEventListener('click', () => guardarApariencia({ paleta: 'original' }));

            document.body.appendChild(panel);
            return panel;
        }

        function alternarApariencia(mostrar) {
            const panel = document.getElementById('panel-apariencia') || crearPanelApariencia();
            const abrir = mostrar === undefined ? !panel.classList.contains('abierto') : mostrar;
            panel.classList.toggle('abierto', abrir);
            const boton = document.getElementById('boton-apariencia');
            if (boton) boton.setAttribute('aria-expanded', abrir ? 'true' : 'false');
            if (abrir) {
                const pref = leerApariencia();
                pintarPanelApariencia(pref, resolverApariencia(pref));
            }
        }

        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            const panel = document.getElementById('panel-apariencia');
            if (panel && panel.classList.contains('abierto')) alternarApariencia(false);
        });
        document.addEventListener('click', (e) => {
            const panel = document.getElementById('panel-apariencia');
            if (!panel || !panel.classList.contains('abierto')) return;
            if (panel.contains(e.target) || e.target.closest('#boton-apariencia')) return;
            alternarApariencia(false);
        });
