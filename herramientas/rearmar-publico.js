// Pasa los datos públicos ya generados por el código nuevo, sin usar la base. Sirve
// para probar cambios fuera de la red de la oficina. No reemplaza a la carga real.
//   node herramientas/rearmar-publico.js [carpeta del visor]
const fs = require('fs'), path = require('path');
const R = path.resolve(process.argv[2] || path.join(__dirname, '..')), V = path.join(R, 'web-publica', 'datos');
const g = require(path.join(R, 'servidor/publico/generar.js')), { trazar } = require(path.join(R, 'servidor/publico/calles.js'));
const leer = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const d = leer(path.join(V, 'parcelas.json'));
if (d.demo || d.p.length < 17000) throw new Error('parcelas.json no son los datos reales');
const dec = (a) => { let x = 0, y = 0; const o = []; for (let i = 0; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; o.push([x / 1e7 - 65, y / 1e7 - 32.3]); } return o; };
const cod = (l) => { let x = 0, y = 0; const s = []; for (const [a, b] of l) { const n = Math.round((a + 65) * 1e6), m = Math.round((b + 32.3) * 1e6); if (s.length && n === x && m === y) continue; s.push(n - x, m - y); x = n; y = m; } return s; };
const barrios = g.barriosDelPlano(leer(path.join(g.ORIGEN, g.FUENTES.barrios)));
const padrones = new Map(), features = d.p.map((p, i) => {
  padrones.set('K' + i, { superficie: p[3] ? null : p[2], frente: p[4], calle: d.calles[p[5]], numero: p[6], barrio: d.barrios[p[7]] });
  return { properties: { NRO_RENTA: 'K' + i }, geometry: { type: 'Polygon', coordinates: p[1].map(dec) } };
});
const r = g.armarParcelas({ parcelas: { features }, puntos: { features: [] }, barrios }, { padrones, zonas: new Map() }, []);
d.p.forEach((p, i) => { p[7] = r.p[i][7]; });
d.barrios = r.listas.barrios;
const ejes = leer(g.RUTA_EJES), lotes = d.p.map((p) => ({ anillos: p[1].map(dec), calle: p[5], frente: p[4], esquina: p[10] === 'E' }));
const trazas = trazar(ejes, d.calles, lotes).flatMap((l, i) => (l.length ? [[i, ...l.map(cod)]] : []));
const f = leer(path.join(V, 'fondo.json'));
f.barrios = barrios.map((b) => [b.nombre, cod(b.anillo)]); f.loteos = r.loteos;
const escribir = (n, c) => { fs.writeFileSync(path.join(V, n + '.tmp'), JSON.stringify(c)); fs.renameSync(path.join(V, n + '.tmp'), path.join(V, n)); };
escribir('fondo.json', f); escribir('calles.json', { fecha: d.fecha, fuente: ejes.fuente, trazas }); escribir('parcelas.json', d);
console.log('parcelas', d.p.length, 'fecha', d.fecha, 'calles con recorrido', trazas.length, 'barrios', barrios.length, 'loteos', r.loteos.length, 'sin barrio', d.p.filter((p) => p[7] < 0).length);
