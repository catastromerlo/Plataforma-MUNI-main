// Un color por grupo de zonas. Elegidos para que se distingan también con
// daltonismo; "sin dato" va rayado, no con un color.
export const GRUPOS = {
    Centrales: '#b3261e',
    Comerciales: '#f0a21c',
    Residenciales: '#2a78d6',
    'Turísticas': '#12a37a',
    'Otras zonas': '#6b3fa0'
};
export const translucido = (hex, alfa) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',')},${alfa})`;
