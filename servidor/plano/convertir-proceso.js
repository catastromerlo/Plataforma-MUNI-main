// Convierte un DXF en un proceso aparte. El plano pesa cientos de MB: si se
// convirtiera dentro del servidor, el visor quedaría congelado mientras tanto.
// Lo lanza subida.js con fork(). Uso: convertir-proceso.js <entrada.dxf> <salida.json>
'use strict';

const fs = require('fs');
const { dxfAGeoJSON } = require('./dxf');

dxfAGeoJSON(process.argv[2])
    .then(({ geojson, informe }) => {
        fs.writeFileSync(process.argv[3], JSON.stringify(geojson));
        process.send({ informe }, () => process.exit(0));
    })
    .catch((err) => process.send({ error: err.message }, () => process.exit(1)));
