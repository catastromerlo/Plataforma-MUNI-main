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
        $('gateMsg').textContent = 'Falta configurar la clave de administración en el servidor (PLANO_ADMIN_CLAVE en .env).';
        $('clave').classList.add('hide'); $('btnEntrar').classList.add('hide');
        return;
      }
      if (s.admin) return entrar();
      $('gate').classList.remove('hide');
      $('clave').focus();
    } catch (e) {
      $('gate').classList.remove('hide');
      $('gateMsg').textContent = 'No se pudo hablar con el servidor.';
    }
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
  const vistas = [...document.querySelectorAll('nav a')];
  const cargada = {};
  vistas.forEach((a) => a.addEventListener('click', () => {
    vistas.forEach((x) => x.classList.remove('act'));
    a.classList.add('act');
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
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('hay'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('hay'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('hay'); if (e.dataTransfer.files[0]) tomarArchivo(e.dataTransfer.files[0]); });
  file.addEventListener('change', () => { if (file.files[0]) tomarArchivo(file.files[0]); });

  function tomarArchivo(f) {
    const lector = new FileReader();
    lector.onload = () => {
      archivoTexto = lector.result; archivoNombre = f.name;
      drop.classList.add('hay');
      $('dropTxt').innerHTML = '<b>' + f.name + '</b> · ' + (f.size / 1e6).toFixed(1) + ' MB';
      $('btnSimular').disabled = false;
      $('resultado').classList.add('hide'); $('aplicado').classList.add('hide');
    };
    lector.readAsText(f);
  }

  $('btnSimular').addEventListener('click', async () => {
    const err = $('errCarga'); err.classList.add('hide');
    $('btnSimular').disabled = true; $('btnSimular').textContent = 'Simulando…';
    try {
      let geojson;
      try { geojson = JSON.parse(archivoTexto); }
      catch (_) { throw new Error('El archivo no es un JSON válido.'); }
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
    $('kAlta').textContent = fmt(d.altas);
    $('kCambio').textContent = fmt(d.cambios_forma);
    $('kDatos').textContent = fmt(d.cambios_datos);
    $('kSin').textContent = fmt(d.sin_cambio);
    $('kBaja').textContent = fmt(d.bajas);
    $('kRev').textContent = fmt(d.para_revisar);
    $('revHint').textContent = d.para_revisar
      ? d.para_revisar + ' parcela(s) "para revisar": sin padrón o emparejadas solo por su forma. Se aplican igual; mirá la pestaña Para revisar.'
      : 'Sin casos para revisar.';
    $('tagSim').textContent = 'SIMULACIÓN'; $('tagSim').className = 'tag sim';
    $('btnAplicar').disabled = false; $('btnAplicar').textContent = 'Aplicar estos cambios';
    $('resultado').classList.remove('hide'); $('aplicado').classList.add('hide');
    $('resultado').scrollIntoView({ behavior: 'smooth' });
  }

  $('btnAplicar').addEventListener('click', async () => {
    if (!loteId) return;
    $('btnAplicar').disabled = true; $('btnAplicar').textContent = 'Aplicando…';
    try {
      const r = await api('/api/admin/plano/aplicar', { method: 'POST', body: JSON.stringify({ loteId }) });
      const c = r.resultado;
      $('tagSim').textContent = 'APLICADO'; $('tagSim').className = 'tag ok';
      $('aplicado').textContent = '✓ Aplicado. Lote #' + r.loteId + ' guardado. ' +
        'Altas ' + c.altas + ' · bajas ' + c.bajas + ' · cambios de forma ' + c.cambios_forma + ' · cambios de datos ' + c.cambios_datos + '. El plano vigente quedó actualizado.';
      $('aplicado').classList.remove('hide');
    } catch (e) {
      $('btnAplicar').disabled = false; $('btnAplicar').textContent = 'Aplicar estos cambios';
      const err = $('errCarga'); err.textContent = e.message; err.classList.remove('hide');
    }
  });

  // -------- historial -------------------------------------------------------
  async function cargarLotes() {
    try {
      const { lotes } = await api('/api/admin/plano/lotes');
      $('tbLotes').innerHTML = lotes.length ? lotes.map((l) =>
        '<tr><td>#' + l.id + '</td><td>' + fechaDe(l.aplicado_en) + '</td><td>' + esc(l.archivo) + '</td>' +
        '<td class="n" style="color:var(--alta)">' + l.altas + '</td>' +
        '<td class="n" style="color:var(--baja)">' + l.bajas + '</td>' +
        '<td class="n" style="color:var(--cambio)">' + l.cambios_forma + '</td>' +
        '<td class="n" style="color:var(--cambio)">' + l.cambios_datos + '</td>' +
        '<td class="n">' + l.para_revisar + '</td></tr>'
      ).join('') : '<tr><td colspan="8" style="color:var(--muted)">Todavía no se cargó ningún plano.</td></tr>';
    } catch (e) { errTabla('tbLotes', 8, e); }
  }

  async function cargarRevisar() {
    try {
      const { revisar } = await api('/api/admin/plano/revisar');
      $('tbRevisar').innerHTML = revisar.length ? revisar.map((r) =>
        '<tr><td>' + esc(r.nomencla || '—') + '</td><td class="n">#' + r.lote_alta + '</td><td>' + fechaDe(r.vigente_desde) + '</td></tr>'
      ).join('') : '<tr><td colspan="3" style="color:var(--muted)">No hay parcelas sin padrón. 👍</td></tr>';
    } catch (e) { errTabla('tbRevisar', 3, e); }
  }

  // -------- explorar --------------------------------------------------------
  $('btnBuscar').addEventListener('click', buscar);
  $('qParcela').addEventListener('keydown', (e) => { if (e.key === 'Enter') buscar(); });
  async function buscar() {
    const q = $('qParcela').value.trim();
    if (!q) return;
    $('historia').innerHTML = '<span class="hint">Buscando…</span>';
    try {
      const { historia } = await api('/api/admin/plano/parcela?q=' + encodeURIComponent(q));
      if (!historia.length) { $('historia').innerHTML = '<div class="hint">No se encontró ninguna parcela con "' + esc(q) + '".</div>'; return; }
      const v = historia.find((h) => h.vigente) || historia[historia.length - 1];
      const eventos = historia.slice().reverse().map((h, i) => {
        const tipo = h.lote_alta === h.lote_alta && i === historia.length - 1 ? 'alta' : (h.vigente ? 'cambio' : (h.vigente_hasta ? 'baja' : 'cambio'));
        const titulo = (i === historia.length - 1) ? 'Apareció en el plano' : (h.vigente ? 'Versión vigente' : 'Cambió / se cerró');
        return '<div class="ev ' + tipo + '"><b>' + titulo + '</b><small>lote #' + h.lote_alta +
          (h.area_m2 ? ' · ' + h.area_m2 + ' m²' : '') + (h.vigente ? ' · vigente' : '') + '</small></div>';
      }).join('');
      $('historia').innerHTML =
        '<b>Padrón ' + esc(v.nro_renta || '—') + '</b> · Nomenclatura ' + esc(v.nomencla || '—') +
        ' · ' + (v.vigente ? '<span class="tag ok">vigente</span>' : '<span class="tag">histórica</span>') +
        '<div class="tl">' + eventos + '</div>';
    } catch (e) { $('historia').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; }
  }

  // -------- estado ----------------------------------------------------------
  async function cargarEstado() {
    try {
      const e = await api('/api/admin/estado');
      $('eVig').textContent = fmt(e.vigentes); $('eVer').textContent = fmt(e.versiones);
      $('eCargas').textContent = fmt(e.cargas); $('eRev').textContent = fmt(e.revisar);
      $('estadoDetalle').innerHTML =
        '<span class="mini"><span class="dot"></span> Base del plano (PostgreSQL + PostGIS) — conectada</span>' +
        '<span class="mini"><span class="dot"></span> Última carga: ' + (e.ultima_carga || 'todavía ninguna') + '</span>';
      $('estadoBase').classList.add('ok');
      $('estadoBase').innerHTML = '<span class="d"></span> base del plano · conectada';
    } catch (err) {
      $('estadoBase').innerHTML = '<span class="d"></span> base del plano · ' + (err.status === 503 ? 'sin configurar' : 'error');
      if ($('estadoDetalle')) $('estadoDetalle').innerHTML = '<div class="err">' + esc(err.message) + '</div>';
    }
  }

  // -------- util ------------------------------------------------------------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function fechaDe(iso) { if (!iso) return '—'; const d = new Date(iso); return isNaN(d) ? '—' : d.toLocaleDateString('es-AR'); }
  function errTabla(id, cols, e) { $(id).innerHTML = '<tr><td colspan="' + cols + '"><div class="err">' + esc(e.message) + '</div></td></tr>'; }

  $('btnEntrar').addEventListener('click', login);
  $('clave').addEventListener('keydown', (e) => { if (e.key === 'Enter') login(); });
  $('salir').addEventListener('click', async () => { try { await api('/api/admin/logout', { method: 'POST' }); } catch (_) {} location.reload(); });

  arrancar();
})();
