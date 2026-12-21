// Comportamiento común del menú principal y del tablero de documentos:
// muestra el usuario de la sesión y maneja el cierre de sesión.
(() => {
    async function cargarSesion() {
        try {
            const r = await fetch('/api/sesion', { credentials: 'same-origin' });
            if (r.status === 401) return window.location.replace('/login');
            if (!r.ok) return;
            const { usuario, debeCambiar } = await r.json();
            if (debeCambiar) return window.location.replace('/cambiar-clave');
            document.querySelectorAll('[data-usuario]').forEach((el) => { el.textContent = usuario || ''; });
        } catch (err) {
            // Sin servidor (por ejemplo, abierto desde Vercel) la página se ve igual.
        }
    }

    async function cerrarSesion() {
        try {
            await fetch('/logout', { method: 'POST', credentials: 'same-origin' });
        } finally {
            window.location.replace('/login');
        }
    }

    document.addEventListener('DOMContentLoaded', () => {
        cargarSesion();
        const salir = document.getElementById('cerrar-sesion');
        if (salir) salir.addEventListener('click', cerrarSesion);
    });
})();
