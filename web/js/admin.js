// ============================================================================
// Panel de administración del plano — lógica de la página.
// Habla con /api/admin/*. La página ya está detrás del login de usuario; acá
// se maneja la clave de administración propia y las acciones del panel.
// ============================================================================
'use strict';

(function () {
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
      if (!s.claveConfigurada) {
        $('gate').classList.remove('hide');
        avisoPuerta('Falta la clave del panel. Agregá PLANO_ADMIN_CLAVE en servidor\\.env y reiniciá el servidor.');
        $('campoClave').classList.add('hide'); $('btnEntrar').classList.add('hide');
        return;
      }
      if (s.admin) return entrar();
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
      $('clave').select();
    }
  }

  function entrar() {
    $('gate').classList.add('hide');
    $('app').classList.remove('hide');
    cargarEstado();
  }

  // -------- navegación ------------------------------------------------------
  const vistas = [...document.querySelectorAll('nav button')];
  vistas.forEach((a) => a.addEventListener('click', () => {
    vistas.forEach((x) => { x.classList.remove('act'); x.removeAttribute('aria-current'); });
    a.classList.add('act'); a.setAttribute('aria-current', 'page');
    const v = a.dataset.v;
    document.querySelectorAll('section[data-view]').forEach((s) => s.classList.toggle('hide', s.dataset.view !== v));
    if (v === 'historial') cargarLotes();
    if (v === 'revisar') cargarRevisar();
    if (v === 'estado') cargarEstado();
  }));

  // -------- cargar plano ----------------------------------------------------
  let archivoTexto = null, archivoNombre = null, loteId = null;
  const drop = $('drop'), file = $('file');
  drop.addEventListener('click', () => file.click());
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('encima'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('encima'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('encima'); if (e.dataTransfer.files[0]) tomarArchivo(e.dataTransfer.files[0]); });
  file.addEventListener('change', () => { if (file.files[0]) tomarArchivo(file.files[0]); });

  function marcarPaso(n, estado) {
    $('paso' + n).className = 'paso' + (estado ? ' ' + estado : '');
  }
  function ocultarResultado() {
    loteId = null;
    ['resultado', 'aplicado', 'errCarga', 'errAplicar'].forEach((id) => $(id).classList.add('hide'));
    $('esperaResultado').classList.remove('hide');
    marcarPaso(3, 'espera');
  }

  function tomarArchivo(f) {
    const lector = new FileReader();
    lector.onload = () => {
      archivoTexto = lector.result; archivoNombre = f.name;
      drop.classList.add('hay');
      $('dropIcono').textContent = 'description';
      $('dropTxt').textContent = f.name;
      $('dropNota').textContent = (f.size / 1e6).toLocaleString('es-AR', { maximumFractionDigits: 1 }) + ' MB. Tocá para elegir otro.';
      $('btnSimular').disabled = false;
      ocultarResultado();
      marcarPaso(1, 'hecho'); marcarPaso(2, '');
    };
    lector.readAsText(f);
  }

  $('btnSimular').addEventListener('click', async () => {
    const err = $('errCarga');
    ocultarResultado();
    $('btnSimular').disabled = true; $('btnSimular').textContent = 'Simulando…';
    try {
      let geojson;
      try { geojson = JSON.parse(archivoTexto); }
      catch (_) { throw new Error('El archivo no es un plano convertido. Elegí el .json que sale del conversor de DXF.'); }
      const r = await api('/api/admin/plano/simular?archivo=' + encodeURIComponent(archivoNombre), {
        method: 'POST', body: JSON.stringify(geojson)
      });
      loteId = r.loteId;
      mostrarDelta(r.delta);
    } catch (e) {
      err.textContent = e.message; err.classList.remove('hide');
    } finally {
      $('btnSimular').disabled = false; $('btnSimular').textContent = 'Simular cambios';
    }
  });

  function mostrarDelta(d) {
    const valores = {
      kAlta: d.altas, kBaja: d.bajas, kCambio: d.cambios_forma, kDatos: d.cambios_datos,
      kSin: d.sin_cambio, kRev: d.para_revisar
    };
    Object.entries(valores).forEach(([id, n]) => {
      $(id).textContent = fmt(n);
      $(id).parentElement.classList.toggle('cero', !n);
    });
    $('tituloResultado').textContent = 'Diferencias con el plano vigente. Todavía no se guardó nada.';
    $('btnAplicar').disabled = false; $('btnAplicar').textContent = 'Aplicar estos cambios';
    $('btnAplicar').classList.remove('hide');
    $('esperaResultado').classList.add('hide');
    $('resultado').classList.remove('hide');
    marcarPaso(2, 'hecho'); marcarPaso(3, '');
    const quieto = matchMedia('(prefers-reduced-motion: reduce)').matches;
    $('paso3').scrollIntoView({ behavior: quieto ? 'auto' : 'smooth', block: 'nearest' });
  }

  $('btnAplicar').addEventListener('click', async () => {
    if (!loteId) return;
    $('errAplicar').classList.add('hide');
    $('btnAplicar').disabled = true; $('btnAplicar').textContent = 'Aplicando…';
    try {
      const r = await api('/api/admin/plano/aplicar', { method: 'POST', body: JSON.stringify({ loteId }) });
      $('tituloResultado').textContent = 'Diferencias que se guardaron.';
      $('btnAplicar').classList.add('hide');
      $('aplicado').innerHTML = '<p><b>Cambios aplicados en el lote #' + r.loteId + '.</b></p>' +
        '<p>El mapa todavía muestra el plano anterior. Falta exportarlo desde la computadora servidor: es el paso 8 de la Parte 2 de la guía.</p>';
      $('aplicado').classList.remove('hide');
      $('aplicado').scrollIntoView({ block: 'nearest' });
      marcarPaso(3, 'hecho');
      cargarEstado();
    } catch (e) {
      $('btnAplicar').disabled = false; $('btnAplicar').textContent = 'Aplicar estos cambios';
      $('errAplicar').textContent = e.message; $('errAplicar').classList.remove('hide');
    }
  });

  // -------- historial -------------------------------------------------------
  async function cargarLotes() {
    try {
      const { lotes } = await api('/api/admin/plano/lotes');
      $('tbLotes').innerHTML = lotes.length ? lotes.map((l) =>
        '<tr><td>#' + l.id + '</td><td>' + fechaDe(l.aplicado_en) + '</td><td>' + esc(l.archivo) + '</td>' +
        celda(l.altas, 'v-alta') + celda(l.bajas, 'v-baja') + celda(l.cambios_forma, 'v-cambio') +
        celda(l.cambios_datos, 'v-cambio') + celda(l.para_revisar, '') + '</tr>'
      ).join('') : '<tr><td colspan="8" class="vacio">Todavía no se cargó ningún plano. Empezá por Cargar plano nuevo.</td></tr>';
    } catch (e) { errTabla('tbLotes', 8, e); }
  }

  async function cargarRevisar() {
    try {
      const { revisar } = await api('/api/admin/plano/revisar');
      $('tbRevisar').innerHTML = revisar.length ? revisar.map((r) =>
        '<tr><td>' + esc(r.nomencla || 'Sin nomenclatura') + '</td><td class="n">#' + r.lote_alta + '</td><td>' + fechaDe(r.vigente_desde) + '</td></tr>'
      ).join('') : '<tr><td colspan="3" class="vacio">Todas las parcelas vigentes tienen padrón.</td></tr>';
    } catch (e) { errTabla('tbRevisar', 3, e); }
  }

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
        return '<li' + (h.vigente ? ' class="vig"' : '') + '><b>' + periodo + '</b><small>' + esc(detalle.join(', ')) + '</small></li>';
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
      $('vParcelas').textContent = fmt(e.vigentes); $('vRevisar').textContent = fmt(e.revisar);
      $('navRev').textContent = e.revisar ? fmt(e.revisar) : '';
      $('errEstado').classList.add('hide');
      conexion('ok', 'Conectada');
    } catch (err) {
      ['eVig', 'eVer', 'eCargas', 'eRev', 'eUltima', 'vParcelas', 'vUltima', 'vRevisar'].forEach((id) => { $(id).textContent = 'Sin datos'; });
      conexion('mal', err.status === 503 ? 'Sin configurar' : 'Sin conexión');
      $('errEstado').textContent = err.message; $('errEstado').classList.remove('hide');
    }
  }

  function conexion(clase, texto) {
    $('estadoBase').className = 'conexion ' + clase;
    $('estadoBase').textContent = 'Base del plano: ' + texto.toLowerCase();
    $('eBase').textContent = texto;
  }

  // -------- util ------------------------------------------------------------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function celda(n, clase) { return '<td class="n' + (n && clase ? ' ' + clase : '') + '">' + fmt(n) + '</td>'; }
  function fechaDe(iso) { if (!iso) return '—'; const d = new Date(iso); return isNaN(d) ? '—' : d.toLocaleDateString('es-AR'); }
  function errTabla(id, cols, e) { $(id).innerHTML = '<tr><td colspan="' + cols + '"><div class="err">' + esc(e.message) + '</div></td></tr>'; }

  $('formClave').addEventListener('submit', (e) => { e.preventDefault(); login(); });
  $('salir').addEventListener('click', async () => { try { await api('/api/admin/logout', { method: 'POST' }); } catch (_) {} location.reload(); });

  arrancar();
})();
