// Configuración para compilar web/vendor/tailwind.css. Ver README, "Estilos".
const path = require('path');
const web = path.join(__dirname, '..', '..', 'web');

// "emerald" es el color de acento de toda la interfaz. Sale de variables CSS
// (--acento-50 ... --acento-950, en canales RGB) para que el panel de
// Apariencia pueda cambiar la paleta sin recompilar. Los valores por defecto
// están en web/css/app.css y son los del emerald original de Tailwind.
const tonos = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const acento = Object.fromEntries(
    tonos.map((t) => [t, `rgb(var(--acento-${t}) / <alpha-value>)`])
);

module.exports = {
    content: [path.join(web, 'index.html'), path.join(web, 'js', '*.js')],
    theme: {
        extend: {
            colors: { emerald: acento }
        }
    }
};
