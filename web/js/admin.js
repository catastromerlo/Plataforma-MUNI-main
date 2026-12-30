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
      $('quien').textContent = usuario;
      if (s.porUsuario && !s.permiso) {
        return avisoPuerta('Tu usuario no tiene acceso al panel', 'Entraste como ' + usuario + ', que puede usar el visor pero no cambiar el plano. Si lo necesitás para tu trabajo, pedile el permiso a quien maneja los usuarios del visor en Catastro.');
      }
      if (!s.porUsuario && !s.claveConfigurada) {
        return avisoPuerta('El panel todavía no está habilitado', 'Ningún usuario tiene permiso para cambiar el plano. Lo tiene que dar quien instaló el visor, desde la computadora donde está el servidor.');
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
      avisoPuerta('No se puede conectar con el visor', 'Puede que el servidor esté apagado o que se haya cortado la red. Recargá la página en un momento. Si sigue igual, avisale a quien lo administra.');
    }
  }

  // Cuando no hay nada para escribir: se dice qué pasa y a quién acudir.
  function avisoPuerta(titulo, texto) {
    $('gateTitulo').textContent = titulo;
    $('gateTexto').textContent = texto;
    $('gateMsg').classList.remove('hide');
    $('campoClave').classList.add('hide'); $('btnEntrar').classList.add('hide');
    $('volver').className = 'btn';
    $('gate').classList.remove('hide');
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

  const CAMBIOS = [
    ['alta', 'altas', 'Altas', 'Parcelas que no estaban', 'alta'],
    ['baja', 'bajas', 'Bajas', 'Ya no vienen en el archivo', 'baja'],
    ['cambio_forma', 'cambios_forma', 'Cambios de forma', 'La misma parcela con otro dibujo', 'cambio'],
    ['cambio_datos', 'cambios_datos', 'Cambios de datos', 'Otro padrón, nomenclatura u otro dato', 'cambio'],
    ['revisar', 'para_revisar', 'Conviene mirar', 'Sin padrón, o reconocidas solo por su ubicación', 'cambio']
  ];

  // Un renglón por cada cosa que cambia; al abrirlo se ven las parcelas.
  function pintarDelta(d, detalle) {
    $('delta').innerHTML = CAMBIOS.filter(([, campo]) => d[campo]).map(([tipo, campo, nombre, que, clase]) => {
      const filas = (detalle && detalle[tipo]) || [];
      const resto = d[campo] - filas.length;
      return '<details><summary class="' + clase + '"><span class="k">' + fmt(d[campo]) + '</span><span class="t">' + nombre + '</span><span class="que">' + que + '</span></summary>' +
        '<div class="lista"><table>' + filas.map((f) => filaDelta(f, tipo)).join('') + '</table>' +
        (resto > 0 ? '<p class="nota">Y ' + fmt(resto) + ' más.</p>' : '') + '</div></details>';
    }).join('') + '<div class="igual"><span class="k">' + fmt(d.sin_cambio) + '</span><span class="t">Sin cambios</span><span class="que">Quedan igual que antes</span></div>';
  }

  function filaDelta(f, tipo) {
    const antes = [];
    if (tipo === 'cambio_datos') {
      if (f.padron !== f.padron_antes) antes.push('padrón ' + (f.padron_antes || 'sin dato'));
      if (f.nomencla !== f.nomencla_antes) antes.push('nomenclatura ' + (f.nomencla_antes || 'sin dato'));
    }
    return '<tr><td><b>' + esc(f.padron || 'Sin padrón') + '</b></td><td>' + esc(f.nomencla || 'Sin nomenclatura') +
      (antes.length ? '<small>Antes: ' + esc(antes.join(', ')) + '</small>' : '') + '</td><td>' + enElMapa(f, tipo === 'alta' ? 'Ver el lugar' : '') + '</td></tr>';
  }

  // Una parcela nueva todavía no está dibujada en el mapa: se ofrece ver el lugar.
  function enElMapa(p, texto) {
    return p.lat == null ? 'Sin ubicación' : '<a href="/?ver=' + p.lat.toFixed(7) + ',' + p.lng.toFixed(7) + '" target="visor">' + (texto || 'Ver en el mapa') + '</a>';
  }

  function mostrarDelta({ delta: d, carga, informe, detalle }) {
    pintarDelta(d, detalle);
    const afuera = carga.descartados + ((informe && informe.fueraDeMerlo) || 0);
    $('tituloResultado').textContent = 'El plano trae ' + fmt(carga.cargados) + ' parcelas' +
      (afuera ? ' (' + fmt(afuera) + ' dibujos quedaron afuera por no tener una forma válida)' : '') + '. ' +
      (d.altas + d.bajas + d.cambios_forma + d.cambios_datos ? 'Todavía no se guardó nada.' : 'Es igual al plano vigente.');
    $('btnAplicar').disabled = false; $('btnAplicar').textContent = APLICAR;
    mostrar('btnAplicar', true); mostrar('btnDescartar', true);
    pedirConfirmacion(d.alertas, d.confirmar);
    mostrar('esperaResultado', false);
    mostrar('resultado', true);
    marcarPaso(1, 'hecho'); marcarPaso(2, '');
    $('paso2').scrollIntoView({ behavior: quieto() ? 'auto' : 'smooth', block: 'nearest' });
  }

  $('btnDescartar').addEventListener('click', async () => {
    error('errAplicar');
    $('btnDescartar').disabled = true;
    try {
      await api('/api/admin/plano/descartar', { method: 'POST', body: JSON.stringify({ loteId }) });
      ocultarResultado();
      drop.classList.remove('hay');
      $('dropIcono').textContent = 'upload_file';
      $('dropTxt').textContent = 'Elegir el DXF';
      $('dropNota').textContent = 'También podés arrastrarlo hasta acá';
      drop.focus();
    } catch (e) { error('errAplicar', e.message); }
    finally { $('btnDescartar').disabled = false; }
  });

  $('btnAplicar').addEventListener('click', async () => {
    if (!loteId) return;
    error('errAplicar');
    $('btnAplicar').disabled = $('btnDescartar').disabled = true; $('btnAplicar').textContent = 'Aplicando…';
    try {
      const r = await api('/api/admin/plano/aplicar', { method: 'POST', body: JSON.stringify({ loteId, confirmar }) });
      $('tituloResultado').textContent = 'Diferencias que se guardaron.';
      mostrar('btnAplicar', false); mostrar('btnDescartar', false); mostrar('alerta', false);
      $('aplicado').innerHTML = '<p><b>Listo, los cambios quedaron guardados.</b></p>' + (r.publicado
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
    } finally { $('btnDescartar').disabled = false; }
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
      const enMapa = Math.max(0, ...lotes.filter((l) => l.publicado_en).map((l) => Number(l.id)));
      const primero = Math.min(...lotes.map((l) => Number(l.id)));
      $('tbLotes').innerHTML = lotes.length ? lotes.map((l) => {
        const id = Number(l.id);
        const estado = id === enMapa ? '<span class="estadop ok">En el mapa</span>'
          : id > enMapa ? '<span class="estadop falta">Falta publicar</span>' : 'Reemplazado';
        return '<tr><td>' + fechaDe(l.aplicado_en) + '<small>' + horaDe(l.aplicado_en) + '</small></td><td>' + esc(l.archivo) + '</td>' +
          '<td>' + resumenDe(l, id === primero && lotes.length < 100) + '</td><td>' + esc(l.aplicado_por || 'Sin registrar') + '</td><td>' + estado + '</td></tr>';
      }).join('') : '<tr><td colspan="5" class="vacio"><span class="material-icons" aria-hidden="true">upload_file</span>Todavía no se cargó ningún plano. Empezá por Cargar plano.</td></tr>';
    } catch (e) { errTabla('tbLotes', 5, e); }
  }

  // La primera carga no tiene contra qué compararse: ahí todo es alta.
  function resumenDe(l, esPrimera) {
    if (esPrimera) return 'Primera carga, con ' + fmt(l.altas) + ' parcelas';
    const partes = [[l.altas, 'alta', 'altas', 'v-alta'], [l.bajas, 'baja', 'bajas', 'v-baja'],
      [l.cambios_forma, 'cambio de forma', 'cambios de forma', 'v-cambio'], [l.cambios_datos, 'cambio de datos', 'cambios de datos', 'v-cambio']]
      .filter(([n]) => n).map(([n, uno, varios, clase]) => '<span><b class="' + clase + '">' + fmt(n) + '</b> ' + (n === 1 ? uno : varios) + '</span>');
    return partes.length ? '<div class="cambios">' + partes.join('') + '</div>' : 'Igual al anterior';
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
    const vistos = casos.filter((c) => c.estado).length;
    mostrar('progreso', casos.length > 0);
    $('progresoTxt').textContent = vistos ? 'Miraste ' + fmt(vistos) + ' de ' + fmt(casos.length) : fmt(casos.length) + ' casos para mirar';
    $('progresoBarra').style.transform = 'scaleX(' + (casos.length ? vistos / casos.length : 0) + ')';
    $('filtros').innerHTML = ['', ...Object.keys(TIPOS)].map((t) =>
      '<button type="button" data-t="' + t + '" aria-pressed="' + (t === tipoElegido) + '">' + (TIPOS[t] || 'Todos') + '<b>' + fmt(cuantos(t)) + '</b></button>').join('');
    const filas = aLaVista.filter((c) => !tipoElegido || c.tipo === tipoElegido);
    $('tbRevisar').innerHTML = filas.length ? filas.map((c) =>
      '<tr><td>' + esc(c.nro_renta || 'Sin padrón') + '</td><td>' + esc(c.nomencla || 'Sin dato') + '<small>' + fmt(c.area_m2) + ' m²</small></td>' +
      '<td class="que">' + esc(TIPOS[c.tipo] || c.tipo) + (c.detalle ? '<small>' + esc(c.detalle) + '</small>' : '') + '</td>' +
      '<td>' + enElMapa(c) + '</td>' +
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
        return '<li' + (h.vigente ? ' class="vig"' : '') + '><b>' + periodo + '</b><small>' + esc(detalle.join(', ')) + '</small>' + vinculo('Sale de', h.viene_de) + vinculo('Se reemplazó por', h.paso_a) + '</li>';
      }).join('');
      $('historia').innerHTML =
        '<h2>Padrón ' + esc(v.nro_renta || 'sin dato') +
        (v.vigente ? '<span class="estadop ok">Vigente</span>' : '<span class="estadop">Ya no existe</span>') + '</h2>' + '<p>' + enElMapa(v) + '</p>' +
        '<ol class="tl">' + eventos + '</ol>';
    } catch (e) { $('historia').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; }
  }

  // -------- estado ----------------------------------------------------------
  async function cargarEstado() {
    try {
      const e = await api('/api/admin/estado');
      $('vUltima').textContent = e.ultima_carga || 'Ninguna';
      $('vParcelas').textContent = fmt(e.vigentes); $('vPublicado').textContent = e.ultima_publicacion || 'Sin publicar';
      mostrar('faltaPublicar', e.falta_publicar);
      error('errBase');
      conexion('ok', 'Conectada');
    } catch (err) {
      ['vParcelas', 'vUltima', 'vPublicado'].forEach((id) => { $(id).textContent = 'Sin datos'; });
      conexion('mal', err.status === 503 ? 'Sin configurar' : 'Sin conexión');
      error('errBase', err.status === 503
        ? 'La base donde se guarda el plano no está configurada, así que no se puede cargar ni consultar nada. Avisale a quien instaló el visor.'
        : 'No se puede leer la base donde se guarda el plano. El mapa sigue funcionando. Probá en un rato y, si sigue igual, avisale a quien administra el visor. Detalle: ' + err.message);
    }
  }

  function conexion(clase, texto) {
    $('estadoBase').className = 'conexion ' + clase;
    $('estadoBase').textContent = 'Base del plano: ' + texto.toLowerCase();
  }

  // Subdivisiones y unificaciones: de qué parcela salió o en cuáles se convirtió.
  function vinculo(texto, padrones) {
    if (!padrones || !padrones.length) return '';
    return '<small>' + texto + ' ' + padrones.map((p) => p === 'sin padrón' ? 'una parcela sin padrón' : '<button type="button" class="ir" data-p="' + esc(p) + '">' + esc(p) + '</button>').join(', ') + '</small>';
  }
  $('historia').addEventListener('click', (e) => {
    const b = e.target.closest('.ir');
    if (b) { $('qParcela').value = b.dataset.p; buscar(); }
  });

  // -------- util ------------------------------------------------------------
  function quieto() { return matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function fechaDe(iso) { if (!iso) return '—'; const d = new Date(iso); return isNaN(d) ? '—' : d.toLocaleDateString('es-AR'); }
  function horaDe(iso) { return new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false }) + ' h'; }
  function errTabla(id, cols, e) { $(id).innerHTML = '<tr><td colspan="' + cols + '"><div class="err">' + esc(e.message) + '</div></td></tr>'; }

  $('formClave').addEventListener('animationend', (e) => { if (e.target === e.currentTarget) e.target.classList.remove('no-entra'); });
  $('formClave').addEventListener('submit', (e) => { e.preventDefault(); login(); });
  $('salir').addEventListener('click', async () => { try { await api('/api/admin/logout', { method: 'POST' }); } catch (_) {} location.reload(); });

  arrancar();
})();
