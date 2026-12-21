// Catálogo del tablero de documentos.
//
// Para sumar un documento nuevo se agrega una entrada a DOCUMENTOS con:
//   id          identificador corto, sin espacios
//   titulo      lo que se ve en la tarjeta
//   descripcion una línea sobre para qué sirve
//   icono       nombre de un ícono de Material Icons
//   abrir()     qué hace al elegirlo (abrir el formulario del documento)
//
// Si el documento tiene un modelo oficial, el texto se copia tal cual del
// modelo: tiene valor administrativo y no se reescribe.
(() => {
    const DOCUMENTOS = [];

    function tarjeta(doc) {
        const boton = document.createElement('button');
        boton.type = 'button';
        boton.className = 'doc-tarjeta';
        boton.setAttribute('role', 'listitem');
        boton.innerHTML = '<span class="material-icons" aria-hidden="true"></span><div><h3></h3><p></p></div>';
        boton.querySelector('.material-icons').textContent = doc.icono || 'description';
        boton.querySelector('h3').textContent = doc.titulo;
        boton.querySelector('p').textContent = doc.descripcion || '';
        boton.addEventListener('click', () => doc.abrir());
        return boton;
    }

    document.addEventListener('DOMContentLoaded', () => {
        const grilla = document.getElementById('docs-grilla');
        if (DOCUMENTOS.length === 0) {
            grilla.className = 'vacio';
            grilla.removeAttribute('role');
            grilla.innerHTML = '<span class="material-icons" aria-hidden="true">note_add</span>Todavía no hay documentos cargados en este tablero.';
            return;
        }
        DOCUMENTOS.forEach((doc) => grilla.appendChild(tarjeta(doc)));
    });
})();
