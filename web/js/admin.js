// ============================================================================
// Panel de administración del plano — lógica de la página.
// Habla con /api/admin/*. La página ya está detrás del login de usuario; acá
// se manejan el permiso del panel y sus acciones.
// ============================================================================
'use strict';

(function () {
  let usuario = '';
  const $ = (id) => document.getElementById(id);
  async function api(ruta, opciones) {
    const r = await fetch(ruta, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opciones));
    let cuerpo = null;
    try { cuerpo = await r.json(); } catch (_) { /* sin cuerpo */ }
    if (!r.ok) throw Object.assign(new Error((cuerpo && cuerpo.error) || ('Error ' + r.status)), { status: r.status, cuerpo });
    return cuerpo;
  }
  const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('es-AR'));

  // -------- puerta de la clave ----------------------------------------------
  async function arrancar() {
    try {
      const s = await api('/api/admin/sesion');
      usuario = s.usuario;
      if (s.porUsuario && !s.permiso) {
        $('gate').classList.remove('hide');
        avisoPuerta('El usuario ' + s.usuario + ' no tiene permiso para administrar el plano. Se da en el servidor con: node herramientas\\usuarios.js panel ' + s.usuario + ' si');
        $('campoClave').classList.add('hide'); $('btnEntrar').classList.add('hide');
        return;
      }
      if (!s.porUsuario && !s.claveConfigurada) {
        $('gate').classList.remove('hide');
        avisoPuerta('Nadie tiene permiso para el panel todavía. Se da en el servidor con: node herramientas\\usuarios.js panel ' + s.usuario + ' si');
        $('campoClave').classList.add('hide'); $('btnEntrar').classList.add('hide');
        return;
      }
      if (s.admin) return entrar();
      if (s.porUsuario) {
        $('campoClaveTxt').textContent = 'Tu contraseña del visor';
        $('ayudaClave').textContent = 'Entrás como ' + s.usuario + '. Se pide de nuevo para proteger el plano.';
        $('ayudaClave').classList.remove('hide');
      }
      $('gate').classList.remove('hide');
      $('clave').focus();
    } catch (e) {
      $('gate').classList.remove('hide');
      avisoPuerta('No hay conexión con el servidor. Revisá que esté encendido y recargá la página.');
    }
  }

  function avisoPuerta(texto) {
    $('gateMsg').textContent = texto;
    $('gateMsg').classList.remove('hide');
  }

  async function login() {
    const err = $('gateErr'); err.classList.add('hide');
    try {
      await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ clave: $('clave').value }) });
      entrar();
    } catch (e) {
      err.textContent = e.message; err.classList.remove('hide');
      $('formClave').classList.add('no-entra');
      $('clave').select();
    }
  }

  function entrar() {
    $('gate').classList.add('hide');
    $('app').classList.remove('hide');
    marcarSeccion(document.querySelector('nav .act'));
    cargarEstado();
    cargarRevisar();
    retomar().catch(() => {});
  }

  // -------- navegación ------------------------------------------------------
  function marcarSeccion(boton) {
    boton.parentNode.style.setProperty('--donde', boton.offsetTop + 'px');
  }

  const vistas = [...document.querySelectorAll('nav button')];
  vistas.forEach((a) => a.addEventListener('click', () => {
    vistas.forEach((x) => { x.classList.remove('act'); x.removeAttribute('aria-current'); });
    a.classList.add('act'); a.setAttribute('aria-current', 'page');
    marcarSeccion(a);
    const v = a.dataset.v;
    document.querySelectorAll('section[data-view]').forEach((s) => s.classList.toggle('hide', s.dataset.view !== v));
    if (v === 'historial') cargarLotes();
    if (v === 'estado') cargarEstado();
  }));

  // -------- cargar plano ----------------------------------------------------
  const APLICAR = 'Aplicar y publicar en el mapa';
  let loteId = null, confirmar = null, ocupado = false;
  const drop = $('drop'), file = $('file');
  drop.addEventListener('click', () => file.click());
  drop.addEventListener('dragover', (e) => { e.preventDefault(); if (!ocupado) drop.classList.add('encima'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('encima'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('encima'); if (e.dataTransfer.files[0] && !ocupado) subir(e.dataTransfer.files[0]); });
  file.addEventListener('change', () => { if (file.files[0]) subir(file.files[0]); file.value = ''; });

  function mostrar(id, si) { $(id).classList.toggle('hide', !si); }
  function marcarPaso(n, estado) { $('paso' + n).className = 'paso' + (estado ? ' ' + estado : ''); }
  function error(id, texto) { $(id).textContent = texto || ''; mostrar(id, texto); }

  function ocultarResultado() {
    loteId = null;
    ['resultado', 'aplicado', 'errCarga', 'errAplicar', 'alerta'].forEach((id) => mostrar(id, false));
    mostrar('esperaResultado', true);
    marcarPaso(1, ''); marcarPaso(2, 'espera');
  }

  function avance(texto, porcentaje) {
    $('avanceTxt').textContent = texto;
    const riel = $('avanceBarra');
    riel.classList.toggle('sin-medida', porcentaje == null);
    if (porcentaje == null) { riel.removeAttribute('aria-valuenow'); riel.firstElementChild.style.transform = ''; return; }
    riel.setAttribute('aria-valuenow', Math.round(porcentaje));
    riel.firstElementChild.style.transform = 'scaleX(' + porcentaje / 100 + ')';
  }

  function trabajando(si) {
    ocupado = si;
    drop.disabled = si;
    mostrar('avance', si);
  }

  // Un aviso del navegador si se cierra la página con el archivo a medio subir.
  let subiendo = false;
  window.addEventListener('beforeunload', (e) => { if (subiendo) e.preventDefault(); });

  function archivoElegido(nombre, detalle) {
    drop.classList.add('hay');
    $('dropIcono').textContent = 'description';
    $('dropTxt').textContent = nombre;
    $('dropNota').textContent = detalle;
  }

  async function subir(f) {
    ocultarResultado();
    archivoElegido(f.name, (f.size / 1e6).toLocaleString('es-AR', { maximumFractionDigits: 1 }) + ' MB. Tocá para elegir otro.');
    if (/\.dwg$/i.test(f.name)) return error('errCarga', 'Este archivo es un DWG. En AutoCAD, usá Guardar como y elegí DXF.');
    trabajando(true);
    avance('Subiendo el archivo…', 0);
    try {
      subiendo = true;
      const { id } = await enviar(f);
      subiendo = false;
      await seguir(id);
    } catch (e) {
      error('errCarga', e.message);
    } finally {
      subiendo = false;
      trabajando(false);
    }
  }

  // XMLHttpRequest y no fetch: es el que informa cuánto lleva subido.
  function enviar(f) {
    return new Promise((bien, mal) => {
      const x = new XMLHttpRequest();
      x.open('POST', '/api/admin/plano/subir?archivo=' + encodeURIComponent(f.name));
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      x.upload.onprogress = (e) => avance('Subiendo el archivo…', 100 * e.loaded / e.total);
      x.onload = () => {
        let c = null;
        try { c = JSON.parse(x.responseText); } catch (_) { /* sin cuerpo */ }
        if (x.status === 202) bien(c); else mal(new Error((c && c.error) || 'Error ' + x.status));
      };
      x.onerror = () => mal(new Error('Se cortó la conexión mientras se subía el archivo. Probá de nuevo.'));
      x.send(f);
    });
  }

  const PASOS = {
    subiendo: 'Subiendo el archivo…',
    convirtiendo: 'Leyendo el DXF. Puede tardar un par de minutos.',
    comparando: 'Comparando con el plano vigente…'
  };
  async function seguir(id) {
    for (;;) {
      const { trabajo: t } = await api('/api/admin/plano/trabajo');
      if (!t || (id && t.id !== id)) throw new Error('El servidor se reinició o se cargó otro plano. Volvé a subir el archivo.');
      if (t.paso === 'error') throw new Error(t.error);
      if (t.paso === 'listo') { loteId = t.loteId; mostrarDelta(t); return; }
      avance(PASOS[t.paso], null);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  // Si se recargó la página con un plano en curso o sin aplicar, se retoma.
  async function retomar() {
    const { trabajo: t } = await api('/api/admin/plano/trabajo');
    if (!t || t.paso === 'error') return;
    archivoElegido(t.archivo, 'Lo subió ' + t.usuario + '. Tocá para elegir otro.');
    trabajando(true);
    try { await seguir(t.id); } catch (e) { error('errCarga', e.message); } finally { trabajando(false); }
  }

  function pedirConfirmacion(alertas, numero) {
    confirmar = numero;
    mostrar('alerta', numero != null);
    if (numero == null) return;
    $('alertaTxt').innerHTML = alertas.map((a) => '<p>' + esc(a.texto) + '</p>').join('');
    $('confirmarTxt').textContent = 'Si es correcto, escribí ' + fmt(numero) + ' para confirmar';
    $('confirmar').value = '';
    revisarBoton();
  }
  function revisarBoton() {
    $('btnAplicar').disabled = confirmar != null && $('confirmar').value.replace(/\D/g, '') !== String(confirmar);
  }
  $('confirmar').addEventListener('input', revisarBoton);

  function mostrarDelta({ delta: d, carga, informe }) {
    const valores = {
      kAlta: d.altas, kBaja: d.bajas, kCambio: d.cambios_forma, kDatos: d.cambios_datos,
      kSin: d.sin_cambio, kRev: d.para_revisar
    };
    Object.entries(valores).forEach(([id, n]) => {
      $(id).textContent = fmt(n);
      $(id).parentElement.classList.toggle('cero', !n);
    });
    const afuera = carga.descartados + ((informe && informe.fueraDeMerlo) || 0);
    $('tituloResultado').textContent = 'El plano trae ' + fmt(carga.cargados) + ' parcelas' +
      (afuera ? ' (' + fmt(afuera) + ' dibujos quedaron afuera por no tener una forma válida)' : '') + '. Todavía no se guardó nada.';
    $('btnAplicar').disabled = false; $('btnAplicar').textContent = APLICAR;
    mostrar('btnAplicar', true);
    pedirConfirmacion(d.alertas, d.confirmar);
    mostrar('esperaResultado', false);
    mostrar('resultado', true);
    marcarPaso(1, 'hecho'); marcarPaso(2, '');
    $('paso2').scrollIntoView({ behavior: quieto() ? 'auto' : 'smooth', block: 'nearest' });
  }

  $('btnAplicar').addEventListener('click', async () => {
    if (!loteId) return;
    error('errAplicar');
    $('btnAplicar').disabled = true; $('btnAplicar').textContent = 'Aplicando…';
    try {
      const r = await api('/api/admin/plano/aplicar', { method: 'POST', body: JSON.stringify({ loteId, confirmar }) });
      $('tituloResultado').textContent = 'Diferencias que se guardaron.';
      mostrar('btnAplicar', false); mostrar('alerta', false);
      $('aplicado').innerHTML = '<p><b>Cambios aplicados en el lote #' + r.loteId + '.</b></p>' + (r.publicado
        ? '<p>El mapa ya muestra el plano nuevo. Quien tenga el visor abierto lo ve al recargar la página.</p>'
        : '<p>No se pudo pasar al mapa: ' + esc(r.errorPublicar) + ' Los cambios están guardados. Probá con Publicar en el mapa.</p>');
      mostrar('aplicado', true);
      $('aplicado').scrollIntoView({ block: 'nearest' });
      marcarPaso(2, 'hecho');
      cargarEstado(); cargarRevisar();
    } catch (e) {
      $('btnAplicar').textContent = APLICAR; $('btnAplicar').disabled = false;
      if (e.status === 422) pedirConfirmacion(e.cuerpo.alertas, e.cuerpo.confirmar);
      error('errAplicar', e.message);
    }
  });

  $('btnPublicar').addEventListener('click', async () => {
    error('errPublicar');
    $('btnPublicar').disabled = true;
    try { await api('/api/admin/plano/publicar', { method: 'POST' }); await cargarEstado(); }
    catch (e) { error('errPublicar', e.message); }
    finally { $('btnPublicar').disabled = false; }
  });

  // -------- historial -------------------------------------------------------
  async function cargarLotes() {
    try {
      const { lotes } = await api('/api/admin/plano/lotes');
      $('tbLotes').innerHTML = lotes.length ? lotes.map((l) =>
        '<tr><td>#' + l.id + '</td><td>' + fechaDe(l.aplicado_en) + '</td><td>' + esc(l.archivo) + '</td>' +
        celda(l.altas, 'v-alta') + celda(l.bajas, 'v-baja') + celda(l.cambios_forma, 'v-cambio') +
        celda(l.cambios_datos, 'v-cambio') + '<td>' + esc(l.aplicado_por || 'Sin registrar') + '</td><td>' + (l.publicado_en ? fechaDe(l.publicado_en) : 'No') + '</td></tr>'
      ).join('') : '<tr><td colspan="9" class="vacio"><span class="material-icons" aria-hidden="true">upload_file</span>Todavía no se cargó ningún plano. Empezá por Cargar plano nuevo.</td></tr>';
    } catch (e) { errTabla('tbLotes', 9, e); }
  }

  // -------- para revisar ----------------------------------------------------
  const TIPOS = {
    sin_padron: 'Sin padrón',
    franja: 'Franja sin padrón',
    padron_repetido: 'Padrón repetido',
    padron_incompleto: 'Padrón incompleto',
    nomenclatura_repetida: 'Nomenclatura repetida',
    nomenclatura_rara: 'Nomenclatura con otro largo',
    varias_claves: 'Varias claves en una parcela',
    encimada: 'Parcelas encimadas'
  };
  let casos = [], tipoElegido = '';

  async function cargarRevisar() {
    try {
      casos = (await api('/api/admin/plano/revisar')).revisar;
      pintarRevisar();
    } catch (e) { errTabla('tbRevisar', 5, e); }
  }

  function pintarRevisar() {
    const solo = $('soloPendientes').checked;
    const aLaVista = casos.filter((c) => !solo || !c.estado);
    const cuantos = (t) => aLaVista.filter((c) => !t || c.tipo === t).length;
    $('navRev').textContent = fmt(casos.filter((c) => !c.estado).length || null).replace('—', '');
    $('filtros').innerHTML = ['', ...Object.keys(TIPOS)].map((t) =>
      '<button type="button" data-t="' + t + '" aria-pressed="' + (t === tipoElegido) + '">' + (TIPOS[t] || 'Todos') + '<b>' + fmt(cuantos(t)) + '</b></button>').join('');
    const filas = aLaVista.filter((c) => !tipoElegido || c.tipo === tipoElegido);
    $('tbRevisar').innerHTML = filas.length ? filas.map((c) =>
      '<tr><td>' + esc(c.nro_renta || 'Sin padrón') + '</td><td>' + esc(c.nomencla || 'Sin dato') + '<small>' + fmt(c.area_m2) + ' m²</small></td>' +
      '<td class="que">' + esc(TIPOS[c.tipo] || c.tipo) + (c.detalle ? '<small>' + esc(c.detalle) + '</small>' : '') + '</td>' +
      '<td>' + (c.lat == null ? 'Sin ubicación' : '<a href="/?ver=' + c.lat.toFixed(7) + ',' + c.lng.toFixed(7) + '" target="visor">Ver en el mapa</a>') + '</td>' +
      '<td><div class="resp" data-i="' + casos.indexOf(c) + '">' +
      '<button type="button" data-e="bien" class="' + (c.estado === 'bien' ? 'si' : '') + '" aria-pressed="' + (c.estado === 'bien') + '">Está bien</button>' +
      '<button type="button" data-e="corregir" class="' + (c.estado === 'corregir' ? 'no' : '') + '" aria-pressed="' + (c.estado === 'corregir') + '">Corregir</button></div>' +
      (c.usuario ? '<small>' + esc(c.usuario) + '</small>' : '') + '</td></tr>'
    ).join('') : '<tr><td colspan="5" class="vacio"><span class="material-icons" aria-hidden="true">task_alt</span>No queda nada por mirar acá.</td></tr>';
  }

  $('filtros').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) { tipoElegido = b.dataset.t; pintarRevisar(); }
  });
  $('soloPendientes').addEventListener('change', pintarRevisar);
  $('tbRevisar').addEventListener('click', async (e) => {
    const b = e.target.closest('.resp button');
    if (!b) return;
    const c = casos[b.parentElement.dataset.i];
    const nuevo = c.estado === b.dataset.e ? '' : b.dataset.e;
    b.disabled = true;
    try {
      await api('/api/admin/plano/revisar', { method: 'POST', body: JSON.stringify({ huella: c.huella, tipo: c.tipo, estado: nuevo }) });
      casos.filter((x) => x.huella === c.huella && x.tipo === c.tipo).forEach((x) => { x.estado = nuevo; x.usuario = nuevo ? usuario : ''; });
      error('errRevisar');
      // Si la fila se va de la lista, se la ve salir antes de volver a pintarla.
      if (nuevo && $('soloPendientes').checked && !quieto()) {
        b.classList.add(nuevo === 'bien' ? 'si' : 'no');
        await b.closest('tr').animate([{ opacity: 1 }, { opacity: 0, transform: 'translateX(16px)' }], { duration: 220, delay: 120, easing: 'ease-in', fill: 'forwards' }).finished;
      }
      pintarRevisar();
    } catch (err) { b.disabled = false; error('errRevisar', err.message); }
  });

  // -------- explorar --------------------------------------------------------
  $('formBuscar').addEventListener('submit', (e) => { e.preventDefault(); buscar(); });
  async function buscar() {
    const q = $('qParcela').value.trim();
    if (!q) return;
    $('historia').innerHTML = '<p class="nota">Buscando…</p>';
    try {
      const { historia } = await api('/api/admin/plano/parcela?q=' + encodeURIComponent(q));
      if (!historia.length) { $('historia').innerHTML = '<p>No hay ninguna parcela con "' + esc(q) + '". Revisá que el padrón o la nomenclatura estén completos.</p>'; return; }
      const v = historia.find((h) => h.vigente) || historia[historia.length - 1];
      const eventos = historia.slice().reverse().map((h) => {
        const periodo = h.vigente ? 'Vigente desde el ' + fechaDe(h.vigente_desde)
          : 'Del ' + fechaDe(h.vigente_desde) + ' al ' + fechaDe(h.vigente_hasta);
        const detalle = ['Padrón ' + (h.nro_renta || 'sin dato'), 'nomenclatura ' + (h.nomencla || 'sin dato')];
        if (h.area_m2) detalle.push(Number(h.area_m2).toLocaleString('es-AR') + ' m²');
        detalle.push('lote #' + h.lote_alta);
        return '<li' + (h.vigente ? ' class="vig"' : '') + '><b>' + periodo + '</b><small>' + esc(detalle.join(', ')) + '</small>' + vinculo('Sale de', h.viene_de) + vinculo('Se reemplazó por', h.paso_a) + '</li>';
      }).join('');
      $('historia').innerHTML =
        '<h2>Padrón ' + esc(v.nro_renta || 'sin dato') +
        (v.vigente ? '<span class="estadop ok">Vigente</span>' : '<span class="estadop">No vigente</span>') + '</h2>' +
        '<ol class="tl">' + eventos + '</ol>';
    } catch (e) { $('historia').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; }
  }

  // -------- estado ----------------------------------------------------------
  async function cargarEstado() {
    try {
      const e = await api('/api/admin/estado');
      $('eVig').textContent = fmt(e.vigentes); $('eVer').textContent = fmt(e.versiones);
      $('eCargas').textContent = fmt(e.cargas); $('eRev').textContent = fmt(e.revisar);
      $('eUltima').textContent = $('vUltima').textContent = e.ultima_carga || 'Ninguna';
      $('vParcelas').textContent = fmt(e.vigentes); $('vPublicado').textContent = e.ultima_publicacion || 'Sin publicar';
      mostrar('faltaPublicar', e.falta_publicar);
      $('errEstado').classList.add('hide');
      conexion('ok', 'Conectada');
    } catch (err) {
      ['eVig', 'eVer', 'eCargas', 'eRev', 'eUltima', 'vParcelas', 'vUltima', 'vPublicado'].forEach((id) => { $(id).textContent = 'Sin datos'; });
      conexion('mal', err.status === 503 ? 'Sin configurar' : 'Sin conexión');
      $('errEstado').textContent = err.message; $('errEstado').classList.remove('hide');
    }
  }

  function conexion(clase, texto) {
    $('estadoBase').className = 'conexion ' + clase;
    $('estadoBase').textContent = 'Base del plano: ' + texto.toLowerCase();
    $('eBase').textContent = texto;
  }

  // Subdivisiones y unificaciones: de qué parcela salió o en cuáles se convirtió.
  function vinculo(texto, padrones) {
    if (!padrones || !padrones.length) return '';
    return '<small>' + texto + ' ' + padrones.map((p) => '<button type="button" class="ir" data-p="' + esc(p) + '">' + esc(p) + '</button>').join(', ') + '</small>';
  }
  $('historia').addEventListener('click', (e) => {
    const b = e.target.closest('.ir');
    if (b) { $('qParcela').value = b.dataset.p; buscar(); }
  });

  // -------- util ------------------------------------------------------------
  function quieto() { return matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function celda(n, clase) { return '<td class="n' + (n && clase ? ' ' + clase : '') + '">' + fmt(n) + '</td>'; }
  function fechaDe(iso) { if (!iso) return '—'; const d = new Date(iso); return isNaN(d) ? '—' : d.toLocaleDateString('es-AR'); }
  function errTabla(id, cols, e) { $(id).innerHTML = '<tr><td colspan="' + cols + '"><div class="err">' + esc(e.message) + '</div></td></tr>'; }

  $('formClave').addEventListener('animationend', (e) => { if (e.target === e.currentTarget) e.target.classList.remove('no-entra'); });
  $('formClave').addEventListener('submit', (e) => { e.preventDefault(); login(); });
  $('salir').addEventListener('click', async () => { try { await api('/api/admin/logout', { method: 'POST' }); } catch (_) {} location.reload(); });

  arrancar();
})();
