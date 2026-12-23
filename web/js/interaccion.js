/* ============================================================================
   interaccion.js  —  CURSOR, TECLADO Y MENÚS
   ----------------------------------------------------------------------------
   Piezas que comparten todos los menús y botones del visor. Va antes que
   app.js, que las usa. Lo que se puede resolver con CSS está en css/app.css
   (sección CURSOR Y MENÚS); acá queda solo lo que necesita medir o esperar.
   ============================================================================ */

        // --------------------------------------------------------------------
        // Resalte que acompaña al cursor
        // En lugar de prender y apagar el fondo de cada renglón, hay uno solo
        // que se desliza de un renglón al otro. Sirve igual con el teclado.
        // --------------------------------------------------------------------
        function resaltarAlPasar(lista, renglones) {
            const resalte = document.createElement('span');
            resalte.className = 'resalte';
            resalte.setAttribute('aria-hidden', 'true');
            lista.classList.add('con-resalte');

            const ir = (renglon) => {
                // Las listas que se vuelven a armar se llevan puesto el resalte.
                if (resalte.parentNode !== lista) { lista.appendChild(resalte); resalte.classList.remove('visible'); }
                let y = 0;
                for (let el = renglon; el && el !== lista; el = el.offsetParent) y += el.offsetTop;
                const aparece = !resalte.classList.contains('visible');
                if (aparece) resalte.style.transition = 'none';
                resalte.style.height = `${renglon.offsetHeight}px`;
                resalte.style.transform = `translateY(${y}px)`;
                if (aparece) { void resalte.offsetWidth; resalte.style.transition = ''; }
                resalte.classList.add('visible');
            };
            const irse = () => resalte.classList.remove('visible');
            const buscar = (e) => { const r = e.target.closest(renglones); return r && lista.contains(r) ? r : null; };

            lista.addEventListener('pointerover', (e) => {
                if (e.pointerType !== 'mouse') return;
                const r = buscar(e);
                if (r) ir(r); else irse();
            });
            lista.addEventListener('pointerleave', () => {
                const conFoco = lista.querySelector(':focus-visible');
                const r = conFoco && conFoco.closest(renglones);
                if (r) ir(r); else irse();
            });
            lista.addEventListener('focusin', (e) => { const r = buscar(e); if (r && e.target.matches(':focus-visible')) ir(r); });
            lista.addEventListener('focusout', (e) => { if (!lista.contains(e.relatedTarget)) irse(); });
            return { ir, irse };
        }

        // --------------------------------------------------------------------
        // Flechas, Inicio y Fin dentro de un menú desplegable
        // --------------------------------------------------------------------
        function moverConFlechas(lista) {
            lista.addEventListener('keydown', (e) => {
                const opciones = [...lista.querySelectorAll('a, button')].filter((o) => o.offsetParent);
                const i = opciones.indexOf(document.activeElement);
                const destino = {
                    ArrowDown: (i + 1) % opciones.length,
                    ArrowUp: (i <= 0 ? opciones.length : i) - 1,
                    Home: 0,
                    End: opciones.length - 1
                }[e.key];
                if (destino === undefined) return;
                e.preventDefault();
                opciones[destino].focus();
            });
        }

        // --------------------------------------------------------------------
        // Ayuda al pasar por un botón
        // Reemplaza al cartel amarillo del navegador, que tarda y no se puede
        // mostrar con el teclado. El texto sale del title del propio botón; lo
        // que va entre paréntesis al final, "(tecla M)", se dibuja como tecla.
        // --------------------------------------------------------------------
        (function iniciarAyudas() {
            const ayuda = document.createElement('div');
            if (!ayuda.showPopover) return;   // navegador viejo: queda el title de siempre
            ayuda.id = 'ayuda';
            ayuda.className = 'ayuda';
            ayuda.setAttribute('popover', 'manual');
            ayuda.setAttribute('role', 'tooltip');
            ayuda.setAttribute('data-html2canvas-ignore', 'true');
            document.body.appendChild(ayuda);

            let dueno = null, espera = 0, ultimaVez = 0;

            const ocultar = () => {
                clearTimeout(espera);
                if (ayuda.matches(':popover-open')) { ayuda.hidePopover(); ultimaVez = performance.now(); }
                dueno = null;
            };
            const mostrar = (el) => {
                if (!el.isConnected) return;
                const [, texto, tecla] = /^(.*?)(?:\s*\((?:tecla )?(\S{1,3})\))?$/s.exec(el.dataset.ayuda);
                ayuda.textContent = texto;
                if (tecla) {
                    const k = document.createElement('kbd');
                    k.textContent = tecla;
                    ayuda.appendChild(k);
                }
                ayuda.showPopover();
                const caja = el.getBoundingClientRect();
                const { offsetWidth: ancho, offsetHeight: alto } = ayuda;
                const abajo = caja.bottom + 8 + alto < window.innerHeight;
                ayuda.classList.toggle('arriba', !abajo);
                ayuda.style.left = `${Math.max(8, Math.min(caja.left + caja.width / 2 - ancho / 2, window.innerWidth - ancho - 8))}px`;
                ayuda.style.top = `${abajo ? caja.bottom + 8 : caja.top - alto - 8}px`;
            };
            const pedir = (el, demora) => {
                if (el === dueno) return;
                ocultar();
                if (!el) return;
                if (el.title) {
                    if (!el.hasAttribute('aria-label') && !el.textContent.trim()) el.setAttribute('aria-label', el.title);
                    el.dataset.ayuda = el.title;
                    el.removeAttribute('title');
                }
                // Con el menú del propio botón abierto, la ayuda estorba.
                if (!el.dataset.ayuda || el.getAttribute('aria-expanded') === 'true') return;
                dueno = el;
                // Recorriendo botones vecinos, el segundo cartel sale enseguida.
                espera = setTimeout(mostrar, performance.now() - ultimaVez < 300 ? 0 : demora, el);
            };
            const conAyuda = (e) => e.target.closest ? e.target.closest('[title], [data-ayuda]') : null;

            document.addEventListener('pointerover', (e) => { if (e.pointerType === 'mouse') pedir(conAyuda(e), 450); });
            document.addEventListener('focusin', (e) => { if (e.target.matches(':focus-visible')) pedir(conAyuda(e), 450); });
            document.addEventListener('focusout', ocultar);
            document.addEventListener('pointerleave', ocultar);
            for (const evento of ['pointerdown', 'keydown', 'wheel']) document.addEventListener(evento, ocultar, { capture: true, passive: true });
        })();
