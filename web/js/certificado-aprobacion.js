// Certificado de Aprobación: autocompletado, impresión y descarga en Word.
//
// La página se abre con ?padron=13-XXXX&nomenclatura=XXXX desde el menú
// Documentos de la ficha de la parcela. Con eso consulta /api/catastro y
// completa sección, manzana, parcela, padrón, nomenclatura, titulares y DNI.
// Todos los campos se pueden corregir a mano antes de imprimir o descargar.
//
// El Word se arma sobre el modelo oficial (plantillas/certificado-aprobacion.docx):
// se reemplaza solo el párrafo principal, con el mismo texto y los blancos
// completados, así el encabezado, los márgenes y el pie quedan idénticos.
(() => {
    const PLANTILLA = 'plantillas/certificado-aprobacion.docx';
    // Firma del Director de Catastro, como en el modelo oficial. Facu decidió
    // (21/12/2026) que vaya en el repositorio aunque sea público.
    const FIRMA = 'img/documentos/firma-catastro.png';
    let firmaPng = null;
    // Con datos inventados (MODO_DEMO) el certificado sale sin firma y con la
    // leyenda PRUEBA, para que nadie pueda confundirlo con uno válido.
    let esPrueba = false;
    const LEYENDA_PRUEBA = 'PRUEBA - DATOS INVENTADOS - SIN VALIDEZ';

    // Imagen de la firma tal como estaba en el modelo oficial: misma posición
    // y tamaño. Va en el lugar del marcador FIRMA de la plantilla.
    const FIRMA_XML = '<w:r><w:rPr><w:b/><w:noProof/></w:rPr><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="251661312" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1" wp14:anchorId="485F0600" wp14:editId="00761CAC"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="margin"><wp:posOffset>2241550</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>227225</wp:posOffset></wp:positionV><wp:extent cx="1276065" cy="1276065"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="12" name="Imagen 12"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="Picture 3"/><pic:cNvPicPr><a:picLocks noChangeAspect="1" noChangeArrowheads="1"/></pic:cNvPicPr></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdFirmaCatastro" cstate="print"><a:extLst><a:ext uri="{28A0092B-C50C-407E-A947-70E740481C1C}"><a14:useLocalDpi xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" val="0"/></a:ext></a:extLst></a:blip><a:srcRect/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr bwMode="auto"><a:xfrm><a:off x="0" y="0"/><a:ext cx="1276065" cy="1276065"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></pic:spPr></pic:pic></a:graphicData></a:graphic><wp14:sizeRelH relativeFrom="margin"><wp14:pctWidth>0</wp14:pctWidth></wp14:sizeRelH><wp14:sizeRelV relativeFrom="margin"><wp14:pctHeight>0</wp14:pctHeight></wp14:sizeRelV></wp:anchor></w:drawing></w:r>';
    const params = new URLSearchParams(window.location.search);
    const campos = {};
    document.querySelectorAll('[data-campo]').forEach((el) => { campos[el.dataset.campo] = el; });
    const estado = document.getElementById('estado');

    function avisar(texto, error = false) {
        estado.textContent = texto;
        estado.classList.toggle('error', error);
    }

    function ajustarAncho(input) {
        input.style.width = `${Math.max(input.value.length + 1, 3)}ch`;
    }

    function poner(nombre, valor) {
        const el = campos[nombre];
        if (!el || valor === undefined || valor === null || String(valor).trim() === '') return;
        el.value = String(valor).trim();
        el.classList.add('auto');
        ajustarAncho(el);
    }

    // Misma regla que el certificado final de obra: la referencia municipal
    // sale de la nomenclatura (4 + 6 + 6 caracteres).
    function referencia(nomen, datos) {
        if (nomen.length >= 16) {
            return { seccion: nomen.substring(0, 4), manzana: nomen.substring(4, 10), parcela: nomen.substring(10, 16) };
        }
        return { seccion: datos.SECCION, manzana: datos.MANZANA, parcela: datos.PARCELA_ME || datos.PARCELA };
    }

    function titulares(datos) {
        const lista = Array.isArray(datos.TITULARES) && datos.TITULARES.length
            ? datos.TITULARES
            : (datos.APELLIDO || datos.NOMBRE ? [datos] : []);
        const nombres = [];
        const documentos = [];
        lista.forEach((t) => {
            const nombre = [t.APELLIDO, t.NOMBRE].filter((v) => v && String(v).trim()).join(' ').trim();
            if (nombre) nombres.push(nombre);
            if (t.DOCUMENTO && String(t.DOCUMENTO).trim()) documentos.push(String(t.DOCUMENTO).trim());
        });
        return { nombres, documentos };
    }

    async function cargarFirma() {
        try {
            const r = await fetch(FIRMA, { credentials: 'same-origin', cache: 'no-store' });
            if (!r.ok || !(r.headers.get('content-type') || '').includes('image/png')) return;
            firmaPng = await r.arrayBuffer();
            const img = document.getElementById('firma-imagen');
            img.src = URL.createObjectURL(new Blob([firmaPng], { type: 'image/png' }));
            img.hidden = false;
        } catch (err) {
            // Sin firma cargada: se firma a mano.
        }
    }

    async function cargar() {
        const padron = (params.get('padron') || '').trim();
        const nomenclatura = (params.get('nomenclatura') || '').trim();
        poner('padron', padron.replace(/^13-/, ''));
        poner('nomenclatura', nomenclatura);
        const ref = referencia(nomenclatura, {});
        Object.entries(ref).forEach(([k, v]) => poner(k, v));

        if (!padron) {
            avisar('Sin parcela: completá los datos a mano.');
            return;
        }
        try {
            const r = await fetch(`api/catastro?${new URLSearchParams({ padron, nomenclatura })}`, { credentials: 'same-origin' });
            if (r.status === 401) return window.location.replace('/login');
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const datos = await r.json();
            const nomen = String(nomenclatura || datos.NOMENCLATURA || datos.NOMENCLA || '').trim();
            poner('nomenclatura', nomen);
            Object.entries(referencia(nomen, datos)).forEach(([k, v]) => poner(k, v));
            const { nombres, documentos } = titulares(datos);
            poner('propietario', nombres.join(' y '));
            poner('dni', documentos.join(' / '));
            esPrueba = r.headers.get('X-Datos-De-Prueba') === 'true';
            document.body.classList.toggle('es-prueba', esPrueba);
            avisar(esPrueba
                ? 'DATOS DE PRUEBA: no hay conexión con la base. No usar este certificado.'
                : `Padrón ${padron}. Revisá los datos y completá los que faltan.`, esPrueba);
        } catch (err) {
            avisar('No se pudieron traer los titulares de la base. Completalos a mano.', true);
        }
    }

    // ------------------------------------------------------------------ Word
    const xml = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const corrida = (texto, negrita) => `<w:r>${negrita ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${xml(texto)}</w:t></w:r>`;

    // Texto del modelo oficial, con los blancos originales para lo que quede vacío.
    function partesDelParrafo() {
        const v = (nombre, blanco) => {
            const valor = campos[nombre].value.trim();
            return valor ? [valor, true] : [blanco, false];
        };
        return [
            ['La Dirección de Catastro de la Municipalidad de Villa de Merlo certifica que el proyecto de ', false],
            v('proyecto', '__________________________________'),
            [', tramitado por el profesional ', false],
            v('profesional', '__________________________________________'),
            [', Mat. CASL. N.º ', false],
            v('matricula', '__________'),
            [', bajo el N° de expediente ', false],
            v('expediente1', '______'),
            [' / ', false],
            v('expediente2', '______'),
            [', correspondiente al inmueble ubicado según referencia municipal en Sección ', false],
            v('seccion', '_____'),
            [', Manzana ', false],
            v('manzana', '_____'),
            [', Parcela ', false],
            v('parcela', '_____'),
            [', empadronado bajo el N.º 13-', false],
            v('padron', '________'),
            [', con nomenclatura catastral oficial ', false],
            v('nomenclatura', '__________________________'),
            [', propiedad del Sr./Sra. ', false],
            v('propietario', '__________________________________________'),
            [', DNI ', false],
            v('dni', '____________'),
            [', ha cumplido con la totalidad de los requisitos técnicos y administrativos exigidos por esta Dirección, encontrándose en condiciones de ser aprobado.', false]
        ];
    }

    async function descargarWord() {
        const boton = document.getElementById('word');
        boton.disabled = true;
        try {
            if (typeof JSZip === 'undefined') throw new Error('No se cargó JSZip');
            const r = await fetch(PLANTILLA, { credentials: 'same-origin' });
            if (!r.ok) throw new Error(`No se encontró la plantilla (HTTP ${r.status})`);
            const zip = await JSZip.loadAsync(await r.arrayBuffer());

            const doc = await zip.file('word/document.xml').async('string');
            // Se busca el párrafo por su texto. Ojo: el modelo tiene párrafos
            // vacíos autocerrados (<w:p .../>) justo antes, por eso se toma la
            // última apertura que no se cierra sola.
            const marca = doc.indexOf('certifica que el proyecto de');
            if (marca < 0) throw new Error('La plantilla no tiene el párrafo esperado');
            const aperturas = [...doc.slice(0, marca).matchAll(/<w:p(?:\s[^>]*)?>/g)].filter((m) => !m[0].endsWith('/>'));
            const inicio = aperturas.length ? aperturas[aperturas.length - 1].index : -1;
            const fin = doc.indexOf('</w:p>', marca);
            if (inicio < 0 || fin < 0) throw new Error('La plantilla no tiene el párrafo esperado');
            const original = doc.slice(inicio, fin + '</w:p>'.length);
            const pPr = (original.match(/<w:pPr>[\s\S]*?<\/w:pPr>/) || [''])[0];
            const apertura = original.match(/^<w:p[^>]*>/)[0];
            const nuevo = apertura + pPr + partesDelParrafo().map(([t, b]) => corrida(t, b)).join('') + '</w:p>';
            const leyenda = esPrueba
                ? `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="C00000"/><w:sz w:val="28"/></w:rPr><w:t>${xml(LEYENDA_PRUEBA)}</w:t></w:r></w:p>`
                : '';
            zip.file('word/document.xml', doc.replace(original, () => leyenda + nuevo));

            if (firmaPng) {
                const conFirma = (await zip.file('word/document.xml').async('string'))
                    .replace(/<w:bookmarkStart w:id="900" w:name="FIRMA"\/><w:bookmarkEnd w:id="900"\/>/, FIRMA_XML);
                zip.file('word/document.xml', conFirma);
                zip.file('word/media/firma-catastro.png', firmaPng);
                const rels = await zip.file('word/_rels/document.xml.rels').async('string');
                zip.file('word/_rels/document.xml.rels', rels.replace('</Relationships>',
                    '<Relationship Id="rIdFirmaCatastro" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/firma-catastro.png"/></Relationships>'));
            }

            // El encabezado del modelo trae el texto de ayuda "[Escriba aquí]".
            const ruta = Object.keys(zip.files).find((n) => /^word\/header\d*\.xml$/.test(n));
            if (ruta) {
                const cab = await zip.file(ruta).async('string');
                zip.file(ruta, cab.replace('[Escriba aquí]', ''));
            }

            const blob = await zip.generateAsync({
                type: 'blob',
                mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            });
            const padron = campos.padron.value.trim() || 'sin-padron';
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `${esPrueba ? 'PRUEBA ' : ''}Certificado de aprobacion 13-${padron}.docx`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        } catch (err) {
            avisar(`No se pudo generar el Word: ${err.message}`, true);
        } finally {
            boton.disabled = false;
        }
    }

    document.addEventListener('DOMContentLoaded', async () => {
        Object.values(campos).forEach((el) => {
            ajustarAncho(el);
            el.addEventListener('input', () => { el.classList.remove('auto'); ajustarAncho(el); });
        });
        // Para imprimir, cada campo se acompaña de su texto plano: los input no
        // se ajustan al ancho del texto y dejarían huecos en el párrafo.
        window.addEventListener('beforeprint', () => {
            Object.values(campos).forEach((el) => {
                let span = el.nextElementSibling;
                if (!span || !span.classList.contains('impreso')) {
                    span = document.createElement('span');
                    span.className = 'impreso';
                    el.after(span);
                }
                span.textContent = el.value.trim();
                span.classList.toggle('vacio', !el.value.trim());
            });
        });
        document.getElementById('imprimir').addEventListener('click', () => window.print());
        document.getElementById('word').addEventListener('click', descargarWord);
        document.getElementById('cerrar').addEventListener('click', () => window.close());
        const botones = [document.getElementById('imprimir'), document.getElementById('word')];
        botones.forEach((b) => { b.disabled = true; });
        // La firma se carga recién cuando se sabe si los datos son reales.
        await cargar();
        if (!esPrueba) await cargarFirma();
        botones.forEach((b) => { b.disabled = false; });
    });
})();
